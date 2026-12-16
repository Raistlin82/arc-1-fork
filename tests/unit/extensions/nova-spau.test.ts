import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AdtHttpClient } from '../../../src/adt/http.js';
import { defaultSafetyConfig, type SafetyConfig, unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { DEFAULT_CONFIG, readConfig, SAP_AUTO_ADJUST_REPORT } from '../../../src/extensions/nova-spau/config.js';
import {
  CONTRACT_VERSION,
  MAX_CHECK_LINES,
  normalizeAbap,
  parseOutput,
  SERVICE_ID,
  screenSource,
} from '../../../src/extensions/nova-spau/contract.js';
import plugin, { createNovaSpauPlugin } from '../../../src/extensions/nova-spau/index.js';
import { createNovaSpauTools, screenCheckReport, WORKLIST_MARKER } from '../../../src/extensions/nova-spau/tools.js';
import { AdtApiError, AdtSafetyError, type PluginToolDefinition, type ToolContext } from '../../../src/public/index.js';
import { createMockToolContext } from '../../../src/public/testing.js';
import { createPluginRunOps } from '../../../src/server/safe-http-client.js';

const ABAP = join(__dirname, '../../../docs/extensions/nova-spau/abap');
const sampleClass = readFileSync(join(ABAP, 'zcl_nova_spau_worklist.clas.abap'), 'utf8');
const sampleReport = readFileSync(join(ABAP, 'znova_spau_auto_adj_check.prog.abap'), 'utf8');
/** The wrapper as Basis leaves it after verifying the parameter on a release. */
const verifiedReport = sampleReport.replace(
  "c_check_parameter TYPE rsscr_name VALUE 'VERIFY_ME'",
  "c_check_parameter TYPE rsscr_name VALUE 'P_CHECK'",
);

function tool(name: string): PluginToolDefinition {
  const found = createNovaSpauTools(DEFAULT_CONFIG).find((t) => t.name === name);
  if (!found) throw new Error(`missing ${name}`);
  return found;
}
const worklist = () => tool('Custom_NovaSpauWorklist');
const check = () => tool('Custom_NovaSpauAutoAdjustCheck');

const header = (extra: Record<string, unknown>) =>
  `NOVA-SPAU|H|${JSON.stringify({ service: SERVICE_ID, contractVersion: CONTRACT_VERSION, servicePackage: '$ZNOVA', ...extra })}`;
const item = (extra: Record<string, unknown>) => `NOVA-SPAU|I|${JSON.stringify(extra)}`;

function worklistOutput(items: Record<string, unknown>[], extra: Record<string, unknown> = {}): string {
  return [
    'Console output',
    header({ operation: 'worklist', outcome: 'ok', total: items.length, truncated: false, ...extra }),
    ...items.map(item),
    `NOVA-SPAU|E|${items.length}`,
  ].join('\n');
}

function checkOutput(lines: string[], extra: Record<string, unknown> = {}): string {
  return [
    header({
      operation: 'auto_adjust_check',
      outcome: 'ok',
      report: SAP_AUTO_ADJUST_REPORT,
      checkMode: true,
      checkParameter: 'P_CHECK',
      ...extra,
    }),
    ...lines.map((l) => `NOVA-SPAU|L|${l}`),
    `NOVA-SPAU|E|${lines.length}`,
  ].join('\n');
}

interface CtxOptions {
  packages?: Record<string, string | Error>;
  classSource?: string;
  reportSource?: string;
  classRunOutput?: string;
  programRunOutput?: string;
}

function mockCtx(o: CtxOptions = {}) {
  const packages: Record<string, string | Error> = {
    '/sap/bc/adt/oo/classes/zcl_nova_spau_worklist': '$ZNOVA',
    '/sap/bc/adt/programs/programs/znova_spau_auto_adj_check': '$ZNOVA',
    '/sap/bc/adt/programs/programs/rsupg_auto_adj_spau': 'SUPG',
    ...o.packages,
  };
  const resolveObjectPackage = vi.fn(async (url: string) => {
    const value = packages[url];
    if (value instanceof Error) throw value;
    if (value === undefined) throw new Error(`unexpected package lookup ${url}`);
    return value;
  });
  const getClass = vi.fn(async () => ({ source: o.classSource ?? sampleClass }));
  const getProgram = vi.fn(async () => ({ source: o.reportSource ?? verifiedReport }));
  const ctx = createMockToolContext({
    client: { resolveObjectPackage, getClass, getProgram } as unknown as ToolContext['client'],
    classRunOutput: o.classRunOutput ?? worklistOutput([]),
    programRunOutput: o.programRunOutput ?? checkOutput([]),
  });
  return { ctx, resolveObjectPackage, getClass, getProgram };
}

const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0].text) as Record<string, unknown>;
const notFound = () => new AdtApiError('Not found', 404, '/sap/bc/adt/programs/programs/rsupg_auto_adj_spau');

