/**
 * Import status of released requests on an ECC/ABAP system (`SAPTransport action=import_status`).
 *
 * Read-only, through the governed TABLE_QUERY data path only (no RFC, no ABAP, no function module):
 *
 * - TPALOG ("DB Buffer for ALOG File"): one row per tp step, filtered here by TARSYSTEM. It is NOT
 *   written by tp: TMS fills it from the ALOG files when the STMS import history is opened or
 *   refreshed, so a missing row never proves that a request was not imported.
 * - TPALOGHDR: the time window already copied into TPALOG (`ENDTIME`) — reported as the point up to
 *   which the absence of evidence means something.
 * - TPSTAT ("Status of tp calls", the import monitor): written by tp in the database of the system
 *   it imports into, so it can show an import that TPALOG does not have yet. It has no system column
 *   on every release, so its rows count as evidence only when the server confirms that the connected
 *   system is the requested target (ARC1_IDE_SYSTEM_ID).
 *
 * Rule (Nova PO decision P16): "imported" only with a main-import step (tp step `I`) whose return
 * code is below 8; 5000+ means the import started and is not finished; anything else is
 * "no evidence up to X" — never "not imported". A read cut at the row cap decides nothing
 * ("incomplete", PO decision 2026-12-17). For a `SID` target the newest main import over all
 * clients decides (PO decision 2026-12-17); callers that know the client pass `SID.CLIENT`. Research: docs/research/2026-12-17-transport-import-status.md.
 */

import type { AdtClient } from './client.js';
import { AdtApiError } from './errors.js';
import { checkTransport } from './safety.js';
import { formatReleaseMoment } from './transport-history.js';

export const IMPORT_STATUS_MAX_IDS = 100;
/** Fixed allowlist: the only tables this action ever reads. */
export const IMPORT_STATUS_TABLES = ['TPALOG', 'TPALOGHDR', 'TPSTAT'] as const;

const ID_CHUNK = 10;
// ~10-30 TPALOG/TPSTAT rows per request and system; 1,000 rows per chunk of 10 requests leaves
// ample room and stays far below the per-call data-preview budget (rows are ~200 bytes of XML).
const ROW_CAP = 1_000;
const HEADER_ROW_CAP = 1_000;
const STEPS_SHOWN = 30;

/** tp step that proves the import of a request's objects (domain TRTPSTEP: "Main Import"). */
const MAIN_IMPORT_STEP = 'I';

const STEP_TEXT: Record<string, string> = {
  I: 'main import',
  i: 'accelerated main import',
  H: 'ABAP Dictionary import',
  h: 'accelerated DDIC import',
  A: 'activation',
  B: 'inactive import',
  G: 'generation',
  R: 'XPRAs',
  V: 'version management',
  v: 'create versions after import',
  w: 'create versions before import',
  '6': 'activate DDIC runtime descriptions (nametabs)',
  M: 'matchcode/enqueue activation',
  N: 'conversion',
  D: 'ADO import',
  L: 'command file import',
  U: 'read request metadata',
  P: 'test import',
  E: 'main export',
  X: 'ADO export',
  '8': 'reset SAP buffers',
  '<': 'forward to follow-on systems',
};

/**
 * `incomplete` (Nova PO decision 2026-12-17): the rows read for this request were cut at the row cap,
 * so a newer main import may be among the rows SAP dropped (the query cannot ORDER BY on 7.50/7.51).
 * Nothing is decided then — neither imported nor failed.
 */
export type ImportStatus = 'imported' | 'failed' | 'in_progress' | 'no_evidence' | 'incomplete';

export interface ImportStep {
  step: string;
  stepText: string;
  returnCode: string;
  /** `YYYY-MM-DDTHH:MM:SS` as recorded by tp/TMS (not converted), or null. */
  at: string | null;
  source: 'TPALOG' | 'TPSTAT';
  /** TPALOG TARSYSTEM as stored (SID, SID.CLI or SID:CLI); absent for TPSTAT. */
  system?: string;
  /** Client of the step: TARSYSTEM suffix or TRCLI (TPALOG), TARCLI (TPSTAT); '' when SAP left it blank. */
  client?: string;
  /** tp call key (TPALOG TPSTAT_KEY / TPSTAT TIMESTAMP): steps of one import run share it. */
  tpKey?: string;
  /** False for a step shown for context that cannot decide the status (client undetermined, TPSTAT
   *  not attributed to the target). */
  decides?: false;
}

