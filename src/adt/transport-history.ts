/**
 * Released transport requests with release date/time and objects (`SAPTransport action=released_list`).
 *
 * Two read-only sources (no write ever reaches the source system):
 *
 * - `adt` (default): the Transport Organizer resource `/sap/bc/adt/cts/transportrequests`. Its tree
 *   carries number, owner, description, category (K/W), status, target, `tm:lastchanged_timestamp`
 *   (E070 AS4DATE+AS4TIME, the release moment of a released request — live a4h 758 fixture) and the
 *   object list (PGMID/OBJECT/OBJ_NAME). It does NOT carry Customizing table keys (E071K) and has no
 *   server-side date filter (Eclipse's date filter needs a stored search configuration — a write on
 *   the source system, which this action never performs). Date filters are therefore client-side.
 * - `tables`: a fixed, structured read of E070/E07T/E070C/E071/E071K through the existing governed
 *   TABLE_QUERY data path (`runTableQuery`: allowDataPreview, data-source blocklist, per-call response
 *   budget). Gated by the server switch `SAP_ALLOW_TRANSPORT_HISTORY_READ` (handler) and by ADR-0014.
 *
 * Times are SAP system time (E070 AS4DATE/AS4TIME), never converted to UTC.
 */

import type { AdtClient } from './client.js';
import { AdtApiError } from './errors.js';
import type { AdtHttpClient } from './http.js';
import { checkTransport, type SafetyConfig } from './safety.js';
import { CTS_ACCEPT_TREE, getTransport, parseTransportList } from './transport.js';
import type { TransportObject, TransportRequest } from './types.js';

/** Request categories the action reads: Workbench (K) and Customizing (W). */
export type ReleasedRequestType = 'K' | 'W';

/** Statuses that mean "released" in E070-TRSTATUS / `tm:status`. */
const RELEASED_STATUSES = new Set(['R', 'N']);

/** A release-time boundary in SAP system time. */
export interface ReleaseBoundary {
  date: string; // YYYYMMDD
  time: string; // HHMMSS
}

export interface ReleasedListFilters {
  /** Only these request numbers (upper-case). */
  ids?: string[];
  /** Exclude these request numbers (the caller's already-processed list). */
  excludeIds?: string[];
  releasedFrom?: ReleaseBoundary;
  releasedTo?: ReleaseBoundary;
  /** Exact owner (E070-AS4USER); undefined = any owner. */
  owner?: string;
  requestTypes: ReleasedRequestType[];
  /** Exact target: matches TARSYSTEM or TARSYSTEM.TARCLIENT. */
  target?: string;
}

export interface ReleasedListPage {
  offset: number;
  limit: number;
}

export interface ReleasedTransportObject {
  pgmid: string;
  type: string;
  name: string;
  /** E071-OBJFUNC (e.g. K = keys recorded in E071K, D = deletion); tables source only. */
  objfunc?: string;
}

export interface ReleasedTransportKey {
  pgmid: string;
  object: string;
  objName: string;
  masterType: string;
  masterName: string;
  viewName: string;
  objfunc: string;
  tabKey: string;
}

export interface ReleasedTransport {
  id: string;
  /** Prefix of the request number (first three TRKORR characters) — by convention the SID of the
   *  system that created the request, not guaranteed after a system copy or rename. On an arrival
   *  system it tells imported requests apart from the system's own local ones. */
  origin: string;
  description: string;
  owner: string;
  type: string;
  status: string;
  target: string;
  /** Source client (E070C-CLIENT); tables source only. */
  sourceClient?: string;
  /** Target client (E070C-TARCLIENT); tables source only. */
  targetClient?: string;
  /** `YYYY-MM-DDTHH:MM:SS` in SAP system time, or null when SAP did not report it. */
  releasedAt: string | null;
  objects: ReleasedTransportObject[];
  /** E071K keys (tables source only). */
  keys?: ReleasedTransportKey[];
  /** False when a row cap cut the object or key list; read fewer requests per page. */
  objectsComplete: boolean;
}