describe('nova-spau: configuration', () => {
  it('uses safe defaults', () => {
    expect(readConfig({})).toEqual(DEFAULT_CONFIG);
    expect(DEFAULT_CONFIG.localPackage).toBe('$ZNOVA');
  });

  it('accepts customer names and normalizes case', () => {
    expect(
      readConfig({
        NOVA_SPAU_PACKAGE: '$znova_dev',
        NOVA_SPAU_WORKLIST_CLASS: 'ycl_spau',
        NOVA_SPAU_CHECK_REPORT: '/abc/spau_check',
      }),
    ).toEqual({ localPackage: '$ZNOVA_DEV', worklistClass: 'YCL_SPAU', checkReport: '/ABC/SPAU_CHECK' });
  });

  it.each([
    ['NOVA_SPAU_PACKAGE', 'ZNOVA'],
    ['NOVA_SPAU_PACKAGE', '$TMP/../Z'],
    ['NOVA_SPAU_WORKLIST_CLASS', 'CL_SPAU_OBJECT_COLLECTOR'],
    ['NOVA_SPAU_WORKLIST_CLASS', 'ZCL X'],
    ['NOVA_SPAU_CHECK_REPORT', 'RSUPG_AUTO_ADJ_SPAU'],
    ['NOVA_SPAU_CHECK_REPORT', 'SPAU_UI_START'],
    ['NOVA_SPAU_CHECK_REPORT', 'Z/../X'],
  ])('refuses %s=%j at load time', (key, value) => {
    expect(() => readConfig({ [key]: value })).toThrow(/nova-spau/);
  });

  it('exports a valid FEAT-61 plugin with two on-prem, write-scoped tools', () => {
    expect(plugin.apiVersion).toBe(1);
    expect(plugin.name).toBe('nova-spau');
    expect(plugin.tools.map((t) => t.name)).toEqual(['Custom_NovaSpauWorklist', 'Custom_NovaSpauAutoAdjustCheck']);
    expect(plugin.tools.every((t) => t.availableOn === 'onprem')).toBe(true);
    // ctx.run requires write scope in core; both tools declare it.
    expect(plugin.tools.map((t) => t.policy)).toEqual([
      { scope: 'write', opType: 'W' },
      { scope: 'write', opType: 'W' },
    ]);
    expect(createNovaSpauPlugin(DEFAULT_CONFIG).tools).toHaveLength(2);
  });

  it('the check tool takes no arguments at all (no way to ask for an adjustment run)', () => {
    expect(check().schema.safeParse({}).success).toBe(true);
    expect(check().schema.safeParse({ check: false }).success).toBe(false);
    expect(check().schema.safeParse({ mode: 'adjust' }).success).toBe(false);
  });
});

