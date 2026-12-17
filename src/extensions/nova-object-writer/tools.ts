// nova-object-writer extension — the Custom_* tools for classic DDIC views (ADR-0016).
//
// - Custom_NovaViewRead: reads one view's full definition through the Nova service (DDIF_VIEW_GET)
//   in the canonical format, with its fingerprint. Works on ECC (source) and S/4HANA (target).
// - Custom_NovaViewMerge: three-way merge of three definitions (base / current / incoming). No SAP call.
// - Custom_NovaViewWrite: creates a customer view, or updates selected sections of an existing one
//   whose definition still has the expected fingerprint, and activates it. The SE54 maintenance
//   dialog is never generated.
//
// ADT offers no write resource for classic views (ADR-0016). Before a write reaches SAP it passes,
// in this order: kind switch, customer namespace (view, package, base tables unless configured),
// transport and package rules of the server ceiling (ctx.gates), the check that the Nova service
// package is NOT writable through core, the existing-object check against the REAL package, and the
// local-package check of both service classes. The POST itself is gated by core
// (SAP_ALLOW_PLUGIN_RAW_WRITES + SAP_ALLOW_WRITES + write scope); the dispatcher audits every call.

import { z } from 'zod';
import {
  AdtApiError,
  AdtSafetyError,
  defineTool,
  OperationType,
  type PluginGates,
  type PluginToolDefinition,
  type ToolContext,
} from '../../public/index.js';
import type { NovaObjectWriterConfig } from './config.js';
import {
  applyChanges,
  canonicalView,
  isCustomerName,
  normalizeView,
  parseServiceResponse,
  type ReadResponse,
  readResponseSchema,
  type ViewDefinition,
  type ViewWriteInput,
  viewDefinition,
  viewFingerprint,
  viewName,
  viewProblems,
  viewWriteInput,
  type WriteResponse,
  writeResponseSchema,
} from './contract.js';
import { DDIC_TABLES, readViewFromDdic } from './ddic-reader.js';
import { mergeViews } from './merge.js';

/** ADT metadata URL used to read a view's REAL package (VIT generic workbench, read only). */
export function metadataUrl(name: string): string {
  return `/sap/bc/adt/vit/wb/object_type/viewdv/object_name/${encodeURIComponent(name)}`;
}

function requestHeaders(ctx: ToolContext): Record<string, string> {
  // Correlates the service's log with ARC-1's audit. The service requires it (with Content-Type
  // application/json) on POST as a CSRF barrier.
  const requestId = ctx.requestId.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64) || 'nova';
  return { Accept: 'application/json', 'X-Nova-Request-Id': requestId };
}

function refuse(message: string): never {
  throw new AdtSafetyError(`nova-object-writer: ${message}`);
}

function jsonResult(payload: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError } : {}),
  };
}

/** Fail-closed: both service classes must live in the configured local package. */
export async function verifyLocalServicePackage(ctx: ToolContext, config: NovaObjectWriterConfig): Promise<void> {
  for (const cls of [config.handlerClass, config.logicClass]) {
    const url = `/sap/bc/adt/oo/classes/${encodeURIComponent(cls.toLowerCase())}`;
    let found = '';
    try {
      found = (await ctx.client.resolveObjectPackage(url)).toUpperCase();
    } catch (error) {
      refuse(
        `cannot verify the package of service class ${cls} (${error instanceof Error ? error.message : String(error)}); ` +
          'call refused.',
      );
    }
    if (found !== config.localPackage) {
      refuse(
        `service class ${cls} is in package '${found || '(unknown)'}', not in the local package ` +
          `${config.localPackage}; call refused (ADR-0016).`,
      );
    }
  }
}

/**
 * The Nova service package must NOT be writable through core: otherwise SAP_ALLOW_WRITES would let a
 * model rewrite the service that writes the objects. Only an explicit "not allowed" passes; an
 * undecidable answer (hierarchy lookup failed) refuses.
 */
async function assertServicePackageNotWritable(gates: PluginGates, config: NovaObjectWriterConfig): Promise<void> {
  if (await gates.isObjectPackageAllowed(config.localPackage)) {
    refuse(
      `SAP_ALLOWED_PACKAGES allows writes into the Nova service package ${config.localPackage}; remove it ` +
        '(ADR-0016: the service package stays outside the write allowlist).',
    );
  }
}

/**
 * Read the view's REAL package through ADT. `undefined` when the object does not exist (HTTP 404);
 * any other failure refuses (fail-closed). The service re-checks existence in TADIR.
 */
