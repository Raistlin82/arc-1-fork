// nova-object-writer extension — line-oriented compare and three-way merge of `nova-object/1`
// documents (ADR-0014). Pure computation: no SAP call.
//
// Each document section becomes a list of text lines:
//   - HEADER / ADM (one structure): one line per component, `NAME=<json value>` (sorted), so two
//     sides that change different header attributes merge cleanly;
//   - tables: one line per row, the row as compact JSON with sorted keys (FIELDS/CONTAINERS keep
//     their order; the GUI-status tables are sorted, their order carries no meaning);
//   - FLOW_LOGIC: the flow-logic lines themselves.
// The merge is the classic diff3 over those lines, section by section. Changes of both sides that
// touch the same or adjacent base lines are a conflict unless both sides made the identical change.
// Nova (or a person) resolves conflicts; this module never picks a side.

import {
  CUAD_SECTIONS,
  canonicalDocument,
  type DataRecord,
  DOCUMENT_FORMAT,
  DYNP_SECTIONS,
  documentSchema,
  type NovaObjectDocument,
  STRUCTURE_SECTIONS,
} from './contract.js';

/** Largest LCS table (base lines × side lines after trimming common prefix/suffix). */
export const MAX_LCS_CELLS = 16_000_000;

export function sectionsOf(type: NovaObjectDocument['type']): readonly string[] {
  return type === 'DYNP' ? DYNP_SECTIONS : CUAD_SECTIONS;
}

/** Section → text lines (see the module comment). */
export function sectionLines(doc: NovaObjectDocument, section: string): string[] {
  const value = (doc.data as Record<string, unknown>)[section];
  if (section === 'FLOW_LOGIC') return [...(value as string[])];
  if (STRUCTURE_SECTIONS.has(section)) {
    const r = value as DataRecord;
    return Object.keys(r)
      .sort()
      .map((k) => `${k}=${JSON.stringify(r[k])}`);
  }
  return (value as DataRecord[]).map((row) => JSON.stringify(row));
}

/** Text lines → section value; throws on a line that is not in the section's line format. */
export function linesToSection(section: string, lines: readonly string[]): unknown {
  if (section === 'FLOW_LOGIC') return [...lines];
  if (STRUCTURE_SECTIONS.has(section)) {
    const r: Record<string, unknown> = {};
    for (const line of lines) {
      const eq = line.indexOf('=');
      if (eq <= 0) throw new Error(`${section}: '${line.slice(0, 80)}' is not NAME=<json value>.`);
      r[line.slice(0, eq)] = JSON.parse(line.slice(eq + 1));
    }
    return r;
  }
  return lines.map((line) => {
    const row = JSON.parse(line) as unknown;
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`${section}: a row is not an object.`);
    return row;
  });
}

// ── diff ────────────────────────────────────────────────────────────────────────────────────────

interface Hunk {
  /** Base range [baseStart, baseEnd) replaced by side range [sideStart, sideEnd). */
  baseStart: number;
  baseEnd: number;
  sideStart: number;
  sideEnd: number;
}

/** Hunks that turn `base` into `side`, from a longest common subsequence. */
export function diffHunks(base: readonly string[], side: readonly string[]): Hunk[] {
  let pre = 0;
  while (pre < base.length && pre < side.length && base[pre] === side[pre]) pre++;
  let suf = 0;
  while (
    suf < base.length - pre &&
    suf < side.length - pre &&
    base[base.length - 1 - suf] === side[side.length - 1 - suf]
  )
    suf++;
  const a = base.slice(pre, base.length - suf);
  const b = side.slice(pre, side.length - suf);
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  if ((n + 1) * (m + 1) > MAX_LCS_CELLS) {
    throw new Error(`Section too large to compare (${n} × ${m} changed lines).`);
  }
  // lcs[i][j] = LCS length of a[i..] and b[j..]
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] =
        a[i] === b[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  let hi = 0;
  let hj = 0;
  const flush = () => {
    if (i > hi || j > hj) hunks.push({ baseStart: pre + hi, baseEnd: pre + i, sideStart: pre + hj, sideEnd: pre + j });
  };
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      flush();
      i++;
      j++;
      hi = i;
      hj = j;
    } else if (j >= m || (i < n && lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) {
      i++;
    } else {
      j++;
    }
  }
  flush();
  return hunks;
}

// ── three-way merge ─────────────────────────────────────────────────────────────────────────────

export interface Conflict {
  section: string;
  /** First base line (0-based) of the conflicting region. */
  baseLine: number;
  base: string[];
  source: string[];
  target: string[];
}

export interface LineMergeResult {
  lines: string[];
  conflicts: Omit<Conflict, 'section'>[];
}