describe('nova-spau: output contract', () => {
  it('parses a worklist and ignores non-record console lines', () => {
    const out = parseOutput(worklistOutput([{ objectType: 'PROG', objectName: 'RSX' }]), 'worklist');
    expect(out.items).toEqual([{ objectType: 'PROG', objectName: 'RSX' }]);
  });

  it.each([
    ['no header', 'NOVA-SPAU|E|0'],
    ['no end', header({ operation: 'worklist', outcome: 'ok' })],
    ['wrong count', [header({ operation: 'worklist', outcome: 'ok' }), 'NOVA-SPAU|E|1'].join('\n')],
    ['bad count', [header({ operation: 'worklist', outcome: 'ok' }), 'NOVA-SPAU|E|x'].join('\n')],
    ['wrong service', ['NOVA-SPAU|H|{"service":"x"}', 'NOVA-SPAU|E|0'].join('\n')],
    ['wrong operation', [header({ operation: 'auto_adjust_check', outcome: 'ok' }), 'NOVA-SPAU|E|0'].join('\n')],
    ['non-JSON item', [header({ operation: 'worklist', outcome: 'ok' }), 'NOVA-SPAU|I|{', 'NOVA-SPAU|E|1'].join('\n')],
    [
      'line record in a worklist',
      [header({ operation: 'worklist', outcome: 'ok' }), 'NOVA-SPAU|L|x', 'NOVA-SPAU|E|1'].join('\n'),
    ],
    [
      'records after a refusal',
      [
        header({ operation: 'worklist', outcome: 'refused' }),
        item({ objectType: 'P', objectName: 'X' }),
        'NOVA-SPAU|E|1',
      ].join('\n'),
    ],
    [
      'repeated header',
      [
        header({ operation: 'worklist', outcome: 'ok' }),
        header({ operation: 'worklist', outcome: 'ok' }),
        'NOVA-SPAU|E|0',
      ].join('\n'),
    ],
    ['too large', 'x'.repeat(4 * 1024 * 1024 + 1)],
    [
      'a malformed record',
      [header({ operation: 'worklist', outcome: 'ok' }), 'NOVA-SPAU|Ix', 'NOVA-SPAU|E|0'].join('\n'),
    ],
    [
      'an unknown record kind',
      [header({ operation: 'worklist', outcome: 'ok' }), 'NOVA-SPAU|X|1', 'NOVA-SPAU|E|0'].join('\n'),
    ],
  ])('refuses %s', (_label, output) => {
    expect(() => parseOutput(output, 'worklist')).toThrow(/nova-spau: unrecognized worklist output/);
  });
});

describe('nova-spau: source screen', () => {
  it('normalizes away comments and literals but keeps template expressions', () => {
    expect(normalizeAbap(`* SUBMIT x.\n"! COMMIT WORK\nDATA(x) = 'SUBMIT'. " COMMIT WORK`)).toBe('DATA(X) = LIT .');
    expect(normalizeAbap('x = |a\\|{ zcl=>run( ) }|.')).toContain('ZCL=>RUN( )');
  });

  it('accepts the shipped samples', () => {
    expect(() => screenSource(sampleClass, 'class', { contractMarker: WORKLIST_MARKER })).not.toThrow();
    expect(() => screenCheckReport(verifiedReport, 'report')).not.toThrow();
  });

  it.each([
    ['SUBMIT', 'SUBMIT zx AND RETURN.'],
    ['COMMIT WORK', 'COMMIT WORK.'],
    ['database update', 'UPDATE smodilog SET x = y.'],
    ['database modify', 'MODIFY spau_settings FROM ls.'],
    ['database delete', 'DELETE FROM spau_transports.'],
    ['database insert', 'INSERT spau_settings FROM ls.'],
    ['background job', "CALL FUNCTION 'JOB_OPEN'."],
    ['SPAU decision function', "CALL FUNCTION 'SPAU_CORRECTION_INSERT'."],
    ['SPAU object processor', 'DATA lo TYPE REF TO cl_spau_processor_notes.'],
    ['dynamic call', 'CALL METHOD (lv_class)=>(lv_method).'],
    ['dynamic call', 'CALL FUNCTION lv_function.'],
    ['dynamic call', "PERFORM x IN PROGRAM ('ZX')."],
    ['RFC destination', "CALL FUNCTION 'Z' DESTINATION 'NONE'."],
    ['transport change', "CALL FUNCTION 'TR_INSERT_REQUEST_WITH_TASKS'."],
    ['template expression', "x = |{ zcl=>run( ) }{ cl_x=>y( ) }|. CALL FUNCTION 'SPAU_OBJECTS_ACTIVATION'."],
  ])('refuses a worklist class with %s', (label, statement) => {
    const source = sampleClass.replace('CLEAR rt_items.', `CLEAR rt_items.\n    ${statement}`);
    expect(() => screenSource(source, 'class', { contractMarker: WORKLIST_MARKER })).toThrow(
      new RegExp(label === 'template expression' ? 'SPAU decision function' : label),
    );
  });

  it('refuses a class without the contract marker', () => {
    expect(() =>
      screenSource(sampleClass.replace(WORKLIST_MARKER, ''), 'class', { contractMarker: WORKLIST_MARKER }),
    ).toThrow(/contract marker/);
  });

  it.each([
    ['another report', ["VALUE 'RSUPG_AUTO_ADJ_SPAU'", "VALUE 'RSUPG_AUTO_ADJ_SPAX'"]],
    [
      'check value not X',
      ["c_check_value     TYPE c LENGTH 1 VALUE 'X'", "c_check_value     TYPE c LENGTH 1 VALUE ' '"],
    ],
    ['a second selection row', ['low = c_check_value ) )', "low = c_check_value ) ( selname = 'P_ADJ' ) )"]],
    [
      'an extra selection use',
      ['  SUBMIT (c_adjust_report)', "  APPEND VALUE #( selname = 'X' ) TO lt_selection.\n  SUBMIT (c_adjust_report)"],
    ],
    ['a job', ['AND RETURN EXPORTING', 'VIA JOB lv_job NUMBER lv_count AND RETURN EXPORTING']],
    [
      'a second SUBMIT',
      ["  CALL FUNCTION 'LIST_FROM_MEMORY'", "  SUBMIT zother AND RETURN.\n  CALL FUNCTION 'LIST_FROM_MEMORY'"],
    ],
    [
      'a static parameter',
      ['WITH SELECTION-TABLE lt_selection', 'WITH p_test = space WITH SELECTION-TABLE lt_selection'],
    ],
  ])('refuses a wrapper with %s', (_label, [from, to]) => {
    expect(verifiedReport).toContain(from);
    expect(() => screenCheckReport(verifiedReport.replace(from, to), 'report')).toThrow(/report:/);
  });
});