async function readExistingPackage(ctx: ToolContext, name: string): Promise<string | undefined> {
  try {
    const pkg = (await ctx.client.resolveObjectPackage(metadataUrl(name))).toUpperCase();
    if (!pkg) refuse(`VIEW ${name} exists but its package could not be read; call refused.`);
    return pkg;
  } catch (error) {
    if (error instanceof AdtApiError && error.statusCode === 404) return undefined;
    if (error instanceof AdtSafetyError) throw error;
    return refuse(
      `cannot check whether VIEW ${name} exists (${error instanceof Error ? error.message : String(error)}); call refused.`,
    );
  }
}

/** A 4xx answer carrying the service's refusal envelope becomes a readable error. */
async function callService<T>(send: () => Promise<{ body: string }>, schema: z.ZodType<T>): Promise<T> {
  let body: string;
  try {
    body = (await send()).body;
  } catch (error) {
    if (error instanceof AdtApiError && error.statusCode >= 400 && error.statusCode < 500 && error.responseBody) {
      try {
        parseServiceResponse(error.responseBody, schema);
      } catch (parsed) {
        if (parsed instanceof Error && parsed.message.includes('the service refused')) throw parsed;
      }
    }
    throw error;
  }
  return parseServiceResponse(body, schema);
}

function assertServicePackage(reported: string, config: NovaObjectWriterConfig): void {
  if (reported.toUpperCase() !== config.localPackage) {
    refuse(
      `the answer comes from a service in package '${reported}', not in ${config.localPackage}; result refused (ADR-0016).`,
    );
  }
}

async function readView(
  ctx: ToolContext,
  config: NovaObjectWriterConfig,
  name: string,
): Promise<ReadResponse['result']> {
  await verifyLocalServicePackage(ctx, config);
  const parsed = await callService(
    () => ctx.http.get(`${config.servicePath}/view?name=${encodeURIComponent(name)}`, requestHeaders(ctx)),
    readResponseSchema,
  );
  assertServicePackage(parsed.servicePackage, config);
  if (parsed.result.name.toUpperCase() !== name) {
    throw new Error(`nova-object-writer: the read answer is for view ${parsed.result.name}, not ${name}.`);
  }
  return parsed.result;
}

function checkTables(def: ViewDefinition, config: NovaObjectWriterConfig): void {
  if (config.baseTables === 'any') return;
  const foreign = def.baseTables.filter((t) => !isCustomerName(t, config.namespaces));
  if (foreign.length > 0) {
    refuse(
      `basis tables ${foreign.join(', ')} are not customer tables; NOVA_OBJECT_WRITER_BASE_TABLES=customer refuses ` +
        'views over SAP tables (ADR-0016).',
    );
  }
}

/** Every check that must pass before a write is sent. */
async function preflight(
  ctx: ToolContext,
  config: NovaObjectWriterConfig,
  w: ViewWriteInput,
  definition: ViewDefinition | undefined,
): Promise<void> {
  const kind = definition?.kind;
  if (kind && !config.enabledKinds.includes(kind)) {
    refuse(
      `${kind} writes are switched off. The operator enables a kind in NOVA_OBJECT_WRITER_KINDS only after its live ` +
        'qualification passed (FEAT-107).',
    );
  }
  if (config.enabledKinds.length === 0) refuse('every view kind is switched off (NOVA_OBJECT_WRITER_KINDS is empty).');
  if (!isCustomerName(w.name, config.namespaces)) {
    refuse(`VIEW ${w.name} is not in the customer namespace (Z, Y or a configured /NAMESPACE/); refused.`);
  }
  if (w.package.startsWith('$')) refuse(`package ${w.package} is local: the package must be transportable.`);
  if (!isCustomerName(w.package, config.namespaces)) refuse(`package ${w.package} is not a customer package; refused.`);
  if (definition) checkTables(definition, config);
  const gates = ctx.gates;
  if (!gates) refuse('this ARC-1 host offers no package/transport gates (ctx.gates); write refused.');
  gates.checkTransportRequest(w.transport);
  await assertServicePackageNotWritable(gates, config);
  await gates.checkObjectPackage(w.package);

  const existing = await readExistingPackage(ctx, w.name);
  if (w.operation === 'create' && existing !== undefined) {
    refuse(`VIEW ${w.name} already exists in package ${existing}; use operation 'update'.`);
  }
  if (w.operation === 'update') {
    if (existing === undefined) refuse(`VIEW ${w.name} does not exist; use operation 'create'.`);
    if (existing !== w.package) refuse(`VIEW ${w.name} is in package ${existing}, not ${w.package}; refused.`);
  }
  await verifyLocalServicePackage(ctx, config);
}

