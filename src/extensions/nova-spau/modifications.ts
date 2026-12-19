// nova-spau extension — modification inventory and deterministic SPAU classification (ADR-0013).
//
// Pure functions over data ARC-1 already reads: SMODILOG rows (core TABLE_QUERY through
// ctx.data.tableQuery), the object's version list and version sources (ADT revisions). Nothing here
// reads, writes or decides anything on SAP: the classification is evidence for a person, who keeps
// every SPAU decision. Written for the fork (decision 36 of the PO); no text or code of other
// projects is reused.

import { createHash } from 'node:crypto';

/** SMODILOG columns the inventory reads. Field semantics are a live check (docs_page/nova-spau.md). */
export const SMODILOG_COLUMNS = [
  'OBJ_TYPE',
  'OBJ_NAME',
  'SUB_TYPE',
  'SUB_NAME',
  'INT_TYPE',
  'INT_NAME',
  'OPERATION',
  'MOD_USER',
  'MOD_DATE',
] as const;

/** Width of the owner part of a composite SUB_NAME (class name padded with blanks, then the component). */
export const SUB_NAME_OWNER_WIDTH = 30;

export interface SplitSubName {
  owner: string;
  component?: string;
  /** The blank padding was collapsed in transit; the split used the first blank run instead. */
  paddingLost?: true;
}

/**
 * Split a composite SUB_NAME: the owner fills the first 30 characters (padded with blanks), the
 * component follows. A name of at most 30 characters is a plain name. Trimming before the split would
 * glue owner and component together, so the raw value is used.
 */
export function splitPaddedSubName(raw: string): SplitSubName {
  const value = raw.replace(/\s+$/, '');
  if (value.length > SUB_NAME_OWNER_WIDTH) {
    const owner = value.slice(0, SUB_NAME_OWNER_WIDTH).trim();
    const component = value.slice(SUB_NAME_OWNER_WIDTH).trim();
    return component ? { owner, component } : { owner };
  }
  const collapsed = /^(\S+)\s+(\S+)$/.exec(value.trim());
  if (collapsed?.[1] && collapsed[2]) return { owner: collapsed[1], component: collapsed[2], paddingLost: true };
  return { owner: value.trim() };
}

export type AdtClassInclude = 'main' | 'definitions' | 'implementations' | 'macros' | 'testclasses';

export interface ClassIncludeRef {
  className: string;
  adtInclude: AdtClassInclude;
  /** CMnnn: a method include; its source lives in the ADT `main` include. */
  methodInclude?: string;
}

// The class pool include suffixes. CCIMP holds the LOCAL class implementations: ADT calls it
// `includes/implementations`, which is not the global class's method implementations.
const CLASS_INCLUDE_SUFFIX: Record<string, AdtClassInclude> = {
  CCIMP: 'implementations',
  CCDEF: 'definitions',
  CCMAC: 'macros',
  CCAU: 'testclasses',
  CU: 'main',
  CO: 'main',
  CI: 'main',
  CP: 'main',
};

/** Map a class-pool include name (class name padded with `=` to 30, then the suffix) to its ADT include. */
export function classIncludeOf(includeName: string): ClassIncludeRef | undefined {
  const name = includeName.trim().toUpperCase();
  if (name.length <= SUB_NAME_OWNER_WIDTH) return undefined;
  const head = name.slice(0, SUB_NAME_OWNER_WIDTH);
  const suffix = name.slice(SUB_NAME_OWNER_WIDTH);
  if (!head.includes('=') && !/^CC|^C[UOIP]$|^CM[0-9A-Z]{3}$/.test(suffix)) return undefined;
  const className = head.replace(/=+$/, '');
  if (!className || className.includes('=')) return undefined;
  if (/^CM[0-9A-Z]{3}$/.test(suffix)) return { className, adtInclude: 'main', methodInclude: suffix };
  const adtInclude = CLASS_INCLUDE_SUFFIX[suffix];
  return adtInclude ? { className, adtInclude } : undefined;
}

export type Origin = 'modification' | 'note';

export interface ModificationEntry {
  objType: string;
  objName: string;
  subType: string;
  /** SUB_NAME as read (trailing blanks removed). */
  subName: string;
  subOwner: string;
  subComponent?: string;
  subNamePaddingLost?: true;
  intType: string;
  intName: string;
  /** OPERATION as read (trimmed, upper case); may be blank. */
  operation: string;
  isNote: boolean;
  /** For NOTE rows: INT_NAME without leading zeros, when numeric. */
  noteNumber?: string;
  modUser: string;
  modDate: string;
}

const cell = (row: Record<string, string | undefined>, key: string) => String(row[key] ?? '');