export interface RequestImportStatus {
  id: string;
  status: ImportStatus;
  /** Moment of the deciding main-import step, or null. */
  importedAt: string | null;
  /** Return code of the deciding main-import step, or null. */
  returnCode: string | null;
  /** Highest return code (below 5000, without 152) of the steps of the same import run. */
  overallReturnCode: string | null;
  outcome: string;
  /** Table that holds the deciding step, or null for no_evidence. */
  evidence: 'TPALOG' | 'TPSTAT' | null;
  /** False when a row cap cut the steps read for this request. */
  stepsComplete: boolean;
  steps: ImportStep[];
}

export interface ImportStatusResult {
  source: 'tables';
  target: string;
  /** End of the ALOG window copied into TPALOG (TPALOGHDR ENDTIME), or null when unknown. */
  tpalogCachedUntil: string | null;
  /** True when TPSTAT rows count as evidence for `target` (connected system confirmed). */
  tpstatAttributed: boolean;
  tables: Record<(typeof IMPORT_STATUS_TABLES)[number], string>;
  complete: boolean;
  notes: string[];
  requests: RequestImportStatus[];
}

export interface ImportTarget {
  system: string;
  client?: string;
}

/** `SID` or `SID.CLIENT` (upper-case SID starting with a letter, three-digit client). */
export function parseImportTarget(raw: unknown): ImportTarget {
  const value = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  const m = /^([A-Z][A-Z0-9]{2})(?:\.(\d{3}))?$/.exec(value);
  if (!m) {
    throw new Error(
      '"target" is required for import_status: the SID of the system whose import status is read, e.g. "QAS" or "QAS.100".',
    );
  }
  return { system: m[1], ...(m[2] ? { client: m[2] } : {}) };
}

/** How a row relates to the target: it decides, it is only context, or it is about something else. */
export type TargetMatch = 'decides' | 'context' | 'other';

function clientMatch(client: string, target: ImportTarget): TargetMatch {
  if (!target.client) return 'decides';
  const value = client.trim().toUpperCase();
  // A blank client cannot prove an import into the requested client: show it, never decide with it.
  if (!value) return 'context';
  return value === target.client || value === 'ALL' ? 'decides' : 'other';
}

/** SID part of a TPALOG TARSYSTEM (SID, SID.CLI, SID:CLI, SID.ALL), or '' when malformed. */
function tpalogSid(tarsystem: string): string {
  return /^([A-Z0-9]{3})(?:[.:]\w{3})?$/.exec(tarsystem.trim().toUpperCase())?.[1] ?? '';
}

/**
 * Match a TPALOG row against the target. The client comes from the TARSYSTEM suffix (extended
 * transport control) or, without one, from TRCLI; for a `SID.CLIENT` target a row whose client is
 * blank is context only.
 */
export function matchTpalogRow(tarsystem: string, trcli: string, target: ImportTarget): TargetMatch {
  const value = tarsystem.trim().toUpperCase();
  const m = /^([A-Z0-9]{3})(?:[.:](\w{3}))?$/.exec(value);
  if (!m || m[1] !== target.system) return 'other';
  return clientMatch(m[2] ?? trcli, target);
}

/** Kept for callers that only need a yes/no: true when the row decides for the target. */
export function matchesTpalogSystem(tarsystem: string, target: ImportTarget, trcli = ''): boolean {
  return matchTpalogRow(tarsystem, trcli, target) === 'decides';
}

function chunks<T>(values: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size));
  return out;
}

function tstampMoment(raw: string): string | null {
  const d = (raw ?? '').replace(/\D/g, '');
  return d.length >= 14 ? formatReleaseMoment(d.slice(0, 8), d.slice(8, 14)) : null;
}

function rcNumber(rc: string): number | null {
  const v = (rc ?? '').trim();
  if (!/^\d{1,4}$/.test(v)) return null;
  return Number(v);
}

function stepText(step: string): string {
  return STEP_TEXT[step] ?? `tp step ${step || '?'}`;
}

function momentKey(at: string | null): string {
  return at ? at.replace(/\D/g, '') : '';
}

function rcText(rc: number): string {
  if (rc === 0) return 'no errors';
  if (rc <= 4) return 'warnings, all objects transported';
  if (rc <= 7) return 'severe tool warnings, action performed';
  if (rc <= 11) return 'some objects were not transported';
  return 'critical error';
}