describe('nova-spau: Custom_NovaSpauWorklist', () => {
  it('checks the package and the source, runs the class once and pages the result', async () => {
    const items = [
      { objectType: 'PROG', objectName: 'RSA', category: 'note', adjustmentStatus: 'open' },
      { objectType: 'CLAS', objectName: 'CL_B', category: 'modass', adjustmentStatus: 'open' },
      { objectType: 'PROG', objectName: 'RSC', category: 'modass', adjustmentStatus: 'done' },
    ];
    const { ctx, resolveObjectPackage, getClass } = mockCtx({ classRunOutput: worklistOutput(items, { total: 3 }) });
    const res = parse(await worklist().handler({ objectType: 'prog', limit: 1 }, ctx));
    expect(resolveObjectPackage).toHaveBeenCalledWith('/sap/bc/adt/oo/classes/zcl_nova_spau_worklist');
    expect(getClass).toHaveBeenCalledWith('ZCL_NOVA_SPAU_WORKLIST');
    expect(ctx.classRunCalls).toEqual(['ZCL_NOVA_SPAU_WORKLIST']);
    expect(ctx.programRunCalls).toEqual([]);
    expect(ctx.httpCalls).toEqual([]);
    expect(res).toMatchObject({
      outcome: 'ok',
      readOnly: true,
      returned: 1,
      matching: 2,
      totalInSap: 3,
      nextOffset: 1,
      byCategory: { note: 1, modass: 1 },
      items: [items[0]],
    });
  });

  it('reports a capped worklist', async () => {
    const { ctx } = mockCtx({ classRunOutput: worklistOutput([], { total: 9000, truncated: true }) });
    expect(parse(await worklist().handler({}, ctx))).toMatchObject({ truncated: true, totalInSap: 9000 });
  });

  it('returns the class refusal (reader not verified) as an error result', async () => {
    const out = [
      header({ operation: 'worklist', outcome: 'refused', message: 'not yet verified' }),
      'NOVA-SPAU|E|0',
    ].join('\n');
    const { ctx } = mockCtx({ classRunOutput: out });
    const res = await worklist().handler({}, ctx);
    expect(res.isError).toBe(true);
    expect(parse(res)).toMatchObject({ outcome: 'refused', message: 'not yet verified' });
  });

  it.each([
    ['a transportable package', 'ZNOVA'],
    ['an unreadable package', new Error('403')],
  ])('refuses before running when the class is in %s', async (_label, pkg) => {
    const { ctx } = mockCtx({ packages: { '/sap/bc/adt/oo/classes/zcl_nova_spau_worklist': pkg } });
    await expect(worklist().handler({}, ctx)).rejects.toBeInstanceOf(AdtSafetyError);
    expect(ctx.classRunCalls).toEqual([]);
  });

  it('refuses before running when the source fails the screen', async () => {
    const { ctx } = mockCtx({ classSource: sampleClass.replace('CLEAR rt_items.', 'COMMIT WORK.') });
    await expect(worklist().handler({}, ctx)).rejects.toThrow(/source check refused.*COMMIT WORK/);
    expect(ctx.classRunCalls).toEqual([]);
  });

  it('refuses output from a class in another package', async () => {
    const out = worklistOutput([]).replace('"servicePackage":"$ZNOVA"', '"servicePackage":"ZPROD"');
    const { ctx } = mockCtx({ classRunOutput: out });
    await expect(worklist().handler({}, ctx)).rejects.toThrow(/package 'ZPROD'/);
  });
});

