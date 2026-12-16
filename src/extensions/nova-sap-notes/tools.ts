// nova-sap-notes extension — the three Custom_* tools (ADR-0012).
//
// - Custom_NovaSapNotesDownload: asks the Nova ABAP service to SCHEDULE SAP's note-download report,
//   one background job per note. Download only: nothing here or in the service implements, deimplements
//   or deletes a note. Gated by the core raw-write gates on ctx.http.post (SAP_ALLOW_PLUGIN_RAW_WRITES +
//   SAP_ALLOW_WRITES + this tool's write scope) and SAP's own authorization of the service user.
// - Custom_NovaSapNotesStatus / Custom_NovaSapNotesText: GET reads of note metadata and text (data scope).
//
// Before every call the extension checks that the service's handler class belongs to the configured
// local `$` package (never transported). Every call is audited by ARC-1's dispatcher as a plugin tool call.

import { z } from 'zod';
import {
  AdtSafetyError,
  defineTool,
  OperationType,
  type PluginToolDefinition,
  type ToolContext,
} from '../../public/index.js';
import type { NovaSapNotesConfig } from './config.js';
import {
  downloadResponseSchema,
  MAX_TEXT_CHARS,
  normalizeNoteList,
  normalizeNoteNumber,
  parseServiceResponse,
  statusResponseSchema,
  textResponseSchema,
} from './contract.js';

const JSON_HEADERS = { Accept: 'application/json' } as const;

function requestHeaders(ctx: ToolContext): Record<string, string> {
  // Correlates the service's log with ARC-1's audit; restricted to a safe header value. Always sent:
  // the service requires it (with Content-Type application/json) on POST as a CSRF barrier, because a
  // browser cannot add a custom header to a cross-site "simple" request.
  const requestId = ctx.requestId.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64) || 'nova';
  return { ...JSON_HEADERS, 'X-Nova-Request-Id': requestId };
}

/**
 * Fail-closed check that the service's handler class lives in the configured local package. A class
 * moved into a transportable package (or missing) stops every call before the service is reached.
 */
export async function verifyLocalServicePackage(ctx: ToolContext, config: NovaSapNotesConfig): Promise<void> {
  const url = `/sap/bc/adt/oo/classes/${encodeURIComponent(config.handlerClass.toLowerCase())}`;
  let found = '';
  try {
    found = (await ctx.client.resolveObjectPackage(url)).toUpperCase();
  } catch (error) {
    throw new AdtSafetyError(
      `nova-sap-notes: cannot verify the package of service class ${config.handlerClass} ` +
        `(${error instanceof Error ? error.message : String(error)}); call refused.`,
    );
  }
  if (found !== config.localPackage) {
    throw new AdtSafetyError(
      `nova-sap-notes: service class ${config.handlerClass} is in package '${found || '(unknown)'}', ` +
        `not in the local package ${config.localPackage}; call refused (ADR-0012).`,
    );
  }
}

/** The service reports the package of its own handler class; it must be the configured local one. */
function assertServicePackage(reported: string, config: NovaSapNotesConfig, operation: string): void {
  if (reported.toUpperCase() !== config.localPackage) {
    throw new AdtSafetyError(
      `nova-sap-notes: the ${operation} answer comes from a service in package '${reported}', not in ` +
        `${config.localPackage}; result refused (ADR-0012).`,
    );
  }
}