type Row = Record<string, string>;

/** Neither evidence table could be read: nothing can be said about any request. */
export class ImportStatusUnavailableError extends Error {}

interface ReadOutcome {
  rows: Row[];
  /** Request ids whose chunk reached the row cap. */
  cut: Set<string>;
  state: string;
}

type Where = Array<{ field: string; op: string; value?: string }>;

/**
 * Read one evidence table for the ids in chunks; an SAP-side refusal degrades to "unavailable".
 * `extraWhere` narrows the rows SAP returns (TPALOG: the target system), so rows of other systems of
 * the transport domain do not count against the row cap.
 */
async function readEvidence(
  client: AdtClient,
  table: 'TPALOG' | 'TPSTAT',
  columns: string[],
  ids: string[],
  extraWhere: Where = [],
): Promise<ReadOutcome> {
  const rows: Row[] = [];
  const cut = new Set<string>();
  try {
    for (const chunk of chunks(ids, ID_CHUNK)) {
      const result = await client.runTableQuery(table, {
        columns,
        where: [{ field: 'TRKORR', op: 'IN', value: chunk.join(',') }, ...extraWhere],
        maxRows: ROW_CAP,
      });
      if (result.rows.length >= ROW_CAP) for (const id of chunk) cut.add(id);
      rows.push(...result.rows);
    }
  } catch (err) {
    // SAP refused the table (no S_TABU_* authorization, table or column missing on this release):
    // report the table as unavailable and decide with the remaining evidence. ARC-1's own gates
    // (safety ceiling, blocklist, data budget) are not AdtApiError and still fail the call.
    if (err instanceof AdtApiError) return { rows: [], cut, state: `unavailable: ${err.message.slice(0, 200)}` };
    throw err;
  }
  return { rows, cut, state: 'read' };
}

async function readCacheEnd(client: AdtClient): Promise<{ until: string | null; state: string; note?: string }> {
  try {
    const { rows } = await client.runTableQuery('TPALOGHDR', {
      columns: ['LISTNAME', 'STARTTIME', 'ENDTIME'],
      maxRows: HEADER_ROW_CAP,
    });
    let max = '';
    for (const r of rows) {
      const end = (r.ENDTIME ?? '').replace(/\D/g, '');
      if (end.length >= 14 && end !== '00000000000000' && end > max) max = end;
    }
    const until = max ? tstampMoment(max) : null;
    const note =
      rows.length === 0
        ? 'TPALOGHDR is empty: the STMS import history was never copied into TPALOG on this system.'
        : rows.length >= HEADER_ROW_CAP
          ? `TPALOGHDR has ${HEADER_ROW_CAP}+ rows; tpalogCachedUntil is the latest end among the rows read.`
          : undefined;
    return { until, state: 'read', ...(note ? { note } : {}) };
  } catch (err) {
    if (err instanceof AdtApiError) return { until: null, state: `unavailable: ${err.message.slice(0, 200)}` };
    throw err;
  }
}

/**
 * Most tp keys checked per cross-check query (IN list), and rows read per query. One row is enough to
 * withdraw attribution; the query asks for one row more than the cap, so a complete answer of exactly
 * the cap is told apart from a cut one (verification 3, A-S1).
 */
const KEY_CHUNK = 10;
const CROSS_CHECK_ROW_CAP = 10;

/**
 * SIDs, other than `configuredSid`, that TPALOG records for the tp calls of the given TPSTAT keys.
 * The main TPALOG read is filtered to the target system, so this separate, bounded query is what
 * still ties a TPSTAT row to the system tp imported into. Rows are checked client-side as well.
 */
async function readContradictingSids(
  client: AdtClient,
  tpKeys: string[],
  configuredSid: string,
): Promise<{ sids: Set<string>; state: string }> {
  const sids = new Set<string>();
  try {
    for (const chunk of chunks(tpKeys, KEY_CHUNK)) {
      const { rows } = await client.runTableQuery('TPALOG', {
        columns: ['TPSTAT_KEY', 'TARSYSTEM'],
        where: [
          { field: 'TPSTAT_KEY', op: 'IN', value: chunk.join(',') },
          { field: 'TARSYSTEM', op: 'NOT LIKE', value: `${configuredSid}%` },
        ],
        maxRows: CROSS_CHECK_ROW_CAP + 1,
      });
      const wanted = new Set(chunk);
      for (const r of rows) {
        const sid = tpalogSid(r.TARSYSTEM ?? '');
        if (wanted.has((r.TPSTAT_KEY ?? '').trim()) && sid && sid !== configuredSid) sids.add(sid);
      }
      // A cut answer without a contradiction proves nothing: a contradicting row may be among those
      // SAP did not return. Like a cut TPALOG read, it must not decide (verification 2, N2).
      if (rows.length > CROSS_CHECK_ROW_CAP && sids.size === 0) {
        return { sids, state: `cut: the TPALOG cross-check returned more than its ${CROSS_CHECK_ROW_CAP}-row cap` };
      }
    }
  } catch (err) {
    if (err instanceof AdtApiError) return { sids, state: `unavailable: ${err.message.slice(0, 200)}` };
    throw err;
  }
  return { sids, state: 'read' };
}