/** Parse one SMODILOG row. A row without OBJ_NAME is refused, never skipped. */
export function parseSmodilogRow(row: Record<string, string | undefined>): ModificationEntry {
  const objName = cell(row, 'OBJ_NAME').trim().toUpperCase();
  if (!objName) throw new Error('nova-spau: SMODILOG row without OBJ_NAME; inventory refused.');
  const rawSub = cell(row, 'SUB_NAME').toUpperCase();
  const split = splitPaddedSubName(rawSub);
  const operation = cell(row, 'OPERATION').trim().toUpperCase();
  const isNote = operation === 'NOTE';
  const intName = cell(row, 'INT_NAME').trim().toUpperCase();
  const noteNumber = isNote && /^[0-9]+$/.test(intName) ? intName.replace(/^0+(?=.)/, '') : undefined;
  return {
    objType: cell(row, 'OBJ_TYPE').trim().toUpperCase(),
    objName,
    subType: cell(row, 'SUB_TYPE').trim().toUpperCase(),
    subName: rawSub.replace(/\s+$/, ''),
    subOwner: split.owner,
    ...(split.component ? { subComponent: split.component } : {}),
    ...(split.paddingLost ? { subNamePaddingLost: true as const } : {}),
    intType: cell(row, 'INT_TYPE').trim().toUpperCase(),
    intName,
    operation,
    isNote,
    ...(noteNumber ? { noteNumber } : {}),
    modUser: cell(row, 'MOD_USER').trim(),
    modDate: cell(row, 'MOD_DATE').trim(),
  };
}

export interface InventoryObject {
  objType: string;
  objName: string;
  origins: Origin[];
  notes: string[];
  entries: ModificationEntry[];
}

export interface Inventory {
  totalRows: number;
  /** Rows whose OPERATION is not NOTE (a blank OPERATION counts here). */
  modifications: ModificationEntry[];
  /** Rows with OPERATION = NOTE: note corrections, kept and counted, never dropped. */
  noteCorrections: ModificationEntry[];
  objects: InventoryObject[];
}

/**
 * Build the inventory. The NOTE split is done here, not with an SQL `OPERATION <> 'NOTE'` filter:
 * such a filter also loses rows whose OPERATION is NULL on the database, and it hides the note rows
 * that the classification needs.
 */
export function buildInventory(rows: readonly Record<string, string | undefined>[]): Inventory {
  const entries = rows.map(parseSmodilogRow);
  const byObject = new Map<string, InventoryObject>();
  for (const entry of entries) {
    const key = `${entry.objType}\u0000${entry.objName}`;
    let object = byObject.get(key);
    if (!object) {
      object = { objType: entry.objType, objName: entry.objName, origins: [], notes: [], entries: [] };
      byObject.set(key, object);
    }
    object.entries.push(entry);
    const origin: Origin = entry.isNote ? 'note' : 'modification';
    if (!object.origins.includes(origin)) object.origins.push(origin);
    if (entry.noteNumber && !object.notes.includes(entry.noteNumber)) object.notes.push(entry.noteNumber);
  }
  const objects = [...byObject.values()].map((o) => ({
    ...o,
    origins: [...o.origins].sort(),
    notes: [...o.notes].sort(),
  }));
  objects.sort((a, b) => a.objType.localeCompare(b.objType) || a.objName.localeCompare(b.objName));
  return {
    totalRows: entries.length,
    modifications: entries.filter((e) => !e.isNote),
    noteCorrections: entries.filter((e) => e.isNote),
    objects,
  };
}

export interface VersionTarget {
  type: 'PROG' | 'INCL' | 'CLAS' | 'FUNC';
  name: string;
  include?: AdtClassInclude;
  group?: string;
}

/** Which ADT version list holds the source of an entry; undefined when there is none (no guess). */
export function versionTargetOf(entry: ModificationEntry): VersionTarget | undefined {
  if (entry.subType === 'METH' && entry.subComponent) {
    return { type: 'CLAS', name: entry.subOwner, include: 'main' };
  }
  if (entry.subType === 'REPS') {
    const classInclude = classIncludeOf(entry.subName);
    if (classInclude) return { type: 'CLAS', name: classInclude.className, include: classInclude.adtInclude };
    if (!entry.subName) return undefined;
    if (entry.subName === entry.objName && entry.objType === 'PROG') return { type: 'PROG', name: entry.subName };
    return { type: 'INCL', name: entry.subName };
  }
  if (entry.subType === 'FUNC' && entry.objType === 'FUGR' && entry.subName) {
    return { type: 'FUNC', name: entry.subName, group: entry.objName };
  }
  return undefined;
}

export interface RevisionRef {
  author: string;
  timestamp: string;
  uri: string;
}

