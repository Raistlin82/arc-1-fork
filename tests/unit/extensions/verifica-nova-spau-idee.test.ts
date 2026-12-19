// Independent adversarial verification of feat/nova-spau-idee (commit e67f7c3a), PO decision 36.
// Simulated data only: no SAP system is touched. Tests marked "RED on e67f7c3a" document defects.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AdtClient } from '../../../src/adt/client.js';
import { defaultSafetyConfig, unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { classifyEntry, type RevisionRef } from '../../../src/extensions/nova-spau/modifications.js';
import { createModificationsTool } from '../../../src/extensions/nova-spau/modifications-tool.js';
import type { PluginDataReader } from '../../../src/public/index.js';
import { createMockToolContext } from '../../../src/public/testing.js';
import { createPluginDataReader } from '../../../src/server/safe-http-client.js';

const SAP_SRC = 'REPORT zstd.\nWRITE / 1.\n';
const CUST_SRC = 'REPORT zstd.\n* customer change\nWRITE / 2.\n';

const v = (author: string, ts: string, n?: string): { author: string; timestamp: string; uri: string } => ({
  author,
  timestamp: ts,
  uri: n ? `/sap/bc/adt/programs/includes/X/source/main/versions/${ts}/${n}/content` : `/sap/bc/adt/vers/${ts}/x`,
});

function harness(opts: {
  rows: Record<string, string>[];
  revisions: Record<string, ReturnType<typeof v>[]>;
  sources: Record<string, string>;
  active: Record<string, string>;
}) {
  const data: PluginDataReader = {
    async tableQuery(_t, query) {
      return { columns: [...query.columns], rows: opts.rows };
    },
  };
  const read = async (key: string) => {
    const source = opts.active[key];
    if (source === undefined) throw new Error(`no active source ${key}`);
    return { source, notModified: false, statusCode: 200 };
  };
  const client = {
    async getRevisions(type: string, name: string, o: { include?: string; group?: string } = {}) {
      const key = [type, name, o.include ?? '', o.group ?? ''].join('|');
      return { object: { name, type }, revisions: (opts.revisions[key] ?? []).map((r) => ({ id: '', ...r })) };
    },
    async getRevisionSource(uri: string) {
      return opts.sources[uri] ?? '';
    },
    getProgram: (n: string) => read(`PROG|${n}`),
    getInclude: (n: string) => read(`INCL|${n}`),
    getClassInclude: (n: string, i: string) => read(`CLAS|${n}|${i}`),
    getClass: (n: string) => read(`CLAS|${n}|main`),
    getFunction: (g: string, n: string) => read(`FUNC|${g}|${n}`),
  };
  return createMockToolContext({ client, data, scopes: ['data'] });
}

async function run(ctx: ReturnType<typeof harness>, args: Record<string, unknown> = {}) {
  const tool = createModificationsTool();
  const res = await tool.handler(tool.schema.parse(args), ctx);
  return JSON.parse(res.content[0]?.text ?? '{}');
}

const row = (f: Record<string, string>) => ({
  OBJ_TYPE: 'PROG',
  OBJ_NAME: 'SAPMV45A',
  SUB_TYPE: 'REPS',
  SUB_NAME: 'MV45AFZZ',
  INT_TYPE: '',
  INT_NAME: '',
  OPERATION: 'MOD',
  MOD_USER: 'DEV1',
  MOD_DATE: '20260101',
  ...f,
});

const SAP1 = v('SAP', '2024-01-01T00:00:00Z', '00001');
const SAP3 = v('SAP', '2026-01-01T00:00:00Z', '00003');

// ------------------------------------------------------------------------------------------------
// False "reset" (data loss): after an upgrade the ACTIVE source is SAP's new version and the
// customer's change lives only in a stored customer version. Every such case must ask a person.
// ------------------------------------------------------------------------------------------------
describe('verifica: falso reset', () => {
  it('[I1, RED on e67f7c3a] a customer version WITHOUT a readable number followed by a newer SAP version is a conflict, not a reset', async () => {
    const custUnnumbered = v('DEV1', '2025-01-01T00:00:00Z'); // no 5-digit number in the URI, id ''
    const ctx = harness({
      rows: [row({})],
      revisions: { 'INCL|MV45AFZZ||': [SAP1, custUnnumbered, SAP3] },
      sources: { [SAP1.uri]: SAP_SRC, [custUnnumbered.uri]: CUST_SRC, [SAP3.uri]: SAP_SRC },
      active: { 'INCL|MV45AFZZ': SAP_SRC }, // upgrade overwrote the customer change
    });
    const out = await run(ctx);
    expect(out.objects[0].classification).not.toBe('reset_candidate');
  });

  it('[I1, RED on e67f7c3a] same case on the pure rule: classifyEntry ignores the unnumbered customer version in R1', () => {
    const revisions: RevisionRef[] = [SAP1, v('DEV1', '2025-01-01T00:00:00Z'), SAP3];
    const res = classifyEntry({
      isNote: false,
      revisions,
      comparison: { equal: true, currentSha256: 'a', sapSha256: 'a' },
    });
    expect(res.classification).not.toBe('reset_candidate');
  });

  // I2 — PO DECISION (2026-12-19, «Reset, come SPAU»): a NOTE-only object whose active source equals the
  // newest SAP version stays a reset candidate even with a customer version in between, as SPAU treats
  // an obsolete note. This test checks the decided behaviour (the verification flagged it as a risk).
  it('[I2, PO decision] a note-only object with a customer version followed by a newer SAP version, active = SAP, stays a reset candidate', async () => {
    const custManual = v('DEV1', '2025-01-01T00:00:00Z', '00002');
    const ctx = harness({
      rows: [row({ OPERATION: 'NOTE', INT_NAME: '0002345678' })],
      revisions: { 'INCL|MV45AFZZ||': [SAP1, custManual, SAP3] },
      sources: { [SAP1.uri]: SAP_SRC, [custManual.uri]: CUST_SRC, [SAP3.uri]: SAP_SRC },
      active: { 'INCL|MV45AFZZ': SAP_SRC },
    });
    const out = await run(ctx);
    expect(out.objects[0]).toMatchObject({ classification: 'reset_candidate', rule: 'R2' });
  });

  it('[I3, RED on e67f7c3a] a modification whose newest stored version is the customer one, with active = SAP, asks a person (not reset)', async () => {
    const cust = v('DEV1', '2025-01-01T00:00:00Z', '00002');
    const ctx = harness({
      rows: [row({})],
      revisions: { 'INCL|MV45AFZZ||': [SAP1, cust] },
      sources: { [SAP1.uri]: SAP_SRC, [cust.uri]: CUST_SRC },
      active: { 'INCL|MV45AFZZ': SAP_SRC },
    });
    const out = await run(ctx);
    expect(out.objects[0].classification).not.toBe('reset_candidate');
  });

  it('active equal to a NON-newest SAP version is not a reset', async () => {
    const ctx = harness({
      rows: [row({})],
      revisions: { 'INCL|MV45AFZZ||': [SAP1, SAP3] },
      sources: { [SAP1.uri]: SAP_SRC, [SAP3.uri]: 'REPORT zstd.\nWRITE / 3.\n' },
      active: { 'INCL|MV45AFZZ': SAP_SRC },
    });
    expect((await run(ctx)).objects[0].classification).not.toBe('reset_candidate');
  });

  it('inner blanks or an extra empty line in the middle are not "equal"', async () => {
    for (const active of ['REPORT zstd.\nWRITE /  1.\n', 'REPORT zstd.\n\nWRITE / 1.\n']) {
      const ctx = harness({
        rows: [row({})],
        revisions: { 'INCL|MV45AFZZ||': [SAP1] },
        sources: { [SAP1.uri]: SAP_SRC },
        active: { 'INCL|MV45AFZZ': active },
      });
      expect((await run(ctx)).objects[0].classification).not.toBe('reset_candidate');
    }
  });

  it('author DDIC / SAP* is not the SAP base; only "SAP" is', async () => {
    const ctx = harness({
      rows: [row({})],
      revisions: { 'INCL|MV45AFZZ||': [v('DDIC', '2024-01-01T00:00:00Z', '00001')] },
      sources: {},
      active: { 'INCL|MV45AFZZ': '' },
    });
    expect((await run(ctx)).objects[0].classification).toBe('review');
  });

  it('work states 00000 / 99999 are never the SAP base', async () => {
    const w0 = v('SAP', '2026-06-01T00:00:00Z', '00000');
    const w9 = v('SAP', '2026-06-02T00:00:00Z', '99999');
    const ctx = harness({
      rows: [row({})],
      revisions: { 'INCL|MV45AFZZ||': [w0, w9] },
      sources: { [w0.uri]: SAP_SRC, [w9.uri]: SAP_SRC },
      active: { 'INCL|MV45AFZZ': SAP_SRC },
    });
    expect((await run(ctx)).objects[0].classification).toBe('review');
  });

  it('active source not readable: never a reset', async () => {
    const ctx = harness({
      rows: [row({})],
      revisions: { 'INCL|MV45AFZZ||': [SAP1] },
      sources: { [SAP1.uri]: SAP_SRC },
      active: {},
    });
    expect((await run(ctx)).objects[0].classification).not.toBe('reset_candidate');
  });

  it('class with CCIMP equal to SAP but a METH part whose active read fails: not a reset', async () => {
    const cls = 'CL_SAP_STD';
    const ccimp = `${cls.padEnd(30, '=')}CCIMP`;
    const ctx = harness({
      rows: [
        row({ OBJ_TYPE: 'CLAS', OBJ_NAME: cls, SUB_TYPE: 'REPS', SUB_NAME: ccimp }),
        row({ OBJ_TYPE: 'CLAS', OBJ_NAME: cls, SUB_TYPE: 'METH', SUB_NAME: `${cls.padEnd(30, ' ')}RUN` }),
      ],
      revisions: { [`CLAS|${cls}|implementations|`]: [SAP1], [`CLAS|${cls}|main|`]: [SAP3] },
      sources: { [SAP1.uri]: SAP_SRC, [SAP3.uri]: SAP_SRC },
      active: { [`CLAS|${cls}|implementations`]: SAP_SRC },
    });
    expect((await run(ctx)).objects[0].classification).not.toBe('reset_candidate');
  });

  it('modification + note on the same object is a conflict first (R1), even when active = SAP', async () => {
    const ctx = harness({
      rows: [row({}), row({ OPERATION: 'NOTE', INT_NAME: '0001234567' })],
      revisions: { 'INCL|MV45AFZZ||': [SAP1] },
      sources: { [SAP1.uri]: SAP_SRC },
      active: { 'INCL|MV45AFZZ': SAP_SRC },
    });
    const out = await run(ctx);
    expect(out.objects[0]).toMatchObject({ classification: 'conflict', rule: 'R1' });
  });

  it('duplicate SMODILOG rows of the same object give one object', async () => {
    const ctx = harness({ rows: [row({}), row({}), row({})], revisions: {}, sources: {}, active: {} });
    const out = await run(ctx, { compareVersions: false });
    expect(out.objects).toHaveLength(1);
    expect(out.objects[0].classification).toBe('review');
  });
});

// ------------------------------------------------------------------------------------------------
// Security and boundary.
// ------------------------------------------------------------------------------------------------
describe('verifica: sicurezza', () => {
  it('schema refuses SQL-shaped arguments and oversized maxRows', () => {
    const schema = createModificationsTool().schema;
    expect(() => schema.parse({ objectName: "X' OR '1'='1" })).toThrow();
    expect(() => schema.parse({ objectType: 'PROG;' })).toThrow();
    expect(() => schema.parse({ maxRows: 5001 })).toThrow();
    expect(() => schema.parse({ extra: 1 })).toThrow();
  });

  it('the tool source uses no ctx.run, ctx.http or write call', () => {
    for (const f of ['modifications.ts', 'modifications-tool.ts']) {
      const src = readFileSync(join('src/extensions/nova-spau', f), 'utf8').replace(/^\s*\/\/.*$/gm, '');
      expect(src).not.toMatch(/ctx\.run|ctx\.http|\.post\(|\.put\(|\.delete\(|classRun|programRun/);
    }
  });

  it('core never imports src/extensions', () => {
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((n) => {
        const p = join(d, n);
        return statSync(p).isDirectory() ? (n === 'extensions' ? [] : walk(p)) : [p];
      });
    const offenders = walk('src').filter((p) => /from ['"][^'"]*extensions\//.test(readFileSync(p, 'utf8')));
    expect(offenders).toEqual([]);
  });

  const reader = (client: unknown, o: { allow?: boolean; deny?: string[]; tables?: string[] } = {}) =>
    createPluginDataReader(client as AdtClient, {
      allowPluginDataRead: o.allow ?? true,
      toolScope: 'data',
      opLabel: 'Custom_NovaSpauModifications',
      denyActions: o.deny ?? [],
      dataTables: o.tables ?? ['SMODILOG'],
    });
  const q = { columns: ['OBJ_NAME'] };

  it('SAP_ALLOW_PLUGIN_DATA_READ off → refused', async () => {
    await expect(
      reader({ safety: unrestrictedSafetyConfig() }, { allow: false }).tableQuery('SMODILOG', q),
    ).rejects.toThrow(/SAP_ALLOW_PLUGIN_DATA_READ/);
  });

  it('SAP_DENY_ACTIONS SAPRead.TABLE_QUERY → refused', async () => {
    await expect(
      reader({ safety: unrestrictedSafetyConfig() }, { deny: ['SAPRead.TABLE_QUERY'] }).tableQuery('SMODILOG', q),
    ).rejects.toThrow(/SAP_DENY_ACTIONS/);
  });

  it('a table outside dataTables → refused', async () => {
    await expect(reader({ safety: unrestrictedSafetyConfig() }).tableQuery('USR02', q)).rejects.toThrow(/dataTables/);
  });

  it('SAP_ALLOW_DATA_PREVIEW off → refused by core before any HTTP call', async () => {
    const client = Object.assign(Object.create(AdtClient.prototype), { safety: defaultSafetyConfig() });
    await expect(reader(client).tableQuery('SMODILOG', q)).rejects.toThrow();
  });
});
