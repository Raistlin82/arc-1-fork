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
  type ClassifyInput,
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

/** What was read for one source, shared by every object that maps to it (classified per object). */
export interface TargetRead {
  target: VersionTarget;
  revisions: RevisionRef[];
  historyComplete: boolean;
  comparison?: SourceComparison;
  /** Why no comparison was made, when there is none. */
  note?: string;
  error?: string;
}

interface Evidence {
  read: TargetRead;
  result: ClassifyResult;
}

function targetKey(t: VersionTarget): string {
  return [t.type, t.name, t.include ?? '', t.group ?? ''].join('|');
}

const short = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300);

/** The ACTIVE source, read directly: never taken from the version list (its newest entry can be a
 *  released snapshot newer than the active timestamp, or the inactive draft). */
async function readActiveSource(ctx: ToolContext, target: VersionTarget): Promise<string> {
  const active = { version: 'active' as const };
  switch (target.type) {
    case 'PROG':
      return (await ctx.client.getProgram(target.name, active)).source;
    case 'INCL':
      return (await ctx.client.getInclude(target.name, active)).source;
    case 'CLAS':
      return target.include && target.include !== 'main'
        ? (await ctx.client.getClassInclude(target.name, target.include, active)).source
        : (await ctx.client.getClass(target.name, undefined, active)).source;
    case 'FUNC':
      return (await ctx.client.getFunction(target.group ?? '', target.name, active)).source;
  }
}

async function readTarget(ctx: ToolContext, target: VersionTarget): Promise<TargetRead> {
  let list: Awaited<ReturnType<ToolContext['client']['getRevisions']>>;
  try {
    list = await ctx.client.getRevisions(target.type, target.name, {
      ...(target.include ? { include: target.include } : {}),
      ...(target.group ? { group: target.group } : {}),
    });
  } catch (error) {
    return { target, revisions: [], historyComplete: false, error: short(error) };
  }
  const revisions = list.revisions.map((r) => ({ id: r.id, author: r.author, timestamp: r.timestamp, uri: r.uri }));
  const historyComplete = list.historyComplete !== false;
  const read: TargetRead = { target, revisions, historyComplete };
  if (!historyComplete) return { ...read, note: 'the version history is incomplete (more pages): no comparison' };
  const base = deltaBase(revisions);
  if (!base.reconstructable) return read;
  try {
    const [sapSource, activeSource] = await Promise.all([
      ctx.client.getRevisionSource(base.baseUri),
      readActiveSource(ctx, target),
    ]);
    return { ...read, comparison: compareSources(activeSource, sapSource) };
  } catch (error) {
    return { ...read, error: short(error) };
  }
}

function objectInput(object: InventoryObject): ClassifyInput {
  return {
    isNote: !object.origins.includes('modification'),
    ...(object.notes.length > 0 ? { noteNumber: object.notes.join(', ') } : {}),
    noteLinked: object.notes.length > 0,
    overlapsOtherOrigin: object.origins.length > 1,
  };
}

/** Classify one source for one object; an incomplete inventory or history never allows a reset. */
function classifyRead(object: InventoryObject, read: TargetRead, allowReset: boolean): ClassifyResult {
  const input = objectInput(object);
  if (read.error || !read.historyComplete) return classifyEntry(input);
  return classifyEntry({
    ...input,
    revisions: read.revisions,
    ...(read.comparison && allowReset ? { comparison: read.comparison } : {}),
  });
}

function mostCautious(results: ClassifyResult[]): ClassifyResult {
  const worst = [...results].sort((a, b) => CAUTION.indexOf(a.classification) - CAUTION.indexOf(b.classification))[0];
  if (!worst) throw new Error('nova-spau: no classification');
  return worst;
}

export function createModificationsTool(): PluginToolDefinition {
  return defineTool({
    name: MODIFICATIONS_TOOL,
    description:
      'Inventory of the modifications of SAP objects recorded in SMODILOG (manual modifications and note corrections), ' +
      'with a deterministic SPAU classification per object (rules R1-R6: conflict, reset candidate only with proof that ' +
      'the ACTIVE source equals the SAP version, adopt note, adopt not verified, adjust, review). Read only: never adjusts, ' +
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

      const rowsCapped = table.rows.length >= maxRows;
      // A capped read is an arbitrary subset (TABLE_QUERY has no order): an object may have lost rows,
      // so no reset is allowed and every object is marked incomplete.
      const allowReset = !rowsCapped;

      const reads = new Map<string, TargetRead>();
      let skippedTargets = 0;
      const objects = [];
      for (const object of inventory.objects) {
        const evidence: Evidence[] = [];
        let unevaluatedParts = 0;
        for (const entry of object.entries) {
          const target = compareVersions ? versionTargetOf(entry) : undefined;
          if (!target) {
            unevaluatedParts++;
            continue;
          }
          const key = targetKey(target);
          let read = reads.get(key);
          if (!read) {
            if (reads.size >= MAX_VERSION_TARGETS) {
              skippedTargets++;
              unevaluatedParts++;
              continue;
            }
            read = await readTarget(ctx, target);
            reads.set(key, read);
          }
          if (!evidence.some((e) => e.read === read)) {
            evidence.push({ read, result: classifyRead(object, read, allowReset) });
          }
        }
        const results = evidence.map((e) => e.result);
        // A part that was not evaluated counts with the object-level rules (never a reset).
        if (unevaluatedParts > 0 || results.length === 0) results.push(classifyEntry(objectInput(object)));
        const decided = mostCautious(results);
        objects.push({
          objType: object.objType,
          objName: object.objName,
          origins: object.origins,
          ...(object.notes.length > 0 ? { notes: object.notes } : {}),
          classification: decided.classification,
          rule: decided.rule,
          reasons: decided.reasons,
          ...(unevaluatedParts > 0 ? { unevaluatedParts } : {}),
          ...(rowsCapped ? { incomplete: true } : {}),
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
                versions: evidence.map(({ read, result }) => ({
                  ...read.target,
                  versions: read.revisions.length,
                  deltaReconstructable: deltaBase(read.revisions).reconstructable,
                  ...(read.historyComplete ? {} : { historyIncomplete: true }),
                  ...(read.comparison ? { activeEqualsSap: read.comparison.equal } : {}),
                  ...(read.note ? { note: read.note } : {}),
                  ...(read.error ? { error: read.error } : {}),
                  rule: result.rule,
                })),
              }
            : {}),
        });
      }
      const byClassification: Record<string, number> = {};
      for (const o of objects) byClassification[o.classification] = (byClassification[o.classification] ?? 0) + 1;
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
                  ? {
                      truncated: true,
                      warning: `The row cap ${maxRows} was reached: the inventory may be incomplete, so no object is a reset candidate. Narrow with objectName.`,
                    }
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
                  'comes first; R2 reset candidate only when the active source equals the newest stored version authored by SAP ' +
                  '(never with a capped inventory, an incomplete history or a failed read); ' +
                  'R3 note rows without a note number = adopt, not verified; R4 note with number = adopt; R5 modification with an SAP ' +
                  'base = adjust; R6 otherwise review. The most cautious part decides an object; parts without version evidence count ' +
                  'with the object-level rules.',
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
