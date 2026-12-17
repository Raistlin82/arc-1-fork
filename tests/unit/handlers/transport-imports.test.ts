/**
 * SAPTransport import_status — TPALOG / TPALOGHDR / TPSTAT evidence of imports (ADR-0017).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import {
  decideImportStatus,
  type ImportStep,
  matchesTpalogSystem,
  parseImportTarget,
} from '../../../src/adt/transport-imports.js';
import { DEFAULT_CONFIG, type ServerConfig } from '../../../src/server/types.js';
import { mockResponse } from '../../helpers/mock-fetch.js';
import { AdtClient, mockFetch } from './setup-undici-mock.js';

const { handleToolCall } = await import('../../../src/handlers/dispatch.js');

function client(safety = unrestrictedSafetyConfig()) {
  return new AdtClient({ baseUrl: 'http://sap:8000', username: 'admin', password: 'secret', safety });
}

const cfg: ServerConfig = { ...DEFAULT_CONFIG, allowTransportHistoryRead: true, allowDataPreview: true };
const cfgQas: ServerConfig = { ...cfg, ideSystemId: 'QAS' };

function auth(scopes: string[]) {
  return { token: 't', clientId: 'c', scopes, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
}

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

const ALL_IDS = ['ECCK900010', 'ECCK900020', 'ECCK900030', 'ECCK900040', 'ECCK900050', 'ECCK900060'];

describe('import_status helpers', () => {
  it('parses SID and SID.CLIENT targets and refuses anything else', () => {
    expect(parseImportTarget('qas')).toEqual({ system: 'QAS' });
    expect(parseImportTarget('QAS.200')).toEqual({ system: 'QAS', client: '200' });
    for (const bad of [undefined, '', 'QA', 'QAS.20', '/TRG/', "QAS' OR 1=1", '1AS']) {
      expect(() => parseImportTarget(bad)).toThrow(/target/);
    }
  });

  it('matches TPALOG TARSYSTEM forms against the target', () => {
    expect(matchesTpalogSystem('QAS', { system: 'QAS' })).toBe(true);
    expect(matchesTpalogSystem('QAS.200', { system: 'QAS' })).toBe(true);
    expect(matchesTpalogSystem('QAS:200', { system: 'QAS', client: '200' })).toBe(true);
    expect(matchesTpalogSystem('QAS.ALL', { system: 'QAS', client: '200' })).toBe(true);
    expect(matchesTpalogSystem('QAS', { system: 'QAS', client: '200' })).toBe(true);
    expect(matchesTpalogSystem('QAS.100', { system: 'QAS', client: '200' })).toBe(false);
    expect(matchesTpalogSystem('PRD', { system: 'QAS' })).toBe(false);
    expect(matchesTpalogSystem('QASX', { system: 'QAS' })).toBe(false);
  });

  const step = (s: string, rc: string, at: string): ImportStep => ({
    step: s,
    stepText: '',
    returnCode: rc,
    at,
    source: 'TPALOG',
  });

  it.each([
    ['0000', 'imported'],
    ['0004', 'imported'],
    ['0006', 'imported'],
    ['0008', 'failed'],
    ['0012', 'failed'],
    ['5000', 'in_progress'],
    ['5008', 'in_progress'],
    ['', 'in_progress'],
  ])('main import RC %s → %s', (rc, status) => {
    expect(decideImportStatus('X', [step('I', rc, '2026-12-01T10:00:00')], null, 'QAS').status).toBe(status);
  });

  it('never says "not imported": no main import is no_evidence with the cache end', () => {
    const d = decideImportStatus('X', [step('H', '0000', '2026-12-01T10:00:00')], '2026-12-13T12:00:00', 'QAS');
    expect(d.status).toBe('no_evidence');
    expect(d.outcome).toContain('2026-12-13T12:00:00');
    expect(d.outcome).toContain('does not prove');
  });

  it('decides on the newest main import (a re-import after a failure)', () => {
    const d = decideImportStatus(
      'X',
      [step('I', '0000', '2026-12-02T10:00:00'), step('I', '0008', '2026-12-01T10:00:00')],
      null,
      'QAS',
    );
    expect(d).toMatchObject({ status: 'imported', importedAt: '2026-12-02T10:00:00', returnCode: '0000' });
    expect(d.overallReturnCode).toBe('0000');
  });
});

describe('SAPTransport import_status', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('classifies each request from TPALOG and TPSTAT on the confirmed target', async () => {
    const sql = install();
    const result = await handleToolCall(client(), cfgQas, 'SAPTransport', {
      action: 'import_status',
      ids: ALL_IDS.map((id) => id.toLowerCase()),
      target: 'QAS',
    });
    expect(result.isError).toBeUndefined();
    const body = json(result);
    expect(body).toMatchObject({
      source: 'tables',
      target: 'QAS',
      tpalogCachedUntil: '2026-12-13T12:00:00',
      tpstatAttributed: true,
      complete: true,
      tables: { TPALOG: 'read', TPALOGHDR: 'read', TPSTAT: 'read' },
    });
    const byId = Object.fromEntries(body.requests.map((r: { id: string }) => [r.id, r]));
    expect(byId.ECCK900010).toMatchObject({
      status: 'imported',
      importedAt: '2026-12-10T10:15:00',
      returnCode: '0004',
      overallReturnCode: '0008',
      evidence: 'TPALOG',
    });
    expect(byId.ECCK900010.outcome).toContain('check the transport log');
    // The PRD row of the same request is not evidence for QAS.
    expect(byId.ECCK900010.steps.every((s: { system?: string }) => s.system === 'QAS')).toBe(true);
    expect(byId.ECCK900020).toMatchObject({ status: 'failed', returnCode: '0008' });
    expect(byId.ECCK900030).toMatchObject({ status: 'in_progress', returnCode: '5004' });
    expect(byId.ECCK900040).toMatchObject({
      status: 'imported',
      evidence: 'TPSTAT',
      importedAt: '2026-12-15T14:30:00',
    });
    expect(byId.ECCK900050).toMatchObject({ status: 'no_evidence', evidence: null });
    expect(byId.ECCK900060).toMatchObject({ status: 'no_evidence', steps: [] });
    expect(byId.ECCK900060.outcome).toContain('2026-12-13T12:00:00');

    // Only the fixed allowlist, only SELECTs, only data-preview POSTs.
    const tables = sql.map((q) => /FROM\s+(\w+)/i.exec(q)?.[1]);
    expect(new Set(tables)).toEqual(new Set(['TPALOG', 'TPALOGHDR', 'TPSTAT']));
    expect(sql.every((q) => /^\s*SELECT\b/i.test(q))).toBe(true);
    for (const [url, init] of mockFetch.mock.calls) {
      const method = (init as RequestInit | undefined)?.method ?? 'GET';
      if (method !== 'GET' && method !== 'HEAD') expect(String(url)).toContain('/datapreview/freestyle');
    }
  });

  it('reads the same request for PRD from the shared TPALOG', async () => {
    install();
    const body = json(
      await handleToolCall(client(), cfgQas, 'SAPTransport', {
        action: 'import_status',
        ids: ['ECCK900010'],
        target: 'PRD',
      }),
    );
    expect(body.tpstatAttributed).toBe(false);
    expect(body.requests[0]).toMatchObject({ status: 'imported', importedAt: '2026-12-12T08:00:00' });
  });

  it('does not let TPSTAT decide when the connected system is not confirmed as the target', async () => {
    install();
    for (const config of [cfg, { ...cfg, ideSystemId: 'PRD' }]) {
      const body = json(
        await handleToolCall(client(), config, 'SAPTransport', {
          action: 'import_status',
          ids: ['ECCK900040'],
          target: 'QAS',
        }),
      );
      expect(body.tpstatAttributed).toBe(false);
      expect(body.tables.TPSTAT).toContain('not attributed');
      expect(body.requests[0]).toMatchObject({ status: 'no_evidence', evidence: null });
      // Still shown for the operator.
      expect(body.requests[0].steps[0]).toMatchObject({ source: 'TPSTAT', step: 'I' });
    }
  });

  it('filters by client for SID.CLIENT targets', async () => {
    install();
    const body = json(
      await handleToolCall(client(), cfgQas, 'SAPTransport', {
        action: 'import_status',
        ids: ['ECCK900020'],
        target: 'QAS.100',
      }),
    );
    expect(body.requests[0].status).toBe('no_evidence');
  });

  it('degrades to the remaining evidence when SAP refuses one table, and fails when both are refused', async () => {
    install({ ...BASE, TPSTAT: 'forbidden' });
    const partial = json(
      await handleToolCall(client(), cfgQas, 'SAPTransport', {
        action: 'import_status',
        ids: ['ECCK900010'],
        target: 'QAS',
      }),
    );
    expect(partial.complete).toBe(false);
    expect(partial.tables.TPSTAT).toMatch(/^unavailable/);
    expect(partial.requests[0].status).toBe('imported');

    vi.resetAllMocks();
    install({ ...BASE, TPSTAT: 'forbidden', TPALOG: 'forbidden' });
    const none = await handleToolCall(client(), cfgQas, 'SAPTransport', {
      action: 'import_status',
      ids: ['ECCK900010'],
      target: 'QAS',
    });
    expect(none.isError).toBe(true);
    expect(none.content[0]?.text).toContain('S_TABU');
  });

  it('marks a request whose steps hit the row cap as incomplete', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({
      TRKORR: 'ECCK900070',
      TARSYSTEM: 'QAS',
      TRCLI: '100',
      TRSTEP: 'G',
      RETCODE: '0000',
      TRTIME: `2026121${String(i).padStart(9, '0')}`.slice(0, 14),
    }));
    install({ ...BASE, TPALOG: { columns: TPALOG_COLS, rows: many } });
    const body = json(
      await handleToolCall(client(), cfgQas, 'SAPTransport', {
        action: 'import_status',
        ids: ['ECCK900070'],
        target: 'QAS',
      }),
    );
    expect(body.complete).toBe(false);
    expect(body.requests[0]).toMatchObject({ status: 'no_evidence', stepsComplete: false });
    expect(body.requests[0].steps.length).toBeLessThanOrEqual(30);
  });

  describe('gates', () => {
    it('is refused while SAP_ALLOW_TRANSPORT_HISTORY_READ is off', async () => {
      const result = await handleToolCall(client(), { ...DEFAULT_CONFIG, allowDataPreview: true }, 'SAPTransport', {
        action: 'import_status',
        ids: ['ECCK900010'],
        target: 'QAS',
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain('SAP_ALLOW_TRANSPORT_HISTORY_READ');
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('needs the data scope', async () => {
      install();
      const args = { action: 'import_status', ids: ['ECCK900010'], target: 'QAS' };
      const denied = await handleToolCall(client(), cfg, 'SAPTransport', args, auth(['read']));
      expect(denied.isError).toBe(true);
      expect(denied.content[0]?.text).toContain("'data' required");
      const allowed = await handleToolCall(client(), cfg, 'SAPTransport', args, auth(['read', 'data']));
      expect(allowed.isError).toBeUndefined();
    });

    it('enforces the data scope through the hyperfocused SAP tool too', async () => {
      const result = await handleToolCall(
        client(),
        { ...cfg, toolMode: 'hyperfocused' },
        'SAP',
        { action: 'transport', params: { action: 'import_status', ids: ['ECCK900010'], target: 'QAS' } },
        auth(['read']),
      );
      expect(result.isError).toBe(true);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it.each([['SAPTransport.import_status'], ['SAPTransport'], ['SAPRead.TABLE_QUERY'], ['SAPRead'], ['SAP.read']])(
      'a deny of %s denies import_status',
      async (pattern) => {
        const result = await handleToolCall(client(), { ...cfg, denyActions: [pattern] }, 'SAPTransport', {
          action: 'import_status',
          ids: ['ECCK900010'],
          target: 'QAS',
        });
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toContain('denied');
        expect(mockFetch).not.toHaveBeenCalled();
      },
    );

    it('is blocked by the safety ceiling when data preview is off', async () => {
      install();
      const result = await handleToolCall(
        client({ ...unrestrictedSafetyConfig(), allowDataPreview: false }),
        cfg,
        'SAPTransport',
        { action: 'import_status', ids: ['ECCK900010'], target: 'QAS' },
      );
      expect(result.isError).toBe(true);
      expect(mockFetch.mock.calls.some(([url]) => String(url).includes('/datapreview/'))).toBe(false);
    });

    it('honours SAP_BLOCKED_DATA_SOURCES (fails closed before reading the blocked table)', async () => {
      const sql = install();
      const result = await handleToolCall(
        client({ ...unrestrictedSafetyConfig(), blockedDataSources: ['TPSTAT'] }),
        cfg,
        'SAPTransport',
        { action: 'import_status', ids: ['ECCK900010'], target: 'QAS' },
      );
      expect(result.isError).toBe(true);
      expect(sql.some((q) => /FROM\s+TPSTAT/i.test(q))).toBe(false);
    });

    it('maps the per-call data budget error to guidance', async () => {
      mockFetch.mockImplementation((url: unknown) => {
        if (String(url).includes('/datapreview/freestyle')) {
          const big = 'X'.repeat(3 * 1024 * 1024);
          return Promise.resolve(mockResponse(200, tableData(['TRKORR'], [{ TRKORR: big }]), {}));
        }
        return Promise.resolve(mockResponse(200, '', { 'x-csrf-token': 'T' }));
      });
      const result = await handleToolCall(client(), cfg, 'SAPTransport', {
        action: 'import_status',
        ids: ['ECCK900010'],
        target: 'QAS',
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain('data-response budget');
    });

    it('validates ids and target before calling SAP', async () => {
      for (const args of [
        { target: 'QAS' },
        { ids: [], target: 'QAS' },
        { ids: ['ECCK900010'] },
        { ids: ['ECCK900010'], target: "QAS' OR '1'='1" },
        { ids: ["ECCK900010') OR ('1'='1"], target: 'QAS' },
        { ids: Array.from({ length: 101 }, (_, i) => `ECCK9${String(i).padStart(5, '0')}`), target: 'QAS' },
      ]) {
        const result = await handleToolCall(client(), cfg, 'SAPTransport', { action: 'import_status', ...args });
        expect(result.isError).toBe(true);
      }
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('rejects released_list-only parameters on import_status', async () => {
      for (const extra of [{ source: 'tables' }, { excludeIds: ['ECCK900011'] }, { releasedFrom: '2026-12-01' }]) {
        const result = await handleToolCall(client(), cfg, 'SAPTransport', {
          action: 'import_status',
          ids: ['ECCK900010'],
          target: 'QAS',
          ...extra,
        });
        expect(result.isError).toBe(true);
      }
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });
});
