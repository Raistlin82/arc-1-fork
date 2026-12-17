// nova-retrofit extension — the two Custom_* tools (ADR-0015).
//
// Retrofit of an ECC change request that is ALREADY RELEASED (its cofile and data file are in the
// shared transport directory) into the S/4HANA development system, the way SAP's Retrofit does it:
// import the request, then record its objects in a request of the target system so they follow the
// project's route. The ECC source is never written to.
//
// - Custom_NovaRetrofitPreview: GET. Reads the request from the transport directory through the
//   Nova service and classifies every object (customer namespace only; SAP notes, correction
//   instructions and SAP objects go to a person).
// - Custom_NovaRetrofitImport: POST. Re-runs the preview and the namespace rule here, refuses
//   anything not importable, then asks the service to add the request to the import buffer, import
//   it, read the return code and steps, and record the objects in a target request. Refused while
//   NOVA_RETROFIT_LIVE_QUALIFIED is not true. Gated by the core raw-write gates on ctx.http.post
//   (SAP_ALLOW_PLUGIN_RAW_WRITES + SAP_ALLOW_WRITES + this tool's write scope), by the server's
//   transport ceiling through ctx.gates (SAP_ALLOW_TRANSPORT_WRITES, SAP_ALLOWED_TRANSPORTS on an
//   existing target request), by the rule that SAP_ALLOWED_PACKAGES never allows the service package,
//   and by SAP's own authorizations of the caller. SAP_ALLOWED_PACKAGES is NOT applied per imported
//   object: an import brings the request's objects as they are (ADR-0015, R28).
//
// Before every call the extension checks that the service's handler class belongs to the configured
// local `$` package. Every call is audited by ARC-1's dispatcher as a plugin tool call.

import { z } from 'zod';
import {
  AdtSafetyError,
  defineTool,
  OperationType,
  type PluginGates,
  type PluginToolDefinition,
  type ToolContext,
} from '../../public/index.js';
import type { NovaRetrofitConfig } from './config.js';
import {
  classifyObject,
  importResponseSchema,
  normalizeRequest,
  type PreviewResponse,
  parseServiceResponse,
  previewResponseSchema,
} from './contract.js';

const JSON_HEADERS = { Accept: 'application/json' } as const;

function requestHeaders(ctx: ToolContext): Record<string, string> {
  // Correlates the service's log with ARC-1's audit; required by the service on POST as a CSRF barrier.
  const requestId = ctx.requestId.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64) || 'nova';
  return { ...JSON_HEADERS, 'X-Nova-Request-Id': requestId };
}

/**
 * The server's transport ceiling applied to an import (fail-closed): the host must offer ctx.gates,
 * transport mutations must be allowed (an import records objects in a request, or creates one), an
 * existing target request must pass SAP_ALLOWED_TRANSPORTS, and SAP_ALLOWED_PACKAGES must not allow
 * writes into the service package.
 */
export async function assertImportGates(
  gates: PluginGates | undefined,
  config: NovaRetrofitConfig,
  targetRequest: string | undefined,
): Promise<void> {
  if (!gates) {
    throw new AdtSafetyError('nova-retrofit: this ARC-1 host offers no write gates (ctx.gates); import refused.');
  }
  gates.checkTransportWrite();
  if (targetRequest) gates.checkTransportRequest(targetRequest);
  if (await gates.isObjectPackageAllowed(config.localPackage)) {
    throw new AdtSafetyError(
      `nova-retrofit: SAP_ALLOWED_PACKAGES allows writes into the service package ${config.localPackage}; ` +
        'remove it (ADR-0015: the service package stays outside the write allowlist).',
    );
  }
}

/** Fail-closed check that the service's handler class lives in the configured local package. */
export async function verifyLocalServicePackage(ctx: ToolContext, config: NovaRetrofitConfig): Promise<void> {
  const url = `/sap/bc/adt/oo/classes/${encodeURIComponent(config.handlerClass.toLowerCase())}`;
  let found = '';
  try {
    found = (await ctx.client.resolveObjectPackage(url)).toUpperCase();
  } catch (error) {
    throw new AdtSafetyError(
      `nova-retrofit: cannot verify the package of service class ${config.handlerClass} ` +
        `(${error instanceof Error ? error.message : String(error)}); call refused.`,
    );
  }
  if (found !== config.localPackage) {
    throw new AdtSafetyError(
      `nova-retrofit: service class ${config.handlerClass} is in package '${found || '(unknown)'}', ` +
        `not in the local package ${config.localPackage}; call refused (ADR-0015).`,
    );
  }
}

function assertEnvelope(
  reported: { servicePackage: string; request: string },
  config: NovaRetrofitConfig,
  request: string,
  op: string,
) {
  if (reported.servicePackage.toUpperCase() !== config.localPackage) {
    throw new AdtSafetyError(
      `nova-retrofit: the ${op} answer comes from a service in package '${reported.servicePackage}', not in ` +
        `${config.localPackage}; result refused (ADR-0015).`,
    );
  }
  if (reported.request !== request) {
    throw new Error(`nova-retrofit: the ${op} answer is for request ${reported.request}, not ${request}.`);
  }
}

