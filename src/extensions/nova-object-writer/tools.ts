// nova-object-writer extension — the Custom_* tools (ADR-0014).
//
// - Custom_NovaObjectRead  (read scope): a classic dynpro (DYNP) or GUI status (CUAD) of a customer
//   program / function group, read by the Nova read service (GET only) as a `nova-object/1` document.
//   On the ECC source this is the only SAP-facing tool.
// - Custom_NovaObjectMerge (read scope, no SAP call): compare two documents, or three-way merge the
//   ECC change into the S/4HANA version. Never picks a side in a conflict.
// - Custom_NovaObjectWrite (write scope, role `target` only): write one document into an EXISTING
//   customer program / function group of the S/4HANA development system, on a transport request,
//   through the Nova write service. Gated by the core raw-write gates on ctx.http.post
//   (SAP_ALLOW_PLUGIN_RAW_WRITES + SAP_ALLOW_WRITES + write scope), the per-type switch, the customer
//   namespace, the extension's own package allowlist and SAP's S_DEVELOP check in the service.
//
// The extension uses only ctx.client.resolveObjectPackage (ADT read), ctx.http.get/post on its two
// configured ICF paths and ctx.logger. No ctx.run, no ADT write, no PUT/DELETE.

import { z } from 'zod';
import {
  AdtSafetyError,
  defineTool,
  OperationType,
  type PluginToolDefinition,
  type ToolContext,
} from '../../public/index.js';
import { type NovaObjectWriterConfig, OBJECT_TYPES, type ObjectType, packageAllowed } from './config.js';
import {
  documentFromWire,
  type NovaObjectDocument,
  type ObjectRef,
  parentObjectUrl,
  parseDocument,
  parseServiceResponse,
  readResponseSchema,
  resolveObjectRef,
  screenListResponseSchema,
  TRANSPORT,
  writeBody,
  writeResponseSchema,
} from './contract.js';
import { compareDocuments, mergeDocuments } from './merge.js';

const TYPE_PATH: Record<ObjectType, string> = { DYNP: 'dynpro', CUAD: 'cua' };

function requestHeaders(ctx: ToolContext): Record<string, string> {
  // Correlates the service's log with ARC-1's audit. Always sent: the write service requires it (with
  // Content-Type application/json) on POST as a CSRF barrier.
  const requestId = ctx.requestId.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64) || 'nova';
  return { Accept: 'application/json', 'X-Nova-Request-Id': requestId };
}

