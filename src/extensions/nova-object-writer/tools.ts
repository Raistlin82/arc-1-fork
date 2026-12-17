// nova-object-writer extension — the Custom_* tools (ADR-0014).
//
// - Custom_NovaTransactionCreate: creates a customer transaction (report, dialog, parameter or
//   variant kind) through the Nova ABAP service, which calls SAP's classic API RPY_TRANSACTION_INSERT.
// - Custom_NovaViewWrite: creates or replaces a customer DDIC view definition (database, projection or
//   maintenance view) through the service, which calls the classic API DDIF_VIEW_PUT and activates it.
//   The SE54 maintenance dialog (function group + screens) is never generated.
//
// ADT offers no write resource for either type on the releases Nova targets (ADR-0014). Every call
// passes, in this order and before anything is sent to SAP: the kind switch, the customer-namespace
// check, the transport and package rules of the server ceiling (ctx.gates), the check that the Nova
// service package is NOT writable through core, the existing-object check against the object's REAL
// package, and the local-package check of the service class. The POST itself is gated by core
// (SAP_ALLOW_PLUGIN_RAW_WRITES + SAP_ALLOW_WRITES + write scope); the dispatcher audits the call.

import {
  AdtApiError,
  AdtSafetyError,
  defineTool,
  OperationType,
  type PluginGates,
  type PluginToolDefinition,
  type ToolContext,
} from '../../public/index.js';
import type { NovaObjectWriterConfig, ObjectKind } from './config.js';
import {
  isCustomerName,
  normalizeTransaction,
  normalizeView,
  parseServiceResponse,
  type TransactionInput,
  transactionInput,
  type ViewInput,
  viewInput,
  type WriteResponse,
} from './contract.js';

type ObjectType = 'TRAN' | 'VIEW';

