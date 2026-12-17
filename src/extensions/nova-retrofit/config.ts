// nova-retrofit extension — configuration (ADR-0015).
//
// This module belongs to an EXTENSION, not to core ARC-1: nothing under src/ outside
// src/extensions/ may import it (guarded by the boundary tests in tests/unit/extensions/nova-retrofit.test.ts).
// It is inert until an operator lists its built module in ARC1_PLUGINS, and only on the Nova ARC-1
// instance bound to the S/4HANA DEVELOPMENT system (never to the ECC source).

export interface NovaRetrofitConfig {
  /** ICF path of the Nova retrofit service, e.g. `/sap/bc/znova_retrofit`. Never an ADT path. */
  readonly servicePath: string;
  /** Local (non-transportable) package that must own the service's handler class, e.g. `$ZNOVA`. */
  readonly localPackage: string;
  /** Handler class of the service; its package is verified before every call. */
  readonly handlerClass: string;
  /** SID of the ECC source system. Only requests numbered `<SID>K…` are previewed or imported. */
  readonly sourceSystem: string;
  /** Customer namespaces besides the Z and Y prefixes, e.g. `/ACME/`. Everything else counts as SAP-owned. */
  readonly customerNamespaces: readonly string[];
  /** Off until the live checks passed (FEAT-106): while false the import tool refuses every call. */
  readonly liveQualified: boolean;
}

export const DEFAULT_SERVICE_PATH = '/sap/bc/znova_retrofit';
export const DEFAULT_LOCAL_PACKAGE = '$ZNOVA';
export const DEFAULT_HANDLER_CLASS = 'ZCL_NOVA_RETROFIT_HTTP';

const SERVICE_PATH = /^\/sap(?:\/[A-Za-z0-9_]+)+$/;
// A `$` package is local: SAP never records it on a transport request.
const LOCAL_PACKAGE = /^\$[A-Z0-9_]{1,29}$/;
const CLASS_NAME = /^(?:\/[A-Z0-9_]{1,10}\/)?[A-Z][A-Z0-9_]{0,29}$/;
const SID = /^[A-Z][A-Z0-9]{2}$/;
const NAMESPACE = /^\/[A-Z0-9_]{1,8}\/$/;

function pick(env: Record<string, string | undefined>, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

/**
 * Read and validate the extension's configuration. Throws on any invalid or missing value so the
 * plugin loader refuses server start (fail-fast) instead of calling an unexpected endpoint.
 */
export function readConfig(env: Record<string, string | undefined>): NovaRetrofitConfig {
  const servicePath = pick(env, 'NOVA_RETROFIT_SERVICE_PATH') ?? DEFAULT_SERVICE_PATH;
  if (!SERVICE_PATH.test(servicePath) || `${servicePath}/`.toLowerCase().startsWith('/sap/bc/adt/')) {
    throw new Error(
      `nova-retrofit: NOVA_RETROFIT_SERVICE_PATH must be an ICF path under /sap/ (letters, digits, '_' segments, ` +
        `no ADT path); got '${servicePath}'.`,
    );
  }
  const localPackage = (pick(env, 'NOVA_RETROFIT_PACKAGE') ?? DEFAULT_LOCAL_PACKAGE).toUpperCase();
  if (!LOCAL_PACKAGE.test(localPackage)) {
    throw new Error(
      `nova-retrofit: NOVA_RETROFIT_PACKAGE must be a local package starting with '$' (never transported); ` +
        `got '${localPackage}'.`,
    );
  }
  const handlerClass = (pick(env, 'NOVA_RETROFIT_HANDLER_CLASS') ?? DEFAULT_HANDLER_CLASS).toUpperCase();
  if (!CLASS_NAME.test(handlerClass)) {
    throw new Error(`nova-retrofit: NOVA_RETROFIT_HANDLER_CLASS is not a valid class name: '${handlerClass}'.`);
  }
  const sourceSystem = (pick(env, 'NOVA_RETROFIT_SOURCE_SYSTEM') ?? '').toUpperCase();
  if (!SID.test(sourceSystem)) {
    throw new Error(
      `nova-retrofit: NOVA_RETROFIT_SOURCE_SYSTEM must be the 3-character SID of the ECC source system; got '${sourceSystem}'.`,
    );
  }
  const customerNamespaces = (pick(env, 'NOVA_RETROFIT_CUSTOMER_NAMESPACES') ?? '')
    .split(',')
    .map((v) => v.trim().toUpperCase())
    .filter(Boolean);
  const badNamespace = customerNamespaces.find((ns) => !NAMESPACE.test(ns));
  if (badNamespace) {
    throw new Error(
      `nova-retrofit: NOVA_RETROFIT_CUSTOMER_NAMESPACES must list namespaces like /ACME/; got '${badNamespace}'.`,
    );
  }
  const rawQualified = pick(env, 'NOVA_RETROFIT_LIVE_QUALIFIED') ?? 'false';
  if (!['true', 'false', '1', '0'].includes(rawQualified.toLowerCase())) {
    throw new Error(`nova-retrofit: NOVA_RETROFIT_LIVE_QUALIFIED must be true or false; got '${rawQualified}'.`);
  }
  const liveQualified = ['true', '1'].includes(rawQualified.toLowerCase());
  return { servicePath, localPackage, handlerClass, sourceSystem, customerNamespaces, liveQualified };
}