export interface ReleasedListResult {
  source: 'adt' | 'tables';
  keysAvailable: boolean;
  total: number;
  offset: number;
  shown: number;
  nextOffset?: number;
  /** False when the match set itself may be incomplete (see notes). */
  complete: boolean;
  notes: string[];
  /** Requested ids that do not exist on the system. */
  notFound?: string[];
  /** Requested ids that exist but are not released Workbench/Customizing requests. */
  notReleased?: string[];
  /** Requested ids that are released K/W requests but excluded by the other filters. */
  filteredOut?: string[];
  transports: ReleasedTransport[];
}

/** Classify requested ids against the released K/W candidates and the filtered match set. */
function classifyRequestedIds(
  ids: string[] | undefined,
  candidates: ReleasedTransport[],
  matched: Set<string>,
  alreadyMissing: string[] = [],
): { notFound: string[]; notReleased: string[]; filteredOut: string[] } {
  const out = { notFound: [...alreadyMissing], notReleased: [] as string[], filteredOut: [] as string[] };
  if (!ids) return out;
  const byId = new Map(candidates.map((t) => [t.id, t]));
  for (const id of ids) {
    if (alreadyMissing.includes(id) || matched.has(id)) continue;
    const t = byId.get(id);
    if (!t) out.notFound.push(id);
    else if (!RELEASED_STATUSES.has(t.status) || (t.type !== 'K' && t.type !== 'W')) out.notReleased.push(id);
    else out.filteredOut.push(id);
  }
  return out;
}

function idLists(c: { notFound: string[]; notReleased: string[]; filteredOut: string[] }) {
  return {
    ...(c.notFound.length ? { notFound: c.notFound } : {}),
    ...(c.notReleased.length ? { notReleased: c.notReleased } : {}),
    ...(c.filteredOut.length ? { filteredOut: c.filteredOut } : {}),
  };
}

/** Hard bounds. Header rows are small; object/key rows are read per page only. */
export const RELEASED_LIST_MAX_IDS = 500;
export const RELEASED_LIST_MAX_EXCLUDE_IDS = 20_000;
export const RELEASED_LIST_MAX_ADT_IDS = 50;
export const RELEASED_LIST_DEFAULT_LIMIT = 20;
export const RELEASED_LIST_MAX_LIMIT = 100;
// The whole call shares one data-preview response budget (ARC1_MAX_DATAPREVIEW_RESPONSE_BYTES,
// default 2 MiB): 2,000 E070 header rows stay near 0.6 MiB, leaving room for the page details.
const HEADER_ROW_CAP = 2_000;
// ~500-600 bytes per E071K row in data-preview XML: 1,000 rows ≈ 0.6 MiB; with the header scan and
// E071 the worst case stays near 1.5 MiB, so a cut page is reported instead of exceeding the budget.
const DETAIL_ROW_CAP = 1_000;
// Small IN lists: freestyle SQL lines are wrapped at 255 characters (fitFreestyleSqlLines).
const ID_CHUNK = 25;
const DETAIL_CHUNK = 10;

const TRKORR_PATTERN = /^[A-Z0-9]{3}K\d{6}$/;

/** Validate and upper-case a CTS request number list. Throws on a malformed entry. */
export function normalizeRequestIds(raw: unknown, field: string, max: number): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new Error(`"${field}" must be an array of transport request numbers.`);
  const ids = [...new Set(raw.map((v) => String(v).trim().toUpperCase()).filter(Boolean))];
  if (ids.length > max) throw new Error(`"${field}" accepts at most ${max} request numbers (got ${ids.length}).`);
  const bad = ids.find((id) => !TRKORR_PATTERN.test(id));
  if (bad) throw new Error(`"${field}" contains "${bad}", which is not a CTS request number (e.g. DEVK900123).`);
  return ids;
}

/**
 * Parse a release boundary: `YYYY-MM-DD`, `YYYY-MM-DDTHH:MM[:SS]`, `YYYYMMDD` or `YYYYMMDDHHMMSS`.
 * A date without time means the start of the day for `from` and the end of the day for `to`.
 * Time-zone suffixes are refused: E070 stores SAP system time, not UTC.
 */
