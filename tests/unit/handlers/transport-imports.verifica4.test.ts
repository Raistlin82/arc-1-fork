/**
 * VERIFICA 4 — 2026-12-17 — fourth adversarial review of import_status at 8cbfdca (code at e575e4d).
 * The SAP stub here is "realistic": it filters a whole TPALOG table by the IN list and the NOT LIKE of
 * the statement, and returns only the first `rowNumber` rows the URL asks for (as SAP does).
 * Report: docs/audit/2026-12-17-verifica-fork-4.md.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { DEFAULT_CONFIG, type ServerConfig } from '../../../src/server/types.js';
import { mockResponse } from '../../helpers/mock-fetch.js';
import { AdtClient, mockFetch } from './setup-undici-mock.js';

const { handleToolCall } = await import('../../../src/handlers/dispatch.js');

const client = (maxBytes?: number) =>
  new AdtClient({
    baseUrl: 'http://sap:8000',
    username: 'admin',
    password: 'secret',
    safety: unrestrictedSafetyConfig(),
    ...(maxBytes ? { maxDataPreviewResponseBytes: maxBytes } : {}),
  } as ConstructorParameters<typeof AdtClient>[0]);
const cfgQas: ServerConfig = {
  ...DEFAULT_CONFIG,
  allowTransportHistoryRead: true,
  allowDataPreview: true,
  ideSystemId: 'QAS',
};

type Row = Record<string, string>;
type Data = { columns: string[]; rows: Row[] };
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
const json = (r: { content: Array<{ text?: string }> }) => JSON.parse(String(r.content[0]?.text));
const HDR: Data = {
  columns: ['LISTNAME', 'STARTTIME', 'ENDTIME'],
  rows: [{ LISTNAME: 'ALOG2650', STARTTIME: '20261207000000', ENDTIME: '20261213120000' }],
};
const BASE = { TARCLI: '100', STEP: 'I', RETCODE: '0000', MODDATE: '20261215', MODTIME: '143000' };
const tpstat = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    ...BASE,
    TRKORR: `ECCK9000${String(60 + i)}`,
    TIMESTAMP: `202612151429${String(i).padStart(2, '0')}`,
  }));

/** Whole TPALOG cross-check table; SAP filters it and honours rowNumber. */
function install(tp: Row[], tpalog: Row[]) {
  const asked: number[] = [];
  mockFetch.mockImplementation((url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/datapreview/freestyle')) {
      const sql = String(init?.body ?? '').replace(/\s+/g, ' ');
      const rowNumber = Number(/rowNumber=(\d+)/.exec(u)?.[1] ?? '100');
      let data: Data;
      if (/FROM TPALOGHDR/i.test(sql)) data = HDR;
      else if (/FROM TPSTAT/i.test(sql)) data = { columns: Object.keys(tp[0]!), rows: tp };
      else if (/NOT LIKE/i.test(sql)) {
        asked.push(rowNumber);
        const keys = new Set([...sql.matchAll(/'(\d{14})'/g)].map((m) => m[1]));
        const sid = /NOT LIKE '([A-Z0-9]+)%'/i.exec(sql)?.[1] ?? 'QAS';
        const all = tpalog.filter((r) => keys.has(r.TPSTAT_KEY!) && !r.TARSYSTEM!.startsWith(sid));
        data = { columns: ['TPSTAT_KEY', 'TARSYSTEM'], rows: all.slice(0, rowNumber) };
      } else data = { columns: [], rows: [] };
      return Promise.resolve(mockResponse(200, tableData(data), {}));
    }
    return Promise.resolve(mockResponse(200, '', { 'x-csrf-token': 'T' }));
  });
  return asked;
}
const nonSid = (key: string, n: number, v = '/QAS_GRP/'): Row[] =>
  Array.from({ length: n }, () => ({ TPSTAT_KEY: key, TARSYSTEM: v }));
const call = async (tp: Row[], c = client()) =>
  handleToolCall(c, cfgQas, 'SAPTransport', { action: 'import_status', ids: tp.map((r) => r.TRKORR!), target: 'QAS' });

