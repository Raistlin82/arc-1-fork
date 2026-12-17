// nova-object-writer extension — configuration (ADR-0016).
//
// This module belongs to an EXTENSION, not to core ARC-1: nothing under src/ outside
// src/extensions/ may import it (guarded by tests/unit/extensions/nova-object-writer-boundary.test.ts).
// It is inert until an operator lists its built module in ARC1_PLUGINS.

/**
 * DDIC view kinds the extension can write (transactions are copied by transport of copies, ADR-0016).
 * Object kinds the extension can write. Every kind is OFF until the operator lists it in
 * NOVA_OBJECT_WRITER_KINDS after the live qualification of that kind passed (FEAT-107). The ABAP
 * service has its own per-kind switch (`c_verified_*`), so both sides must be turned on.
 */
export const OBJECT_KINDS = ['VIEW_DATABASE', 'VIEW_PROJECTION', 'VIEW_MAINTENANCE'] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];

export interface NovaObjectWriterConfig {
  /** ICF path of the Nova object-writer service, e.g. `/sap/bc/znova_obj_writer`. Never an ADT path. */
  readonly servicePath: string;
  /** Local (non-transportable) package that must own the service's handler class, e.g. `$ZNOVA`. */
  readonly localPackage: string;
  /** Handler class of the service; its package is verified before every call. */
  readonly handlerClass: string;
  /** Logic class of the service (holds the checks and switches); its package is verified too. */
  readonly logicClass: string;
  /** Kinds the operator turned on after live qualification. Empty (default) = every write refused. */
  readonly enabledKinds: readonly ObjectKind[];
  /** Customer namespaces (`/NAME/`) allowed besides Z and Y. Object names outside them are refused. */
  readonly namespaces: readonly string[];
  /** Basis tables a written view may use: `customer` (default: Z, Y, configured namespaces) or `any`
   *  (SAP tables too; a view can expose a table outside its authorization group, see ADR-0016). */
  readonly baseTables: 'customer' | 'any';
  /** Custom_NovaViewReadDdic (read a view from the DDIC tables, no ABAP on the system; meant for the
   *  ECC instance). Off by default. Also needs SAP_ALLOW_PLUGIN_DATA_READ and SAP_ALLOW_DATA_PREVIEW. */
  readonly ddicRead: boolean;
}

export const DEFAULT_CONFIG: NovaObjectWriterConfig = {
  servicePath: '/sap/bc/znova_obj_writer',
  localPackage: '$ZNOVA',
  handlerClass: 'ZCL_NOVA_OBJECT_WRITER_HTTP',
  logicClass: 'ZCL_NOVA_OBJECT_WRITER',
  enabledKinds: [],
  namespaces: [],
  baseTables: 'customer',
  ddicRead: false,
};

// ICF path segments: letters, digits, underscore. No dots (no traversal), no query, no encoding.
const SERVICE_PATH = /^\/sap(?:\/[A-Za-z0-9_]+)+$/;
// A `$` package is local: SAP never records it on a transport request.
const LOCAL_PACKAGE = /^\$[A-Z0-9_]{1,29}$/;
// The handler class itself must be customer code.
const CUSTOMER_CLASS = /^(?:\/[A-Z0-9_]{1,10}\/[A-Z0-9_]{1,19}|[ZY][A-Z0-9_]{0,29})$/;
// A registered customer namespace, e.g. /NOVA/. SAP's own namespaces are refused below.
const NAMESPACE = /^\/[A-Z0-9_]{1,8}\/$/;
const SAP_NAMESPACES = new Set(['/SAP/', '/SAPAPO/', '/SAPTRX/', '/SAPSLL/', '/SAPCND/', '/SAPPO/', '/SAPSRM/']);