/** diff3: merge `source` and `target`, both derived from `base`. Never chooses a side in a conflict. */
export function mergeLines(
  base: readonly string[],
  source: readonly string[],
  target: readonly string[],
): LineMergeResult {
  const tagged = [
    ...diffHunks(base, source).map((h) => ({ ...h, side: 'source' as const })),
    ...diffHunks(base, target).map((h) => ({ ...h, side: 'target' as const })),
  ].sort((x, y) => x.baseStart - y.baseStart || x.baseEnd - y.baseEnd);

  const out: string[] = [];
  const conflicts: LineMergeResult['conflicts'] = [];
  let cursor = 0;
  let k = 0;
  while (k < tagged.length) {
    // Group hunks whose base ranges overlap or touch (adjacent changes are treated as one region).
    const group = [tagged[k]];
    let regionStart = tagged[k].baseStart;
    let regionEnd = tagged[k].baseEnd;
    k++;
    while (k < tagged.length && tagged[k].baseStart <= regionEnd) {
      regionEnd = Math.max(regionEnd, tagged[k].baseEnd);
      regionStart = Math.min(regionStart, tagged[k].baseStart);
      group.push(tagged[k]);
      k++;
    }
    out.push(...base.slice(cursor, regionStart));
    const content = (side: 'source' | 'target', lines: readonly string[]): string[] => {
      const hs = group.filter((h) => h.side === side);
      if (hs.length === 0) return base.slice(regionStart, regionEnd);
      const first = hs[0];
      const last = hs[hs.length - 1];
      return lines.slice(first.sideStart - (first.baseStart - regionStart), last.sideEnd + (regionEnd - last.baseEnd));
    };
    const s = content('source', source);
    const t = content('target', target);
    const sourceChanged = group.some((h) => h.side === 'source');
    const targetChanged = group.some((h) => h.side === 'target');
    if (!targetChanged) out.push(...s);
    else if (!sourceChanged) out.push(...t);
    else if (s.length === t.length && s.every((line, idx) => line === t[idx])) out.push(...s);
    else conflicts.push({ baseLine: regionStart, base: base.slice(regionStart, regionEnd), source: s, target: t });
    cursor = regionEnd;
  }
  out.push(...base.slice(cursor));
  return { lines: out, conflicts };
}

function assertSameObject(docs: NovaObjectDocument[]): void {
  const id = (d: NovaObjectDocument) => `${d.type} ${d.program}${d.type === 'DYNP' ? ` ${d.screen}` : ''}`;
  const ids = new Set(docs.map(id));
  if (ids.size > 1) throw new Error(`The documents describe different objects: ${[...ids].join(' / ')}.`);
}

export interface SectionDiff {
  section: string;
  removed: string[];
  added: string[];
}

/** Two-way compare: per section, the lines only in `left` (removed) and only in `right` (added). */
export function compareDocuments(left: NovaObjectDocument, right: NovaObjectDocument): SectionDiff[] {
  assertSameObject([left, right]);
  const diffs: SectionDiff[] = [];
  for (const section of sectionsOf(left.type)) {
    const l = sectionLines(left, section);
    const r = sectionLines(right, section);
    const hunks = diffHunks(l, r);
    if (hunks.length === 0) continue;
    diffs.push({
      section,
      removed: hunks.flatMap((h) => l.slice(h.baseStart, h.baseEnd)),
      added: hunks.flatMap((h) => r.slice(h.sideStart, h.sideEnd)),
    });
  }
  return diffs;
}

export interface MergeResult {
  /** The merged document when there is no conflict; otherwise absent. */
  merged?: NovaObjectDocument;
  conflicts: Conflict[];
}

/** Three-way merge of the ECC `source` change into the S/4 `target`, both derived from `base`. */
export function mergeDocuments(
  base: NovaObjectDocument,
  source: NovaObjectDocument,
  target: NovaObjectDocument,
): MergeResult {
  assertSameObject([base, source, target]);
  const conflicts: Conflict[] = [];
  const data: Record<string, unknown> = {};
  for (const section of sectionsOf(base.type)) {
    const r = mergeLines(sectionLines(base, section), sectionLines(source, section), sectionLines(target, section));
    for (const c of r.conflicts) conflicts.push({ section, ...c });
    data[section] = linesToSection(section, r.lines);
  }
  if (conflicts.length > 0) return { conflicts };
  const candidate = {
    format: DOCUMENT_FORMAT,
    type: base.type,
    program: base.program,
    ...(base.type === 'DYNP' ? { screen: base.screen } : {}),
    data,
  };
  const parsed = documentSchema.safeParse(candidate);
  if (!parsed.success) throw new Error('The merged document is not a valid nova-object/1 document.');
  return { merged: canonicalDocument(parsed.data), conflicts: [] };
}