export function parseReleaseBoundary(raw: unknown, kind: 'from' | 'to'): ReleaseBoundary | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  const value = String(raw).trim();
  const field = kind === 'from' ? 'releasedFrom' : 'releasedTo';
  const m =
    /^(\d{4})-?(\d{2})-?(\d{2})(?:[T ](\d{2}):?(\d{2})(?::?(\d{2}))?)?$/.exec(value) ??
    /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(value);
  if (!m) {
    throw new Error(
      `"${field}" must be YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS in SAP system time (no time zone); got "${value}".`,
    );
  }
  const [, y, mo, d, h, mi, s] = m;
  const date = `${y}${mo}${d}`;
  const check = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (
    check.getUTCFullYear() !== Number(y) ||
    check.getUTCMonth() !== Number(mo) - 1 ||
    check.getUTCDate() !== Number(d)
  ) {
    throw new Error(`"${field}" is not a valid calendar date: "${value}".`);
  }
  let time: string;
  if (h === undefined) time = kind === 'from' ? '000000' : '235959';
  else {
    const hh = Number(h);
    const mm = Number(mi);
    const ss = s === undefined ? (kind === 'from' ? 0 : 59) : Number(s);
    if (hh > 23 || mm > 59 || ss > 59) throw new Error(`"${field}" has an invalid time: "${value}".`);
    time = `${h}${mi}${String(ss).padStart(2, '0')}`;
  }
  return { date, time };
}

/** `YYYYMMDD` + `HHMMSS` → `YYYY-MM-DDTHH:MM:SS`, or null when either part is missing. */
export function formatReleaseMoment(date: string, time: string): string | null {
  const d = date.replace(/\D/g, '');
  const t = time.replace(/\D/g, '').padEnd(6, '0');
  if (!/^\d{8}$/.test(d) || d === '00000000' || !/^\d{6}$/.test(t)) return null;
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}`;
}

function momentKey(releasedAt: string | null): string | null {
  return releasedAt ? releasedAt.replace(/\D/g, '') : null;
}

function boundaryKey(b: ReleaseBoundary): string {
  return `${b.date}${b.time}`;
}

function matchesTarget(filterTarget: string | undefined, target: string, targetClient?: string): boolean {
  if (!filterTarget) return true;
  const want = filterTarget.trim().toUpperCase();
  const sys = target.trim().toUpperCase();
  if (sys === want) return true;
  return Boolean(targetClient) && `${sys}.${String(targetClient).trim()}` === want;
}

/**
 * Apply the client-side filters, sort by release moment ascending (then id) and page.
 * Undated entries are dropped when a date filter is set (and counted), otherwise sorted last.
 */
export function filterSortPage(
  items: ReleasedTransport[],
  filters: ReleasedListFilters,
  page: ReleasedListPage,
): { total: number; page: ReleasedTransport[]; nextOffset?: number; undated: number; matched: Set<string> } {
  const exclude = new Set(filters.excludeIds ?? []);
  const only = filters.ids ? new Set(filters.ids) : undefined;
  const owner = filters.owner?.trim().toUpperCase();
  const types = new Set(filters.requestTypes);
  const from = filters.releasedFrom ? boundaryKey(filters.releasedFrom) : undefined;
  const to = filters.releasedTo ? boundaryKey(filters.releasedTo) : undefined;
  let undated = 0;
  const kept = items.filter((t) => {
    if (!RELEASED_STATUSES.has(t.status)) return false;
    if (exclude.has(t.id)) return false;
    if (only && !only.has(t.id)) return false;
    if (!types.has(t.type as ReleasedRequestType)) return false;
    if (owner && t.owner.toUpperCase() !== owner) return false;
    if (!matchesTarget(filters.target, t.target, t.targetClient)) return false;
    if (from || to) {
      const key = momentKey(t.releasedAt);
      if (!key) {
        undated++;
        return false;
      }
      if (from && key < from) return false;
      if (to && key > to) return false;
    }
    return true;
  });
  kept.sort((a, b) => {
    const ka = momentKey(a.releasedAt);
    const kb = momentKey(b.releasedAt);
    if (ka !== kb) {
      if (ka === null) return 1;
      if (kb === null) return -1;
      return ka < kb ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const slice = kept.slice(page.offset, page.offset + page.limit);
  const next = page.offset + slice.length;
  return {
    total: kept.length,
    page: slice,
    ...(next < kept.length ? { nextOffset: next } : {}),
    undated,
    matched: new Set(kept.map((t) => t.id)),
  };
}

function chunks<T>(values: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size));
  return out;
}

const RELEASED_NOTE =
  'releasedAt is E070 AS4DATE/AS4TIME in SAP system time (not UTC): for a released request SAP sets it at release.';

// ─── ADT source ─────────────────────────────────────────────────────

/** Objects of a released request: request-level entries (SAP merges task objects at release), else tasks. */
function adtObjects(t: TransportRequest): ReleasedTransportObject[] {
  const raw: TransportObject[] = t.requestObjects?.length ? t.requestObjects : t.tasks.flatMap((task) => task.objects);
  const seen = new Set<string>();
  const out: ReleasedTransportObject[] = [];
  for (const o of raw) {
    // CORR entries are CTS comments (e.g. "CORR RELE <task> <date> <time> <user>"), not objects.
    if (o.pgmid === 'CORR') continue;
    const key = `${o.pgmid}\u0000${o.type}\u0000${o.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ pgmid: o.pgmid, type: o.type, name: o.name });
  }
  return out;
}

