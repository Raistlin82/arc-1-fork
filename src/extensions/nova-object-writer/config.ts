// nova-object-writer extension — configuration (ADR-0014).
//
// This module belongs to an EXTENSION, not to core ARC-1: nothing under src/ outside
// src/extensions/ may import it (guarded by tests/unit/extensions/nova-object-writer-boundary.test.ts).
// It is inert until an operator lists its built module in ARC1_PLUGINS.
//
// One ARC-1 instance talks to ONE SAP system. The ECC source instance runs with role `source`
// (reads only: the write tool is not even registered); the S/4HANA development instance runs with
// role `target` (reads + the gated write tool).

/** Object types this extension knows. Every type starts DISABLED until its live test passed. */
export const OBJECT_TYPES = ['DYNP', 'CUAD'] as const;
export type ObjectType = (typeof OBJECT_TYPES)[number];

export type Role = 'source' | 'target';

export interface NovaObjectWriterConfig {
  /** `source` = ECC, read only; `target` = S/4HANA development system, reads + write. */
  readonly role: Role;
  /** Local (non-transportable) package that must own the Nova ABAP service classes, e.g. `$ZNOVA`. */
  readonly localPackage: string;
  /** ICF path of the read-only Nova service (GET only). Never an ADT path. */
  readonly readServicePath: string;
  /** Handler class of the read service; its package is verified before every call. */
  readonly readHandlerClass: string;
  /** ICF path of the write service (POST only, target role only). Never an ADT path. */
  readonly writeServicePath: string;
  /** Handler class of the write service; its package is verified before every write. */
  readonly writeHandlerClass: string;
  /** Types the read tool may serve. Default: none (switch on per type after the live test). */
  readonly readTypes: readonly ObjectType[];
  /** Types the write tool may write (target only). Default: none (switch on per type after the live test). */
  readonly writeTypes: readonly ObjectType[];
  /** Customer name prefixes the extension accepts (`Z`, `Y`, `/NAMESPACE/`). SAP objects are refused. */
  readonly namespaces: readonly string[];
  /** Packages the parent program / function group must belong to for a write (exact or `PREFIX*`).
   *  Keep it equal to or narrower than SAP_ALLOWED_PACKAGES: the extension cannot read core config. */
  readonly allowedPackages: readonly string[];
}

export const DEFAULT_CONFIG: NovaObjectWriterConfig = {
  role: 'source',
  localPackage: '$ZNOVA',
  readServicePath: '/sap/bc/znova_obj_read',
  readHandlerClass: 'ZCL_NOVA_OBJ_READ_HTTP',
  writeServicePath: '/sap/bc/znova_obj_write',
  writeHandlerClass: 'ZCL_NOVA_OBJ_WRITE_HTTP',
  readTypes: [],
  writeTypes: [],
  namespaces: ['Z', 'Y'],
  allowedPackages: [],
};

// ICF path segments: letters, digits, underscore. No dots (no traversal), no query, no encoding.
const SERVICE_PATH = /^\/sap(?:\/[A-Za-z0-9_]+)+$/;
// A `$` package is local: SAP never records it on a transport request.
const LOCAL_PACKAGE = /^\$[A-Z0-9_]{1,29}$/;
const CUSTOMER_CLASS = /^(?:\/[A-Z0-9_]{1,10}\/[A-Z0-9_]{1,19}|[ZY][A-Z0-9_]{0,29})$/;
const NAMESPACE = /^(?:[ZY]|\/[A-Z0-9_]{1,10}\/)$/;
// Transportable customer package: exact name or a `PREFIX*` with a customer prefix. Never `$`, never `*` alone.
const PACKAGE_PATTERN = /^(?:[ZY][A-Z0-9_]{0,29}\*?|\/[A-Z0-9_]{1,10}\/(?:[A-Z0-9_]{1,29}\*?|\*))$/;