describe('nova-spau: Custom_NovaSpauAutoAdjustCheck', () => {
  it('verifies the SAP report, the wrapper package and source, then runs the wrapper only', async () => {
    const { ctx, resolveObjectPackage, getProgram } = mockCtx({
      programRunOutput: checkOutput(['Obsolete notes: 2', '0002267308  obsolete']),
    });
    const res = parse(await check().handler({}, ctx));
    expect(resolveObjectPackage.mock.calls.map((c) => c[0])).toEqual([
      '/sap/bc/adt/programs/programs/rsupg_auto_adj_spau',
      '/sap/bc/adt/programs/programs/znova_spau_auto_adj_check',
    ]);
    expect(getProgram).toHaveBeenCalledWith('ZNOVA_SPAU_AUTO_ADJ_CHECK');
    expect(ctx.programRunCalls).toEqual(['ZNOVA_SPAU_AUTO_ADJ_CHECK']);
    expect(ctx.programRunCalls).not.toContain(SAP_AUTO_ADJUST_REPORT);
    expect(ctx.classRunCalls).toEqual([]);
    expect(res).toMatchObject({
      outcome: 'ok',
      mode: 'check',
      adjusted: false,
      report: SAP_AUTO_ADJUST_REPORT,
      lines: ['Obsolete notes: 2', '0002267308  obsolete'],
    });
  });

  it('answers "not available" without running anything when the SAP report does not exist', async () => {
    const { ctx, getProgram } = mockCtx({
      packages: { '/sap/bc/adt/programs/programs/rsupg_auto_adj_spau': notFound() },
    });
    const res = await check().handler({}, ctx);
    expect(res.isError).toBeUndefined();
    expect(parse(res)).toMatchObject({ outcome: 'not_available', executed: false });
    expect(getProgram).not.toHaveBeenCalled();
    expect(ctx.programRunCalls).toEqual([]);
  });

  it('refuses (does not guess) when the existence check fails for another reason', async () => {
    const { ctx } = mockCtx({
      packages: { '/sap/bc/adt/programs/programs/rsupg_auto_adj_spau': new AdtApiError('Forbidden', 403, '/x') },
    });
    await expect(check().handler({}, ctx)).rejects.toThrow(/cannot verify that RSUPG_AUTO_ADJ_SPAU exists/);
    expect(ctx.programRunCalls).toEqual([]);
  });

  it('refuses while the check parameter is the VERIFY_ME placeholder (the shipped sample)', async () => {
    const { ctx } = mockCtx({ reportSource: sampleReport });
    await expect(check().handler({}, ctx)).rejects.toThrow(/not yet verified.*VERIFY_ME/);
    expect(ctx.programRunCalls).toEqual([]);
  });

  it('refuses before running when the wrapper is not local or fails the screen', async () => {
    const a = mockCtx({ packages: { '/sap/bc/adt/programs/programs/znova_spau_auto_adj_check': 'ZUPG' } });
    await expect(check().handler({}, a.ctx)).rejects.toBeInstanceOf(AdtSafetyError);
    const b = mockCtx({ reportSource: verifiedReport.replace("VALUE 'X'.", "VALUE ' '.") });
    await expect(check().handler({}, b.ctx)).rejects.toThrow(/source check refused/);
    expect([...a.ctx.programRunCalls, ...b.ctx.programRunCalls]).toEqual([]);
  });

  it.each([
    ['check mode not confirmed', { checkMode: false }, /did not confirm check mode/],
    ['check mode missing', { checkMode: undefined }, /did not confirm check mode/],
    ['another report', { report: 'RSOTHER' }, /not RSUPG_AUTO_ADJ_SPAU/],
    ['another package', { servicePackage: 'ZPROD' }, /package 'ZPROD'/],
  ])('refuses an answer with %s', async (_label, extra, message) => {
    const { ctx } = mockCtx({ programRunOutput: checkOutput(['x'], extra) });
    await expect(check().handler({}, ctx)).rejects.toThrow(message);
  });

  it('passes on the wrapper refusals and "not available"', async () => {
    for (const outcome of ['refused', 'not_available'] as const) {
      const out = [
        header({
          operation: 'auto_adjust_check',
          outcome,
          report: SAP_AUTO_ADJUST_REPORT,
          checkMode: false,
          message: 'm',
        }),
        'NOVA-SPAU|E|0',
      ].join('\n');
      const { ctx } = mockCtx({ programRunOutput: out });
      const res = await check().handler({}, ctx);
      expect(res.isError).toBe(outcome === 'refused' ? true : undefined);
      expect(parse(res)).toMatchObject({ outcome, executed: false, message: 'm' });
    }
  });

  it('cuts very long lists explicitly', async () => {
    const lines = Array.from({ length: MAX_CHECK_LINES + 5 }, (_, i) => `line ${i}`);
    const { ctx } = mockCtx({ programRunOutput: checkOutput(lines) });
    const res = parse(await check().handler({}, ctx));
    expect(res).toMatchObject({ truncated: true, totalLines: MAX_CHECK_LINES + 5 });
    expect((res.lines as string[]).length).toBe(MAX_CHECK_LINES);
  });
});