const isSap = (r: RevisionRef) => r.author.trim().toUpperCase() === 'SAP';
const byTime = (a: RevisionRef, b: RevisionRef) =>
  a.timestamp.localeCompare(b.timestamp) || a.uri.localeCompare(b.uri) || a.author.localeCompare(b.author);

export type DeltaBase =
  | { reconstructable: true; baseUri: string; baseTimestamp: string }
  | { reconstructable: false; reason: string };

/**
 * The customer delta can be reconstructed only against a version whose author is exactly `SAP`
 * (SAP's delivered version). Other users (also DDIC or SAP*) are not SAP's delivery.
 */
export function deltaBase(revisions: readonly RevisionRef[]): DeltaBase {
  const sap = revisions.filter(isSap).sort(byTime);
  const newest = sap[sap.length - 1];
  if (!newest) return { reconstructable: false, reason: 'no version with author "SAP" in the version list' };
  return { reconstructable: true, baseUri: newest.uri, baseTimestamp: newest.timestamp };
}

export interface SourceComparison {
  equal: boolean;
  currentSha256: string;
  sapSha256: string;
}

/** Only line endings and trailing blanks (ABAP line padding) are ignored. */
function canonicalSource(source: string): string {
  return source
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n+$/, '');
}

export function compareSources(current: string, sapVersion: string): SourceComparison {
  const a = canonicalSource(current);
  const b = canonicalSource(sapVersion);
  const hash = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
  return { equal: a === b, currentSha256: hash(a), sapSha256: hash(b) };
}

export type Classification = 'conflict' | 'reset_candidate' | 'adopt_note' | 'adopt_unverified' | 'adjust' | 'review';

export interface ClassifyInput {
  isNote: boolean;
  noteNumber?: string;
  /** A NOTE row in SMODILOG ties this object to the note number. */
  noteLinked?: boolean;
  /** The same object also has an entry of the other origin (modification and note). */
  overlapsOtherOrigin?: boolean;
  revisions?: readonly RevisionRef[];
  /** Current source compared with the newest SAP-authored version. */
  comparison?: SourceComparison;
}

export interface ClassifyResult {
  classification: Classification;
  rule: 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6';
  reasons: string[];
  decision: 'person';
}

const result = (classification: Classification, rule: ClassifyResult['rule'], reasons: string[]): ClassifyResult => ({
  classification,
  rule,
  reasons,
  decision: 'person',
});

/**
 * Deterministic classification, rules in order (the first that applies wins):
 *  R1 conflict — a manual modification and a note on the same object, or (for a modification) a
 *     customer version followed by a newer SAP version: both sides changed. Checked before anything.
 *  R2 reset_candidate — ONLY with proof: the current source equals the newest SAP-authored version.
 *  R3 adopt_unverified — a note whose link to this object is not proven by SMODILOG.
 *  R4 adopt_note — a note with a proven link.
 *  R5 adjust — a modification whose delta can be reconstructed (an SAP-authored base exists).
 *  R6 review — everything else (no SAP base, missing evidence).
 * The agent reasons on top of this result; it never replaces it, and a person decides.
 */
export function classifyEntry(input: ClassifyInput): ClassifyResult {
  const revisions = [...(input.revisions ?? [])].sort(byTime);
  const base = deltaBase(revisions);

  if (input.overlapsOtherOrigin) {
    return result('conflict', 'R1', ['the object has both a manual modification and a note correction']);
  }
  if (!input.isNote) {
    const firstCustomer = revisions.findIndex((r) => !isSap(r));
    if (firstCustomer >= 0 && revisions.slice(firstCustomer + 1).some(isSap)) {
      return result('conflict', 'R1', ['a customer version is followed by a newer SAP version: both sides changed']);
    }
  }
  if (base.reconstructable && input.comparison?.equal === true) {
    return result('reset_candidate', 'R2', [
      `the current source equals the SAP version of ${base.baseTimestamp} (sha256 ${input.comparison.sapSha256})`,
    ]);
  }
  const noReset = !base.reconstructable
    ? base.reason
    : input.comparison
      ? 'the current source differs from the newest SAP version'
      : 'the sources were not compared';
  if (input.isNote) {
    if (!input.noteLinked) {
      return result('adopt_unverified', 'R3', [
        `note ${input.noteNumber ?? '(no number)'}: no SMODILOG note row ties it to this object`,
        `no reset: ${noReset}`,
      ]);
    }
    return result('adopt_note', 'R4', [
      `note ${input.noteNumber ?? ''} is recorded for this object`,
      `no reset: ${noReset}`,
    ]);
  }
  if (base.reconstructable) {
    return result('adjust', 'R5', [`the delta can be rebuilt against the SAP version of ${base.baseTimestamp}`]);
  }
  return result('review', 'R6', [`the delta cannot be rebuilt: ${base.reason}`]);
}