function pick(env: Record<string, string | undefined>, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

function csv(raw: string | undefined): string[] {
  if (!raw) return [];
  const items = raw.split(',').map((s) => s.trim().toUpperCase());
  if (items.some((s) => s === '')) throw new Error('empty entry');
  return [...new Set(items)];
}

/**
 * Read and validate the extension's configuration. Throws on any invalid value so the plugin
 * loader refuses server start (fail-fast) instead of calling an unexpected endpoint.
 */
export function readConfig(env: Record<string, string | undefined>): NovaObjectWriterConfig {
  const servicePath = pick(env, 'NOVA_OBJECT_WRITER_SERVICE_PATH') ?? DEFAULT_CONFIG.servicePath;
  if (!SERVICE_PATH.test(servicePath) || `${servicePath}/`.toLowerCase().startsWith('/sap/bc/adt/')) {
    throw new Error(
      `nova-object-writer: NOVA_OBJECT_WRITER_SERVICE_PATH must be an ICF path under /sap/ (letters, digits, '_' ` +
        `segments, no ADT path); got '${servicePath}'.`,
    );
  }
  const localPackage = (pick(env, 'NOVA_OBJECT_WRITER_PACKAGE') ?? DEFAULT_CONFIG.localPackage).toUpperCase();
  if (!LOCAL_PACKAGE.test(localPackage)) {
    throw new Error(
      `nova-object-writer: NOVA_OBJECT_WRITER_PACKAGE must be a local package starting with '$' (never ` +
        `transported); got '${localPackage}'.`,
    );
  }
  const handlerClass = (pick(env, 'NOVA_OBJECT_WRITER_HANDLER_CLASS') ?? DEFAULT_CONFIG.handlerClass).toUpperCase();
  if (!CUSTOMER_CLASS.test(handlerClass)) {
    throw new Error(
      `nova-object-writer: NOVA_OBJECT_WRITER_HANDLER_CLASS must be a customer class (Z, Y or /NAMESPACE/); ` +
        `got '${handlerClass}'.`,
    );
  }
  const logicClass = (pick(env, 'NOVA_OBJECT_WRITER_LOGIC_CLASS') ?? DEFAULT_CONFIG.logicClass).toUpperCase();
  if (!CUSTOMER_CLASS.test(logicClass) || logicClass === handlerClass) {
    throw new Error(
      `nova-object-writer: NOVA_OBJECT_WRITER_LOGIC_CLASS must be a customer class other than the handler; ` +
        `got '${logicClass}'.`,
    );
  }
  const rawBaseTables = (pick(env, 'NOVA_OBJECT_WRITER_BASE_TABLES') ?? DEFAULT_CONFIG.baseTables).toLowerCase();
  if (rawBaseTables !== 'customer' && rawBaseTables !== 'any') {
    throw new Error(
      `nova-object-writer: NOVA_OBJECT_WRITER_BASE_TABLES must be 'customer' or 'any'; got '${rawBaseTables}'.`,
    );
  }
  const rawDdicRead = (pick(env, 'NOVA_OBJECT_WRITER_DDIC_READ') ?? 'false').toLowerCase();
  if (!['true', 'false', '1', '0'].includes(rawDdicRead)) {
    throw new Error(`nova-object-writer: NOVA_OBJECT_WRITER_DDIC_READ must be true or false; got '${rawDdicRead}'.`);
  }
  const ddicRead = rawDdicRead === 'true' || rawDdicRead === '1';
  let kinds: string[];
  let namespaces: string[];
  try {
    kinds = csv(pick(env, 'NOVA_OBJECT_WRITER_KINDS'));
  } catch {
    throw new Error('nova-object-writer: NOVA_OBJECT_WRITER_KINDS has an empty entry (stray comma).');
  }
  const unknown = kinds.filter((k) => !(OBJECT_KINDS as readonly string[]).includes(k));
  if (unknown.length > 0) {
    throw new Error(
      `nova-object-writer: NOVA_OBJECT_WRITER_KINDS has unknown kinds ${unknown.join(', ')}; ` +
        `allowed: ${OBJECT_KINDS.join(', ')}.`,
    );
  }
  try {
    namespaces = csv(pick(env, 'NOVA_OBJECT_WRITER_NAMESPACES'));
  } catch {
    throw new Error('nova-object-writer: NOVA_OBJECT_WRITER_NAMESPACES has an empty entry (stray comma).');
  }
  const badNamespace = namespaces.filter((n) => !NAMESPACE.test(n) || SAP_NAMESPACES.has(n));
  if (badNamespace.length > 0) {
    throw new Error(
      `nova-object-writer: NOVA_OBJECT_WRITER_NAMESPACES must list customer namespaces like /NOVA/ ` +
        `(never SAP's); got ${badNamespace.join(', ')}.`,
    );
  }
  return {
    servicePath,
    localPackage,
    handlerClass,
    logicClass,
    enabledKinds: kinds as ObjectKind[],
    namespaces,
    baseTables: rawBaseTables,
    ddicRead,
  };
}
