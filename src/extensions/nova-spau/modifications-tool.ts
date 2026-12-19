// nova-spau extension — Custom_NovaSpauModifications (decision 36 of the PO, ADR-0013 amendment).
//
// Read only: SMODILOG through ctx.data.tableQuery (core TABLE_QUERY: needs SAP_ALLOW_PLUGIN_DATA_READ,
// SAP_ALLOW_DATA_PREVIEW and the tool's data scope; the blocklist and data limits apply), and the
// object's versions through ADT. No ctx.run, no write, no decision: every SPAU decision stays with a
// person.

import { z } from 'zod';
import { defineTool, OperationType, type PluginToolDefinition, type ToolContext } from '../../public/index.js';
import {
  buildInventory,
  type Classification,
  type ClassifyResult,
  classifyEntry,
  compareSources,
  deltaBase,
  type InventoryObject,
  type RevisionRef,
  SMODILOG_COLUMNS,
  type SourceComparison,
  type VersionTarget,
  versionTargetOf,
} from './modifications.js';

export const MODIFICATIONS_TOOL = 'Custom_NovaSpauModifications';
export const DEFAULT_MAX_ROWS = 500;
export const MAX_ROWS = 5000;
/** Most version lists read per call (each may add two source reads). */
export const MAX_VERSION_TARGETS = 20;

/** Most cautious first: the object's classification is the most cautious of its parts. */
const CAUTION: readonly Classification[] = [
  'conflict',
  'review',
  'adjust',
  'adopt_unverified',
  'adopt_note',
  'reset_candidate',
];

export interface TargetEvidence {
  target: VersionTarget;
  versions?: number;
  deltaReconstructable?: boolean;
  comparison?: SourceComparison;
  error?: string;
  result: ClassifyResult;
}

function targetKey(t: VersionTarget): string {
  return [t.type, t.name, t.include ?? '', t.group ?? ''].join('|');
}

async function readTarget(
  ctx: ToolContext,
  target: VersionTarget,
): Promise<{ revisions: RevisionRef[]; comparison?: SourceComparison }> {
  const list = await ctx.client.getRevisions(target.type, target.name, {
    ...(target.include ? { include: target.include } : {}),
    ...(target.group ? { group: target.group } : {}),
  });
  const revisions = list.revisions.map((r) => ({ author: r.author, timestamp: r.timestamp, uri: r.uri }));
  const base = deltaBase(revisions);
  if (!base.reconstructable) return { revisions };
  // The newest version is taken as the current source (live check: docs_page/nova-spau.md).
  const newest = [...revisions]
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.uri.localeCompare(b.uri))
    .pop();
  if (!newest) return { revisions };
  const sapSource = await ctx.client.getRevisionSource(base.baseUri);
  const current = newest.uri === base.baseUri ? sapSource : await ctx.client.getRevisionSource(newest.uri);
  return { revisions, comparison: compareSources(current, sapSource) };
}

function classifyObject(
  object: InventoryObject,
  evidence: TargetEvidence[],
): { classification: Classification; rule: ClassifyResult['rule']; reasons: string[] } {
  const results = evidence.length > 0 ? evidence.map((e) => e.result) : [classifyEntry(objectInput(object))];
  const worst = [...results].sort((a, b) => CAUTION.indexOf(a.classification) - CAUTION.indexOf(b.classification))[0];
  if (!worst) throw new Error('nova-spau: no classification');
  return { classification: worst.classification, rule: worst.rule, reasons: worst.reasons };
}

function objectInput(object: InventoryObject) {
  const isNote = !object.origins.includes('modification');
  return {
    isNote,
    ...(object.notes[0] ? { noteNumber: object.notes[0] } : {}),
    noteLinked: object.notes.length > 0,
    overlapsOtherOrigin: object.origins.length > 1,
  };
}