export function releasedFromAdtRequest(t: TransportRequest): ReleasedTransport {
  const ts = t.lastChanged ?? '';
  return {
    id: t.id,
    origin: t.id.slice(0, 3),
    description: t.description,
    owner: t.owner,
    type: t.type,
    status: t.status,
    target: t.target ?? '',
    releasedAt: ts ? formatReleaseMoment(ts.slice(0, 8), ts.slice(8, 14)) : null,
    objects: adtObjects(t),
    objectsComplete: true,
  };
}

export async function listReleasedTransportsFromAdt(
  http: AdtHttpClient,
  safety: SafetyConfig,
  filters: ReleasedListFilters,
  page: ReleasedListPage,
): Promise<ReleasedListResult> {
  checkTransport(safety, '', 'ListReleasedTransports', false);
  const notes = [RELEASED_NOTE, 'ADT source: Customizing table keys (E071K) and client data are not available.'];
  const notFound: string[] = [];
  let requests: TransportRequest[];

  if (filters.ids) {
    if (filters.ids.length > RELEASED_LIST_MAX_ADT_IDS) {
      throw new Error(
        `The ADT source reads each listed request individually and accepts at most ${RELEASED_LIST_MAX_ADT_IDS} ids per call; ` +
          'page the list, or use source="tables" when SAP_ALLOW_TRANSPORT_HISTORY_READ is enabled.',
      );
    }
    requests = [];
    for (const id of filters.ids) {
      let t: TransportRequest | null;
      try {
        t = await getTransport(http, safety, id);
      } catch (err) {
        if (err instanceof AdtApiError && err.isNotFound) t = null;
        else throw err;
      }
      if (!t) notFound.push(id);
      else requests.push(t);
    }
  } else {
    // One GET of every released K/W request visible for the owner filter. ADT has no date or row
    // parameter here, so the whole released backlog (with objects) is transferred before filtering.
    const params = new URLSearchParams();
    params.set('user', filters.owner?.trim() || '*');
    params.set('target', 'true');
    params.set('requestType', filters.requestTypes.join(''));
    params.set('requestStatus', 'RN');
    const url = `/sap/bc/adt/cts/transportrequests?${params.toString()}`;
    const resp = await http.get(url, { Accept: CTS_ACCEPT_TREE });
    requests = parseTransportList(resp.body, url);
    notes.push(
      'ADT source without ids transfers every released request of the owner filter (no server-side date filter); prefer ids, an owner, or source="tables" on large systems.',
    );
  }

  const items = requests.map(releasedFromAdtRequest);
  const { total, page: shownPage, nextOffset, undated, matched } = filterSortPage(items, filters, page);
  const requested = classifyRequestedIds(filters.ids, items, matched, notFound);
  let complete = true;
  if (undated > 0) {
    complete = false;
    notes.push(
      `${undated} released request(s) carry no tm:lastchanged_timestamp on this system and were left out of the date filter; use source="tables" for them.`,
    );
  }
  return {
    source: 'adt',
    keysAvailable: false,
    total,
    offset: page.offset,
    shown: shownPage.length,
    ...(nextOffset !== undefined ? { nextOffset } : {}),
    complete,
    notes,
    ...idLists(requested),
    transports: shownPage,
  };
}

