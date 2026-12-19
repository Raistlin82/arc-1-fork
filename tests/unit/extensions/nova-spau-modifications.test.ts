import { describe, expect, it } from 'vitest';
import {
  buildInventory,
  type ClassifyInput,
  classIncludeOf,
  classifyEntry,
  compareSources,
  deltaBase,
  parseSmodilogRow,
  revisionNumberOf,
  SMODILOG_COLUMNS,
  splitPaddedSubName,
  versionTargetOf,
} from '../../../src/extensions/nova-spau/modifications.js';
import {
  createModificationsTool,
  MAX_ROWS,
  MAX_VERSION_TARGETS,
  MODIFICATIONS_TOOL,
} from '../../../src/extensions/nova-spau/modifications-tool.js';
import type { PluginDataReader, PluginTableQuery } from '../../../src/public/index.js';
import { createMockToolContext } from '../../../src/public/testing.js';

const pad30 = (s: string) => s.padEnd(30, ' ');

function row(fields: Partial<Record<(typeof SMODILOG_COLUMNS)[number], string>>): Record<string, string> {
  return {
    OBJ_TYPE: 'PROG',
    OBJ_NAME: 'SAPMV45A',
    SUB_TYPE: 'REPS',
    SUB_NAME: 'MV45AFZZ',
    INT_TYPE: '',
    INT_NAME: '',
    OPERATION: 'MOD',
    MOD_USER: 'DEV1',
    MOD_DATE: '20260101',
    ...fields,
  };
}

describe('nova-spau modifications — SUB_NAME padded to 30 characters', () => {
  it('splits the owner (first 30 characters) from the component', () => {
    expect(splitPaddedSubName(`${pad30('CL_SALES_HELPER')}CHECK_ORDER`)).toEqual({
      owner: 'CL_SALES_HELPER',
      component: 'CHECK_ORDER',
    });
  });

  it('splits a 30-character owner that has no padding at all', () => {
    const owner = 'CL_A_VERY_LONG_CLASS_NAME_XY30';
    expect(owner).toHaveLength(30);
    expect(splitPaddedSubName(`${owner}RUN`)).toEqual({ owner, component: 'RUN' });
  });

  it('keeps a plain name (30 characters or fewer) whole', () => {
    expect(splitPaddedSubName('MV45AFZZ')).toEqual({ owner: 'MV45AFZZ' });
  });

  it('flags padding collapsed in transit instead of guessing silently', () => {
    expect(splitPaddedSubName('CL_SALES_HELPER CHECK_ORDER')).toEqual({
      owner: 'CL_SALES_HELPER',
      component: 'CHECK_ORDER',
      paddingLost: true,
    });
  });

  it('does not split a trimmed padded name into a fake component', () => {
    // Trailing blanks only: the owner alone.
    expect(splitPaddedSubName(`${pad30('CL_X')}   `)).toEqual({ owner: 'CL_X' });
  });
});

describe('nova-spau modifications — the NOTE operation', () => {
  it('keeps note corrections apart from modifications, never drops them', () => {
    const inv = buildInventory([
      row({ OPERATION: 'MOD' }),
      row({ OPERATION: 'NOTE', INT_NAME: '0002345678' }),
      row({ OPERATION: 'INS', SUB_NAME: 'MV45AFZB' }),
    ]);
    expect(inv.modifications).toHaveLength(2);
    expect(inv.noteCorrections).toHaveLength(1);
    expect(inv.totalRows).toBe(3);
  });

  it('treats a blank operation as a modification, not as a note (a SQL `<> NOTE` filter would lose NULLs)', () => {
    const inv = buildInventory([row({ OPERATION: '' })]);
    expect(inv.modifications).toHaveLength(1);
    expect(inv.modifications[0]?.operation).toBe('');
    expect(inv.noteCorrections).toHaveLength(0);
  });

  it('recognises NOTE regardless of case and padding', () => {
    expect(parseSmodilogRow(row({ OPERATION: ' note ' })).isNote).toBe(true);
  });

  it('parses the note number from INT_NAME without leading zeros', () => {
    expect(parseSmodilogRow(row({ OPERATION: 'NOTE', INT_NAME: '0002345678' })).noteNumber).toBe('2345678');
  });
});

describe('nova-spau modifications — class includes (includes/implementations is the CCIMP)', () => {
  const inc = (cls: string, suffix: string) => `${cls.padEnd(30, '=')}${suffix}`;

  it('maps CCIMP to the ADT include `implementations` (local class implementations, not methods)', () => {
    expect(classIncludeOf(inc('CL_SALES_HELPER', 'CCIMP'))).toEqual({
      className: 'CL_SALES_HELPER',
      adtInclude: 'implementations',
    });
  });

  it.each([
    ['CCDEF', 'definitions'],
    ['CCMAC', 'macros'],
    ['CCAU', 'testclasses'],
    ['CU', 'main'],
    ['CO', 'main'],
    ['CI', 'main'],
    ['CP', 'main'],
  ])('maps %s to %s', (suffix, adtInclude) => {
    expect(classIncludeOf(inc('CL_X', suffix))?.adtInclude).toBe(adtInclude);
  });

  it('maps a method include CMnnn to main and keeps the method include id', () => {
    expect(classIncludeOf(inc('CL_X', 'CM001'))).toEqual({
      className: 'CL_X',
      adtInclude: 'main',
      methodInclude: 'CM001',
    });
  });

  it('returns undefined for a program include', () => {
    expect(classIncludeOf('MV45AFZZ')).toBeUndefined();
  });
});