export function createModificationsTool(): PluginToolDefinition {
  return defineTool({
    name: MODIFICATIONS_TOOL,
    description:
      'Inventory of the modifications of SAP objects recorded in SMODILOG (manual modifications and note corrections), ' +
      'with a deterministic SPAU classification per object (rules R1-R6: conflict, reset candidate only with proof that ' +
      'the source equals the SAP version, adopt note, adopt not verified, adjust, review). Read only: never adjusts, ' +
      'resets or decides anything; SPAU decisions stay with a person.',
    schema: z
      .object({
        objectType: z
          .string()
          .regex(/^[A-Za-z0-9]{1,4}$/)
          .optional()
          .describe('Only SMODILOG rows of this object type (OBJ_TYPE), e.g. PROG, CLAS, FUGR.'),
        objectName: z
          .string()
          .regex(/^[A-Za-z0-9_/]{1,40}$/)
          .optional()
          .describe('Only SMODILOG rows of this object (OBJ_NAME, exact).'),
        maxRows: z
          .number()
          .int()
          .min(1)
          .max(MAX_ROWS)
          .optional()
          .describe(`SMODILOG rows to read (default ${DEFAULT_MAX_ROWS}, at most ${MAX_ROWS}).`),
        compareVersions: z
          .boolean()
          .optional()
          .describe(
            `Read version lists and compare sources (default true; at most ${MAX_VERSION_TARGETS} sources per call). ` +
              'Without it no object can be a reset candidate.',
          ),
      })
      .strict(),
    policy: { scope: 'data', opType: OperationType.Query },
    dataTables: ['SMODILOG'],
    availableOn: 'onprem',
    async handler(args, ctx) {
      const {
        objectType,
        objectName,
        maxRows = DEFAULT_MAX_ROWS,
        compareVersions = true,
      } = args as { objectType?: string; objectName?: string; maxRows?: number; compareVersions?: boolean };
      if (!ctx.data) {
        throw new Error(
          'nova-spau: this ARC-1 host offers no table reads for extensions (ctx.data); nothing was read.',
        );
      }
      const where = [
        ...(objectType ? [{ field: 'OBJ_TYPE', op: '=', value: objectType.toUpperCase() }] : []),
        ...(objectName ? [{ field: 'OBJ_NAME', op: '=', value: objectName.toUpperCase() }] : []),
      ];
      // No `OPERATION <> 'NOTE'` filter: note rows are kept and split client-side.
      const table = await ctx.data.tableQuery('SMODILOG', {
        columns: [...SMODILOG_COLUMNS],
        ...(where.length > 0 ? { where } : {}),
        maxRows,
      });
      const inventory = buildInventory(table.rows);

      const evidenceByObject = new Map<InventoryObject, TargetEvidence[]>();
      const seen = new Map<string, TargetEvidence>();
      let skippedTargets = 0;
      for (const object of inventory.objects) {
        const list: TargetEvidence[] = [];
        const base = objectInput(object);
        for (const entry of object.entries) {
          const target = versionTargetOf(entry);
          if (!target || !compareVersions) continue;
          const key = targetKey(target);
          const known = seen.get(key);
          if (known) {
            if (!list.includes(known)) list.push(known);
            continue;
          }
          if (seen.size >= MAX_VERSION_TARGETS) {
            skippedTargets++;
            continue;
          }
          let evidence: TargetEvidence;
          try {
            const read = await readTarget(ctx, target);
            evidence = {
              target,
              versions: read.revisions.length,
              deltaReconstructable: deltaBase(read.revisions).reconstructable,
              ...(read.comparison ? { comparison: read.comparison } : {}),
              result: classifyEntry({
                ...base,
                revisions: read.revisions,
                ...(read.comparison ? { comparison: read.comparison } : {}),
              }),
            };
          } catch (error) {
            // Missing evidence never becomes a reset: classify without versions.
            evidence = {
              target,
              error: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300),
              result: classifyEntry(base),
            };
          }
          seen.set(key, evidence);
          list.push(evidence);
        }
        evidenceByObject.set(object, list);
      }

      const objects = inventory.objects.map((object) => {
        const evidence = evidenceByObject.get(object) ?? [];
        return {
          objType: object.objType,
          objName: object.objName,
          origins: object.origins,
          ...(object.notes.length > 0 ? { notes: object.notes } : {}),
          ...classifyObject(object, evidence),
          entries: object.entries.map((e) => ({
            subType: e.subType,
            subName: e.subName,
            ...(e.subComponent ? { owner: e.subOwner, component: e.subComponent } : {}),
            ...(e.subNamePaddingLost ? { subNamePaddingLost: true } : {}),
            operation: e.operation,
            ...(e.noteNumber ? { note: e.noteNumber } : {}),
            modUser: e.modUser,
            modDate: e.modDate,
          })),
          ...(evidence.length > 0
            ? {
                versions: evidence.map((e) => ({
                  ...e.target,
                  ...(e.versions !== undefined ? { versions: e.versions } : {}),
                  ...(e.deltaReconstructable !== undefined ? { deltaReconstructable: e.deltaReconstructable } : {}),
                  ...(e.comparison ? { sourceEqualsSap: e.comparison.equal } : {}),
                  ...(e.error ? { error: e.error } : {}),
                  rule: e.result.rule,
                })),
              }
            : {}),
        };
      });
      const byClassification: Record<string, number> = {};
      for (const o of objects) byClassification[o.classification] = (byClassification[o.classification] ?? 0) + 1;
      const rowsCapped = table.rows.length >= maxRows;
      ctx.logger.info('nova-spau modifications', { rows: table.rows.length, objects: objects.length });

      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(
              {
                operation: 'modifications',
                readOnly: true,
                source: 'SMODILOG',
                rows: inventory.totalRows,
                modifications: inventory.modifications.length,
                noteCorrections: inventory.noteCorrections.length,
                ...(rowsCapped
                  ? { truncated: true, warning: `The row cap ${maxRows} was reached: the inventory may be incomplete.` }
                  : {}),
                versionsCompared: compareVersions,
                ...(skippedTargets > 0
                  ? {
                      versionTargetsSkipped: skippedTargets,
                      versionWarning: `Only ${MAX_VERSION_TARGETS} sources were compared; narrow with objectName for the rest.`,
                    }
                  : {}),
                byClassification,
                objects,
                rules:
                  'R1 conflict (modification and note on one object, or a customer version followed by a newer SAP version) ' +
                  'comes first; R2 reset candidate only when the current source equals the newest version authored by SAP; ' +
                  'R3 note without proven link = adopt, not verified; R4 note with link = adopt; R5 modification with an SAP ' +
                  'base = adjust; R6 otherwise review. The most cautious part decides an object.',
                decisions:
                  'Evidence, not a decision: SPAU adjustments, resets (SE95) and note handling (SNOTE) stay with a person.',
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  });
}