function checkAnswer(parsed: WriteResponse, config: NovaObjectWriterConfig, w: ViewWriteInput, kind: string): void {
  assertServicePackage(parsed.servicePackage, config);
  const r = parsed.result;
  if (r.name.toUpperCase() !== w.name || r.kind !== kind) {
    throw new Error(`nova-object-writer: the answer is for VIEW ${r.name} (${r.kind}), not ${w.name} (${kind}).`);
  }
  if (r.outcome === 'created' || r.outcome === 'updated') {
    if ((r.package ?? '').toUpperCase() !== w.package || (r.transport ?? '').toUpperCase() !== w.transport) {
      throw new Error(
        `nova-object-writer: the service reports package '${r.package ?? ''}' and transport '${r.transport ?? ''}', ` +
          `not ${w.package} / ${w.transport}; check the object in SAP before any further call.`,
      );
    }
  }
}

const up = (s: string) => s.trim().toUpperCase();

export function createNovaObjectWriterTools(config: NovaObjectWriterConfig): PluginToolDefinition[] {
  const enabled = config.enabledKinds.length > 0 ? config.enabledKinds.join(', ') : 'none (all switched off)';

  const read = defineTool({
    name: 'Custom_NovaViewRead',
    description:
      'Read the full definition of one classic DDIC view (database, projection or maintenance view) from the ' +
      'connected SAP system (ECC or S/4HANA) in the canonical Nova format, with its fingerprint for ' +
      'Custom_NovaViewMerge and Custom_NovaViewWrite.',
    schema: z.object({ name: viewName.describe('DDIC view name.') }).strict(),
    policy: { scope: 'read', opType: OperationType.Read },
    availableOn: 'onprem',
    async handler(args, ctx) {
      const name = up((args as { name: string }).name);
      const r = await readView(ctx, config, name);
      if (!r.exists || !r.definition) {
        return jsonResult({
          operation: 'read',
          source: 'service',
          name,
          exists: r.exists,
          ...(r.package ? { package: r.package } : {}),
          ...(r.activationState ? { activationState: r.activationState } : {}),
          messages: r.messages,
        });
      }
      // Report, never refuse, what a write would reject: an existing SAP view stays readable.
      const definition = canonicalView(r.definition);
      const problems = viewProblems(definition);
      // The newest version may be inactive: it is shown, but it gets no fingerprint (not comparable
      // with an active definition, and an update would refuse it anyway).
      const comparable = r.activationState === 'active';
      return jsonResult({
        operation: 'read',
        source: 'service',
        name,
        exists: true,
        package: r.package,
        activationState: r.activationState,
        ...(comparable ? { fingerprint: viewFingerprint(definition) } : {}),
        definition,
        ...(problems.length > 0 ? { problems } : {}),
        ...(comparable ? {} : { mappingProblems: ['an inactive version is pending; no fingerprint'] }),
        messages: r.messages,
      });
    },
  });

  const readDdic = defineTool({
    name: 'Custom_NovaViewReadDdic',
    description:
      'Read the full definition of one classic DDIC view from the DDIC tables (DD25L, DD25T, DD26S, DD27S, DD28J, ' +
      'DD28S, TADIR) of the connected system, without any Nova ABAP service (meant for ECC). Same canonical format ' +
      'and fingerprint as Custom_NovaViewRead.',
    schema: z
      .object({
        name: viewName.describe('DDIC view name.'),
        language: z
          .string()
          .regex(/^[A-Za-z0-9]{1,2}$/)
          .default('E')
          .describe(
            'Language of the short text (default E). Use the logon language of the S/4HANA service user so the ' +
              'fingerprints compare.',
          ),
      })
      .strict(),
    policy: { scope: 'data', opType: OperationType.Query },
    availableOn: 'onprem',
    dataTables: DDIC_TABLES,
    async handler(args, ctx) {
      if (!config.ddicRead) {
        refuse('the DDIC-table read is switched off (NOVA_OBJECT_WRITER_DDIC_READ=false).');
      }
      if (!ctx.data) refuse('this ARC-1 host offers no table reads for extensions (ctx.data).');
      const a = args as { name: string; language: string };
      const name = up(a.name);
      const r = await readViewFromDdic(ctx.data, name, a.language);
      if (!r.exists || !r.definition) {
        return jsonResult({
          operation: 'read',
          source: 'ddic',
          name,
          exists: r.exists,
          ...(r.package ? { package: r.package } : {}),
          ...(r.activationState ? { activationState: r.activationState } : {}),
          mappingProblems: r.mappingProblems,
          tablesRead: r.tablesRead,
        });
      }
      return jsonResult({
        operation: 'read',
        source: 'ddic',
        name,
        exists: true,
        package: r.package,
        activationState: r.activationState,
        fingerprint: viewFingerprint(r.definition),
        definition: r.definition,
        ...(r.problems.length > 0 ? { problems: r.problems } : {}),
        tablesRead: r.tablesRead,
      });
    },
  });

  const merge = defineTool({
    name: 'Custom_NovaViewMerge',
    description:
      'Three-way merge of DDIC view definitions in the canonical Nova format (no SAP call): base = the version both ' +
      'sides started from (ECC at copy time), current = the S/4HANA definition now, incoming = the new ECC ' +
      'definition. Returns the merged definition, its fingerprint and every conflict (conflicting entries keep current).',
    schema: z.object({ base: viewDefinition, current: viewDefinition, incoming: viewDefinition }).strict(),
    policy: { scope: 'read', opType: OperationType.Read },
    async handler(args) {
      const a = args as { base: ViewDefinition; current: ViewDefinition; incoming: ViewDefinition };
      const result = mergeViews(a.base, a.current, a.incoming);
      return jsonResult({ operation: 'merge', ...result, fingerprint: viewFingerprint(result.merged) });
    },
  });

  const write = defineTool({
    name: 'Custom_NovaViewWrite',
    description:
      'Create a customer DDIC view, or update selected sections of an existing one (with the fingerprint of ' +
      'Custom_NovaViewRead), in the SAP development system on a transport request, and activate it. The SE54 ' +
      `maintenance dialog is never generated. Enabled kinds: ${enabled}.`,
    schema: viewWriteInput,
    policy: { scope: 'write', opType: OperationType.Update },
    availableOn: 'onprem',
    async handler(args, ctx) {
      const raw = args as ViewWriteInput;
      const w: ViewWriteInput = { ...raw, name: up(raw.name), package: up(raw.package), transport: up(raw.transport) };
      let definition: ViewDefinition;
      let expectedVersion: string | undefined;
      if (w.operation === 'create') {
        definition = normalizeView(w.definition);
        await preflight(ctx, config, w, definition);
      } else {
        await preflight(ctx, config, w, undefined);
        const current = await readView(ctx, config, w.name);
        if (!current.exists || !current.definition) refuse(`VIEW ${w.name} could not be read for the update.`);
        if (!config.enabledKinds.includes(current.definition.kind)) {
          refuse(`${current.definition.kind} writes are switched off (NOVA_OBJECT_WRITER_KINDS).`);
        }
        // An inactive version (another developer's pending change) would be overwritten unseen.
        if (current.activationState !== 'active') {
          refuse(
            `VIEW ${w.name} has an inactive version (${current.activationState ?? 'unknown'}); activate or discard it first.`,
          );
        }
        if (!current.versionToken) refuse(`the service returned no version token for VIEW ${w.name}; update refused.`);
        expectedVersion = current.versionToken;
        if ((current.package ?? '').toUpperCase() !== w.package) {
          refuse(
            `the service reports VIEW ${w.name} in package '${current.package ?? ''}', not ${w.package}; refused.`,
          );
        }
        const currentDef = canonicalView(current.definition);
        if (viewFingerprint(currentDef) !== w.expectedFingerprint) {
          refuse(`VIEW ${w.name} changed since it was read (fingerprint mismatch); read it again and redo the merge.`);
        }
        definition = normalizeView(applyChanges(currentDef, w.changes));
        checkTables(definition, config);
      }
      // Fixed body: the validated, canonical definition (contract v1); the service refuses other keys.
      // On update the service re-checks `expectedVersion` right before it writes (narrows, does not close,
      // the window between this read and DDIF_VIEW_PUT; see ADR-0016).
      const body = {
        operation: w.operation,
        name: w.name,
        package: w.package,
        transport: w.transport,
        ...(expectedVersion ? { expectedVersion } : {}),
        ...definition,
      };
      const parsed = await callService(
        () =>
          ctx.http.post(`${config.servicePath}/view`, JSON.stringify(body), 'application/json', requestHeaders(ctx)),
        writeResponseSchema,
      );
      checkAnswer(parsed, config, w, definition.kind);
      ctx.logger.info('nova-object-writer view write', {
        name: w.name,
        kind: definition.kind,
        package: w.package,
        transport: w.transport,
        operation: w.operation,
        outcome: parsed.result.outcome,
        activation: parsed.result.activation,
      });
      const ok = parsed.result.outcome === 'created' || parsed.result.outcome === 'updated';
      return jsonResult(
        { operation: w.operation, ...parsed.result, ...(ok ? { fingerprint: viewFingerprint(definition) } : {}) },
        !ok || parsed.result.activation === 'failed',
      );
    },
  });

  return [read, readDdic, merge, write];
}