function jsonResult(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

async function readPreview(ctx: ToolContext, config: NovaRetrofitConfig, request: string): Promise<PreviewResponse> {
  const res = await ctx.http.get(`${config.servicePath}/preview?request=${request}`, requestHeaders(ctx));
  const parsed = parseServiceResponse(res.body, previewResponseSchema, 'preview');
  assertEnvelope(parsed, config, request, 'preview');
  return parsed;
}

/**
 * Apply the namespace rule here as well (defense in depth beside the ABAP service): the extension's
 * own verdict wins over the service's, and any disagreement refuses.
 */
export function localVerdict(preview: PreviewResponse, config: NovaRetrofitConfig) {
  const reasons: string[] = [];
  const blocked = preview.objects
    .filter((o) => o.pgmid !== 'CORR')
    .map((o) => ({ ...o, local: classifyObject(o, preview.requestType, config.customerNamespaces) }))
    .filter((o) => o.local !== 'allowed' || o.verdict !== 'allowed');
  for (const o of blocked.slice(0, 20))
    reasons.push(`${o.pgmid} ${o.type} ${o.name.trim()}: ${o.local === 'allowed' ? o.verdict : o.local}`);
  if (blocked.length > 20) reasons.push(`… and ${blocked.length - 20} more`);
  if (preview.sourceSystem.toUpperCase() !== config.sourceSystem) {
    reasons.unshift(`source system ${preview.sourceSystem} is not the configured ${config.sourceSystem}`);
  }
  if (!['K', 'W', 'T'].includes(preview.requestType))
    reasons.unshift(`request type ${preview.requestType} is not K, W or T`);
  if (!preview.inTransportDirectory)
    reasons.unshift('the request files are not in the transport directory (not released?)');
  if (preview.objects.filter((o) => o.pgmid !== 'CORR').length === 0) reasons.unshift('the request lists no objects');
  if (preview.verdict !== 'importable') reasons.push(...preview.reasons);
  return { importable: reasons.length === 0, reasons, blockedCount: blocked.length };
}

const requestArg = z.string().max(20).describe('Released ECC change request, e.g. ECCK900123.');

export function createNovaRetrofitTools(config: NovaRetrofitConfig): PluginToolDefinition[] {
  const preview = defineTool({
    name: 'Custom_NovaRetrofitPreview',
    description:
      `Read a released change request of the source system ${config.sourceSystem} from the transport directory of ` +
      'the S/4HANA development system and say whether it can be retrofitted automatically (customer objects only; ' +
      'SAP notes and SAP objects go to a person). Read-only.',
    schema: z.object({ request: requestArg }).strict(),
    policy: { scope: 'read', opType: OperationType.Read },
    availableOn: 'onprem',
    async handler(args, ctx) {
      const request = normalizeRequest((args as { request: string }).request, 'request', config.sourceSystem);
      await verifyLocalServicePackage(ctx, config);
      const parsed = await readPreview(ctx, config, request);
      const verdict = localVerdict(parsed, config);
      return jsonResult({
        operation: 'preview',
        request,
        requestType: parsed.requestType,
        owner: parsed.owner,
        description: parsed.description,
        alreadyImported: parsed.alreadyImported,
        importable: verdict.importable,
        reasons: verdict.reasons,
        objects: parsed.objects,
        keyCount: parsed.keyCount,
      });
    },
  });

  const importTool = defineTool({
    name: 'Custom_NovaRetrofitImport',
    description:
      `Retrofit one released change request of ${config.sourceSystem} into the S/4HANA development system: import it, ` +
      'then record its objects in a target request (an existing modifiable one, or a new Workbench K / transport of ' +
      'copies T). Only requests that Custom_NovaRetrofitPreview reports importable. Never writes to the source system.',
    schema: z
      .object({
        request: requestArg,
        targetRequest: z.string().max(20).optional().describe('Existing modifiable K or T request of this system.'),
        targetRequestType: z.enum(['K', 'T']).optional().describe('New target request: K Workbench or T copies.'),
        targetText: z.string().max(60).optional().describe('Text of the new target request (max 60).'),
        targetSystem: z.string().max(20).optional().describe('Transport target of a new T request (required for T).'),
        options: z
          .object({
            overwriteOriginals: z.boolean().optional(),
            overwriteRepairs: z.boolean().optional(),
            ignoreTransportType: z.boolean().optional(),
            ignoreTableType: z.boolean().optional(),
            ignoreComponentVersion: z.boolean().optional(),
            importAgain: z.boolean().optional(),
          })
          .strict()
          .optional()
          .describe('tp unconditional modes; all default false. See docs_page/nova-retrofit.md.'),
      })
      .strict(),
    policy: { scope: 'write', opType: OperationType.Workflow },
    availableOn: 'onprem',
    async handler(args, ctx) {
      const input = args as {
        request: string;
        targetRequest?: string;
        targetRequestType?: 'K' | 'T';
        targetText?: string;
        targetSystem?: string;
        options?: Record<string, boolean | undefined>;
      };
      if (!config.liveQualified) {
        throw new AdtSafetyError(
          'nova-retrofit: the import is off until the live checks passed (NOVA_RETROFIT_LIVE_QUALIFIED=true, FEAT-106).',
        );
      }
      const request = normalizeRequest(input.request, 'request', config.sourceSystem);
      const targetRequest = input.targetRequest ? normalizeRequest(input.targetRequest, 'targetRequest') : undefined;
      if (targetRequest?.startsWith(`${config.sourceSystem}K`)) {
        throw new Error('nova-retrofit: targetRequest must be a request of this system, not of the source system.');
      }
      if (!targetRequest) {
        if (!input.targetRequestType)
          throw new Error('nova-retrofit: give targetRequest or targetRequestType (K or T).');
        if (!input.targetText?.trim())
          throw new Error('nova-retrofit: targetText is required for a new target request.');
        if (input.targetRequestType === 'T' && !input.targetSystem?.trim()) {
          throw new Error('nova-retrofit: targetSystem is required for a new transport of copies (T).');
        }
      } else if (input.targetRequestType || input.targetText || input.targetSystem) {
        throw new Error(
          'nova-retrofit: with targetRequest, do not pass targetRequestType, targetText or targetSystem.',
        );
      }
      if (
        input.targetSystem &&
        !/^(?:[A-Z][A-Z0-9]{2}(?:\.\d{3})?|\/[A-Z0-9_]{1,8}\/)$/.test(input.targetSystem.trim().toUpperCase())
      ) {
        throw new Error('nova-retrofit: targetSystem must be SID, SID.CLIENT or /GROUP/.');
      }

      await assertImportGates(ctx.gates, config, targetRequest);
      await verifyLocalServicePackage(ctx, config);
      const previewed = await readPreview(ctx, config, request);
      const verdict = localVerdict(previewed, config);
      if (!verdict.importable) {
        ctx.logger.info('nova-retrofit import refused before the service', { request, reasons: verdict.reasons });
        return jsonResult({
          operation: 'import',
          request,
          outcome: 'refused',
          imported: false,
          reasons: verdict.reasons,
        });
      }

      const options = input.options ?? {};
      const body = {
        request,
        ...(targetRequest
          ? { targetRequest }
          : {
              targetRequestType: input.targetRequestType,
              targetText: input.targetText?.trim(),
              ...(input.targetSystem ? { targetSystem: input.targetSystem.trim().toUpperCase() } : {}),
            }),
        options: {
          overwriteOriginals: options.overwriteOriginals === true,
          overwriteRepairs: options.overwriteRepairs === true,
          ignoreTransportType: options.ignoreTransportType === true,
          ignoreTableType: options.ignoreTableType === true,
          ignoreComponentVersion: options.ignoreComponentVersion === true,
          importAgain: options.importAgain === true,
        },
      };
      const res = await ctx.http.post(
        `${config.servicePath}/import`,
        JSON.stringify(body),
        'application/json',
        requestHeaders(ctx),
      );
      const parsed = parseServiceResponse(res.body, importResponseSchema, 'import');
      assertEnvelope(parsed, config, request, 'import');
      if (targetRequest && parsed.targetRequest && parsed.targetRequest !== targetRequest) {
        throw new Error(
          `nova-retrofit: the service recorded the objects in ${parsed.targetRequest}, not in ${targetRequest}; check SE09.`,
        );
      }
      // Defense in depth: never pass on an "imported" outcome that the service's own numbers contradict.
      if (parsed.outcome === 'imported') {
        const badStep = (parsed.steps ?? []).find((st) => st.returnCode > 4);
        if ((parsed.returnCode ?? 0) > 4 || badStep || !parsed.targetRequest) {
          throw new Error(
            `nova-retrofit: inconsistent import answer for ${request} (outcome imported, return code ` +
              `${parsed.returnCode ?? 'n/a'}${badStep ? `, step ${badStep.step} rc ${badStep.returnCode}` : ''}` +
              `${parsed.targetRequest ? '' : ', no target request'}); check STMS and SE09 before retrying.`,
          );
        }
      }
      ctx.logger.info('nova-retrofit import', {
        request,
        outcome: parsed.outcome,
        returnCode: parsed.returnCode,
        targetRequest: parsed.targetRequest,
      });
      return jsonResult({ operation: 'import', ...parsed, service: undefined, contractVersion: undefined });
    },
  });

  return [preview, importTool];
}