function jsonResult(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

async function packageOf(ctx: ToolContext, url: string, label: string): Promise<string> {
  try {
    return (await ctx.client.resolveObjectPackage(url)).toUpperCase();
  } catch (error) {
    throw new AdtSafetyError(
      `nova-object-writer: cannot verify the package of ${label} ` +
        `(${error instanceof Error ? error.message : String(error)}); call refused.`,
    );
  }
}

/** Fail-closed: the service's handler class must be in the configured local `$` package. */
export async function verifyLocalHandler(
  ctx: ToolContext,
  config: NovaObjectWriterConfig,
  handlerClass: string,
): Promise<void> {
  const url = `/sap/bc/adt/oo/classes/${encodeURIComponent(handlerClass.toLowerCase())}`;
  const found = await packageOf(ctx, url, `service class ${handlerClass}`);
  if (found !== config.localPackage) {
    throw new AdtSafetyError(
      `nova-object-writer: service class ${handlerClass} is in package '${found || '(unknown)'}', not in the ` +
        `local package ${config.localPackage}; call refused (ADR-0014).`,
    );
  }
}

function assertServicePackage(reported: string, config: NovaObjectWriterConfig, operation: string): void {
  if (reported.toUpperCase() !== config.localPackage) {
    throw new AdtSafetyError(
      `nova-object-writer: the ${operation} answer comes from a service in package '${reported}', not in ` +
        `${config.localPackage}; result refused (ADR-0014).`,
    );
  }
}

function assertTypeEnabled(type: ObjectType, enabled: readonly ObjectType[], what: 'read' | 'write'): void {
  if (!enabled.includes(type)) {
    throw new AdtSafetyError(
      `nova-object-writer: ${what} of ${type} is switched off on this instance (NOVA_OBJECT_WRITER_${what.toUpperCase()}_TYPES). ` +
        'Each type is enabled only after its live test (ADR-0014).',
    );
  }
}

function assertMatchesWire(ref: ObjectRef, doc: NovaObjectDocument, operation: string): void {
  if (doc.type !== ref.type || doc.program !== ref.program || (doc.type === 'DYNP' && doc.screen !== ref.screen)) {
    throw new Error(`nova-object-writer: the ${operation} answer is for another object; refused.`);
  }
}

const objectSelector = {
  type: z.enum(OBJECT_TYPES).describe('DYNP = classic screen (dynpro); CUAD = GUI status/title/menu of the program.'),
  program: z.string().max(40).optional().describe('Customer program (Z, Y or /NAMESPACE/). Not SAPL…'),
  functionGroup: z.string().max(30).optional().describe('Customer function group; its main program SAPL… is used.'),
};

export function createNovaObjectWriterTools(config: NovaObjectWriterConfig): PluginToolDefinition[] {
  const read = defineTool({
    name: 'Custom_NovaObjectRead',
    description:
      'Read a classic dynpro (type DYNP: header, elements, flow logic) or the GUI status/titles/menus (type CUAD) ' +
      'of a customer program or function group as a stable nova-object/1 JSON document (the abapGit structure ' +
      'names). DYNP without screen lists the screens. Use the documents with Custom_NovaObjectMerge.',
    schema: z
      .object({
        ...objectSelector,
        screen: z.string().max(4).optional().describe('DYNP only: screen number (e.g. 100 or 0100).'),
      })
      .strict(),
    policy: { scope: 'read', opType: OperationType.Read },
    availableOn: 'onprem',
    async handler(args, ctx) {
      const input = args as { type: ObjectType; program?: string; functionGroup?: string; screen?: string };
      const ref = resolveObjectRef(input, config.namespaces);
      assertTypeEnabled(ref.type, config.readTypes, 'read');
      await verifyLocalHandler(ctx, config, config.readHandlerClass);
      const program = encodeURIComponent(ref.program);
      if (ref.type === 'DYNP' && ref.screen === undefined) {
        const res = await ctx.http.get(`${config.readServicePath}/screens?program=${program}`, requestHeaders(ctx));
        const parsed = parseServiceResponse(res.body, screenListResponseSchema, 'screens');
        assertServicePackage(parsed.servicePackage, config, 'screens');
        if (parsed.program !== ref.program)
          throw new Error('nova-object-writer: the screens answer is for another program.');
        return jsonResult({ operation: 'screens', role: config.role, program: ref.program, screens: parsed.screens });
      }
      const query = `program=${program}${ref.screen ? `&screen=${ref.screen}` : ''}`;
      const res = await ctx.http.get(`${config.readServicePath}/${TYPE_PATH[ref.type]}?${query}`, requestHeaders(ctx));
      const parsed = parseServiceResponse(res.body, readResponseSchema, 'read');
      assertServicePackage(parsed.servicePackage, config, 'read');
      const document = documentFromWire(parsed.object);
      assertMatchesWire(ref, document, 'read');
      return jsonResult({ operation: 'read', role: config.role, document });
    },
  });

  const merge = defineTool({
    name: 'Custom_NovaObjectMerge',
    description:
      'Compare or merge nova-object/1 documents of the same DYNP/CUAD object. Without base: two-way compare of ' +
      'source and target. With base (the common ancestor): three-way merge of the ECC source change into the ' +
      'S/4HANA target; conflicts are returned for a decision, never resolved automatically. No SAP call.',
    schema: z
      .object({
        source: z.unknown().describe('Document read from the ECC source system.'),
        target: z.unknown().describe('Document read from the S/4HANA target system.'),
        base: z.unknown().optional().describe('Common ancestor document (version before the ECC change).'),
      })
      .strict(),
    policy: { scope: 'read', opType: OperationType.Read },
    async handler(args) {
      const input = args as { source: unknown; target: unknown; base?: unknown };
      const source = parseDocument(input.source);
      const target = parseDocument(input.target);
      if (input.base === undefined) {
        const differences = compareDocuments(source, target);
        return jsonResult({ operation: 'compare', identical: differences.length === 0, differences });
      }
      const base = parseDocument(input.base);
      const result = mergeDocuments(base, source, target);
      return jsonResult({
        operation: 'merge',
        status: result.conflicts.length === 0 ? 'clean' : 'conflicts',
        ...(result.merged ? { merged: result.merged } : {}),
        conflicts: result.conflicts,
      });
    },
  });

  if (config.role !== 'target') return [read, merge];

  const write = defineTool({
    name: 'Custom_NovaObjectWrite',
    description:
      'Write one nova-object/1 document (DYNP screen or CUAD GUI status) into an EXISTING customer program or ' +
      'function group of the S/4HANA development system, recorded on the given transport request, then read it ' +
      'back. Does not create programs, delete screens or touch SAP objects.',
    schema: z
      .object({
        program: objectSelector.program,
        functionGroup: objectSelector.functionGroup,
        transport: z.string().max(20).describe('Modifiable transport request of the S/4HANA system (e.g. S4DK900123).'),
        document: z.unknown().describe('The nova-object/1 document to write (e.g. the merged document).'),
      })
      .strict(),
    policy: { scope: 'write', opType: OperationType.Update },
    availableOn: 'onprem',
    async handler(args, ctx) {
      const input = args as { program?: string; functionGroup?: string; transport: string; document: unknown };
      const doc = parseDocument(input.document);
      const ref = resolveObjectRef(
        {
          type: doc.type,
          program: input.program,
          functionGroup: input.functionGroup,
          ...(doc.type === 'DYNP' ? { screen: doc.screen } : {}),
        },
        config.namespaces,
      );
      if (doc.program !== ref.program) {
        throw new Error(`The document is for program '${doc.program}', not '${ref.program}'.`);
      }
      if (doc.type === 'DYNP') {
        const h = doc.data.HEADER;
        if (
          (h.PROGRAM !== undefined && h.PROGRAM !== ref.program) ||
          (h.SCREEN !== undefined && h.SCREEN !== ref.screen)
        ) {
          throw new Error('The document HEADER names another program or screen.');
        }
      }
      assertTypeEnabled(doc.type, config.writeTypes, 'write');
      const transport = input.transport.trim().toUpperCase();
      if (!TRANSPORT.test(transport)) {
        throw new Error(`Invalid transport request '${input.transport}': expected e.g. S4DK900123 (mandatory).`);
      }
      // The parent object must already exist in a transportable package the operator allowed.
      const parentPackage = await packageOf(ctx, parentObjectUrl(ref), `${ref.parentKind} ${ref.parentName}`);
      if (!parentPackage || parentPackage.startsWith('$') || parentPackage === config.localPackage) {
        throw new AdtSafetyError(
          `nova-object-writer: ${ref.parentKind} ${ref.parentName} is in package '${parentPackage || '(unknown)'}': ` +
            'writes need a transportable customer package; refused.',
        );
      }
      if (!packageAllowed(parentPackage, config.allowedPackages)) {
        throw new AdtSafetyError(
          `nova-object-writer: package '${parentPackage}' of ${ref.parentKind} ${ref.parentName} is not in ` +
            'NOVA_OBJECT_WRITER_ALLOWED_PACKAGES; refused.',
        );
      }
      await verifyLocalHandler(ctx, config, config.writeHandlerClass);
      ctx.logger.info('nova-object-writer write start', {
        type: doc.type,
        program: ref.program,
        screen: ref.screen,
        parentPackage,
        transport,
      });
      const res = await ctx.http.post(
        `${config.writeServicePath}/${TYPE_PATH[doc.type]}`,
        writeBody(doc, transport),
        'application/json',
        requestHeaders(ctx),
      );
      const parsed = parseServiceResponse(res.body, writeResponseSchema, 'write');
      assertServicePackage(parsed.servicePackage, config, 'write');
      let verified = false;
      let differences: ReturnType<typeof compareDocuments> = [];
      if (parsed.outcome === 'written' && parsed.object) {
        const readBack = documentFromWire(parsed.object);
        assertMatchesWire(ref, readBack, 'write');
        differences = compareDocuments(doc, readBack);
        verified = differences.length === 0;
      }
      ctx.logger.info('nova-object-writer write end', {
        type: doc.type,
        program: ref.program,
        screen: ref.screen,
        transport,
        outcome: parsed.outcome,
        verified,
      });
      return jsonResult({
        operation: 'write',
        type: doc.type,
        program: ref.program,
        ...(ref.screen ? { screen: ref.screen } : {}),
        parentPackage,
        transport: parsed.transport ?? transport,
        outcome: parsed.outcome,
        activated: parsed.activated ?? false,
        verified,
        ...(differences.length > 0
          ? { differences, warning: 'The read-back differs from the written document; check in SE80/SE51/SE41.' }
          : {}),
        ...(parsed.messages?.length ? { messages: parsed.messages } : {}),
      });
    },
  });

  return [read, merge, write];
}