describe('nova-spau modifications — version targets', () => {
  it('a class CCIMP include reads the `implementations` versions', () => {
    const entry = parseSmodilogRow(
      row({ OBJ_TYPE: 'CLAS', OBJ_NAME: 'CL_X', SUB_TYPE: 'REPS', SUB_NAME: `${'CL_X'.padEnd(30, '=')}CCIMP` }),
    );
    expect(versionTargetOf(entry)).toEqual({ type: 'CLAS', name: 'CL_X', include: 'implementations' });
  });

  it('a method (METH, padded SUB_NAME) reads the class main versions', () => {
    const entry = parseSmodilogRow(
      row({ OBJ_TYPE: 'CLAS', OBJ_NAME: 'CL_X', SUB_TYPE: 'METH', SUB_NAME: `${pad30('CL_X')}RUN` }),
    );
    expect(entry.subOwner).toBe('CL_X');
    expect(entry.subComponent).toBe('RUN');
    expect(versionTargetOf(entry)).toEqual({ type: 'CLAS', name: 'CL_X', include: 'main' });
  });

  it('a program include reads INCL, the main program reads PROG', () => {
    expect(versionTargetOf(parseSmodilogRow(row({})))).toEqual({ type: 'INCL', name: 'MV45AFZZ' });
    expect(versionTargetOf(parseSmodilogRow(row({ SUB_NAME: 'SAPMV45A' })))).toEqual({
      type: 'PROG',
      name: 'SAPMV45A',
    });
  });

  it('a function module reads FUNC with its group', () => {
    const entry = parseSmodilogRow(row({ OBJ_TYPE: 'FUGR', OBJ_NAME: 'V45A', SUB_TYPE: 'FUNC', SUB_NAME: 'Z_FM' }));
    expect(versionTargetOf(entry)).toEqual({ type: 'FUNC', name: 'Z_FM', group: 'V45A' });
  });

  it('anything else has no version target (no guess)', () => {
    expect(
      versionTargetOf(parseSmodilogRow(row({ OBJ_TYPE: 'TABL', SUB_TYPE: 'TABD', SUB_NAME: 'VBAK' }))),
    ).toBeUndefined();
  });
});

describe('nova-spau modifications — author "SAP" decides whether the delta can be reconstructed', () => {
  it('uses the newest SAP-authored version as the base', () => {
    const base = deltaBase([
      { author: 'SAP', timestamp: '2024-01-01T00:00:00Z', uri: '/sap/bc/adt/v/1/00001/content' },
      { author: 'DEV1', timestamp: '2025-01-01T00:00:00Z', uri: '/sap/bc/adt/v/2/00002/content' },
      { author: 'SAP', timestamp: '2026-01-01T00:00:00Z', uri: '/sap/bc/adt/v/3/00003/content' },
    ]);
    expect(base).toEqual({
      reconstructable: true,
      baseUri: '/sap/bc/adt/v/3/00003/content',
      baseTimestamp: '2026-01-01T00:00:00Z',
    });
  });

  it('is not reconstructable without an SAP-authored version', () => {
    expect(
      deltaBase([{ author: 'DEV1', timestamp: '2025-01-01T00:00:00Z', uri: '/sap/bc/adt/v/2/00002/content' }])
        .reconstructable,
    ).toBe(false);
  });

  it('matches the author exactly: SAPUSER or DDIC is not SAP', () => {
    expect(
      deltaBase([
        { author: 'SAPUSER', timestamp: '2025-01-01T00:00:00Z', uri: '/sap/bc/adt/v/1/00001/content' },
        { author: 'DDIC', timestamp: '2025-01-01T00:00:00Z', uri: '/sap/bc/adt/v/2/00002/content' },
      ]).reconstructable,
    ).toBe(false);
    expect(
      deltaBase([{ author: ' sap ', timestamp: '2025-01-01T00:00:00Z', uri: '/sap/bc/adt/v/1/00001/content' }])
        .reconstructable,
    ).toBe(true);
  });
});

