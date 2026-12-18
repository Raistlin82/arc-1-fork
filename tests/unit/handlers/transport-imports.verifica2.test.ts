/**
 * VERIFICA 2 — 2026-12-17 — second adversarial review of import_status at 2d4f681 (code at be28cee).
 * W* = probes expected RED (defect or gap shown); K* = control probes expected GREEN (rule holds).
 * Report: docs/audit/2026-12-17-verifica-transport-imports-2.md.
 */
import { readFileSync } from 'node:fs';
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

describe('VERIFICA 2 import_status', () => {
  beforeEach(() => vi.resetAllMocks());

  // W1 — the caller contract Nova reads (nova-retrofit.md) must name every status the code returns.
  it('W1: the Nova guide lists every import_status value, incomplete included', () => {
    const guide = readFileSync('docs_page/nova-retrofit.md', 'utf8');
    const section = guide.slice(guide.indexOf('## When a change request is carried over'));
    for (const status of ['imported', 'failed', 'in_progress', 'no_evidence', 'incomplete']) {
      expect(section, `nova-retrofit.md misses \`${status}\``).toContain(`\`${status}\``);
    }
  });

  // W2 — the attribution cross-check asks SAP for at most 10 rows and drops non-SID TARSYSTEM values
  // client-side. If the 10 rows SAP returns are all of that kind, a contradicting row beyond them is
  // never seen and TPSTAT decides anyway: a capped read that decides (cf. PO decision 1).
  it('W2: a cross-check answer that hit its 10-row cap does not count as "no contradiction"', async () => {
    install((sql) => {
      if (/FROM TPALOGHDR/i.test(sql)) return HDR;
      if (/FROM TPSTAT/i.test(sql))
        return {
          columns: ['TRKORR', 'TARCLI', 'STEP', 'RETCODE', 'MODDATE', 'MODTIME', 'TIMESTAMP'],
          rows: [
            {
              TRKORR: 'ECCK900060',
              TARCLI: '100',
              STEP: 'I',
              RETCODE: '0000',
              MODDATE: '20261215',
              MODTIME: '143000',
              TIMESTAMP: '20261215142900',
            },
          ],
        };
      if (/NOT LIKE/i.test(sql))
        // Cut answer: the cross-check asks for cap + 1 = 11 rows (verification 3, A-S1) and gets all 11,
        // none SID-shaped; SAP dropped the rest (e.g. a PRD row).
        return {
          columns: ['TPSTAT_KEY', 'TARSYSTEM'],
          rows: Array.from({ length: 11 }, () => ({ TPSTAT_KEY: '20261215142900', TARSYSTEM: '/QAS_GRP/' })),
        };
      return EMPTY; // main TPALOG read: nothing yet (STMS history not refreshed)
    });
    const body = json(
      await handleToolCall(client(), cfgQas, 'SAPTransport', {
        action: 'import_status',
        ids: ['ECCK900060'],
        target: 'QAS',
      }),
    );
    expect(body.tpstatAttributed).toBe(false);
  });

  // K1 — the SQL prefix filter is the SID alone, also for SID.CLIENT targets, so QAS, QAS.100,
  // QAS:100 and blank-client rows all reach the client-side match.
  it('K1: TARSYSTEM filter keeps every client form; SID.CLIENT is matched client-side', async () => {
    const sql = install((s) => {
      if (/FROM TPALOGHDR/i.test(s)) return HDR;
      if (/FROM TPSTAT/i.test(s)) return EMPTY;
      return {
        columns: ['TRKORR', 'TARSYSTEM', 'TRCLI', 'TRSTEP', 'RETCODE', 'TRTIME', 'TPSTAT_KEY'],
        rows: [
          {
            TRKORR: 'ECCK900070',
            TARSYSTEM: 'QAS:100',
            TRCLI: '',
            TRSTEP: 'I',
            RETCODE: '0000',
            TRTIME: '20261210100000',
          },
          {
            TRKORR: 'ECCK900071',
            TARSYSTEM: 'QAS',
            TRCLI: '100',
            TRSTEP: 'I',
            RETCODE: '0004',
            TRTIME: '20261210100000',
          },
          {
            TRKORR: 'ECCK900072',
            TARSYSTEM: 'qas.100',
            TRCLI: '',
            TRSTEP: 'I',
            RETCODE: '0000',
            TRTIME: '20261210100000',
          },
          { TRKORR: 'ECCK900073', TARSYSTEM: 'QAS', TRCLI: '', TRSTEP: 'I', RETCODE: '0000', TRTIME: '20261210100000' },
          {
            TRKORR: 'ECCK900074',
            TARSYSTEM: 'QAS.ALL',
            TRCLI: '',
            TRSTEP: 'I',
            RETCODE: '0000',
            TRTIME: '20261210100000',
          },
        ],
      };
    });
    const body = json(
      await handleToolCall(client(), cfgQas, 'SAPTransport', {
        action: 'import_status',
        ids: ['ECCK900070', 'ECCK900071', 'ECCK900072', 'ECCK900073', 'ECCK900074'],
        target: 'qas.100',
      }),
    );
    const main = sql.find((s) => /FROM TPALOG\b/i.test(s) && /TRKORR IN/i.test(s))!;
    expect(main).toMatch(/TARSYSTEM LIKE 'QAS%'/);
    expect(main).not.toMatch(/QAS\.100/);
    const st = Object.fromEntries(body.requests.map((r: { id: string; status: string }) => [r.id, r.status]));
    expect(st).toEqual({
      ECCK900070: 'imported',
      ECCK900071: 'imported',
      ECCK900072: 'imported',
      ECCK900073: 'no_evidence', // blank client: context only for a SID.CLIENT target
      ECCK900074: 'imported',
    });
  });

  // K2 — a cut read is "incomplete" also through the hyperfocused SAP tool, never imported.
  it('K2: incomplete reaches the caller through the hyperfocused tool, decides nothing', async () => {
    install((s) => {
      if (/FROM TPALOGHDR/i.test(s)) return HDR;
      if (/FROM TPSTAT/i.test(s)) return EMPTY;
      return {
        columns: ['TRKORR', 'TARSYSTEM', 'TRCLI', 'TRSTEP', 'RETCODE', 'TRTIME'],
        rows: Array.from({ length: 1000 }, (_, i) => ({
          TRKORR: 'ECCK900080',
          TARSYSTEM: 'QAS.100',
          TRCLI: '',
          TRSTEP: i === 0 ? 'I' : 'G',
          RETCODE: '0000',
          TRTIME: '20261210100000',
        })),
      };
    });
    const body = json(
      await handleToolCall(client(), cfgQas, 'SAP', {
        action: 'transport',
        params: { action: 'import_status', ids: ['ECCK900080'], target: 'QAS.100' },
      }),
    );
    expect(body.complete).toBe(false);
    expect(body.requests[0]).toMatchObject({
      status: 'incomplete',
      importedAt: null,
      returnCode: null,
      evidence: null,
      stepsComplete: false,
    });
  });
});
