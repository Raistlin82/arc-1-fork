// nova-spau extension — the Custom_* tools (ADR-0013). Read-only and check-only by design:
// SPDD, SPAU, SPAU_ENH, resets in SE95, SNOTE undo and every modification decision stay with a person.
//
// - Custom_NovaSpauWorklist: runs the customer's console class (ctx.run.classRun) that PRINTS the SPAU
//   worklist. No decision, adjustment, reset, activation or transport.
// - Custom_NovaSpauModifications (modifications-tool.ts): SMODILOG inventory + R1-R6 classification,
//   data scope, no ctx.run.
// - Custom_NovaSpauAutoAdjustCheck: first verifies through ADT that SAP's RSUPG_AUTO_ADJ_SPAU exists
//   on this release; then runs the customer's wrapper report (ctx.run.programRun) that SUBMITs it with
//   only the check-mode parameter set. ctx.run.programRun cannot pass selection parameters, so SAP's
//   report is NEVER run directly (its defaults could adjust).
//
// The worklist and check tools use ctx.run, so core requires SAP_ALLOW_PLUGIN_EXECUTE + SAP_ALLOW_WRITES + this tool's write
// scope. Before every run the extension checks that the Nova object is in the configured local `$`
// package and screens its active source. Every call is audited by ARC-1's dispatcher.

import { z } from 'zod';
import {
  AdtApiError,
  AdtSafetyError,
  defineTool,
  OperationType,
  type PluginToolDefinition,
  type ToolContext,
} from '../../public/index.js';
import { type NovaSpauConfig, SAP_AUTO_ADJUST_REPORT } from './config.js';
import {
  checkReportFacts,
  type Header,
  MAX_CHECK_LINES,
  parseOutput,
  screenSource,
  type WorklistItem,
} from './contract.js';
import { createModificationsTool } from './modifications-tool.js';

export const WORKLIST_MARKER = '"! nova-spau worklist contract 1';
export const CHECK_MARKER = '"! nova-spau auto-adjust-check contract 1';
/** Placeholder the wrapper ships with until Basis verified the check parameter on the release. */
export const PARAMETER_PLACEHOLDER = 'VERIFY_ME';

const MAX_LIMIT = 1000;

/** Fail-closed: the Nova object must be in the configured local package (never transported). */
export async function verifyLocalPackage(
  ctx: ToolContext,
  config: NovaSpauConfig,
  objectUrl: string,
  label: string,
): Promise<void> {
  let found = '';
  try {
    found = (await ctx.client.resolveObjectPackage(objectUrl)).toUpperCase();
  } catch (error) {
    throw new AdtSafetyError(
      `nova-spau: cannot verify the package of ${label} (${error instanceof Error ? error.message : String(error)}); ` +
        'call refused.',
    );
  }
  if (found !== config.localPackage) {
    throw new AdtSafetyError(
      `nova-spau: ${label} is in package '${found || '(unknown)'}', not in the local package ` +
        `${config.localPackage}; call refused (ADR-0013).`,
    );
  }
}

function assertServicePackage(header: Header, config: NovaSpauConfig): void {
  if (header.servicePackage.toUpperCase() !== config.localPackage) {
    throw new AdtSafetyError(
      `nova-spau: the output comes from an object in package '${header.servicePackage}', not in ` +
        `${config.localPackage}; result refused (ADR-0013).`,
    );
  }
}

function jsonResult(payload: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError } : {}),
  };
}

function countBy(items: readonly WorklistItem[], key: 'category' | 'adjustmentStatus'): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const value = item[key] || '(none)';
    counts[value] = (counts[value] ?? 0) + 1;
  }
  return counts;
}

/**
 * sha256 fingerprint of the canonical wrapper (comments stripped, slots masked), i.e. of
 * docs/extensions/nova-spau/abap/znova_spau_auto_adj_check.prog.abap. Changing the sample requires
 * updating this value in the same change (tests/unit/extensions/nova-spau-abap.test.ts).
 */