describe('nova-spau: through the real ctx.run gates', () => {
  function gatedCtx(safety: SafetyConfig, allowExecute: boolean, scope: 'write' | 'read' = 'write') {
    const post = vi.fn(async () => ({ statusCode: 200, headers: {}, body: worklistOutput([]) }));
    const underlying = { post } as unknown as AdtHttpClient;
    const base = mockCtx().ctx;
    const ctx: ToolContext = {
      ...base,
      run: createPluginRunOps(underlying, safety, allowExecute, scope, 'Custom_NovaSpauWorklist'),
    };
    return { ctx, post };
  }

  it('is refused without SAP_ALLOW_PLUGIN_EXECUTE', async () => {
    const { ctx, post } = gatedCtx(unrestrictedSafetyConfig(), false);
    await expect(worklist().handler({}, ctx)).rejects.toThrow(/SAP_ALLOW_PLUGIN_EXECUTE/);
    expect(post).not.toHaveBeenCalled();
  });

  it('is refused without SAP_ALLOW_WRITES', async () => {
    const { ctx, post } = gatedCtx(defaultSafetyConfig(), true);
    await expect(worklist().handler({}, ctx)).rejects.toBeInstanceOf(AdtSafetyError);
    expect(post).not.toHaveBeenCalled();
  });

  it('posts only to the ADT classrun of the configured class when every gate is open', async () => {
    const { ctx, post } = gatedCtx(unrestrictedSafetyConfig(), true);
    await worklist().handler({}, ctx);
    expect(post).toHaveBeenCalledTimes(1);
    expect((post.mock.calls[0] as unknown[])[0]).toBe('/sap/bc/adt/oo/classrun/zcl_nova_spau_worklist');
  });
});
