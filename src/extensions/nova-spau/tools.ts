// nova-spau extension — the two Custom_* tools (ADR-0013). Read-only and check-only by design:
// SPDD, SPAU, SPAU_ENH, resets in SE95, SNOTE undo and every modification decision stay with a person.
//
// - Custom_NovaSpauWorklist: runs the customer's console class (ctx.run.classRun) that PRINTS the SPAU
//   worklist. No decision, adjustment, reset, activation or transport.
// - Custom_NovaSpauAutoAdjustCheck: first verifies through ADT that SAP's RSUPG_AUTO_ADJ_SPAU exists
//   on this release; then runs the customer's wrapper report (ctx.run.programRun) that SUBMITs it with
//   only the check-mode parameter set. ctx.run.programRun cannot pass selection parameters, so SAP's
//   report is NEVER run directly (its defaults could adjust).
//
// Both use ctx.run, so core requires SAP_ALLOW_PLUGIN_EXECUTE + SAP_ALLOW_WRITES + this tool's write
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
import { type Header, MAX_CHECK_LINES, parseOutput, screenSource, type WorklistItem } from './contract.js';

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

/** Wrapper-specific source checks on top of the generic screen (see contract.ts). */
export function screenCheckReport(source: string, label: string): void {
  screenSource(source, label, {
    contractMarker: CHECK_MARKER,
    allowedSubmit:
      /^SUBMIT \(C_ADJUST_REPORT\) WITH SELECTION-TABLE LT_SELECTION AND RETURN EXPORTING LIST TO MEMORY\.$/,
  });
  const fixed: [RegExp, string][] = [
    [
      /c_adjust_report\s+TYPE\s+progname\s+VALUE\s+'RSUPG_AUTO_ADJ_SPAU'\s*,?/i,
      'c_adjust_report is not RSUPG_AUTO_ADJ_SPAU',
    ],
    [/c_check_value\s+TYPE\s+c\s+LENGTH\s+1\s+VALUE\s+'X'\s*\./i, "c_check_value is not 'X'"],
    [
      /lt_selection\s*=\s*VALUE\s*#\(\s*\(\s*selname\s*=\s*c_check_parameter\s+kind\s*=\s*'P'\s+sign\s*=\s*'I'\s+option\s*=\s*'EQ'\s+low\s*=\s*c_check_value\s*\)\s*\)\s*\./i,
      'the selection table is not the single check-mode row',
    ],
  ];
  const problems = fixed.filter(([pattern]) => !pattern.test(source)).map(([, message]) => message);
  // Declaration, the single VALUE assignment and the SUBMIT: nothing else may touch the selection.
  const uses = source.match(/\blt_selection\b/gi)?.length ?? 0;
  if (uses !== 3) problems.push(`lt_selection is used ${uses} times, expected 3`);
  if (problems.length > 0) throw new Error(`${label}: ${problems.join('; ')}`);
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
      const source = await readSource(() => ctx.client.getClass(config.worklistClass), classLabel);
      try {
        screenSource(source, classLabel, { contractMarker: WORKLIST_MARKER });
      } catch (error) {
        throw new AdtSafetyError(
          `nova-spau: source check refused ${(error as Error).message}; class not run (ADR-0013).`,
        );
      }

      const parsed = parseOutput(await ctx.run.classRun(config.worklistClass), 'worklist');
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

      // 2. The wrapper must be local, screened, and its check parameter verified by Basis.
      const reportUrl = `/sap/bc/adt/programs/programs/${encodeURIComponent(config.checkReport.toLowerCase())}`;
      await verifyLocalPackage(ctx, config, reportUrl, reportLabel);
      const source = await readSource(() => ctx.client.getProgram(config.checkReport), reportLabel);
      if (
        new RegExp(`c_check_parameter\\s+TYPE\\s+rsscr_name\\s+VALUE\\s+'${PARAMETER_PLACEHOLDER}'`, 'i').test(source)
      ) {
        throw new AdtSafetyError(
          `nova-spau: the check-mode parameter of ${SAP_AUTO_ADJUST_REPORT} is not yet verified in ` +
            `${config.checkReport} (placeholder ${PARAMETER_PLACEHOLDER}); nothing was run. Basis must confirm it on ` +
            'this release first (docs_page/nova-spau.md, live checks).',
        );
      }
      try {
        screenCheckReport(source, reportLabel);
      } catch (error) {
        throw new AdtSafetyError(
          `nova-spau: source check refused ${(error as Error).message}; report not run (ADR-0013).`,
        );
      }

      // 3. Run the wrapper (never SAP's report directly) and accept only a check-mode answer.
      const parsed = parseOutput(await ctx.run.programRun(config.checkReport), 'auto_adjust_check');
      assertServicePackage(parsed.header, config);
      const { header } = parsed;
      if (header.report !== SAP_AUTO_ADJUST_REPORT) {
        throw new AdtSafetyError(
          `nova-spau: the wrapper reports '${header.report ?? ''}', not ${SAP_AUTO_ADJUST_REPORT}.`,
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
            executed: false,
            message: header.message ?? '',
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
        adjusted: false,
        checkParameter: header.checkParameter,
        sapRelease: header.sapRelease,
        lines: cut ? parsed.lines.slice(0, MAX_CHECK_LINES) : parsed.lines,
        ...(cut ? { truncated: true, totalLines: parsed.lines.length } : {}),
        decisions:
          'Resetting objects to standard or adjusting notes stays with a person (SPAU, SE95, SNOTE); this run changed nothing.',
      });
    },
  });

  return [worklist, check];
}