/**
 * Result for a request whose rows were cut at the row cap: never decided (PO decision 2026-12-17).
 * Exported for tests.
 */
export function incompleteImportStatus(
  id: string,
  steps: ImportStep[],
  target: string,
): Omit<RequestImportStatus, 'steps' | 'stepsComplete'> {
  const seen = steps.find((s) => s.step === MAIN_IMPORT_STEP && rcNumber(s.returnCode) !== 152);
  const hint = seen
    ? ` The newest main import among the rows read is ${seen.at ?? 'undated'} with return code ${seen.returnCode.trim() || 'none'} (${seen.source}), but a newer one may be among the rows not read.`
    : '';
  return {
    id,
    status: 'incomplete',
    importedAt: null,
    returnCode: null,
    overallReturnCode: null,
    outcome:
      `Not decided: the steps read for this request on ${target} were cut at ${ROW_CAP} rows.${hint} ` +
      'Ask again with this id alone; if it is still cut, check the import history in STMS.',
    evidence: null,
  };
}

/**
 * Decide the status of one request on the target from its steps (newest first).
 * Exported for tests.
 */
export function decideImportStatus(
  id: string,
  steps: ImportStep[],
  cachedUntil: string | null,
  target: string,
  /** False when TPALOG was not read or its rows were cut for this request: no "up to" claim then. */
  tpalogComplete = true,
): Omit<RequestImportStatus, 'steps' | 'stepsComplete'> {
  // 152 = "tp found nothing to do": it neither proves nor disproves an import.
  const main = steps.filter((s) => s.step === MAIN_IMPORT_STEP && rcNumber(s.returnCode) !== 152);
  const latest = main[0];
  if (!latest) {
    const until = !tpalogComplete
      ? ' (TPALOG was not read in full for this request)'
      : cachedUntil
        ? ` up to ${cachedUntil} (end of the import history copied into TPALOG)`
        : '';
    return {
      id,
      status: 'no_evidence',
      importedAt: null,
      returnCode: null,
      overallReturnCode: null,
      outcome:
        `No evidence of a main import into ${target}${until}. This does not prove the request was not imported: ` +
        'TPALOG is refreshed from the transport logs only when the STMS import history is opened or refreshed.',
      evidence: null,
    };
  }
  const rc = rcNumber(latest.returnCode);
  // Steps of the same tp call: same tp key when SAP recorded one; otherwise every step after the
  // previous main import (DDIC import and activation run before the main import in one call).
  const previous = main[1];
  const sameRun = latest.tpKey
    ? steps.filter((s) => s.tpKey === latest.tpKey)
    : latest.at === null
      ? [latest]
      : steps.filter((s) => {
          const k = momentKey(s.at);
          return k !== '' && (!previous?.at || k > momentKey(previous.at));
        });
  let overall: number | null = null;
  for (const s of sameRun) {
    const n = rcNumber(s.returnCode);
    if (n === null || n === 152 || n >= 5000) continue;
    if (overall === null || n > overall) overall = n;
  }
  const base = {
    id,
    importedAt: latest.at,
    returnCode: latest.returnCode.trim() || null,
    overallReturnCode: overall === null ? null : String(overall).padStart(4, '0'),
    evidence: latest.source,
  };
  if (rc === null) {
    return {
      ...base,
      status: 'in_progress',
      outcome: `Main import into ${target} started (${latest.source}) and has no return code yet.`,
    };
  }
  if (rc >= 5000) {
    return {
      ...base,
      status: 'in_progress',
      outcome: `Main import into ${target} started and is not complete (return code ${latest.returnCode.trim()}).`,
    };
  }
  if (rc < 8) {
    const later =
      overall !== null && overall >= 8
        ? ` A step of the same import ended with return code ${base.overallReturnCode}: check the transport log.`
        : '';
    return {
      ...base,
      status: 'imported',
      outcome: `Imported into ${target}: main import return code ${latest.returnCode.trim()} (${rcText(rc)}).${later}`,
    };
  }
  return {
    ...base,
    status: 'failed',
    outcome: `Import into ${target} attempted: main import return code ${latest.returnCode.trim()} (${rcText(rc)}); not counted as imported.`,
  };
}