// ─── Tables source (E070/E07T/E070C/E071/E071K) ─────────────────────

type Row = Record<string, string>;

function headerWhere(filters: ReleasedListFilters, ids?: string[]) {
  // An explicit id list is read unfiltered, so each id can be classified (notFound / notReleased /
  // filteredOut) the same way as the ADT source; the other filters then apply client-side.
  if (ids) return [{ field: 'TRKORR', op: 'IN', value: ids.join(',') }];
  const where: Array<{ field: string; op: string; value: string }> = [
    { field: 'TRFUNCTION', op: 'IN', value: filters.requestTypes.join(',') },
    { field: 'TRSTATUS', op: 'IN', value: 'R,N' },
  ];
  if (filters.releasedFrom) where.push({ field: 'AS4DATE', op: '>=', value: filters.releasedFrom.date });
  if (filters.releasedTo) where.push({ field: 'AS4DATE', op: '<=', value: filters.releasedTo.date });
  if (filters.owner?.trim()) where.push({ field: 'AS4USER', op: '=', value: filters.owner.trim().toUpperCase() });
  return where;
}

export class ReleasedListTooBroadError extends Error {}

/**
 * Read released requests from E070 (+ E07T/E070C/E071/E071K for the requested page only) through the
 * governed TABLE_QUERY path. Callers must have checked the server switch and the deny actions.
 */
