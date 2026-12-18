/**
 * VERIFICA 3 — 2026-12-17 — third adversarial review of import_status at 3f3acda (code at b6a58db).
 * W* = probes expected RED (defect or gap shown); K* = control probes expected GREEN (rule holds).
 * Report: docs/audit/2026-12-17-verifica-fork-3.md.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { DEFAULT_CONFIG, type ServerConfig } from '../../../src/server/types.js';
import { mockResponse } from '../../helpers/mock-fetch.js';
import { AdtClient, mockFetch } from './setup-undici-mock.js';

const { handleToolCall } = await import('../../../src/handlers/dispatch.js');

const client = () =>
  new AdtClient({
    baseUrl: 'http://sap:8000',
    username: 'admin',
    password: 'secret',
    safety: unrestrictedSafetyConfig(),
  });
const cfgQas: ServerConfig = {
  ...DEFAULT_CONFIG,
  allowTransportHistoryRead: true,
  allowDataPreview: true,
  ideSystemId: 'QAS',
};

type Data = { columns: string[]; rows: Array<Record<string, string>> };

function tableData({ columns, rows }: Data): string {
  const cols = columns
    .map(
      (c) =>
        `<dataPreview:columns><dataPreview:metadata dataPreview:name="${c}"/><dataPreview:dataSet>${rows
          .map((r) => `<dataPreview:data>${r[c] ?? ''}</dataPreview:data>`)
          .join('')}</dataPreview:dataSet></dataPreview:columns>`,
    )
    .join('');
  return `<dataPreview:tableData xmlns:dataPreview="http://www.sap.com/adt/dataPreview">${cols}</dataPreview:tableData>`;
}

/** Route each freestyle statement by its text (main TPALOG read vs cross-check vs other tables). */
function install(route: (sql: string) => Data): string[] {
  const seen: string[] = [];
  mockFetch.mockImplementation((url: unknown, init?: RequestInit) => {
    if (String(url).includes('/datapreview/freestyle')) {
      const sql = String(init?.body ?? '');
      seen.push(sql);
      return Promise.resolve(mockResponse(200, tableData(route(sql)), {}));
    }
    return Promise.resolve(mockResponse(200, '', { 'x-csrf-token': 'T' }));
  });
  return seen;
}

const json = (r: { content: Array<{ text?: string }> }) => JSON.parse(String(r.content[0]?.text));
const EMPTY: Data = { columns: [], rows: [] };
const HDR: Data = {
  columns: ['LISTNAME', 'STARTTIME', 'ENDTIME'],
  rows: [{ LISTNAME: 'ALOG2650', STARTTIME: '20261207000000', ENDTIME: '20261213120000' }],
};

const TPSTAT_ROW = {
  TRKORR: 'ECCK900060',
  TARCLI: '100',
  STEP: 'I',
  RETCODE: '0000',
  MODDATE: '20261215',
  MODTIME: '143000',
  TIMESTAMP: '20261215142900',
};
const TPSTAT_DATA: Data = { columns: Object.keys(TPSTAT_ROW), rows: [TPSTAT_ROW] };
const xrows = (vals: string[], key = '20261215142900'): Data => ({
  columns: ['TPSTAT_KEY', 'TARSYSTEM'],
  rows: vals.map((v) => ({ TPSTAT_KEY: key, TARSYSTEM: v })),
});

async function run(cross: (sql: string) => Data, tpstat: Data = TPSTAT_DATA, ids = ['ECCK900060']) {
  const seen = install((sql) => {
    if (/FROM TPALOGHDR/i.test(sql)) return HDR;
    if (/FROM TPSTAT/i.test(sql)) return tpstat;
    if (/NOT LIKE/i.test(sql)) return cross(sql);
    return EMPTY;
  });
  const body = json(
    await handleToolCall(client(), cfgQas, 'SAPTransport', { action: 'import_status', ids, target: 'QAS' }),
  );
  return { body, seen };
}

describe('VERIFICA 3 import_status — N2 (cut cross-check)', () => {
  beforeEach(() => vi.resetAllMocks());

  it('K3: an empty, complete cross-check keeps the right attribution and TPSTAT decides', async () => {
    const { body } = await run(() => EMPTY);
    expect(body.tpstatAttributed).toBe(true);
    expect(body.requests[0].status).toBe('imported');
  });

  it('K4: 9 non-SID rows (below the cap, complete) keep the attribution', async () => {
    const { body } = await run(() => xrows(Array.from({ length: 9 }, () => '/QAS_GRP/')));
    expect(body.tpstatAttributed).toBe(true);
    expect(body.requests[0].status).toBe('imported');
  });

  it('K5: a cut answer that names another SID withdraws attribution with the contradiction note', async () => {
    const { body } = await run(() => xrows([...Array.from({ length: 9 }, () => '/QAS_GRP/'), 'PRD']));
    expect(body.tpstatAttributed).toBe(false);
    expect(JSON.stringify(body)).toContain('PRD');
    expect(body.requests[0].status).not.toBe('imported');
  });

  it('K6: a cut second chunk withdraws attribution even when the first chunk was clean', async () => {
    const rows = Array.from({ length: 11 }, (_, i) => ({
      ...TPSTAT_ROW,
      TRKORR: `ECCK9000${String(60 + i)}`,
      TIMESTAMP: `202612151429${String(i).padStart(2, '0')}`,
    }));
    let call = 0;
    const { body, seen } = await run(
      () => {
        call += 1;
        return call === 1
          ? EMPTY
          : xrows(
              // cap + 1 rows: what SAP returns for a cut answer since the cross-check asks for 11
              Array.from({ length: 11 }, () => ''),
              '20261215142910',
            );
      },
      { columns: Object.keys(TPSTAT_ROW), rows },
      rows.map((r) => r.TRKORR),
    );
    expect(seen.filter((s) => /NOT LIKE/i.test(s))).toHaveLength(2);
    expect(body.tpstatAttributed).toBe(false);
    expect(body.requests.every((r: { status: string }) => r.status !== 'imported')).toBe(true);
  });

  // SEGUITO A-S1, fixed: the cross-check asks for cap + 1 rows, so exactly 10 genuine non-SID rows are
  // a complete answer and keep a correct attribution; only cap + 1 rows count as cut.
  it('S1: exactly 10 genuine non-SID rows are a complete answer and keep the attribution', async () => {
    const { body } = await run(() => xrows(Array.from({ length: 10 }, () => '/QAS_GRP/')));
    expect(body.tpstatAttributed).toBe(true);
    expect(body.requests[0].status).toBe('imported');
  });

  it('S1b: cap + 1 non-SID rows are a cut answer and withdraw the attribution', async () => {
    const { body } = await run(() => xrows(Array.from({ length: 11 }, () => '/QAS_GRP/')));
    expect(body.tpstatAttributed).toBe(false);
    expect(body.requests[0].status).not.toBe('imported');
  });
});