/** Cut at `max` UTF-16 units without splitting a surrogate pair. */
function cutText(text: string, max: number): string {
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

function jsonResult(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

function assertSubset(returned: readonly string[], requested: readonly string[], operation: string): void {
  const unexpected = returned.filter((n) => !requested.includes(n));
  if (unexpected.length > 0) {
    throw new Error(
      `nova-sap-notes: the ${operation} answer names notes that were not requested: ${unexpected.join(', ')}.`,
    );
  }
}

export function createNovaSapNotesTools(config: NovaSapNotesConfig): PluginToolDefinition[] {
  const max = config.maxNotesPerCall;
  const noteList = z
    .array(z.string().max(12))
    .min(1)
    .max(max)
    .describe(`SAP note numbers, digits only (1 to ${max}); leading zeros optional.`);

  const download = defineTool({
    name: 'Custom_NovaSapNotesDownload',
    description:
      `Download SAP notes into the SAP development system with SNOTE's download report (one background job per note, ` +
      `at most ${max} notes). Download only: never implements, deimplements or deletes a note. Then use ` +
      'Custom_NovaSapNotesStatus to follow the jobs.',
    schema: z.object({ notes: noteList }).strict(),
    policy: { scope: 'write', opType: OperationType.Workflow },
    availableOn: 'onprem',
    async handler(args, ctx) {
      const notes = normalizeNoteList((args as { notes: string[] }).notes, max);
      await verifyLocalServicePackage(ctx, config);
      // Fixed body: only the note list. The service refuses any other key (contract v1).
      const res = await ctx.http.post(
        `${config.servicePath}/download`,
        JSON.stringify({ notes }),
        'application/json',
        requestHeaders(ctx),
      );
      const parsed = parseServiceResponse(res.body, downloadResponseSchema, 'download');
      assertServicePackage(parsed.servicePackage, config, 'download');
      const returned = parsed.results.map((r) => r.note);
      assertSubset(returned, notes, 'download');
      const unconfirmed = notes.filter((n) => !returned.includes(n));
      ctx.logger.info('nova-sap-notes download', {
        notes,
        outcomes: parsed.results.map((r) => `${r.note}:${r.outcome}`),
        unconfirmed,
      });
      return jsonResult({
        operation: 'download',
        implemented: false,
        results: parsed.results,
        ...(unconfirmed.length > 0
          ? {
              unconfirmed,
              warning: 'The service did not report these notes; check Custom_NovaSapNotesStatus before retrying.',
            }
          : {}),
      });
    },
  });

  const status = defineTool({
    name: 'Custom_NovaSapNotesStatus',
    description:
      `Read the state of SAP notes in the SAP development system (at most ${max}): downloaded version, title, ` +
      'processing and implementation status, validity and correction-object counts, and the download jobs.',
    schema: z.object({ notes: noteList }).strict(),
    policy: { scope: 'data', opType: OperationType.Query },
    availableOn: 'onprem',
    async handler(args, ctx) {
      const notes = normalizeNoteList((args as { notes: string[] }).notes, max);
      await verifyLocalServicePackage(ctx, config);
      const res = await ctx.http.get(`${config.servicePath}/status?notes=${notes.join(',')}`, requestHeaders(ctx));
      const parsed = parseServiceResponse(res.body, statusResponseSchema, 'status');
      assertServicePackage(parsed.servicePackage, config, 'status');
      assertSubset(
        parsed.notes.map((n) => n.note),
        notes,
        'status',
      );
      return jsonResult({ operation: 'status', notes: parsed.notes });
    },
  });

  const text = defineTool({
    name: 'Custom_NovaSapNotesText',
    description:
      'Read the text of one SAP note already downloaded into the SAP development system (download it first with ' +
      'Custom_NovaSapNotesDownload).',
    schema: z.object({ note: z.string().max(12).describe('SAP note number, digits only.') }).strict(),
    policy: { scope: 'data', opType: OperationType.Query },
    availableOn: 'onprem',
    async handler(args, ctx) {
      const note = normalizeNoteNumber((args as { note: string }).note);
      await verifyLocalServicePackage(ctx, config);
      const res = await ctx.http.get(`${config.servicePath}/text?note=${note}`, requestHeaders(ctx));
      const parsed = parseServiceResponse(res.body, textResponseSchema, 'text');
      assertServicePackage(parsed.servicePackage, config, 'text');
      if (parsed.note !== note) {
        throw new Error(`nova-sap-notes: the text answer is for note ${parsed.note}, not ${note}.`);
      }
      const truncated = parsed.text.length > MAX_TEXT_CHARS;
      return jsonResult({
        operation: 'text',
        note: parsed.note,
        version: parsed.version,
        language: parsed.language,
        title: parsed.title,
        format: parsed.format,
        text: truncated ? cutText(parsed.text, MAX_TEXT_CHARS) : parsed.text,
        ...(truncated ? { truncated: true, totalChars: parsed.text.length } : {}),
      });
    },
  });

  return [download, status, text];
}
