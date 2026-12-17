/**
 * VERIFICA 2026-12-17 — adversarial probes on import_status (red on e09bdd2 = defect proved).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { decideImportStatus, type ImportStep } from '../../../src/adt/transport-imports.js';
import { DEFAULT_CONFIG, type ServerConfig } from '../../../src/server/types.js';
import { mockResponse } from '../../helpers/mock-fetch.js';
import { AdtClient, mockFetch } from './setup-undici-mock.js';

const { handleToolCall } = await import('../../../src/handlers/dispatch.js');

function client(safety = unrestrictedSafetyConfig()) {
  return new AdtClient({ baseUrl: 'http://sap:8000', username: 'admin', password: 'secret', safety });
}

const cfg: ServerConfig = { ...DEFAULT_CONFIG, allowTransportHistoryRead: true, allowDataPreview: true };
const cfgQas: ServerConfig = { ...cfg, ideSystemId: 'QAS' };

function tableData(columns: string[], rows: Array<Record<string, string>>): string {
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

const TPALOG_COLS = ['TRKORR', 'TARSYSTEM', 'TRCLI', 'TRSTEP', 'RETCODE', 'TRTIME'];
const TPSTAT_COLS = ['TRKORR', 'TARCLI', 'STEP', 'RETCODE', 'MODDATE', 'MODTIME'];

type Tables = Record<string, { columns: string[]; rows: Array<Record<string, string>> } | 'forbidden'>;

const BASE: Tables = {
  TPALOG: {
    columns: TPALOG_COLS,
    rows: [
      // ECCK900010: imported into QAS with warnings, generation later RC 8; also in PRD (other system).
      { TRKORR: 'ECCK900010', TARSYSTEM: 'QAS', TRCLI: '100', TRSTEP: 'H', RETCODE: '0000', TRTIME: '20261210101000' },
      { TRKORR: 'ECCK900010', TARSYSTEM: 'QAS', TRCLI: '100', TRSTEP: 'I', RETCODE: '0004', TRTIME: '20261210101500' },
      { TRKORR: 'ECCK900010', TARSYSTEM: 'QAS', TRCLI: '100', TRSTEP: 'G', RETCODE: '0008', TRTIME: '20261210102000' },
      { TRKORR: 'ECCK900010', TARSYSTEM: 'PRD', TRCLI: '100', TRSTEP: 'I', RETCODE: '0000', TRTIME: '20261212080000' },
      // ECCK900020: failed main import in QAS (client-specific form SID.CLI).
      {
        TRKORR: 'ECCK900020',
        TARSYSTEM: 'QAS.200',
        TRCLI: '100',
        TRSTEP: 'I',
        RETCODE: '0008',
        TRTIME: '20261211090000',
      },
      // ECCK900030: central CTS import in progress.
      { TRKORR: 'ECCK900030', TARSYSTEM: 'QAS', TRCLI: '100', TRSTEP: 'I', RETCODE: '5004', TRTIME: '20261211100000' },
      // ECCK900050: only a "nothing to do" (152) main import row and a DDIC step.
      { TRKORR: 'ECCK900050', TARSYSTEM: 'QAS', TRCLI: '100', TRSTEP: 'H', RETCODE: '0000', TRTIME: '20261211110000' },
      { TRKORR: 'ECCK900050', TARSYSTEM: 'QAS', TRCLI: '100', TRSTEP: 'I', RETCODE: '0152', TRTIME: '20261211110500' },
    ],
  },
  TPALOGHDR: {
    columns: ['LISTNAME', 'STARTTIME', 'ENDTIME'],
    rows: [
      { LISTNAME: 'ALOG2649', STARTTIME: '20261130000000', ENDTIME: '20261206235959' },
      { LISTNAME: 'ALOG2650', STARTTIME: '20261207000000', ENDTIME: '20261213120000' },
    ],
  },
  TPSTAT: {
    columns: TPSTAT_COLS,
    // ECCK900040: imported after the last STMS refresh — only TPSTAT knows.
    rows: [{ TRKORR: 'ECCK900040', TARCLI: '100', STEP: 'I', RETCODE: '0000', MODDATE: '20261215', MODTIME: '143000' }],
  },
};

function install(tables: Tables = BASE): string[] {
  const sql: string[] = [];
  mockFetch.mockImplementation((url: unknown, init?: RequestInit) => {
    const path = String(url);
    if (path.includes('/datapreview/freestyle')) {
      const body = String(init?.body ?? '');
      sql.push(body);
      const table = /FROM\s+(\w+)/i.exec(body)?.[1]?.toUpperCase() ?? '';
      const data = tables[table];
      if (data === 'forbidden') {
        return Promise.resolve(
          mockResponse(
            403,
            '<exc:exception xmlns:exc="http://www.sap.com/abapxml/types/communicationframework"><message>No authorization</message></exc:exception>',
            {},
          ),
        );
      }
      return Promise.resolve(mockResponse(200, data ? tableData(data.columns, data.rows) : tableData([], []), {}));
    }
    return Promise.resolve(mockResponse(200, '', { 'x-csrf-token': 'T' }));
  });
  return sql;
}

function json(result: { content: Array<{ text?: string }> }) {
  return JSON.parse(String(result.content[0]?.text));
}

describe('VERIFICA import_status — prudence probes', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  // PO decision 2026-12-17 (ADR-0017 §5 corrected): for a `SID` target the newest main import over
  // all clients decides — the prudent rule. A caller that knows the client passes `SID.CLIENT`.
  it('V1: SID target — the newest main import over all clients decides; SID.CLIENT reads one client', async () => {
    install({
      ...BASE,
      TPALOG: {
        columns: TPALOG_COLS,
        rows: [
          {
            TRKORR: 'ECCK900080',
            TARSYSTEM: 'QAS.100',
            TRCLI: '',
            TRSTEP: 'I',
            RETCODE: '0000',
            TRTIME: '20261210100000',
          },
          {
            TRKORR: 'ECCK900080',
            TARSYSTEM: 'QAS:200',
            TRCLI: '',
            TRSTEP: 'I',
            RETCODE: '0008',
            TRTIME: '20261211100000',
          },
        ],
      },
      TPSTAT: { columns: TPSTAT_COLS, rows: [] },
    });
    const status = async (target: string) =>
      json(
        await handleToolCall(client(), cfgQas, 'SAPTransport', {
          action: 'import_status',
          ids: ['ECCK900080'],
          target,
        }),
      ).requests[0];
    expect(await status('QAS')).toMatchObject({ status: 'failed', returnCode: '0008' });
    expect(await status('QAS.100')).toMatchObject({ status: 'imported', returnCode: '0000' });
    expect(await status('QAS.200')).toMatchObject({ status: 'failed', returnCode: '0008' });
    expect((await status('QAS.300')).status).toBe('no_evidence');
  });

  // Criterion: an incomplete SAP answer must never become a certain "imported".
  // SAP returned exactly ROW_CAP rows (no ORDER BY: which rows are dropped is arbitrary); the dropped
  // row is a newer failed re-import. The rule "newest main import decides" cannot be applied.
  it('V2: a request whose TPALOG rows were cut must not be reported as a certain "imported"', async () => {
    const filler = Array.from({ length: 999 }, (_, i) => ({
      TRKORR: 'ECCK900090',
      TARSYSTEM: 'PRD',
      TRCLI: '100',
      TRSTEP: 'G',
      RETCODE: '0000',
      TRTIME: `20261101${String(100000 + i).slice(-6)}`,
    }));
    install({
      ...BASE,
      TPALOG: {
        columns: TPALOG_COLS,
        rows: [
          ...filler,
          {
            TRKORR: 'ECCK900090',
            TARSYSTEM: 'QAS',
            TRCLI: '100',
            TRSTEP: 'I',
            RETCODE: '0000',
            TRTIME: '20261210100000',
          },
        ],
      },
      TPSTAT: { columns: TPSTAT_COLS, rows: [] },
    });
    const body = json(
      await handleToolCall(client(), cfgQas, 'SAPTransport', {
        action: 'import_status',
        ids: ['ECCK900090'],
        target: 'QAS',
      }),
    );
    expect(body.requests[0].stepsComplete).toBe(false);
    expect(body.requests[0].status).not.toBe('imported');
    expect(body.requests[0]).toMatchObject({ status: 'incomplete', importedAt: null, evidence: null });
  });

  // Same shape for the opposite claim: a cut set must not yield a certain "failed" either.
  it('V3: a cut TPALOG read must not decide "failed" (a newer clean import may be in the dropped rows)', async () => {
    const filler = Array.from({ length: 999 }, (_, i) => ({
      TRKORR: 'ECCK900091',
      TARSYSTEM: 'PRD',
      TRCLI: '100',
      TRSTEP: 'G',
      RETCODE: '0000',
      TRTIME: `20261101${String(100000 + i).slice(-6)}`,
    }));
    install({
      ...BASE,
      TPALOG: {
        columns: TPALOG_COLS,
        rows: [
          ...filler,
          {
            TRKORR: 'ECCK900091',
            TARSYSTEM: 'QAS',
            TRCLI: '100',
            TRSTEP: 'I',
            RETCODE: '0008',
            TRTIME: '20261210100000',
          },
        ],
      },
      TPSTAT: { columns: TPSTAT_COLS, rows: [] },
    });
    const body = json(
      await handleToolCall(client(), cfgQas, 'SAPTransport', {
        action: 'import_status',
        ids: ['ECCK900091'],
        target: 'QAS',
      }),
    );
    expect(body.requests[0].status).not.toBe('failed');
    expect(body.requests[0].status).toBe('incomplete');
  });

  // Control probes expected GREEN (rules that hold).
  it('C1: rc 0152 only, rc 5004, blank rc and lower-case accelerated step "i" never become imported', () => {
    const s = (step: string, rc: string, at = '2026-12-10T10:00:00'): ImportStep => ({
      step,
      stepText: '',
      returnCode: rc,
      at,
      source: 'TPALOG',
    });
    expect(decideImportStatus('X', [s('I', '0152')], null, 'QAS').status).toBe('no_evidence');
    expect(decideImportStatus('X', [s('I', '5004')], null, 'QAS').status).toBe('in_progress');
    expect(decideImportStatus('X', [s('I', '')], null, 'QAS').status).toBe('in_progress');
    expect(decideImportStatus('X', [s('i', '0000')], null, 'QAS').status).toBe('no_evidence');
    expect(decideImportStatus('X', [s('I', '0008')], null, 'QAS').status).toBe('failed');
    expect(decideImportStatus('X', [s('I', '0012')], null, 'QAS').status).toBe('failed');
    expect(decideImportStatus('X', [s('I', 'XX')], null, 'QAS').status).not.toBe('imported');
  });

  it('C2: injection-shaped ids and targets are refused before any SQL', async () => {
    const sql = install();
    for (const args of [
      { ids: ["ECCK900010') OR ('1'='1"], target: 'QAS' },
      { ids: ['ECCK9000%'], target: 'QAS' },
      { ids: ['ECCK900010'], target: "QAS' OR 1=1" },
      { ids: ['ECCK900010'], target: 'QAS.1000' },
      { ids: ['ECCK900010'], target: '*' },
      { ids: Array.from({ length: 101 }, (_, i) => `ECCK${String(900000 + i)}`), target: 'QAS' },
    ]) {
      const r = await handleToolCall(client(), cfgQas, 'SAPTransport', { action: 'import_status', ...args });
      expect(r.isError).toBe(true);
    }
    expect(sql).toEqual([]);
  });
});