/** ADT metadata URL used to read an object's REAL package (VIT generic workbench, read only). */
export function metadataUrl(type: ObjectType, name: string): string {
  const vitType = type === 'TRAN' ? 'trant' : 'viewdv';
  return `/sap/bc/adt/vit/wb/object_type/${vitType}/object_name/${encodeURIComponent(name)}`;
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

function jsonResult(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

/** Fail-closed: the service's handler class must live in the configured local package. */
export async function verifyLocalServicePackage(ctx: ToolContext, config: NovaObjectWriterConfig): Promise<void> {
  const url = `/sap/bc/adt/oo/classes/${encodeURIComponent(config.handlerClass.toLowerCase())}`;
  let found = '';
  try {
    found = (await ctx.client.resolveObjectPackage(url)).toUpperCase();
  } catch (error) {
    refuse(
      `cannot verify the package of service class ${config.handlerClass} ` +
        `(${error instanceof Error ? error.message : String(error)}); call refused.`,
    );
  }
  if (found !== config.localPackage) {
    refuse(
      `service class ${config.handlerClass} is in package '${found || '(unknown)'}', not in the local package ` +
        `${config.localPackage}; call refused (ADR-0014).`,
    );
  }
}

/**
 * The Nova service package must NOT be writable through core: otherwise SAP_ALLOW_WRITES would let a
 * model rewrite the service that writes the objects. The extension asks the server ceiling and refuses
 * when it would allow writes there.
 */
async function assertServicePackageNotWritable(gates: PluginGates, config: NovaObjectWriterConfig): Promise<void> {
  let writable = true;
  try {
    await gates.checkObjectPackage(config.localPackage);
  } catch {
    writable = false;
  }
  if (writable) {
    refuse(
      `SAP_ALLOWED_PACKAGES allows writes into the Nova service package ${config.localPackage}; remove it ` +
        '(ADR-0014: the service package stays outside the write allowlist).',
    );
  }
}

/**
 * Read the object's REAL package. Returns `undefined` when the object does not exist (HTTP 404);
 * any other failure refuses (fail-closed).
 */
async function readExistingPackage(ctx: ToolContext, type: ObjectType, name: string): Promise<string | undefined> {
  try {
    const pkg = (await ctx.client.resolveObjectPackage(metadataUrl(type, name))).toUpperCase();
    if (!pkg) refuse(`${type} ${name} exists but its package could not be read; call refused.`);
    return pkg;
  } catch (error) {
    if (error instanceof AdtApiError && error.statusCode === 404) return undefined;
    if (error instanceof AdtSafetyError) throw error;
    return refuse(
      `cannot check whether ${type} ${name} exists (${error instanceof Error ? error.message : String(error)}); ` +
        'call refused.',
    );
  }
}

interface WriteRequest {
  type: ObjectType;
  kind: ObjectKind;
  name: string;
  package: string;
  transport: string;
  /** create: the object must not exist. update: it must exist in `package`. */
  operation: 'create' | 'update';
}

/** Every check that must pass before the service is called. */
async function preflight(ctx: ToolContext, config: NovaObjectWriterConfig, req: WriteRequest): Promise<void> {
  if (!config.enabledKinds.includes(req.kind)) {
    refuse(
      `${req.kind} writes are switched off. The operator enables a kind in NOVA_OBJECT_WRITER_KINDS only after ` +
        'its live qualification passed (FEAT-105).',
    );
  }
  if (!isCustomerName(req.name, config.namespaces)) {
    refuse(`${req.type} ${req.name} is not in the customer namespace (Z, Y or a configured /NAMESPACE/); refused.`);
  }
  if (req.package.startsWith('$')) {
    refuse(`package ${req.package} is local: a transport request is mandatory, so the package must be transportable.`);
  }
  if (!isCustomerName(req.package, config.namespaces)) {
    refuse(`package ${req.package} is not a customer package; refused.`);
  }
  const gates = ctx.gates;
  if (!gates) refuse('this ARC-1 host offers no package/transport gates (ctx.gates); write refused.');
  gates.checkTransportRequest(req.transport);
  await assertServicePackageNotWritable(gates, config);
  await gates.checkObjectPackage(req.package);

  const existing = await readExistingPackage(ctx, req.type, req.name);
  if (req.operation === 'create' && existing !== undefined) {
    refuse(`${req.type} ${req.name} already exists in package ${existing}; this tool only creates it.`);
  }
  if (req.operation === 'update') {
    if (existing === undefined) refuse(`${req.type} ${req.name} does not exist; use operation 'create'.`);
    if (existing !== req.package) {
      refuse(`${req.type} ${req.name} is in package ${existing}, not ${req.package}; refused.`);
    }
  }
  await verifyLocalServicePackage(ctx, config);
}

/** Validate the answer against the request: same object, same package and transport when written. */
function checkAnswer(parsed: WriteResponse, config: NovaObjectWriterConfig, req: WriteRequest): void {
  if (parsed.servicePackage.toUpperCase() !== config.localPackage) {
    refuse(
      `the answer comes from a service in package '${parsed.servicePackage}', not in ${config.localPackage}; ` +
        'result refused (ADR-0014).',
    );
  }
  const r = parsed.result;
  if (r.objectType !== req.type || r.name.toUpperCase() !== req.name || r.kind !== req.kind) {
    throw new Error(
      `nova-object-writer: the answer is for ${r.objectType} ${r.name} (${r.kind}), not for ${req.type} ` +
        `${req.name} (${req.kind}); check the service.`,
    );
  }
  if (r.outcome === 'created' || r.outcome === 'updated') {
    if ((r.package ?? '').toUpperCase() !== req.package || (r.transport ?? '').toUpperCase() !== req.transport) {
      throw new Error(
        `nova-object-writer: the service reports package '${r.package ?? ''}' and transport '${r.transport ?? ''}', ` +
          `not ${req.package} / ${req.transport}; check the object in SAP before any further call.`,
      );
    }
  }
}

async function send(
  ctx: ToolContext,
  config: NovaObjectWriterConfig,
  req: WriteRequest,
  path: 'transaction' | 'view',
  body: unknown,
) {
  await preflight(ctx, config, req);
  const res = await ctx.http.post(
    `${config.servicePath}/${path}`,
    JSON.stringify(body),
    'application/json',
    requestHeaders(ctx),
  );
  const parsed = parseServiceResponse(res.body);
  checkAnswer(parsed, config, req);
  ctx.logger.info('nova-object-writer write', {
    type: req.type,
    kind: req.kind,
    name: req.name,
    package: req.package,
    transport: req.transport,
    operation: req.operation,
    outcome: parsed.result.outcome,
  });
  return jsonResult({ operation: req.operation, ...parsed.result });
}

export function createNovaObjectWriterTools(config: NovaObjectWriterConfig): PluginToolDefinition[] {
  const enabled = config.enabledKinds.length > 0 ? config.enabledKinds.join(', ') : 'none (all switched off)';

  const transaction = defineTool({
    name: 'Custom_NovaTransactionCreate',
    description:
      'Create a customer transaction code (SE93) in the SAP development system with a transport request: ' +
      'report, dialog, parameter (e.g. SM30 with VIEWNAME) or variant transaction. Create only; the object must ' +
      `not exist. Enabled kinds: ${enabled}.`,
    schema: transactionInput,
    policy: { scope: 'write', opType: OperationType.Create },
    availableOn: 'onprem',
    async handler(args, ctx) {
      const t: TransactionInput = normalizeTransaction(args as TransactionInput);
      const req: WriteRequest = {
        type: 'TRAN',
        kind: t.kind,
        name: t.name,
        package: t.package,
        transport: t.transport,
        operation: 'create',
      };
      // Fixed body: only the validated fields (contract v1); the service refuses any other key.
      return send(ctx, config, req, 'transaction', { ...t });
    },
  });

  const view = defineTool({
    name: 'Custom_NovaViewWrite',
    description:
      'Create or replace a customer DDIC view definition (database, projection or maintenance view) in the SAP ' +
      'development system with a transport request, and activate it. The SE54 maintenance dialog is never ' +
      `generated. Enabled kinds: ${enabled}.`,
    schema: viewInput,
    policy: { scope: 'write', opType: OperationType.Create },
    availableOn: 'onprem',
    async handler(args, ctx) {
      const v: ViewInput = normalizeView(args as ViewInput);
      const req: WriteRequest = {
        type: 'VIEW',
        kind: v.kind,
        name: v.name,
        package: v.package,
        transport: v.transport,
        operation: v.operation,
      };
      return send(ctx, config, req, 'view', { ...v });
    },
  });

  return [transaction, view];
}
