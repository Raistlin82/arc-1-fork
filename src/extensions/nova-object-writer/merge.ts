// nova-object-writer extension — three-way merge of DDIC view definitions (no SAP call).
//
// Nova keeps a view in both systems (double maintenance without retrofit). When the ECC original
// changed after the copy and the S/4HANA copy was adjusted (e.g. for an ATC readiness finding),
// the two changes are merged against their common ancestor:
//   base     = the definition both sides started from (the ECC version copied to S/4HANA),
//   current  = the S/4HANA definition now (possibly adjusted),
//   incoming = the new ECC definition.
// Scalars merge by value; fields by view-field name; joins by their full tuple. Base tables and
// selection conditions merge as whole ordered sections: their order carries meaning (primary table;
// AND/OR connectors to the next condition), so entry-wise merging could silently change the logic.
// A change on one side wins; the same change on both sides is taken once; different changes, or a
// change on one side and a removal on the other, are conflicts. Conflicting entries keep `current`.

import { canonicalView, type ViewDefinition, viewProblems } from './contract.js';

export interface MergeConflict {
  section:
    | 'kind'
    | 'description'
    | 'maintenanceStatus'
    | 'deliveryClass'
    | 'baseTables'
    | 'fields'
    | 'joins'
    | 'selections';
  key: string;
  base?: unknown;
  current?: unknown;
  incoming?: unknown;
}

export interface MergeResult {
  merged: ViewDefinition;
  /** Consistency problems of the inputs (e.g. duplicate field names, which the merge collapses). */
  inputProblems: { base: string[]; current: string[]; incoming: string[] };
  conflicts: MergeConflict[];
  /** Consistency problems of the merged definition (e.g. key fields no longer first). */
  problems: string[];
  clean: boolean;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function mergeScalar<T>(
  section: MergeConflict['section'],
  base: T,
  current: T,
  incoming: T,
  conflicts: MergeConflict[],
): T {
  if (same(current, incoming) || same(incoming, base)) return current;
  if (same(current, base)) return incoming;
  conflicts.push({ section, key: section, base, current, incoming });
  return current;
}

/**
 * Keyed three-way merge of a list. Order: the `current` order, then entries added only by `incoming`
 * in their incoming order.
 */
function mergeKeyed<T>(
  section: MergeConflict['section'],
  keyOf: (item: T) => string,
  base: readonly T[],
  current: readonly T[],
  incoming: readonly T[],
  conflicts: MergeConflict[],
): T[] {
  const b = new Map(base.map((i) => [keyOf(i), i]));
  const c = new Map(current.map((i) => [keyOf(i), i]));
  const n = new Map(incoming.map((i) => [keyOf(i), i]));
  const out: T[] = [];
  const decide = (key: string): T | undefined => {
    const bi = b.get(key);
    const ci = c.get(key);
    const ni = n.get(key);
    if (same(ci, ni)) return ci; // both equal (also both removed)
    if (same(ni, bi)) return ci; // only current changed (or removed)
    if (same(ci, bi)) return ni; // only incoming changed (or removed)
    conflicts.push({ section, key, base: bi, current: ci, incoming: ni });
    return ci ?? ni; // keep the side that still has it; current first
  };
  for (const key of c.keys()) {
    const v = decide(key);
    if (v !== undefined) out.push(v);
  }
  for (const key of n.keys()) {
    if (c.has(key)) continue;
    const v = decide(key);
    if (v !== undefined) out.push(v);
  }
  // Keys only in base (removed on both sides) are dropped by construction.
  return out;
}

/** Three-way merge of canonical view definitions. Pure: no SAP call, no side effect. */
export function mergeViews(
  baseRaw: ViewDefinition,
  currentRaw: ViewDefinition,
  incomingRaw: ViewDefinition,
): MergeResult {
  const base = canonicalView(baseRaw);
  const current = canonicalView(currentRaw);
  const incoming = canonicalView(incomingRaw);
  const conflicts: MergeConflict[] = [];

  const kind = mergeScalar('kind', base.kind, current.kind, incoming.kind, conflicts);
  const description = mergeScalar(
    'description',
    base.description,
    current.description,
    incoming.description,
    conflicts,
  );
  const maintenanceStatus = mergeScalar(
    'maintenanceStatus',
    base.maintenanceStatus,
    current.maintenanceStatus,
    incoming.maintenanceStatus,
    conflicts,
  );
  const deliveryClass = mergeScalar(
    'deliveryClass',
    base.deliveryClass,
    current.deliveryClass,
    incoming.deliveryClass,
    conflicts,
  );
  const baseTables = mergeScalar('baseTables', base.baseTables, current.baseTables, incoming.baseTables, conflicts);
  const fields = mergeKeyed('fields', (f) => f.name, base.fields, current.fields, incoming.fields, conflicts);
  const joinKey = (j: ViewDefinition['joins'][number]) =>
    `${j.leftTable}-${j.leftField}=${j.rightTable}-${j.rightField}`;
  const joins = mergeKeyed('joins', joinKey, base.joins, current.joins, incoming.joins, conflicts);
  const selections = mergeScalar('selections', base.selections, current.selections, incoming.selections, conflicts);

  const merged: ViewDefinition = canonicalView({
    kind,
    description,
    maintenanceStatus,
    ...(deliveryClass ? { deliveryClass } : {}),
    baseTables,
    fields,
    joins,
    selections,
  });
  const problems = viewProblems(merged);
  const inputProblems = { base: viewProblems(base), current: viewProblems(current), incoming: viewProblems(incoming) };
  const inputsClean = Object.values(inputProblems).every((p) => p.length === 0);
  return {
    merged,
    inputProblems,
    conflicts,
    problems,
    clean: conflicts.length === 0 && problems.length === 0 && inputsClean,
  };
}