export async function listReleasedTransportsFromTables(
  client: AdtClient,
  filters: ReleasedListFilters,
  page: ReleasedListPage,
): Promise<ReleasedListResult> {
  checkTransport(client.safety, '', 'ListReleasedTransports', false);
  const headerColumns = ['TRKORR', 'TRFUNCTION', 'TRSTATUS', 'TARSYSTEM', 'AS4USER', 'AS4DATE', 'AS4TIME'];
  const headerRows: Row[] = [];
  const idChunks = filters.ids ? chunks(filters.ids, ID_CHUNK) : [undefined];
  for (const ids of idChunks) {
    const { rows } = await client.runTableQuery('E070', {
      columns: headerColumns,
      where: headerWhere(filters, ids),
      maxRows: HEADER_ROW_CAP,
    });
    if (rows.length >= HEADER_ROW_CAP) {
      throw new ReleasedListTooBroadError(
        `More than ${HEADER_ROW_CAP - 1} released requests match; narrow releasedFrom/releasedTo, user or requestType.`,
      );
    }
    headerRows.push(...rows);
  }

  const items: ReleasedTransport[] = headerRows.map((r) => ({
    id: (r.TRKORR ?? '').trim(),
    origin: (r.TRKORR ?? '').trim().slice(0, 3),
    description: '',
    owner: (r.AS4USER ?? '').trim(),
    type: (r.TRFUNCTION ?? '').trim(),
    status: (r.TRSTATUS ?? '').trim(),
    target: (r.TARSYSTEM ?? '').trim(),
    releasedAt: formatReleaseMoment(r.AS4DATE ?? '', r.AS4TIME ?? ''),
    objects: [],
    keys: [],
    objectsComplete: true,
  }));

  // A target filter of the form SYS.CLIENT needs E070C before paging.
  const byId = new Map(items.map((t) => [t.id, t]));
  const notes = [RELEASED_NOTE];
  if (filters.target?.includes('.')) {
    await readClients(client, [...byId.keys()], byId);
  }

  const { total, page: shownPage, nextOffset, matched } = filterSortPage(items, filters, page);
  const requested = classifyRequestedIds(filters.ids, items, matched);
  const pageIds = shownPage.map((t) => t.id);
  if (pageIds.length > 0) {
    if (!filters.target?.includes('.')) await readClients(client, pageIds, byId);
    for (const ids of chunks(pageIds, DETAIL_CHUNK)) {
      const inList = ids.join(',');
      const texts = await client.runTableQuery('E07T', {
        columns: ['TRKORR', 'LANGU', 'AS4TEXT'],
        where: [{ field: 'TRKORR', op: 'IN', value: inList }],
        maxRows: DETAIL_ROW_CAP,
      });
      for (const r of texts.rows) {
        const t = byId.get((r.TRKORR ?? '').trim());
        if (t && !t.description) t.description = (r.AS4TEXT ?? '').trim();
      }

      const objects = await client.runTableQuery('E071', {
        columns: ['TRKORR', 'AS4POS', 'PGMID', 'OBJECT', 'OBJ_NAME', 'OBJFUNC'],
        where: [{ field: 'TRKORR', op: 'IN', value: inList }],
        maxRows: DETAIL_ROW_CAP,
      });
      const objectsCut = objects.rows.length >= DETAIL_ROW_CAP;
      for (const r of [...objects.rows].sort((a, b) => Number(a.AS4POS ?? 0) - Number(b.AS4POS ?? 0))) {
        const t = byId.get((r.TRKORR ?? '').trim());
        const pgmid = (r.PGMID ?? '').trim();
        if (!t || pgmid === 'CORR') continue;
        t.objects.push({
          pgmid,
          type: (r.OBJECT ?? '').trim(),
          name: (r.OBJ_NAME ?? '').trimEnd(),
          objfunc: (r.OBJFUNC ?? '').trim(),
        });
      }

      const keys = await client.runTableQuery('E071K', {
        columns: [
          'TRKORR',
          'AS4POS',
          'PGMID',
          'OBJECT',
          'OBJNAME',
          'MASTERTYPE',
          'MASTERNAME',
          'VIEWNAME',
          'OBJFUNC',
          'TABKEY',
        ],
        where: [{ field: 'TRKORR', op: 'IN', value: inList }],
        maxRows: DETAIL_ROW_CAP,
      });
      const keysCut = keys.rows.length >= DETAIL_ROW_CAP;
      for (const r of [...keys.rows].sort((a, b) => Number(a.AS4POS ?? 0) - Number(b.AS4POS ?? 0))) {
        const t = byId.get((r.TRKORR ?? '').trim());
        if (!t) continue;
        t.keys?.push({
          pgmid: (r.PGMID ?? '').trim(),
          object: (r.OBJECT ?? '').trim(),
          objName: (r.OBJNAME ?? '').trim(),
          masterType: (r.MASTERTYPE ?? '').trim(),
          masterName: (r.MASTERNAME ?? '').trimEnd(),
          viewName: (r.VIEWNAME ?? '').trim(),
          objfunc: (r.OBJFUNC ?? '').trim(),
          // TABKEY is positional (fixed-width key fields); keep inner and trailing blanks as SAP stores them.
          tabKey: r.TABKEY ?? '',
        });
      }
      if (objectsCut || keysCut) {
        for (const id of ids) {
          const t = byId.get(id);
          if (t) t.objectsComplete = false;
        }
        notes.push(
          `Objects or keys were cut at ${DETAIL_ROW_CAP} rows for ${ids.join(', ')}; read them with ids and a smaller maxResults.`,
        );
      }
    }
  }

  return {
    source: 'tables',
    keysAvailable: true,
    total,
    offset: page.offset,
    shown: shownPage.length,
    ...(nextOffset !== undefined ? { nextOffset } : {}),
    complete: true,
    notes,
    ...idLists(requested),
    transports: shownPage,
  };
}

async function readClients(client: AdtClient, ids: string[], byId: Map<string, ReleasedTransport>): Promise<void> {
  for (const chunk of chunks(ids, ID_CHUNK)) {
    const { rows } = await client.runTableQuery('E070C', {
      columns: ['TRKORR', 'CLIENT', 'TARCLIENT'],
      where: [{ field: 'TRKORR', op: 'IN', value: chunk.join(',') }],
      maxRows: DETAIL_ROW_CAP,
    });
    for (const r of rows) {
      const t = byId.get((r.TRKORR ?? '').trim());
      if (!t) continue;
      const source = (r.CLIENT ?? '').trim();
      const target = (r.TARCLIENT ?? '').trim();
      if (source) t.sourceClient = source;
      if (target) t.targetClient = target;
    }
  }
}