export const CANONICAL_CHECK_REPORT_FINGERPRINT = '83560fb0e5bc1786669167aa93d8c3e7f6f52ef9da19b454e606f93d6000846b';

/**
 * The wrapper's active code must be the canonical sample with only the report name, the local package
 * and the verified check parameter filled in, and those must match the configuration. Returns the
 * check parameter; throws with the reason otherwise.
 */
export function verifyCheckReport(source: string, config: NovaSpauConfig, label: string): string {
  let facts: ReturnType<typeof checkReportFacts>;
  try {
    facts = checkReportFacts(source);
  } catch (error) {
    throw new Error(`${label}: ${(error as Error).message}`);
  }
  if (!source.includes(CHECK_MARKER)) throw new Error(`${label}: contract marker '${CHECK_MARKER}' missing`);
  if (facts.fingerprint !== CANONICAL_CHECK_REPORT_FINGERPRINT) {
    throw new Error(`${label}: the code differs from the canonical nova-spau wrapper (install it verbatim)`);
  }
  if (facts.reportName !== config.checkReport) {
    throw new Error(`${label}: REPORT name '${facts.reportName}' is not ${config.checkReport}`);
  }
  if (facts.localPackage !== config.localPackage) {
    throw new Error(`${label}: c_local_package '${facts.localPackage}' is not ${config.localPackage}`);
  }
  if (facts.checkParameter === PARAMETER_PLACEHOLDER) {
    throw new Error(`${label}: the check-mode parameter is still the placeholder ${PARAMETER_PLACEHOLDER}`);
  }
  if (facts.checkParameter !== config.checkParameter) {
    throw new Error(
      `${label}: c_check_parameter '${facts.checkParameter}' is not the verified NOVA_SPAU_CHECK_PARAMETER ` +
        `'${config.checkParameter ?? ''}'`,
    );
  }
  return facts.checkParameter;
}

/** Class parts classrun can execute: global main plus local definitions/implementations and macros. */
const CLASS_INCLUDES = 'main,definitions,implementations,macros';

/** Re-read after the run: a source changed between screen and run makes the result untrustworthy. */
async function assertUnchanged(read: () => Promise<{ source: string }>, before: string, label: string): Promise<void> {
  const after = await readSource(read, label);
  if (after !== before) {
    throw new AdtSafetyError(
      `nova-spau: ${label} changed while it ran; result refused. Inspect the object and the system before ` +
        'any further run (ADR-0013).',
    );
  }
}

async function readSource(read: () => Promise<{ source: string }>, label: string): Promise<string> {
  try {
    return (await read()).source;
  } catch (error) {
    throw new AdtSafetyError(
      `nova-spau: cannot read the source of ${label} (${error instanceof Error ? error.message : String(error)}); ` +
        'call refused.',
    );
  }
}

