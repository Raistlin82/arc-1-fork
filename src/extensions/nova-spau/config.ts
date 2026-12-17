// nova-spau extension — configuration (ADR-0013).
//
// This module belongs to an EXTENSION, not to core ARC-1: nothing under src/ outside
// src/extensions/ may import it (guarded by tests/unit/extensions/nova-spau-boundary.test.ts).
// It is inert until an operator lists its built module in ARC1_PLUGINS.

/** SAP's automatic SPAU adjustment report. Fixed: the extension never runs any other SAP report. */
export const SAP_AUTO_ADJUST_REPORT = 'RSUPG_AUTO_ADJ_SPAU';

export interface NovaSpauConfig {
  /** Local (non-transportable) package that must own the Nova ABAP objects, e.g. `$ZNOVA`. */
  readonly localPackage: string;
  /** Console class (IF_OO_ADT_CLASSRUN) that prints the SPAU worklist, run with ctx.run.classRun. */
  readonly worklistClass: string;
  /** Wrapper report that submits RSUPG_AUTO_ADJ_SPAU in check mode only, run with ctx.run.programRun. */
  readonly checkReport: string;
  /** Check-mode parameter of RSUPG_AUTO_ADJ_SPAU that Basis verified on this release. Unset: the check
   *  tool refuses. Must equal the wrapper's c_check_parameter and the parameter its output reports. */
  readonly checkParameter?: string;
}

export const DEFAULT_CONFIG: NovaSpauConfig = {
  localPackage: '$ZNOVA',
  worklistClass: 'ZCL_NOVA_SPAU_WORKLIST',
  checkReport: 'ZNOVA_SPAU_AUTO_ADJ_CHECK',
};

// A `$` package is local: SAP never records it on a transport request.
const LOCAL_PACKAGE = /^\$[A-Z0-9_]{1,29}$/;
// Customer namespace only (Z/Y or a /NAMESPACE/): the extension never runs an SAP-delivered object.
const CUSTOMER_CLASS = /^(?:\/[A-Z0-9_]{1,10}\/[A-Z0-9_]{1,19}|[ZY][A-Z0-9_]{0,29})$/;
// A selection-screen parameter name: at most 8 characters.
const PARAMETER_NAME = /^[A-Z][A-Z0-9_]{0,7}$/;
const CUSTOMER_REPORT = /^(?:\/[A-Z0-9_]{1,10}\/[A-Z0-9_]{1,29}|[ZY][A-Z0-9_]{0,39})$/;

function pick(env: Record<string, string | undefined>, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

/**
 * Read and validate the extension's configuration. Throws on any invalid value so the plugin
 * loader refuses server start (fail-fast) instead of running an unexpected object.
 */
export function readConfig(env: Record<string, string | undefined>): NovaSpauConfig {
  const localPackage = (pick(env, 'NOVA_SPAU_PACKAGE') ?? DEFAULT_CONFIG.localPackage).toUpperCase();
  if (!LOCAL_PACKAGE.test(localPackage)) {
    throw new Error(
      `nova-spau: NOVA_SPAU_PACKAGE must be a local package starting with '$' (never transported); got '${localPackage}'.`,
    );
  }
  const worklistClass = (pick(env, 'NOVA_SPAU_WORKLIST_CLASS') ?? DEFAULT_CONFIG.worklistClass).toUpperCase();
  if (!CUSTOMER_CLASS.test(worklistClass)) {
    throw new Error(
      `nova-spau: NOVA_SPAU_WORKLIST_CLASS must be a customer class (Z, Y or /NAMESPACE/); got '${worklistClass}'.`,
    );
  }
  const checkReport = (pick(env, 'NOVA_SPAU_CHECK_REPORT') ?? DEFAULT_CONFIG.checkReport).toUpperCase();
  if (!CUSTOMER_REPORT.test(checkReport)) {
    throw new Error(
      `nova-spau: NOVA_SPAU_CHECK_REPORT must be a customer report (Z, Y or /NAMESPACE/); got '${checkReport}'.`,
    );
  }
  const rawParameter = pick(env, 'NOVA_SPAU_CHECK_PARAMETER');
  const checkParameter = rawParameter?.toUpperCase();
  if (checkParameter !== undefined && !PARAMETER_NAME.test(checkParameter)) {
    throw new Error(
      `nova-spau: NOVA_SPAU_CHECK_PARAMETER must be a selection parameter name (letter, then up to 7 letters, ` +
        `digits or '_'); got '${rawParameter}'.`,
    );
  }
  return { localPackage, worklistClass, checkReport, ...(checkParameter ? { checkParameter } : {}) };
}