/**
 * Read TPALOG/TPALOGHDR/TPSTAT for the given requests and decide their import status on `target`.
 * Callers must have checked the server switch, the scope and the deny actions.
 *
 * @param connectedSystemId SID the server confirms for the connected system (ARC1_IDE_SYSTEM_ID), or ''.
 */
export async function readImportStatus(
  client: AdtClient,
  ids: string[],
  target: ImportTarget,
  connectedSystemId: string,
): Promise<ImportStatusResult> {
  checkTransport(client.safety, '', 'ReadImportStatus', false);
  const targetLabel = target.client ? `${target.system}.${target.client}` : target.system;
  const notes: string[] = [
    'Times are as recorded by tp/TMS on the system read (SAP system time, not converted).',
    'Rule: imported only with a main-import step (I) and return code below 8; 5000+ is an import in progress; anything else is no evidence, never "not imported".',
    target.client
      ? `Only steps for client ${target.client} decide.`
      : `Target is a SID: the newest main import over all clients of ${target.system} decides. Pass SID.CLIENT when the client is known.`,
  ];

  // TARSYSTEM is SID, SID.CLI or SID:CLI: the prefix filter keeps only the target system's rows
  // (the exact client match stays client-side, matchTpalogRow).
  const tpalog = await readEvidence(
    client,
    'TPALOG',
    ['TRKORR', 'TARSYSTEM', 'TRCLI', 'TRSTEP', 'RETCODE', 'TRTIME', 'TPSTAT_KEY'],
    ids,
    [{ field: 'TARSYSTEM', op: 'LIKE', value: `${target.system}%` }],
  );
  const header = await readCacheEnd(client);
  if (header.note) notes.push(header.note);

  const configuredSid = connectedSystemId.trim().toUpperCase();
  const tpstat = await readEvidence(
    client,
    'TPSTAT',
    ['TRKORR', 'TARCLI', 'STEP', 'RETCODE', 'MODDATE', 'MODTIME', 'TIMESTAMP'],
    ids,
  );
  if (tpalog.state !== 'read' && tpstat.state !== 'read') {
    throw new ImportStatusUnavailableError(
      `Neither TPALOG nor TPSTAT is readable on this system (TPALOG ${tpalog.state}; TPSTAT ${tpstat.state}). ` +
        'The SAP user needs display authorization for these tables (S_TABU_DIS/S_TABU_NAM).',
    );
  }
  // Cross-check the configured SID against SAP's own records: a TPSTAT row whose tp key also appears
  // in TPALOG names the system that tp call imported into. Any disagreement withdraws attribution;
  // so does a cross-check SAP refused (TPALOG itself readable), because it can no longer be made.
  // TPSTAT has no system column on every release (not live-qualified, FEAT-110): reading one that
  // is absent makes SAP refuse the whole TPSTAT query, so this check relies on TPALOG instead.
  let contradicting = new Set<string>();
  let crossCheckState = 'not needed';
  if (configuredSid === target.system && tpalog.state === 'read' && tpstat.rows.length > 0) {
    const keys = [...new Set(tpstat.rows.map((r) => (r.TIMESTAMP ?? '').trim()).filter(Boolean))];
    if (keys.length > 0) {
      const check = await readContradictingSids(client, keys, configuredSid);
      contradicting = check.sids;
      crossCheckState = check.state;
    }
  }
  const crossCheckFailed = crossCheckState.startsWith('unavailable') || crossCheckState.startsWith('cut');
  const attributed = configuredSid === target.system && contradicting.size === 0 && !crossCheckFailed;
  if (!attributed) {
    notes.push(
      crossCheckFailed
        ? `TPSTAT rows are shown but do not decide the status: the TPALOG cross-check of their tp calls could not be completed (${crossCheckState}).`
        : contradicting.size > 0
          ? `TPSTAT rows belong to tp calls that TPALOG records for ${[...contradicting].join(', ')}, not for the configured system ${configuredSid}: check ARC1_IDE_SYSTEM_ID. TPSTAT rows are shown but do not decide the status.`
          : configuredSid
            ? `TPSTAT is the import monitor of the connected system ${configuredSid}, not of ${target.system}: its rows are shown but do not decide the status.`
            : `TPSTAT rows are shown but do not decide the status: the server does not confirm that the connected system is ${target.system} (set ARC1_IDE_SYSTEM_ID).`,
    );
  }

  const byId = new Map<string, ImportStep[]>(ids.map((id) => [id, []]));
  const context = new Map<string, ImportStep[]>();
  const add = (id: string, entry: ImportStep, match: TargetMatch) => {
    if (match === 'other' || !byId.has(id)) return;
    if (match === 'decides') byId.get(id)?.push(entry);
    else context.set(id, [...(context.get(id) ?? []), { ...entry, decides: false }]);
  };
  for (const r of tpalog.rows) {
    const system = (r.TARSYSTEM ?? '').trim();
    const suffix = /[.:](\w{3})$/.exec(system.toUpperCase())?.[1];
    const step = (r.TRSTEP ?? '').trim();
    const tpKey = (r.TPSTAT_KEY ?? '').trim();
    add(
      (r.TRKORR ?? '').trim().toUpperCase(),
      {
        step,
        stepText: stepText(step),
        returnCode: (r.RETCODE ?? '').trim(),
        at: tstampMoment(r.TRTIME ?? ''),
        source: 'TPALOG',
        system,
        client: suffix ?? (r.TRCLI ?? '').trim(),
        ...(tpKey ? { tpKey } : {}),
      },
      matchTpalogRow(system, r.TRCLI ?? '', target),
    );
  }
  for (const r of tpstat.rows) {
    const step = (r.STEP ?? '').trim();
    const tpKey = (r.TIMESTAMP ?? '').trim();
    const match = clientMatch(r.TARCLI ?? '', target);
    add(
      (r.TRKORR ?? '').trim().toUpperCase(),
      {
        step,
        stepText: stepText(step),
        returnCode: (r.RETCODE ?? '').trim(),
        at: formatReleaseMoment(r.MODDATE ?? '', r.MODTIME ?? ''),
        source: 'TPSTAT',
        client: (r.TARCLI ?? '').trim(),
        ...(tpKey ? { tpKey } : {}),
      },
      match === 'decides' && !attributed ? 'context' : match,
    );
  }

  const newestFirst = (a: ImportStep, b: ImportStep) => {
    const ka = momentKey(a.at);
    const kb = momentKey(b.at);
    return ka === kb ? 0 : ka > kb ? -1 : 1;
  };
  let complete = tpalog.state === 'read' && tpstat.state === 'read';
  const requests: RequestImportStatus[] = ids.map((id) => {
    const steps = (byId.get(id) ?? []).sort(newestFirst);
    const tpalogComplete = tpalog.state === 'read' && !tpalog.cut.has(id);
    // A cut read never decides: TPALOG rows always count, TPSTAT rows only when attributed.
    const cutDeciding = tpalog.cut.has(id) || (attributed && tpstat.cut.has(id));
    const decided = cutDeciding
      ? incompleteImportStatus(id, steps, targetLabel)
      : decideImportStatus(id, steps, header.until, targetLabel, tpalogComplete);
    const cutHere = tpalog.cut.has(id) || tpstat.cut.has(id);
    if (cutHere) complete = false;
    const shown = [...steps, ...(context.get(id) ?? []).sort(newestFirst)].slice(0, STEPS_SHOWN);
    return { ...decided, stepsComplete: !cutHere, steps: shown };
  });
  if (!complete && (tpalog.cut.size || tpstat.cut.size)) {
    notes.push(
      `Steps were cut at ${ROW_CAP} rows for some requests; those requests are "incomplete" (not decided). Read them again in smaller groups of ids.`,
    );
  }

  return {
    source: 'tables',
    target: targetLabel,
    tpalogCachedUntil: header.until,
    tpstatAttributed: attributed,
    tables: {
      TPALOG: tpalog.state,
      TPALOGHDR: header.state,
      TPSTAT: tpstat.state === 'read' && !attributed ? 'read (not attributed to target)' : tpstat.state,
    },
    complete,
    notes,
    requests,
  };
}