function pick(env: Record<string, string | undefined>, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

function csv(env: Record<string, string | undefined>, key: string): string[] {
  const raw = pick(env, key);
  if (raw === undefined) return [];
  const items = raw.split(',').map((s) => s.trim().toUpperCase());
  if (items.some((s) => s === '')) throw new Error(`nova-object-writer: ${key} contains an empty entry ('${raw}').`);
  return [...new Set(items)];
}

function servicePath(env: Record<string, string | undefined>, key: string, fallback: string): string {
  const path = pick(env, key) ?? fallback;
  if (!SERVICE_PATH.test(path) || `${path}/`.toLowerCase().startsWith('/sap/bc/adt/')) {
    throw new Error(
      `nova-object-writer: ${key} must be an ICF path under /sap/ (letters, digits, '_' segments, no ADT path); ` +
        `got '${path}'.`,
    );
  }
  return path;
}

function handlerClass(env: Record<string, string | undefined>, key: string, fallback: string): string {
  const name = (pick(env, key) ?? fallback).toUpperCase();
  if (!CUSTOMER_CLASS.test(name)) {
    throw new Error(`nova-object-writer: ${key} must be a customer class (Z, Y or /NAMESPACE/); got '${name}'.`);
  }
  return name;
}

function types(env: Record<string, string | undefined>, key: string): ObjectType[] {
  const list = csv(env, key);
  for (const t of list) {
    if (!(OBJECT_TYPES as readonly string[]).includes(t)) {
      throw new Error(`nova-object-writer: ${key} accepts only ${OBJECT_TYPES.join(', ')}; got '${t}'.`);
    }
  }
  return list as ObjectType[];
}

/**
 * Read and validate the extension's configuration. Throws on any invalid value so the plugin
 * loader refuses server start (fail-fast) instead of calling an unexpected endpoint.
 */
export function readConfig(env: Record<string, string | undefined>): NovaObjectWriterConfig {
  const rawRole = (pick(env, 'NOVA_OBJECT_WRITER_ROLE') ?? DEFAULT_CONFIG.role).toLowerCase();
  if (rawRole !== 'source' && rawRole !== 'target') {
    throw new Error(`nova-object-writer: NOVA_OBJECT_WRITER_ROLE must be 'source' or 'target'; got '${rawRole}'.`);
  }
  const role: Role = rawRole;
  const localPackage = (pick(env, 'NOVA_OBJECT_WRITER_PACKAGE') ?? DEFAULT_CONFIG.localPackage).toUpperCase();
  if (!LOCAL_PACKAGE.test(localPackage)) {
    throw new Error(
      `nova-object-writer: NOVA_OBJECT_WRITER_PACKAGE must be a local package starting with '$' (never ` +
        `transported); got '${localPackage}'.`,
    );
  }
  const namespaces = csv(env, 'NOVA_OBJECT_WRITER_NAMESPACES');
  for (const ns of namespaces) {
    if (!NAMESPACE.test(ns)) {
      throw new Error(
        `nova-object-writer: NOVA_OBJECT_WRITER_NAMESPACES accepts only Z, Y or /NAMESPACE/ entries; got '${ns}'.`,
      );
    }
  }
  const allowedPackages = csv(env, 'NOVA_OBJECT_WRITER_ALLOWED_PACKAGES');
  for (const p of allowedPackages) {
    if (!PACKAGE_PATTERN.test(p)) {
      throw new Error(
        `nova-object-writer: NOVA_OBJECT_WRITER_ALLOWED_PACKAGES accepts transportable customer packages ` +
          `(exact or PREFIX*), never '$' packages or '*'; got '${p}'.`,
      );
    }
  }
  const writeTypes = types(env, 'NOVA_OBJECT_WRITER_WRITE_TYPES');
  if (role === 'source' && writeTypes.length > 0) {
    throw new Error('nova-object-writer: NOVA_OBJECT_WRITER_WRITE_TYPES is not allowed with role source (ECC).');
  }
  if (writeTypes.length > 0 && allowedPackages.length === 0) {
    throw new Error(
      'nova-object-writer: NOVA_OBJECT_WRITER_WRITE_TYPES needs NOVA_OBJECT_WRITER_ALLOWED_PACKAGES ' +
        '(the extension cannot read SAP_ALLOWED_PACKAGES).',
    );
  }
  return {
    role,
    localPackage,
    readServicePath: servicePath(env, 'NOVA_OBJECT_WRITER_READ_PATH', DEFAULT_CONFIG.readServicePath),
    readHandlerClass: handlerClass(env, 'NOVA_OBJECT_WRITER_READ_HANDLER', DEFAULT_CONFIG.readHandlerClass),
    writeServicePath: servicePath(env, 'NOVA_OBJECT_WRITER_WRITE_PATH', DEFAULT_CONFIG.writeServicePath),
    writeHandlerClass: handlerClass(env, 'NOVA_OBJECT_WRITER_WRITE_HANDLER', DEFAULT_CONFIG.writeHandlerClass),
    readTypes: types(env, 'NOVA_OBJECT_WRITER_READ_TYPES'),
    writeTypes,
    namespaces: namespaces.length > 0 ? namespaces : DEFAULT_CONFIG.namespaces,
    allowedPackages,
  };
}

/** True when `pkg` matches one of the configured package patterns (exact or `PREFIX*`). */
export function packageAllowed(pkg: string, patterns: readonly string[]): boolean {
  const name = pkg.toUpperCase();
  return patterns.some((p) => (p.endsWith('*') ? name.startsWith(p.slice(0, -1)) : name === p));
}