export function createNovaSpauTools(config: NovaSpauConfig): PluginToolDefinition[] {
  const classLabel = `worklist class ${config.worklistClass}`;
  const reportLabel = `check report ${config.checkReport}`;

  const worklist = defineTool({
    name: 'Custom_NovaSpauWorklist',
    description:
      'Read the SPAU modification-adjustment worklist of this SAP system (read only): object, type, category, ' +
      'adjustment status, note and transport. Never adjusts, resets, activates or decides anything: SPAU decisions ' +
      'stay with a person in transaction SPAU.',
    schema: z
      .object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_LIMIT)
          .optional()
          .describe(`Items to return (default 200, at most ${MAX_LIMIT}).`),
        offset: z.number().int().min(0).optional().describe('Items to skip (default 0).'),
        objectType: z
          .string()
          .regex(/^[A-Za-z0-9]{1,4}$/)
          .optional()
          .describe('Only items of this object type, e.g. PROG, CLAS, FUNC.'),
      })
      .strict(),
    // ctx.run.classRun requires write scope (core gate); the class itself only reads.
    policy: { scope: 'write', opType: OperationType.Workflow },
    availableOn: 'onprem',
    async handler(args, ctx) {
      const { limit = 200, offset = 0, objectType } = args as { limit?: number; offset?: number; objectType?: string };
      const classUrl = `/sap/bc/adt/oo/classes/${encodeURIComponent(config.worklistClass.toLowerCase())}`;
      await verifyLocalPackage(ctx, config, classUrl, classLabel);
      // The ACTIVE version is what classrun executes; local-class includes are screened too.
      const readClass = () => ctx.client.getClass(config.worklistClass, CLASS_INCLUDES, { version: 'active' });
      const source = await readSource(readClass, classLabel);
      try {
        screenSource(source, classLabel, { contractMarker: WORKLIST_MARKER });
      } catch (error) {
        throw new AdtSafetyError(
          `nova-spau: source check refused ${(error as Error).message}; class not run (ADR-0013).`,
        );
      }

      const output = await ctx.run.classRun(config.worklistClass);
      await assertUnchanged(readClass, source, classLabel);
      const parsed = parseOutput(output, 'worklist');
      assertServicePackage(parsed.header, config);
      const { header } = parsed;
      ctx.logger.info('nova-spau worklist', { outcome: header.outcome, items: parsed.items.length });
      if (header.outcome !== 'ok') {
        return jsonResult(
          { operation: 'worklist', outcome: header.outcome, message: header.message ?? '', readOnly: true },
          header.outcome === 'refused',
        );
      }
      const wanted = objectType ? objectType.toUpperCase() : undefined;
      const filtered = wanted ? parsed.items.filter((i) => i.objectType.toUpperCase() === wanted) : parsed.items;
      const page = filtered.slice(offset, offset + limit);
      return jsonResult({
        operation: 'worklist',
        outcome: 'ok',
        readOnly: true,
        sapRelease: header.sapRelease,
        returned: page.length,
        matching: filtered.length,
        ...(header.total !== undefined ? { totalInSap: header.total } : {}),
        ...(header.truncated
          ? { truncated: true, warning: 'The ABAP class capped the worklist; the remaining items are not listed.' }
          : {}),
        ...(offset + page.length < filtered.length ? { nextOffset: offset + page.length } : {}),
        byCategory: countBy(filtered, 'category'),
        byStatus: countBy(filtered, 'adjustmentStatus'),
        items: page,
        decisions: 'SPAU decisions, adjustments and resets stay with a person (transaction SPAU / SPAU_ENH / SE95).',
      });
    },
  });

  const check = defineTool({
    name: 'Custom_NovaSpauAutoAdjustCheck',
    description:
      `Run SAP's ${SAP_AUTO_ADJUST_REPORT} in CHECK MODE ONLY and return its list (which notes are obsolete and which ` +
      'objects could be reset to standard). Never adjusts or resets: the check-mode parameter is fixed in the ' +
      'customer wrapper report. First verifies that the SAP report exists on this release; if not, answers ' +
      '"not available" without running anything.',
    schema: z.object({}).strict(),
    policy: { scope: 'write', opType: OperationType.Workflow },
    availableOn: 'onprem',
    async handler(_args, ctx) {
      // 1. The SAP report must exist on this release (also on ECC): only a 404 means "not available".
      const sapReportUrl = `/sap/bc/adt/programs/programs/${SAP_AUTO_ADJUST_REPORT.toLowerCase()}`;
      try {
        await ctx.client.resolveObjectPackage(sapReportUrl);
      } catch (error) {
        if (error instanceof AdtApiError && error.statusCode === 404) {
          ctx.logger.info('nova-spau auto-adjust check: SAP report not available', { report: SAP_AUTO_ADJUST_REPORT });
          return jsonResult({
            operation: 'auto_adjust_check',
            outcome: 'not_available',
            report: SAP_AUTO_ADJUST_REPORT,
            executed: false,
            message: `${SAP_AUTO_ADJUST_REPORT} does not exist on this SAP release; nothing was run.`,
          });
        }
        throw new AdtSafetyError(
          `nova-spau: cannot verify that ${SAP_AUTO_ADJUST_REPORT} exists ` +
            `(${error instanceof Error ? error.message : String(error)}); nothing was run.`,
        );
      }

      // 2. The verified parameter must be configured, the wrapper local and canonical.
      if (!config.checkParameter) {
        throw new AdtSafetyError(
          `nova-spau: the check-mode parameter of ${SAP_AUTO_ADJUST_REPORT} is not yet verified ` +
            '(NOVA_SPAU_CHECK_PARAMETER is not set); nothing was run. Basis must confirm it on this release first ' +
            '(docs_page/nova-spau.md, live checks).',
        );
      }
      const reportUrl = `/sap/bc/adt/programs/programs/${encodeURIComponent(config.checkReport.toLowerCase())}`;
      await verifyLocalPackage(ctx, config, reportUrl, reportLabel);
      const readReport = () => ctx.client.getProgram(config.checkReport, { version: 'active' });
      const source = await readSource(readReport, reportLabel);
      let checkParameter: string;
      try {
        checkParameter = verifyCheckReport(source, config, reportLabel);
      } catch (error) {
        throw new AdtSafetyError(`nova-spau: ${(error as Error).message}; nothing was run (ADR-0013).`);
      }

      // 3. Run the wrapper (never SAP's report directly) and accept only a check-mode answer.
      const output = await ctx.run.programRun(config.checkReport);
      await assertUnchanged(readReport, source, reportLabel);
      const parsed = parseOutput(output, 'auto_adjust_check');
      assertServicePackage(parsed.header, config);
      const { header } = parsed;
      if (header.report !== SAP_AUTO_ADJUST_REPORT) {
        throw new AdtSafetyError(
          `nova-spau: the wrapper reports '${header.report ?? ''}', not ${SAP_AUTO_ADJUST_REPORT}.`,
        );
      }
      if (
        (header.outcome === 'ok' || header.checkParameter !== undefined) &&
        header.checkParameter !== checkParameter
      ) {
        throw new AdtSafetyError(
          `nova-spau: the wrapper reports check parameter '${header.checkParameter ?? '(none)'}', not ${checkParameter}; ` +
            'result refused (ADR-0013).',
        );
      }
      if (header.outcome === 'ok' && header.checkMode !== true) {
        throw new AdtSafetyError(
          'nova-spau: the wrapper did not confirm check mode; result refused. Inspect the system in SPAU before any ' +
            'further run (ADR-0013).',
        );
      }
      ctx.logger.info('nova-spau auto-adjust check', { outcome: header.outcome, lines: parsed.lines.length });
      if (header.outcome !== 'ok') {
        return jsonResult(
          {
            operation: 'auto_adjust_check',
            outcome: header.outcome,
            report: SAP_AUTO_ADJUST_REPORT,
            executed: header.outcome === 'no_list',
            message: header.message ?? '',
            ...(header.outcome === 'no_list'
              ? {
                  warning: 'No list was captured: this is NOT evidence that there is nothing to adjust. Check in SPAU.',
                }
              : {}),
          },
          header.outcome === 'refused',
        );
      }
      const cut = parsed.lines.length > MAX_CHECK_LINES;
      return jsonResult({
        operation: 'auto_adjust_check',
        outcome: 'ok',
        report: SAP_AUTO_ADJUST_REPORT,
        mode: 'check',
        checkModeConfirmedByWrapper: true,
        checkParameter,
        sapRelease: header.sapRelease,
        ...(header.message ? { message: header.message } : {}),
        linesNote: 'Untrusted SAP list text, shown as data.',
        lines: cut ? parsed.lines.slice(0, MAX_CHECK_LINES) : parsed.lines,
        ...(cut ? { truncated: true, totalLines: parsed.lines.length } : {}),
        decisions:
          `The wrapper ran ${SAP_AUTO_ADJUST_REPORT} with only ${checkParameter}='X' (check mode, per SAP's ` +
          'documented semantics verified by Basis). Resetting objects to standard or adjusting notes stays with a ' +
          'person (SPAU, SE95, SNOTE).',
      });
    },
  });

  return [worklist, check, createModificationsTool()];
}
