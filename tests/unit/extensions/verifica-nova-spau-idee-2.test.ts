// Second independent adversarial verification of feat/nova-spau-idee (commit 983942e5, code c57499c).
// Simulated data only: no SAP system is touched. Variants of I1/I3, boundary of the PO decision I2.
import { describe, expect, it } from 'vitest';
import { classifyEntry, type RevisionRef } from '../../../src/extensions/nova-spau/modifications.js';
import { createModificationsTool } from '../../../src/extensions/nova-spau/modifications-tool.js';
import type { PluginDataReader } from '../../../src/public/index.js';
import { createMockToolContext } from '../../../src/public/testing.js';

const SAP_SRC = 'REPORT zstd.\nWRITE / 1.\n';
const EQ = { equal: true, currentSha256: 'a', sapSha256: 'a' };

const v = (author: string, ts: string, n?: string) => ({
  author,
  timestamp: ts,
  uri: n ? `/sap/bc/adt/x/source/main/versions/${ts}/${n}/content` : `/sap/bc/adt/vers/${ts}/${author}/x`,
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

async function run(ctx: ReturnType<typeof harness>) {
  const tool = createModificationsTool();
  const res = await tool.handler(tool.schema.parse({}), ctx);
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
const mod = (revisions: RevisionRef[]) => classifyEntry({ isNote: false, revisions, comparison: EQ });
const note = (revisions: RevisionRef[]) =>
  classifyEntry({ isNote: true, noteLinked: true, noteNumber: '0002345678', revisions, comparison: EQ });

describe('verifica 2: I1 varianti (versioni del cliente senza numero)', () => {
  it('più versioni del cliente senza numero tra due SAP → conflitto R1', () => {
    const r = mod([SAP1, v('DEV1', '2025-01-01T00:00:00Z'), v('DEV2', '2025-06-01T00:00:00Z'), SAP3]);
    expect(r).toMatchObject({ classification: 'conflict', rule: 'R1' });
  });
  it('versione del cliente senza numero come ULTIMA, attivo = SAP → R6, non reset', () => {
    const r = mod([SAP1, SAP3, v('DEV1', '2026-06-01T00:00:00Z')]);
    expect(r).toMatchObject({ classification: 'review', rule: 'R6' });
  });
  it('numeri misti (cliente numerato e non numerato, SAP dopo) → R1', () => {
    const r = mod([v('DEV1', '2023-01-01T00:00:00Z'), SAP1, v('DEV1', '2025-01-01T00:00:00Z', '00002'), SAP3]);
    expect(r.rule).toBe('R1');
  });
  it('cliente senza numero PRIMA della sola versione SAP → R1 (modifica)', () => {
    expect(mod([v('DEV1', '2023-01-01T00:00:00Z'), SAP3]).rule).toBe('R1');
  });
  it('cliente senza numero e senza data leggibile, modifica: mai reset in nessun ordine', () => {
    const odd = v('DEV1', 'not-a-date');
    for (const order of [
      [SAP1, odd, SAP3],
      [odd, SAP1, SAP3],
      [SAP1, SAP3, odd],
    ]) {
      expect(mod(order).classification).not.toBe('reset_candidate');
    }
  });
  it('strumento: più versioni senza numero, attivo = SAP → non reset', async () => {
    const c1 = v('DEV1', '2025-01-01T00:00:00Z');
    const c2 = v('DEV2', '2026-06-01T00:00:00Z');
    const ctx = harness({
      rows: [row({})],
      revisions: { 'INCL|MV45AFZZ||': [SAP1, c1, SAP3, c2] },
      sources: { [SAP1.uri]: SAP_SRC, [SAP3.uri]: SAP_SRC },
      active: { 'INCL|MV45AFZZ': SAP_SRC },
    });
    expect((await run(ctx)).objects[0]).toMatchObject({ classification: 'conflict', rule: 'R1' });
  });
});

describe('verifica 2: I3 varianti (cliente dopo l’ultima SAP)', () => {
  it('modifica, cliente numerato dopo l’ultima SAP → R6', () => {
    expect(mod([SAP1, v('DEV1', '2026-06-01T00:00:00Z', '00004')])).toMatchObject({ rule: 'R6' });
  });
  it('bozza inattiva del cliente (99999), modifica e nota → R6', () => {
    const draft = v('DEV1', '2026-06-01T00:00:00Z', '99999');
    expect(mod([SAP1, draft]).rule).toBe('R6');
    expect(note([SAP1, draft]).rule).toBe('R6');
  });
  it('attivo 00000 con autore cliente (dopo un reset in SPAU) resta R2: non è una versione', () => {
    expect(mod([SAP1, v('DEV1', '2026-06-01T00:00:00Z', '00000')]).rule).toBe('R2');
  });
  it('classe: CCIMP in R6 (cliente dopo SAP) + METH uguale a SAP → oggetto in review, non reset', async () => {
    const cls = 'CL_SAP_STD';
    const ccimp = `${cls.padEnd(30, '=')}CCIMP`;
    const custImpl = v('DEV1', '2026-06-01T00:00:00Z', '00004');
    const ctx = harness({
      rows: [
        row({ OBJ_TYPE: 'CLAS', OBJ_NAME: cls, SUB_TYPE: 'REPS', SUB_NAME: ccimp }),
        row({ OBJ_TYPE: 'CLAS', OBJ_NAME: cls, SUB_TYPE: 'METH', SUB_NAME: `${cls.padEnd(30, ' ')}RUN` }),
      ],
      revisions: { [`CLAS|${cls}|implementations|`]: [SAP1, custImpl], [`CLAS|${cls}|main|`]: [SAP3] },
      sources: { [SAP1.uri]: SAP_SRC, [SAP3.uri]: SAP_SRC },
      active: { [`CLAS|${cls}|implementations`]: SAP_SRC, [`CLAS|${cls}|main`]: SAP_SRC },
    });
    const out = (await run(ctx)).objects[0];
    expect(out).toMatchObject({ classification: 'review', rule: 'R6' });
  });
  it('classe: METH (main) con cliente senza numero dopo SAP + CCIMP uguale a SAP → review', async () => {
    const cls = 'CL_SAP_STD';
    const ccimp = `${cls.padEnd(30, '=')}CCIMP`;
    const custMain = v('DEV1', '2026-06-01T00:00:00Z');
    const ctx = harness({
      rows: [
        row({ OBJ_TYPE: 'CLAS', OBJ_NAME: cls, SUB_TYPE: 'REPS', SUB_NAME: ccimp }),
        row({ OBJ_TYPE: 'CLAS', OBJ_NAME: cls, SUB_TYPE: 'METH', SUB_NAME: `${cls.padEnd(30, ' ')}RUN` }),
      ],
      revisions: { [`CLAS|${cls}|implementations|`]: [SAP1], [`CLAS|${cls}|main|`]: [SAP3, custMain] },
      sources: { [SAP1.uri]: SAP_SRC, [SAP3.uri]: SAP_SRC },
      active: { [`CLAS|${cls}|implementations`]: SAP_SRC, [`CLAS|${cls}|main`]: SAP_SRC },
    });
    expect((await run(ctx)).objects[0].classification).toBe('review');
  });
  it('classe solo nota: CCIMP con cliente dopo SAP → review (nota, non reset)', async () => {
    const cls = 'CL_SAP_STD';
    const ccimp = `${cls.padEnd(30, '=')}CCIMP`;
    const ctx = harness({
      rows: [row({ OBJ_TYPE: 'CLAS', OBJ_NAME: cls, SUB_NAME: ccimp, OPERATION: 'NOTE', INT_NAME: '0002345678' })],
      revisions: { [`CLAS|${cls}|implementations|`]: [SAP1, v('DEV1', '2026-06-01T00:00:00Z', '00004')] },
      sources: { [SAP1.uri]: SAP_SRC },
      active: { [`CLAS|${cls}|implementations`]: SAP_SRC },
    });
    expect((await run(ctx)).objects[0]).toMatchObject({ classification: 'review', rule: 'R6' });
  });
});

describe('verifica 2: confine tra R2 (decisione PO I2) e R6', () => {
  // PO DECISION I2 (2026-12-19, «Reset, come SPAU»): not a defect, the decided behaviour.
  it('[I2, decisione PO] nota sola, cliente TRA due SAP, attivo = SAP → R2', () => {
    expect(note([SAP1, v('DEV1', '2025-01-01T00:00:00Z', '00002'), SAP3]).rule).toBe('R2');
  });
  it('nota sola, cliente DOPO l’ultima SAP → R6', () => {
    expect(note([SAP1, v('DEV1', '2026-06-01T00:00:00Z', '00004')]).rule).toBe('R6');
  });
  it('nota sola, cliente PRIMA della sola SAP (nota obsoleta classica) → R2 [la doc parla solo di «tra due SAP»: SEGUITO]', () => {
    expect(note([v('DEV1', '2023-01-01T00:00:00Z', '00001'), SAP3]).rule).toBe('R2');
  });
  it('[SEGUITO S1] nota sola, cliente DOPO SAP ma con data non leggibile → R2 invece di R6 (ordinamento come testo)', () => {
    // documents current behaviour: the roadmap says tested cases "err toward conflict" — true for
    // modifications, not for notes. Not a normal-use defect: ADT feeds carry ISO timestamps.
    expect(note([SAP1, v('DEV1', '19.06.2026 10:00')]).rule).toBe('R2');
  });
  it('conflitto prima di tutto: modifica + nota sullo stesso oggetto con cliente dopo SAP → R1', () => {
    const r = classifyEntry({
      isNote: false,
      overlapsOtherOrigin: true,
      revisions: [SAP1, v('DEV1', '2026-06-01T00:00:00Z', '00004')],
      comparison: EQ,
    });
    expect(r).toMatchObject({ classification: 'conflict', rule: 'R1' });
  });
});