describe('nova-spau modifications — source comparison', () => {
  it('ignores line endings and trailing blanks only', () => {
    expect(compareSources('A = 1.  \r\nB = 2.', 'A = 1.\nB = 2.').equal).toBe(true);
  });
  it('any other difference is a difference', () => {
    expect(compareSources('a = 1.', 'A = 1.').equal).toBe(false);
    expect(compareSources('A = 1.', ' A = 1.').equal).toBe(false);
  });
  it('reports both hashes', () => {
    const c = compareSources('x', 'y');
    expect(c.currentSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(c.sapSha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('nova-spau modifications — deterministic classification (R1–R6)', () => {
  const sapOld = { author: 'SAP', timestamp: '2024-01-01T00:00:00Z', uri: '/sap/bc/adt/v/1/00001/content' };
  const custMod = { author: 'DEV1', timestamp: '2025-01-01T00:00:00Z', uri: '/sap/bc/adt/v/2/00002/content' };
  const sapNew = { author: 'SAP', timestamp: '2026-01-01T00:00:00Z', uri: '/sap/bc/adt/v/3/00003/content' };
  const modification: ClassifyInput = { isNote: false };
  const note: ClassifyInput = { isNote: true, noteNumber: '2345678' };

  it('R1: a customer change followed by an SAP version is a conflict, before any reset proof', () => {
    const result = classifyEntry({
      ...modification,
      revisions: [sapOld, custMod, sapNew],
      comparison: compareSources('same', 'same'),
    });
    expect(result.classification).toBe('conflict');
    expect(result.rule).toBe('R1');
  });

  it('R1: a manual modification and a note on the same object is a conflict, even for the note', () => {
    expect(classifyEntry({ ...note, noteLinked: true, overlapsOtherOrigin: true }).classification).toBe('conflict');
  });

  it('R2: reset only with proof that the source equals the SAP version', () => {
    const result = classifyEntry({
      ...note,
      noteLinked: true,
      revisions: [custMod, sapNew],
      comparison: compareSources('a', 'a'),
    });
    expect(result.classification).toBe('reset_candidate');
    expect(result.rule).toBe('R2');
  });

  it('R2: no reset without the comparison, even when everything else suggests it', () => {
    const result = classifyEntry({ ...note, noteLinked: true, revisions: [custMod, sapNew] });
    expect(result.classification).not.toBe('reset_candidate');
  });

  it('R2: no reset when the sources differ', () => {
    expect(
      classifyEntry({ ...note, noteLinked: true, revisions: [sapNew], comparison: compareSources('a', 'b') })
        .classification,
    ).not.toBe('reset_candidate');
  });

  it('R2: no reset when the comparison is against a non-SAP version', () => {
    expect(
      classifyEntry({ ...note, noteLinked: true, revisions: [custMod], comparison: compareSources('a', 'a') })
        .classification,
    ).not.toBe('reset_candidate');
  });

  it('R3: a note without a verified link is "adopt, not verified"', () => {
    const result = classifyEntry({ ...note });
    expect(result.classification).toBe('adopt_unverified');
    expect(result.rule).toBe('R3');
    expect(classifyEntry({ isNote: true }).classification).toBe('adopt_unverified');
  });

  it('R4: a note with a verified link is "adopt"', () => {
    expect(classifyEntry({ ...note, noteLinked: true }).classification).toBe('adopt_note');
  });

  it('R5: a modification with an SAP base is "adjust" (delta reconstructable)', () => {
    const result = classifyEntry({
      ...modification,
      revisions: [sapOld, custMod],
      comparison: compareSources('a', 'b'),
    });
    expect(result.classification).toBe('adjust');
    expect(result.rule).toBe('R5');
  });

  it('R6: a modification without an SAP base needs review', () => {
    const result = classifyEntry({ ...modification, revisions: [custMod] });
    expect(result.classification).toBe('review');
    expect(result.rule).toBe('R6');
    expect(classifyEntry(modification).classification).toBe('review');
  });

  it('always leaves the decision to a person and lists the reasons', () => {
    const result = classifyEntry(modification);
    expect(result.decision).toBe('person');
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it('is deterministic: revision order does not matter', () => {
    const a = classifyEntry({ ...modification, revisions: [sapOld, custMod, sapNew] });
    const b = classifyEntry({ ...modification, revisions: [sapNew, sapOld, custMod] });
    expect(a).toEqual(b);
  });
});

describe('nova-spau modifications — inventory grouping', () => {
  it('groups rows per object and marks objects touched by both a modification and a note', () => {
    const inv = buildInventory([
      row({ OPERATION: 'MOD' }),
      row({ OPERATION: 'NOTE', INT_NAME: '0002345678' }),
      row({ OBJ_NAME: 'SAPMV45B', SUB_NAME: 'MV45BFZZ', OPERATION: 'NOTE', INT_NAME: '1' }),
    ]);
    const a = inv.objects.find((o) => o.objName === 'SAPMV45A');
    const b = inv.objects.find((o) => o.objName === 'SAPMV45B');
    expect(a?.origins).toEqual(['modification', 'note']);
    expect(b?.origins).toEqual(['note']);
    expect(a?.notes).toEqual(['2345678']);
  });

  it('an SMODILOG row without OBJ_NAME is refused, not silently skipped', () => {
    expect(() => parseSmodilogRow(row({ OBJ_NAME: '' }))).toThrow(/OBJ_NAME/);
  });
});

// ---------------------------------------------------------------------------------------------
// The tool, with a fake host (the real host gates are covered in nova-spau-boundary.test.ts).
// ---------------------------------------------------------------------------------------------

/** Fake ADT reads of the ACTIVE source, keyed `PROG|name`, `INCL|name`, `CLAS|name|include`, `FUNC|group|name`. */
function activeReaders(lookup: (key: string) => string | undefined) {
  const read = async (key: string) => {
    const source = lookup(key);
    if (source === undefined) throw new Error(`no active source for ${key}`);
    return { source, notModified: false, statusCode: 200 };
  };
  return {
    getProgram: (name: string) => read(`PROG|${name}`),
    getInclude: (name: string) => read(`INCL|${name}`),
    getClassInclude: (name: string, include: string) => read(`CLAS|${name}|${include}`),
    getClass: (name: string) => read(`CLAS|${name}|main`),
    getFunction: (group: string, name: string) => read(`FUNC|${group}|${name}`),
  };
}

type TableQueryCall = { table: string; query: PluginTableQuery };

function toolHarness(opts: {
  rows: Record<string, string>[];
  revisions?: Record<string, { author: string; timestamp: string; uri: string }[]>;
  sources?: Record<string, string>;
  revisionError?: Error;
  noData?: boolean;
  active?: Record<string, string>;
}) {
  const tableCalls: TableQueryCall[] = [];
  const revisionCalls: string[] = [];
  const sourceCalls: string[] = [];
  const data: PluginDataReader = {
    async tableQuery(table, query) {
      tableCalls.push({ table, query });
      return { columns: [...query.columns], rows: opts.rows };
    },
  };
  const client = {
    async getRevisions(type: string, name: string, o: { include?: string; group?: string } = {}) {
      const key = [type, name, o.include ?? '', o.group ?? ''].join('|');
      revisionCalls.push(key);
      if (opts.revisionError) throw opts.revisionError;
      return {
        object: { name, type },
        revisions: (opts.revisions?.[key] ?? []).map((r) => ({ id: '', ...r })),
      };
    },
    async getRevisionSource(uri: string) {
      sourceCalls.push(uri);
      return opts.sources?.[uri] ?? '';
    },
    ...activeReaders((key) => opts.active?.[key]),
  };
  const ctx = createMockToolContext({ client, ...(opts.noData ? {} : { data }), scopes: ['data'] });
  return { ctx, tableCalls, revisionCalls, sourceCalls };
}

async function runTool(h: ReturnType<typeof toolHarness>, args: Record<string, unknown> = {}) {
  const tool = createModificationsTool();
  const parsed = tool.schema.parse(args);
  const res = await tool.handler(parsed, h.ctx);
  return JSON.parse(res.content[0]?.text ?? '{}');
}

describe('nova-spau: Custom_NovaSpauModifications', () => {
  const sapOld = { author: 'SAP', timestamp: '2024-01-01T00:00:00Z', uri: '/sap/bc/adt/v/1/00001/content' };
  const custMod = { author: 'DEV1', timestamp: '2025-01-01T00:00:00Z', uri: '/sap/bc/adt/v/2/00002/content' };
  const sapNew = { author: 'SAP', timestamp: '2026-01-01T00:00:00Z', uri: '/sap/bc/adt/v/3/00003/content' };

  it('is a data-scoped read on SMODILOG only, without ctx.run', () => {
    const tool = createModificationsTool();
    expect(tool.name).toBe(MODIFICATIONS_TOOL);
    expect(tool.policy).toEqual({ scope: 'data', opType: 'Q' });
    expect(tool.dataTables).toEqual(['SMODILOG']);
    expect(tool.availableOn).toBe('onprem');
  });

  it('reads SMODILOG with explicit columns and never filters OPERATION in SQL', async () => {
    const h = toolHarness({ rows: [] });
    await runTool(h, { objectName: 'sapmv45a', objectType: 'prog', maxRows: 50 });
    expect(h.tableCalls).toHaveLength(1);
    expect(h.tableCalls[0]?.table).toBe('SMODILOG');
    expect(h.tableCalls[0]?.query.columns).toEqual([...SMODILOG_COLUMNS]);
    expect(h.tableCalls[0]?.query.maxRows).toBe(50);
    expect(h.tableCalls[0]?.query.where).toEqual([
      { field: 'OBJ_TYPE', op: '=', value: 'PROG' },
      { field: 'OBJ_NAME', op: '=', value: 'SAPMV45A' },
    ]);
    expect(JSON.stringify(h.tableCalls)).not.toMatch(/"field":"OPERATION"/);
    expect(h.ctx.classRunCalls).toEqual([]);
    expect(h.ctx.programRunCalls).toEqual([]);
    expect(h.ctx.httpCalls).toEqual([]);
  });

  it('refuses when the host offers no table reads', async () => {
    await expect(runTool(toolHarness({ rows: [], noData: true }))).rejects.toThrow(/ctx\.data/);
  });

  it('rejects unknown arguments and bad names', () => {
    const tool = createModificationsTool();
    expect(tool.schema.safeParse({ reset: true }).success).toBe(false);
    expect(tool.schema.safeParse({ objectName: "X' OR '1'='1" }).success).toBe(false);
    expect(tool.schema.safeParse({ maxRows: MAX_ROWS + 1 }).success).toBe(false);
  });

  it('marks a proven-equal note object as reset candidate (R2)', async () => {
    const h = toolHarness({
      rows: [row({ OPERATION: 'NOTE', INT_NAME: '0002345678' })],
      revisions: { 'INCL|MV45AFZZ||': [custMod, sapNew] },
      sources: { [sapNew.uri]: 'X = 1.' },
      active: { 'INCL|MV45AFZZ': 'X = 1.' },
    });
    const out = await runTool(h);
    expect(out.readOnly).toBe(true);
    expect(out.objects[0].classification).toBe('reset_candidate');
    expect(out.objects[0].rule).toBe('R2');
    expect(out.byClassification).toEqual({ reset_candidate: 1 });
  });

  it('a modification overwritten by a newer SAP version is a conflict (R1)', async () => {
    const h = toolHarness({
      rows: [row({})],
      revisions: { 'INCL|MV45AFZZ||': [sapOld, custMod, sapNew] },
      sources: { [sapNew.uri]: 'X = 1.' },
      active: { 'INCL|MV45AFZZ': 'X = 1.' },
    });
    expect((await runTool(h)).objects[0].classification).toBe('conflict');
  });

  it('reads the CCIMP versions through the ADT include `implementations`', async () => {
    const h = toolHarness({
      rows: [row({ OBJ_TYPE: 'CLAS', OBJ_NAME: 'CL_X', SUB_NAME: `${'CL_X'.padEnd(30, '=')}CCIMP` })],
      revisions: { 'CLAS|CL_X|implementations|': [sapOld, custMod] },
      sources: { [sapOld.uri]: 'a', [custMod.uri]: 'b' },
      active: { 'CLAS|CL_X|implementations': 'b' },
    });
    const out = await runTool(h);
    expect(h.revisionCalls).toEqual(['CLAS|CL_X|implementations|']);
    expect(out.objects[0].classification).toBe('adjust');
    expect(out.objects[0].versions[0]).toMatchObject({ include: 'implementations', activeEqualsSap: false });
  });

  it('a version-read failure never becomes a reset: it is reported and classified without versions', async () => {
    const h = toolHarness({ rows: [row({ OPERATION: 'NOTE', INT_NAME: '7' })], revisionError: new Error('404') });
    const out = await runTool(h);
    expect(out.objects[0].classification).toBe('adopt_note');
    expect(out.objects[0].versions[0].error).toMatch(/404/);
  });

  it('without version comparison no object can be a reset candidate', async () => {
    const h = toolHarness({
      rows: [row({ OPERATION: 'NOTE', INT_NAME: '7' })],
      revisions: { 'INCL|MV45AFZZ||': [sapNew] },
      sources: { [sapNew.uri]: 'X' },
    });
    const out = await runTool(h, { compareVersions: false });
    expect(h.revisionCalls).toEqual([]);
    expect(out.objects[0].classification).toBe('adopt_note');
  });

  it('the most cautious part decides an object', async () => {
    const h = toolHarness({
      rows: [
        row({ OPERATION: 'NOTE', INT_NAME: '7' }),
        row({ OPERATION: 'NOTE', INT_NAME: '7', SUB_NAME: 'MV45AFZB' }),
      ],
      revisions: { 'INCL|MV45AFZZ||': [sapNew], 'INCL|MV45AFZB||': [custMod] },
      sources: { [sapNew.uri]: 'X' },
      active: { 'INCL|MV45AFZZ': 'X' },
    });
    const out = await runTool(h);
    expect(out.objects[0].versions.map((v: { rule: string }) => v.rule)).toEqual(['R2', 'R4']);
    expect(out.objects[0].classification).toBe('adopt_note');
  });

  it('caps version reads and says so', async () => {
    const rows = Array.from({ length: MAX_VERSION_TARGETS + 3 }, (_, i) =>
      row({ OBJ_NAME: `ZP${i}`, SUB_NAME: `ZI${i}` }),
    );
    const h = toolHarness({ rows });
    const out = await runTool(h);
    expect(h.revisionCalls).toHaveLength(MAX_VERSION_TARGETS);
    expect(out.versionTargetsSkipped).toBe(3);
  });

  it('warns when the row cap may have cut the inventory', async () => {
    const out = await runTool(toolHarness({ rows: [row({}), row({ SUB_NAME: 'B' })] }), {
      maxRows: 2,
      compareVersions: false,
    });
    expect(out.truncated).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Independent review findings (B1, M1-M4 and minors): each test failed before its fix.
// ---------------------------------------------------------------------------------------------

describe('nova-spau review fixes — pure functions', () => {
  it('work-state pseudo-versions 00000/99999 are never an SAP base', () => {
    expect(
      deltaBase([
        {
          id: '00000',
          author: 'SAP',
          timestamp: '2026-01-01T00:00:00Z',
          uri: '/sap/bc/adt/x/versions/1/00000/content',
        },
        {
          id: '99999',
          author: 'SAP',
          timestamp: '2026-02-01T00:00:00Z',
          uri: '/sap/bc/adt/x/versions/2/99999/content',
        },
      ]).reconstructable,
    ).toBe(false);
    // The number can also come from the URI.
    expect(
      deltaBase([
        { author: 'SAP', timestamp: '2026-01-01T00:00:00Z', uri: '/sap/bc/adt/x/versions/2026/00000/content' },
      ]).reconstructable,
    ).toBe(false);
  });

  it('orders revisions by time, not by string, when the formats differ', () => {
    const base = deltaBase([
      { author: 'SAP', timestamp: '2026-01-02T00:00:00+05:00', uri: '/sap/bc/adt/v/a/00001/content' }, // 2026-01-01T19:00Z
      { author: 'SAP', timestamp: '2026-01-01T20:00:00Z', uri: '/sap/bc/adt/v/b/00002/content' },
    ]);
    expect(base).toMatchObject({ baseUri: '/sap/bc/adt/v/b/00002/content' });
  });

  it('a partly collapsed SUB_NAME longer than 30 is split on the blank run and flagged', () => {
    const owner = 'CL_TWENTY_FIVE_CHARACTERS';
    expect(owner).toHaveLength(25);
    expect(splitPaddedSubName(`${owner} SOME_METHOD_NAME_20C`)).toEqual({
      owner,
      component: 'SOME_METHOD_NAME_20C',
      paddingLost: true,
    });
  });

  it('only METH rows are split: a long plain include name stays whole', () => {
    const entry = parseSmodilogRow(row({ SUB_TYPE: 'REPS', SUB_NAME: '/NAMESPC/LONG_INCLUDE_NAME_OF_34C' }));
    expect(entry.subOwner).toBe('/NAMESPC/LONG_INCLUDE_NAME_OF_34C');
    expect(entry.subComponent).toBeUndefined();
  });

  it('a 32-character program include ending in CI is not a class include', () => {
    const name = '/NAMESPC/A_PROGRAM_INCLUDE_NAMCI';
    expect(name).toHaveLength(32);
    expect(classIncludeOf(name)).toBeUndefined();
  });

  it('a note reason names every note of the object', () => {
    const r = classifyEntry({ isNote: true, noteNumber: '1, 2', noteLinked: true });
    expect(r.reasons.join(' ')).toMatch(/1, 2/);
  });
});

describe('nova-spau review fixes — the tool', () => {
  const sapOld = { author: 'SAP', timestamp: '2024-01-01T00:00:00Z', uri: '/sap/bc/adt/v/1/00001/content' };
  const custMod = { author: 'DEV1', timestamp: '2025-01-01T00:00:00Z', uri: '/sap/bc/adt/v/2/00002/content' };
  const sapNew = { author: 'SAP', timestamp: '2026-01-01T00:00:00Z', uri: '/sap/bc/adt/v/3/00003/content' };

  function harness(opts: {
    rows: Record<string, string>[];
    revisions?: Record<string, { author: string; timestamp: string; uri: string }[]>;
    sources?: Record<string, string>;
    active?: Record<string, string>;
    historyIncomplete?: boolean;
  }) {
    const revisionCalls: string[] = [];
    const activeCalls: string[] = [];
    const data: PluginDataReader = {
      async tableQuery(_t, query) {
        return { columns: [...query.columns], rows: opts.rows };
      },
    };
    const active = (key: string) => {
      activeCalls.push(key);
      return opts.active?.[key];
    };
    const client = {
      async getRevisions(type: string, name: string, o: { include?: string; group?: string } = {}) {
        const key = [type, name, o.include ?? '', o.group ?? ''].join('|');
        revisionCalls.push(key);
        return {
          object: { name, type },
          revisions: (opts.revisions?.[key] ?? []).map((r, i) => ({ id: String(i + 1).padStart(5, '0'), ...r })),
          ...(opts.historyIncomplete ? { historyComplete: false } : {}),
        };
      },
      async getRevisionSource(uri: string) {
        return opts.sources?.[uri] ?? '';
      },
      ...activeReaders(active),
    };
    const ctx = createMockToolContext({ client, data, scopes: ['data'] });
    return { ctx, revisionCalls, activeCalls };
  }

  async function run(h: ReturnType<typeof harness>, args: Record<string, unknown> = {}) {
    const tool = createModificationsTool();
    const res = await tool.handler(tool.schema.parse(args), h.ctx);
    return JSON.parse(res.content[0]?.text ?? '{}');
  }

  it('B1: compares the ACTIVE source, never the SAP version with itself', async () => {
    // Unversioned customer modification: the list holds only SAP's version.
    const h = harness({
      rows: [row({})],
      revisions: { 'INCL|MV45AFZZ||': [sapNew] },
      sources: { [sapNew.uri]: 'SAP CODE.' },
      active: { 'INCL|MV45AFZZ': 'SAP CODE.\nCUSTOMER LINE.' },
    });
    const out = await run(h);
    expect(h.activeCalls).toEqual(['INCL|MV45AFZZ']);
    expect(out.objects[0].classification).toBe('adjust');
  });

  it('B1: no reset when the active source cannot be read', async () => {
    const h = harness({
      rows: [row({ OPERATION: 'NOTE', INT_NAME: '7' })],
      revisions: { 'INCL|MV45AFZZ||': [sapNew] },
      sources: { [sapNew.uri]: 'X' },
    });
    const out = await run(h);
    expect(out.objects[0].classification).not.toBe('reset_candidate');
  });

  it('B1: reset when the active source really equals the SAP version', async () => {
    const h = harness({
      rows: [row({ OPERATION: 'NOTE', INT_NAME: '7' })],
      revisions: { 'INCL|MV45AFZZ||': [custMod, sapNew] },
      sources: { [sapNew.uri]: 'X = 1.' },
      active: { 'INCL|MV45AFZZ': 'X = 1.  ' },
    });
    expect((await run(h)).objects[0].classification).toBe('reset_candidate');
  });

  it('B1: the active source of a CCIMP comes from includes/implementations', async () => {
    const h = harness({
      rows: [
        row({
          OBJ_TYPE: 'CLAS',
          OBJ_NAME: 'CL_X',
          SUB_NAME: `${'CL_X'.padEnd(30, '=')}CCIMP`,
          OPERATION: 'NOTE',
          INT_NAME: '7',
        }),
      ],
      revisions: { 'CLAS|CL_X|implementations|': [sapNew] },
      sources: { [sapNew.uri]: 'A' },
      active: { 'CLAS|CL_X|implementations': 'A' },
    });
    await run(h);
    expect(h.activeCalls).toEqual(['CLAS|CL_X|implementations']);
  });

  it('M1: a part without a version target keeps the object from being a reset candidate', async () => {
    const h = harness({
      rows: [
        row({ OPERATION: 'NOTE', INT_NAME: '7' }),
        row({ OPERATION: 'NOTE', INT_NAME: '7', SUB_TYPE: 'DYNP', SUB_NAME: 'SAPMV45A 4001' }),
      ],
      revisions: { 'INCL|MV45AFZZ||': [sapNew] },
      sources: { [sapNew.uri]: 'X' },
      active: { 'INCL|MV45AFZZ': 'X' },
    });
    const out = await run(h);
    expect(out.objects[0].classification).toBe('adopt_note');
    expect(out.objects[0].unevaluatedParts).toBe(1);
  });

  it('M2: a target shared by two objects is classified per object', async () => {
    const h = harness({
      rows: [
        row({
          OBJ_TYPE: 'CLAS',
          OBJ_NAME: 'CL_X',
          SUB_TYPE: 'METH',
          SUB_NAME: `${pad30('CL_X')}RUN`,
          OPERATION: 'NOTE',
          INT_NAME: '7',
        }),
        row({
          OBJ_TYPE: 'LIMU',
          OBJ_NAME: 'CL_X',
          SUB_TYPE: 'METH',
          SUB_NAME: `${pad30('CL_X')}RUN`,
          OPERATION: 'MOD',
        }),
      ],
      revisions: { 'CLAS|CL_X|main|': [sapOld, custMod, sapNew] },
      sources: { [sapNew.uri]: 'X' },
      active: { 'CLAS|CL_X|main': 'X' },
    });
    const out = await run(h);
    expect(h.revisionCalls).toEqual(['CLAS|CL_X|main|']); // read once
    const mod = out.objects.find((o: { objType: string }) => o.objType === 'LIMU');
    expect(mod.classification).toBe('conflict');
  });

  it('M3: an incomplete version history never yields a reset', async () => {
    const h = harness({
      rows: [row({ OPERATION: 'NOTE', INT_NAME: '7' })],
      revisions: { 'INCL|MV45AFZZ||': [sapNew] },
      sources: { [sapNew.uri]: 'X' },
      active: { 'INCL|MV45AFZZ': 'X' },
      historyIncomplete: true,
    });
    const out = await run(h);
    expect(out.objects[0].classification).not.toBe('reset_candidate');
    expect(out.objects[0].versions[0].historyIncomplete).toBe(true);
  });

  it('M4: a truncated SMODILOG read never yields a reset and marks objects incomplete', async () => {
    const h = harness({
      rows: [row({ OPERATION: 'NOTE', INT_NAME: '7' })],
      revisions: { 'INCL|MV45AFZZ||': [sapNew] },
      sources: { [sapNew.uri]: 'X' },
      active: { 'INCL|MV45AFZZ': 'X' },
    });
    const out = await run(h, { maxRows: 1 });
    expect(out.truncated).toBe(true);
    expect(out.objects[0].classification).not.toBe('reset_candidate');
    expect(out.objects[0].incomplete).toBe(true);
  });
});

describe('nova-spau review fixes — version numbers', () => {
  it('reads the number from an encoded URI, a query string or a fragment', () => {
    expect(revisionNumberOf({ author: 'SAP', timestamp: 't', uri: '/sap/bc/adt/x/versions/1%2F00000%2Fcontent' })).toBe(
      '00000',
    );
    expect(revisionNumberOf({ author: 'SAP', timestamp: 't', uri: '/sap/bc/adt/x/versions/1/00000/content?a=b' })).toBe(
      '00000',
    );
    expect(revisionNumberOf({ author: 'SAP', timestamp: 't', uri: '/sap/bc/adt/x/versions/1/99999/content#x' })).toBe(
      '99999',
    );
  });

  it('a version without a readable number is never an SAP base', () => {
    expect(
      deltaBase([{ id: 'urn:odd', author: 'SAP', timestamp: '2026-01-01T00:00:00Z', uri: '/sap/bc/adt/x/odd' }])
        .reconstructable,
    ).toBe(false);
  });
});

describe('nova-spau verification fixes — I1, I2 (PO decision), I3', () => {
  const sap1 = { author: 'SAP', timestamp: '2024-01-01T00:00:00Z', uri: '/sap/bc/adt/v/1/00001/content' };
  const cust = { author: 'DEV1', timestamp: '2025-01-01T00:00:00Z', uri: '/sap/bc/adt/v/2/00002/content' };
  const sap3 = { author: 'SAP', timestamp: '2026-01-01T00:00:00Z', uri: '/sap/bc/adt/v/3/00003/content' };
  const equal = { equal: true, currentSha256: 'a', sapSha256: 'a' };

  it('I1: an unnumbered customer version still counts for R1', () => {
    const unnumbered = { author: 'DEV1', timestamp: '2025-01-01T00:00:00Z', uri: '/sap/bc/adt/vers/x' };
    expect(classifyEntry({ isNote: false, revisions: [sap1, unnumbered, sap3], comparison: equal })).toMatchObject({
      classification: 'conflict',
      rule: 'R1',
    });
  });

  it('I3: a modification with a customer version after the newest SAP version and active = SAP is R6', () => {
    expect(classifyEntry({ isNote: false, revisions: [sap1, cust], comparison: equal })).toMatchObject({
      classification: 'review',
      rule: 'R6',
    });
  });

  it('I3: a modification with no customer version after SAP and active = SAP stays a reset candidate', () => {
    expect(classifyEntry({ isNote: false, revisions: [cust, sap3], comparison: equal }).classification).toBe(
      'conflict',
    );
    expect(classifyEntry({ isNote: false, revisions: [sap1, sap3], comparison: equal }).classification).toBe(
      'reset_candidate',
    );
  });

  it('I2 (PO decision «reset, as SPAU»): a note-only object stays a reset candidate', () => {
    expect(
      classifyEntry({
        isNote: true,
        noteNumber: '7',
        noteLinked: true,
        revisions: [sap1, cust, sap3],
        comparison: equal,
      }).classification,
    ).toBe('reset_candidate');
  });
});

describe('nova-spau second internal review — edge cases (never a false reset)', () => {
  const sap1 = { author: 'SAP', timestamp: '2024-01-01T00:00:00Z', uri: '/sap/bc/adt/v/1/00001/content' };
  const cust = { author: 'DEV1', timestamp: '2025-01-01T00:00:00Z', uri: '/sap/bc/adt/v/2/00002/content' };
  const sap3 = { author: 'SAP', timestamp: '2026-01-01T00:00:00Z', uri: '/sap/bc/adt/v/3/00003/content' };
  const equal = { equal: true, currentSha256: 'a', sapSha256: 'a' };

  it('a note-only object with a customer version AFTER the newest SAP version and active = SAP is R6', () => {
    expect(
      classifyEntry({ isNote: true, noteNumber: '7', noteLinked: true, revisions: [sap1, cust], comparison: equal }),
    ).toMatchObject({ classification: 'review', rule: 'R6' });
  });

  it('a customer inactive draft (99999) blocks a reset, for modifications and notes', () => {
    const draft = { author: 'DEV1', timestamp: '2026-02-01T00:00:00Z', uri: '/sap/bc/adt/v/9/99999/content' };
    for (const isNote of [false, true]) {
      expect(
        classifyEntry({ isNote, noteNumber: '7', noteLinked: true, revisions: [sap3, draft], comparison: equal })
          .classification,
      ).toBe('review');
    }
  });

  it('a customer and an SAP version with the same timestamp never give a reset, in either order', () => {
    const tieCust = { ...cust, timestamp: sap3.timestamp };
    for (const revisions of [
      [sap1, tieCust, sap3],
      [sap1, sap3, tieCust],
    ]) {
      expect(classifyEntry({ isNote: false, revisions, comparison: equal }).classification).not.toBe('reset_candidate');
    }
  });

  it('an unnumbered SAP entry after the base, then a customer entry: no reset', () => {
    const sapOdd = { author: 'SAP', timestamp: '2026-03-01T00:00:00Z', uri: '/sap/bc/adt/vers/odd' };
    const later = { ...cust, timestamp: '2026-04-01T00:00:00Z' };
    expect(
      classifyEntry({ isNote: false, revisions: [sap3, sapOdd, later], comparison: equal }).classification,
    ).not.toBe('reset_candidate');
  });

  it('a customer entry with an unparseable timestamp among ISO dates: no reset', () => {
    const odd = { ...cust, timestamp: 'yesterday' };
    for (const revisions of [
      [sap1, odd, sap3],
      [odd, sap3],
    ]) {
      expect(classifyEntry({ isNote: false, revisions, comparison: equal }).classification).not.toBe('reset_candidate');
    }
  });
});
