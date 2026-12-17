// nova-sap-notes extension — configuration (ADR-0012).
//
// This module belongs to an EXTENSION, not to core ARC-1: nothing under src/ outside
// src/extensions/ may import it (guarded by tests/unit/extensions/nova-sap-notes-boundary.test.ts).
// It is inert until an operator lists its built module in ARC1_PLUGINS.

/** Hard ceiling of notes per call (ADR-0012). The operator may lower it, never raise it. */
export const MAX_NOTES_PER_CALL = 20;

export interface NovaSapNotesConfig {
  /** ICF path of the Nova note service, e.g. `/sap/bc/znova_sap_notes`. Never an ADT path. */
  readonly servicePath: string;
  /** Local (non-transportable) package that must own the service's handler class, e.g. `$ZNOVA`.
   *  Must match the ABAP constant `c_local_package` of the installed service. */
  readonly localPackage: string;
  /** Handler class of the service; its package is verified before every call. */
  readonly handlerClass: string;
  /** Notes per call, 1..MAX_NOTES_PER_CALL. */
  readonly maxNotesPerCall: number;
}

export const DEFAULT_CONFIG: NovaSapNotesConfig = {
  servicePath: '/sap/bc/znova_sap_notes',
  localPackage: '$ZNOVA',
  handlerClass: 'ZCL_NOVA_SAP_NOTES_HTTP',
  maxNotesPerCall: MAX_NOTES_PER_CALL,
};

// ICF path segments: letters, digits, underscore. No dots (no traversal), no query, no encoding.
const SERVICE_PATH = /^\/sap(?:\/[A-Za-z0-9_]+)+$/;
// A `$` package is local: SAP never records it on a transport request.
const LOCAL_PACKAGE = /^\$[A-Z0-9_]{1,29}$/;
const CLASS_NAME = /^(?:\/[A-Z0-9_]{1,10}\/)?[A-Z][A-Z0-9_]{0,29}$/;

function pick(env: Record<string, string | undefined>, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

/**
 * Read and validate the extension's configuration. Throws on any invalid value so the plugin
 * loader refuses server start (fail-fast) instead of calling an unexpected endpoint.
 */
export function readConfig(env: Record<string, string | undefined>): NovaSapNotesConfig {
  const servicePath = pick(env, 'NOVA_SAP_NOTES_SERVICE_PATH') ?? DEFAULT_CONFIG.servicePath;
  if (!SERVICE_PATH.test(servicePath) || `${servicePath}/`.toLowerCase().startsWith('/sap/bc/adt/')) {
    throw new Error(
      `nova-sap-notes: NOVA_SAP_NOTES_SERVICE_PATH must be an ICF path under /sap/ (letters, digits, '_' segments, ` +
        `no ADT path); got '${servicePath}'.`,
    );
  }
  const localPackage = (pick(env, 'NOVA_SAP_NOTES_PACKAGE') ?? DEFAULT_CONFIG.localPackage).toUpperCase();
  if (!LOCAL_PACKAGE.test(localPackage)) {
    throw new Error(
      `nova-sap-notes: NOVA_SAP_NOTES_PACKAGE must be a local package starting with '$' (never transported); ` +
        `got '${localPackage}'.`,
    );
  }
  const handlerClass = (pick(env, 'NOVA_SAP_NOTES_HANDLER_CLASS') ?? DEFAULT_CONFIG.handlerClass).toUpperCase();
  if (!CLASS_NAME.test(handlerClass)) {
    throw new Error(`nova-sap-notes: NOVA_SAP_NOTES_HANDLER_CLASS is not a valid class name: '${handlerClass}'.`);
  }
  const rawMax = pick(env, 'NOVA_SAP_NOTES_MAX_PER_CALL');
  const maxNotesPerCall = rawMax === undefined ? MAX_NOTES_PER_CALL : Number(rawMax);
  if (!Number.isInteger(maxNotesPerCall) || maxNotesPerCall < 1 || maxNotesPerCall > MAX_NOTES_PER_CALL) {
    throw new Error(
      `nova-sap-notes: NOVA_SAP_NOTES_MAX_PER_CALL must be an integer from 1 to ${MAX_NOTES_PER_CALL}; got '${rawMax}'.`,
    );
  }
  return { servicePath, localPackage, handlerClass, maxNotesPerCall };
}
