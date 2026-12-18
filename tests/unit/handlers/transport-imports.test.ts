/**
 * SAPTransport import_status — TPALOG / TPALOGHDR / TPSTAT evidence of imports (ADR-0017).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdtApiError, AdtSafetyError } from '../../../src/adt/errors.js';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import {
  decideImportStatus,
  type ImportStep,
  incompleteImportStatus,
  matchesTpalogSystem,
  matchTpalogRow,
  parseImportTarget,
  readImportStatus,
} from '../../../src/adt/transport-imports.js';
import { getToolDefinitions } from '../../../src/handlers/tools.js';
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
    // Without a TARSYSTEM suffix the client comes from TRCLI; a blank one cannot decide.
    expect(matchesTpalogSystem('QAS', { system: 'QAS', client: '200' })).toBe(false);
    expect(matchesTpalogSystem('QAS', { system: 'QAS', client: '200' }, '200')).toBe(true);
    expect(matchesTpalogSystem('QAS', { system: 'QAS', client: '200' }, '100')).toBe(false);
    expect(matchTpalogRow('QAS', '', { system: 'QAS', client: '200' })).toBe('context');
    expect(matchTpalogRow('QAS.200', '100', { system: 'QAS', client: '200' })).toBe('decides');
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

  it('a DDIC error before a clean main import of the same run is reported in overallReturnCode', () => {
    const d = decideImportStatus(
      'X',
      [step('I', '0004', '2026-12-02T10:05:00'), step('H', '0008', '2026-12-02T10:00:00')],
      null,
      'QAS',
    );
    expect(d).toMatchObject({ status: 'imported', overallReturnCode: '0008' });
    expect(d.outcome).toContain('check the transport log');
  });

  it('groups a run by tp key, so a later separate run does not leak into overallReturnCode', () => {
    const keyed = (s: string, rc: string, at: string, tpKey: string): ImportStep => ({ ...step(s, rc, at), tpKey });
    const d = decideImportStatus(
      'X',
      [
        keyed('G', '0012', '2026-12-03T09:00:00', 'K2'),
        keyed('I', '0000', '2026-12-02T10:05:00', 'K1'),
        keyed('H', '0004', '2026-12-02T10:00:00', 'K1'),
      ],
      null,
      'QAS',
    );
    expect(d).toMatchObject({ status: 'imported', overallReturnCode: '0004' });
  });

  it('a main import without a time still decides, and alone forms its run', () => {
    const d = decideImportStatus(
      'X',
      [step('G', '0008', '2026-12-02T10:00:00'), { ...step('I', '0000', ''), at: null }],
      null,
      'QAS',
    );
    expect(d).toMatchObject({ status: 'imported', importedAt: null, overallReturnCode: '0000' });
  });

  it('does not claim "up to" when TPALOG was not read in full', () => {
    const d = decideImportStatus('X', [], '2026-12-13T12:00:00', 'QAS', false);
    expect(d.status).toBe('no_evidence');
    expect(d.outcome).not.toContain('up to');
    expect(d.outcome).toContain('not read in full');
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
    expect(body.requests[0]).toMatchObject({ status: 'incomplete', stepsComplete: false, evidence: null });
    expect(body.requests[0].steps.length).toBeLessThanOrEqual(30);
  });

  describe('client and attribution (review B1, S1, S2)', () => {
    const one = (rows: Array<Record<string, string>>, extra: Partial<Tables> = {}): Tables => ({
      ...BASE,
      TPALOG: { columns: [...TPALOG_COLS, 'TPSTAT_KEY'], rows },
      TPSTAT: { columns: TPSTAT_COLS, rows: [] },
      ...extra,
    });
    const call = async (target: string, config: ServerConfig = cfgQas) =>
      json(
        await handleToolCall(client(), config, 'SAPTransport', {
          action: 'import_status',
          ids: ['ECCK900080'],
          target,
        }),
      ).requests[0];
    const row = { TRKORR: 'ECCK900080', TARSYSTEM: 'QAS', TRSTEP: 'I', RETCODE: '0000', TRTIME: '20261216080000' };

    it('a main import into client 100 is not an import into client 200 (TRCLI without CTC)', async () => {
      install(one([{ ...row, TRCLI: '100' }]));
      expect((await call('QAS.200')).status).toBe('no_evidence');
      expect((await call('QAS.100')).status).toBe('imported');
      expect((await call('QAS')).status).toBe('imported');
    });

    it('a TPALOG row with a blank client is context only for a SID.CLIENT target', async () => {
      install(one([{ ...row, TRCLI: '' }]));
      const r = await call('QAS.100');
      expect(r.status).toBe('no_evidence');
      expect(r.steps[0]).toMatchObject({ step: 'I', decides: false });
    });

    it('a TPSTAT row with a blank client is context only for a SID.CLIENT target', async () => {
      const tpstat = {
        columns: TPSTAT_COLS,
        rows: [
          { TRKORR: 'ECCK900080', TARCLI: '', STEP: 'I', RETCODE: '0000', MODDATE: '20261216', MODTIME: '090000' },
        ],
      };
      install(one([], { TPSTAT: tpstat }));
      const r = await call('QAS.100');
      expect(r.status).toBe('no_evidence');
      expect(r.steps[0]).toMatchObject({ source: 'TPSTAT', decides: false });
      expect((await call('QAS')).status).toBe('imported');
    });

    it('a TPSTAT main import without a return code is in progress', async () => {
      const tpstat = {
        columns: TPSTAT_COLS,
        rows: [{ TRKORR: 'ECCK900080', TARCLI: '100', STEP: 'I', RETCODE: '', MODDATE: '20261216', MODTIME: '090000' }],
      };
      install(one([], { TPSTAT: tpstat }));
      expect(await call('QAS')).toMatchObject({ status: 'in_progress', evidence: 'TPSTAT' });
    });

    it('withdraws TPSTAT attribution when TPALOG ties its tp call to another system', async () => {
      const tpstat = {
        columns: [...TPSTAT_COLS, 'TIMESTAMP'],
        rows: [
          {
            TRKORR: 'ECCK900080',
            TARCLI: '100',
            STEP: 'I',
            RETCODE: '0000',
            MODDATE: '20261216',
            MODTIME: '090000',
            TIMESTAMP: 'TP20261216090000',
          },
        ],
      };
      // TPALOG says that tp call imported into PRD, yet the server is configured as QAS.
      install(one([{ ...row, TARSYSTEM: 'PRD', TRCLI: '100', TPSTAT_KEY: 'TP20261216090000' }], { TPSTAT: tpstat }));
      const body = json(
        await handleToolCall(client(), cfgQas, 'SAPTransport', {
          action: 'import_status',
          ids: ['ECCK900080'],
          target: 'QAS',
        }),
      );
      expect(body.tpstatAttributed).toBe(false);
      expect(body.notes.join(' ')).toContain('PRD');
      expect(body.requests[0].status).toBe('no_evidence');
    });

    it('answers without the cache end when only TPALOGHDR is refused', async () => {
      install({ ...BASE, TPALOGHDR: 'forbidden' });
      const body = json(
        await handleToolCall(client(), cfgQas, 'SAPTransport', {
          action: 'import_status',
          ids: ['ECCK900010', 'ECCK900060'],
          target: 'QAS',
        }),
      );
      expect(body.tables.TPALOGHDR).toMatch(/^unavailable/);
      expect(body.tpalogCachedUntil).toBeNull();
      expect(body.requests[0].status).toBe('imported');
      expect(body.requests[1].outcome).not.toContain('up to');
    });

    it('no_evidence does not claim "up to" when TPALOG is refused', async () => {
      install({ ...BASE, TPALOG: 'forbidden' });
      const body = json(
        await handleToolCall(client(), cfgQas, 'SAPTransport', {
          action: 'import_status',
          ids: ['ECCK900060'],
          target: 'QAS',
        }),
      );
      expect(body.complete).toBe(false);
      expect(body.requests[0].outcome).not.toContain('up to');
    });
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
      expect(result.content[0]?.text).toContain("'data' required");
      expect(mockFetch).not.toHaveBeenCalled();

      install();
      const allowed = await handleToolCall(
        client(),
        { ...cfgQas, toolMode: 'hyperfocused' },
        'SAP',
        { action: 'transport', params: { action: 'import_status', ids: ['ECCK900010'], target: 'QAS' } },
        auth(['read', 'data']),
      );
      expect(allowed.isError).toBeUndefined();
      expect(json(allowed).requests[0].status).toBe('imported');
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

describe('import_status — verification follow-ups (2026-12-17)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  const tpstatRow = {
    TRKORR: 'ECCK900080',
    TARCLI: '100',
    STEP: 'I',
    RETCODE: '0000',
    MODDATE: '20261216',
    MODTIME: '090000',
    TIMESTAMP: 'TP20261216090000',
  };

  it('filters TPALOG by the target system in SQL and cross-checks TPSTAT tp keys against other systems', async () => {
    const sql = install({ ...BASE, TPSTAT: { columns: [...TPSTAT_COLS, 'TIMESTAMP'], rows: [tpstatRow] } });
    const body = json(
      await handleToolCall(client(), cfgQas, 'SAPTransport', {
        action: 'import_status',
        ids: ['ECCK900080'],
        target: 'QAS.100',
      }),
    );
    const tpalog = sql.filter((q) => /FROM\s+TPALOG\b/i.test(q));
    expect(tpalog[0]).toMatch(/TRKORR IN \('ECCK900080'\) AND TARSYSTEM LIKE 'QAS%'/);
    expect(tpalog.some((q) => /TPSTAT_KEY IN \('TP20261216090000'\) AND TARSYSTEM NOT LIKE 'QAS%'/.test(q))).toBe(true);
    expect(body.tpstatAttributed).toBe(true);
    expect(body.requests[0]).toMatchObject({ status: 'imported', evidence: 'TPSTAT' });
  });

  it('skips the cross-check when TPSTAT cannot decide (not attributed)', async () => {
    const sql = install({ ...BASE, TPSTAT: { columns: [...TPSTAT_COLS, 'TIMESTAMP'], rows: [tpstatRow] } });
    await handleToolCall(client(), cfg, 'SAPTransport', {
      action: 'import_status',
      ids: ['ECCK900080'],
      target: 'QAS',
    });
    expect(sql.some((q) => /TPSTAT_KEY IN/.test(q))).toBe(false);
  });

  it('withdraws TPSTAT attribution when SAP refuses the cross-check', async () => {
    mockFetch.mockImplementation((url: unknown, init?: RequestInit) => {
      if (String(url).includes('/datapreview/freestyle')) {
        const body = String(init?.body ?? '');
        if (/TPSTAT_KEY IN/.test(body)) {
          return Promise.resolve(
            mockResponse(403, '<exc:exception><message>No authorization</message></exc:exception>', {}),
          );
        }
        if (/FROM\s+TPSTAT\b/i.test(body)) {
          return Promise.resolve(mockResponse(200, tableData([...TPSTAT_COLS, 'TIMESTAMP'], [tpstatRow]), {}));
        }
        return Promise.resolve(mockResponse(200, tableData([], []), {}));
      }
      return Promise.resolve(mockResponse(200, '', { 'x-csrf-token': 'T' }));
    });
    const body = json(
      await handleToolCall(client(), cfgQas, 'SAPTransport', {
        action: 'import_status',
        ids: ['ECCK900080'],
        target: 'QAS',
      }),
    );
    expect(body.tpstatAttributed).toBe(false);
    expect(body.notes.join(' ')).toContain('cross-check');
    expect(body.requests[0].status).toBe('no_evidence');
  });

  it('an attributed TPSTAT read cut at the row cap is incomplete; a non-attributed one does not decide anyway', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({
      ...tpstatRow,
      STEP: i === 0 ? 'I' : 'G',
      MODTIME: String(100000 + i).slice(-6),
    }));
    install({ ...BASE, TPALOG: { columns: TPALOG_COLS, rows: [] }, TPSTAT: { columns: TPSTAT_COLS, rows: many } });
    const attributed = json(
      await handleToolCall(client(), cfgQas, 'SAPTransport', {
        action: 'import_status',
        ids: ['ECCK900080'],
        target: 'QAS',
      }),
    );
    expect(attributed.requests[0]).toMatchObject({ status: 'incomplete', stepsComplete: false });
    const other = json(
      await handleToolCall(client(), cfg, 'SAPTransport', {
        action: 'import_status',
        ids: ['ECCK900080'],
        target: 'QAS',
      }),
    );
    expect(other.requests[0]).toMatchObject({ status: 'no_evidence', stepsComplete: false });
  });

  it('advertises import_status only with the history switch and data preview on', () => {
    const actions = (config: ServerConfig) => {
      const tool = getToolDefinitions(config).find((t) => t.name === 'SAPTransport');
      const props = tool?.inputSchema.properties as Record<string, { enum?: string[]; description?: string }>;
      return { enum: props.action.enum ?? [], text: `${props.action.description} ${props.target.description}` };
    };
    for (const config of [
      DEFAULT_CONFIG,
      { ...DEFAULT_CONFIG, allowDataPreview: true },
      { ...DEFAULT_CONFIG, allowTransportHistoryRead: true },
    ]) {
      expect(actions(config).enum).not.toContain('import_status');
      expect(actions(config).text).not.toContain('import_status');
    }
    expect(actions(cfg).enum).toContain('import_status');
    expect(actions(cfg).text).toContain('import_status');
  });

  it('overallReturnCode ignores 152 and 5000+ steps of the same run', () => {
    const s = (step: string, rc: string): ImportStep => ({
      step,
      stepText: '',
      returnCode: rc,
      at: '2026-12-10T10:00:00',
      source: 'TPALOG',
      tpKey: 'K1',
    });
    const r = decideImportStatus('X', [s('I', '0004'), s('G', '0152'), s('R', '5004'), s('A', '0006')], null, 'QAS');
    expect(r).toMatchObject({ status: 'imported', overallReturnCode: '0006' });
  });

  it('incompleteImportStatus names the newest main import seen but never decides', () => {
    const r = incompleteImportStatus(
      'X',
      [{ step: 'I', stepText: '', returnCode: '0000', at: '2026-12-10T10:00:00', source: 'TPALOG' }],
      'QAS',
    );
    expect(r).toMatchObject({ status: 'incomplete', importedAt: null, returnCode: null, evidence: null });
    expect(r.outcome).toContain('2026-12-10T10:00:00');
  });

  describe('only SAP-side refusals (AdtApiError) degrade a table to "unavailable"', () => {
    const okRows = { columns: [], rows: [] };
    const fake = (tpstatError: Error) =>
      ({
        safety: unrestrictedSafetyConfig(),
        runTableQuery: vi.fn(async (table: string) => {
          if (table === 'TPSTAT') throw tpstatError;
          return okRows;
        }),
      }) as unknown as Parameters<typeof readImportStatus>[0];

    it('an AdtApiError on TPSTAT degrades TPSTAT only', async () => {
      const result = await readImportStatus(
        fake(new AdtApiError('No authorization', 403, '/sap/bc/adt/datapreview/freestyle')),
        ['ECCK900080'],
        { system: 'QAS' },
        'QAS',
      );
      expect(result.tables.TPSTAT).toMatch(/^unavailable/);
      expect(result.complete).toBe(false);
    });

    it.each([
      ['safety ceiling', new AdtSafetyError('Data preview is blocked')],
      ['blocklist / other ARC-1 gate', new Error('DATA_SOURCE_BLOCKED: TPSTAT')],
    ])('a %s error on TPSTAT fails the call', async (_label, error) => {
      await expect(readImportStatus(fake(error), ['ECCK900080'], { system: 'QAS' }, 'QAS')).rejects.toBe(error);
    });

    // Verification 2, N3: the TPALOGHDR read and the TPSTAT cross-check follow the same rule.
    const tpstatRow = {
      TRKORR: 'ECCK900080',
      TARCLI: '100',
      STEP: 'I',
      RETCODE: '0000',
      MODDATE: '20261215',
      MODTIME: '143000',
      TIMESTAMP: '20261215142900',
    };
    const fakeAt = (where: 'TPALOGHDR' | 'cross-check', error: Error) =>
      ({
        safety: unrestrictedSafetyConfig(),
        runTableQuery: vi.fn(async (table: string, q: { where?: Array<{ op: string }> }) => {
          if (where === 'TPALOGHDR' && table === 'TPALOGHDR') throw error;
          const crossCheck = table === 'TPALOG' && (q.where ?? []).some((w) => w.op === 'NOT LIKE');
          if (where === 'cross-check' && crossCheck) throw error;
          if (table === 'TPSTAT') return { columns: Object.keys(tpstatRow), rows: [tpstatRow] };
          return okRows;
        }),
      }) as unknown as Parameters<typeof readImportStatus>[0];

    it.each([['TPALOGHDR' as const], ['cross-check' as const]])(
      'an AdtApiError on the %s read degrades, never fails the call',
      async (where) => {
        const result = await readImportStatus(
          fakeAt(where, new AdtApiError('No authorization', 403, '/sap/bc/adt/datapreview/freestyle')),
          ['ECCK900080'],
          { system: 'QAS' },
          'QAS',
        );
        expect(result).toBeDefined();
        if (where === 'cross-check') expect(result.tpstatAttributed).toBe(false);
      },
    );

    it.each([
      ['TPALOGHDR' as const, new AdtSafetyError('Data preview is blocked')],
      ['TPALOGHDR' as const, new Error('DATA_SOURCE_BLOCKED: TPALOGHDR')],
      ['cross-check' as const, new AdtSafetyError('Data preview is blocked')],
      ['cross-check' as const, new Error('DATA_SOURCE_BLOCKED: TPALOG')],
    ])('an ARC-1 error on the %s read fails the call (%s)', async (where, error) => {
      await expect(readImportStatus(fakeAt(where, error), ['ECCK900080'], { system: 'QAS' }, 'QAS')).rejects.toBe(
        error,
      );
    });
  });
});

// Verification 2026-12-17, SEGUITO 2: guards that survived mutation without a test of their own.
describe('import_status defense-in-depth guards', () => {
  it('ACTION_POLICY keeps import_status on the data scope as a Query operation', async () => {
    const { ACTION_POLICY } = await import('../../../src/authz/policy.js');
    const { OperationType } = await import('../../../src/adt/safety.js');
    expect(ACTION_POLICY['SAPTransport.import_status']).toEqual({
      scope: 'data',
      opType: OperationType.Query,
      featureGate: 'transport',
    });
  });

  it('the handler itself refuses when SAPRead.TABLE_QUERY is denied, without any SAP call', async () => {
    const { handleImportStatus } = await import('../../../src/handlers/transport-imports.js');
    const runTableQuery = vi.fn();
    const fakeClient = { safety: unrestrictedSafetyConfig(), runTableQuery } as unknown as Parameters<
      typeof handleImportStatus
    >[0];
    const result = await handleImportStatus(
      fakeClient,
      { ids: ['ECCK900010'], target: 'QAS' },
      {
        ...DEFAULT_CONFIG,
        allowTransportHistoryRead: true,
        allowDataPreview: true,
        denyActions: ['SAPRead.TABLE_QUERY'],
      },
    );
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('TABLE_QUERY');
    expect(runTableQuery).not.toHaveBeenCalled();
  });
});