describe('VERIFICA 4 import_status — A-S1 with a SAP stub that honours rowNumber', () => {
  beforeEach(() => vi.resetAllMocks());
  const K0 = '20261215142900';

  it('R1: exactly 10 genuine non-SID rows: asks for 11, complete, attribution kept', async () => {
    const tp = tpstat(1);
    const asked = install(tp, nonSid(K0, 10));
    const body = json(await call(tp));
    expect(asked).toEqual([11]);
    expect(body.tpstatAttributed).toBe(true);
    expect(body.requests[0].status).toBe('imported');
  });

  it('R2: 11 non-SID rows (more exist than the cap): cut, attribution withdrawn', async () => {
    const tp = tpstat(1);
    install(tp, nonSid(K0, 11));
    const body = json(await call(tp));
    expect(body.tpstatAttributed).toBe(false);
    expect(body.requests[0].status).not.toBe('imported');
  });

  it('R3: 11 non-SID rows then a PRD row SAP does not return: cut, never imported', async () => {
    const tp = tpstat(1);
    install(tp, [...nonSid(K0, 11), { TPSTAT_KEY: K0, TARSYSTEM: 'PRD' }]);
    const body = json(await call(tp));
    expect(body.tpstatAttributed).toBe(false);
    expect(body.requests[0].status).not.toBe('imported');
  });

  it('R4: 10 non-SID rows then PRD as row 11: contradiction seen, PRD named, never imported', async () => {
    const tp = tpstat(1);
    install(tp, [...nonSid(K0, 10), { TPSTAT_KEY: K0, TARSYSTEM: 'PRD' }]);
    const body = json(await call(tp));
    expect(body.tpstatAttributed).toBe(false);
    expect(JSON.stringify(body)).toContain('PRD');
    expect(body.requests[0].status).not.toBe('imported');
  });

  it('R5: two chunks, each exactly 10 non-SID rows: both complete, attribution kept', async () => {
    const tp = tpstat(11);
    const asked = install(tp, [...nonSid(tp[0]!.TIMESTAMP!, 10), ...nonSid(tp[10]!.TIMESTAMP!, 10)]);
    const body = json(await call(tp));
    expect(asked).toEqual([11, 11]);
    expect(body.tpstatAttributed).toBe(true);
    expect(body.requests.every((r: { status: string }) => r.status === 'imported')).toBe(true);
  });

  it('R6: two chunks, first exactly 10 (complete), second 11 (cut): withdrawn, none imported', async () => {
    const tp = tpstat(11);
    install(tp, [...nonSid(tp[0]!.TIMESTAMP!, 10), ...nonSid(tp[10]!.TIMESTAMP!, 11)]);
    const body = json(await call(tp));
    expect(body.tpstatAttributed).toBe(false);
    expect(body.requests.every((r: { status: string }) => r.status !== 'imported')).toBe(true);
  });

  it('R7: two chunks, first 10 rows with PRD as 10th, second 11 non-SID: contradiction wins', async () => {
    const tp = tpstat(11);
    install(tp, [
      ...nonSid(tp[0]!.TIMESTAMP!, 9),
      { TPSTAT_KEY: tp[0]!.TIMESTAMP!, TARSYSTEM: 'PRD' },
      ...nonSid(tp[10]!.TIMESTAMP!, 11),
    ]);
    const body = json(await call(tp));
    expect(body.tpstatAttributed).toBe(false);
    expect(JSON.stringify(body)).toContain('PRD');
  });

  it('R8: per-call data budget too small for the cross-check: the call fails, nothing is "imported"', async () => {
    const tp = tpstat(1);
    install(tp, nonSid(K0, 10, `/QAS_GRP_${'X'.repeat(400)}/`));
    const r = await call(tp, client(4096));
    const text = String(r.content[0]?.text ?? '');
    expect(text).not.toMatch(/"status":\s*"imported"/);
    expect(r.isError).toBe(true);
  });

  it('R9: per-call data budget large enough: exactly 10 rows still complete and attributed', async () => {
    const tp = tpstat(1);
    install(tp, nonSid(K0, 10));
    const body = json(await call(tp, client(64 * 1024)));
    expect(body.tpstatAttributed).toBe(true);
    expect(body.requests[0].status).toBe('imported');
  });
});
