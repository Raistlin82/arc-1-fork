import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AdtHttpClient } from '../../../src/adt/http.js';
import { defaultSafetyConfig, type SafetyConfig, unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import {
  DEFAULT_CONFIG,
  type NovaSpauConfig,
  readConfig,
  SAP_AUTO_ADJUST_REPORT,
} from '../../../src/extensions/nova-spau/config.js';
import {
  CONTRACT_VERSION,
  canonicalAbap,
  checkReportFacts,
  MAX_CHECK_LINES,
  normalizeAbap,
  parseOutput,
  SERVICE_ID,
  screenSource,
} from '../../../src/extensions/nova-spau/contract.js';
import plugin, { createNovaSpauPlugin } from '../../../src/extensions/nova-spau/index.js';
import {
  CANONICAL_CHECK_REPORT_FINGERPRINT,
  createNovaSpauTools,
  verifyCheckReport,
  WORKLIST_MARKER,
} from '../../../src/extensions/nova-spau/tools.js';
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

/** The configuration after Basis verified the parameter (NOVA_SPAU_CHECK_PARAMETER=P_CHECK). */
const VERIFIED_CONFIG: NovaSpauConfig = { ...DEFAULT_CONFIG, checkParameter: 'P_CHECK' };

function tool(name: string, config: NovaSpauConfig = VERIFIED_CONFIG): PluginToolDefinition {
  const found = createNovaSpauTools(config).find((t) => t.name === name);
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
  classSourceAfter?: string;
  reportSource?: string;
  reportSourceAfter?: string;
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
  // A second element simulates an object edited while it ran (re-read after the run).
  const classSources = [o.classSource ?? sampleClass, o.classSourceAfter ?? o.classSource ?? sampleClass];
  const reportSources = [o.reportSource ?? verifiedReport, o.reportSourceAfter ?? o.reportSource ?? verifiedReport];
  const getClass = vi.fn(async () => ({ source: classSources.shift() ?? '' }));
  const getProgram = vi.fn(async () => ({ source: reportSources.shift() ?? '' }));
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
    ['NOVA_SPAU_CHECK_PARAMETER', 'VERIFY_ME'],
    ['NOVA_SPAU_CHECK_PARAMETER', 'P CHECK'],
    ['NOVA_SPAU_CHECK_PARAMETER', '1ABC'],
  ])('refuses %s=%j at load time', (key, value) => {
    expect(() => readConfig({ [key]: value })).toThrow(/nova-spau/);
  });

  it('exports a valid FEAT-61 plugin: two write-scoped ctx.run tools and one data-scoped read tool, all on-prem', () => {
    expect(plugin.apiVersion).toBe(1);
    expect(plugin.name).toBe('nova-spau');
    expect(plugin.tools.map((t) => t.name)).toEqual([
      'Custom_NovaSpauWorklist',
      'Custom_NovaSpauAutoAdjustCheck',
      'Custom_NovaSpauModifications',
    ]);
    expect(plugin.tools.every((t) => t.availableOn === 'onprem')).toBe(true);
    // ctx.run requires write scope in core; the two run tools declare it, the inventory only reads data.
    expect(plugin.tools.map((t) => t.policy)).toEqual([
      { scope: 'write', opType: 'W' },
      { scope: 'write', opType: 'W' },
      { scope: 'data', opType: 'Q' },
    ]);
    expect(plugin.tools[2]?.dataTables).toEqual(['SMODILOG']);
    expect(createNovaSpauPlugin(DEFAULT_CONFIG).tools).toHaveLength(3);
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
    expect(verifyCheckReport(verifiedReport, VERIFIED_CONFIG, 'report')).toBe('P_CHECK');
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
    // Review B2: indirection and execution paths.
    ['PERFORM', 'PERFORM main_form(rsupg_auto_adj_spau).'],
    ['INCLUDE', 'INCLUDE znova_evil.'],
    ['kernel call', "CALL 'SYSTEM' ID 'COMMAND' FIELD lv."],
    ['dynamic database change', 'UPDATE (lv_tab) SET x = y.'],
    ['dynamic access', 'DATA(lo) = NEW (lv_class)( ).'],
    ['dynamic access', "ASSIGN ('LT_SEL' && 'ECTION') TO <t>."],
    ['EML', 'MODIFY ENTITIES OF zi_x ENTITY x UPDATE FIELDS ( a ) WITH lt.'],
    ['short-form database change', 'MODIFY ztab.'],
    ['COMMIT', "CALL FUNCTION 'DB_COMMIT'."],
    ['COMMIT', 'COMMIT CONNECTION default.'],
    ['AMDP', 'METHOD x BY DATABASE PROCEDURE FOR HDB LANGUAGE SQLSCRIPT.'],
    ['the SAP adjustment report', "DATA(lv) = 'RSUPG_AUTO_ADJ_SPAU'."],
    // Second review (SEGUITO 3): clauses between table and SET/FROM, OS commits, BAdIs.
    ['database change', "UPDATE zt USING CLIENT '100' SET f = 1."],
    ['database change', 'UPDATE zt CLIENT SPECIFIED SET f = 1.'],
    ['database change', 'DELETE zt USING CLIENT @lv FROM TABLE @lt.'],
    ['secondary database connection', 'UPDATE zt CONNECTION r3 SET f = 1.'],
    ['COMMIT', 'cl_os_system=>get_transaction_manager( ).'],
    ['BAdI call', 'CALL BADI lo_badi->run.'],
    ['template expression', "x = |{ zcl=>run( ) }{ cl_x=>y( ) }|. CALL FUNCTION 'SPAU_OBJECTS_ACTIVATION'."],
  ])('refuses a worklist class with %s', (label, statement) => {
    const source = sampleClass.replace('CLEAR rt_items.', `CLEAR rt_items.\n    ${statement}`);
    expect(() => screenSource(source, 'class', { contractMarker: WORKLIST_MARKER })).toThrow(
      new RegExp(label === 'template expression' ? 'SPAU decision function' : label),
    );
  });

  it('refuses string templates it cannot parse safely (second review, SEGUITO 1)', () => {
    const smuggled = `DATA(x) = |{ '}|" ' }|. SUBMIT rsupg_auto_adj_spau AND RETURN.`;
    expect(() => canonicalAbap(smuggled)).toThrow(/string-template expression/);
    expect(() => normalizeAbap(smuggled)).toThrow(/string-template expression/);
    expect(() => canonicalAbap('x = |a{ b\n}|.')).toThrow(/not closed on its line/);
    const wrapper = verifiedReport.replace('  PERFORM main.', `  PERFORM main.\n  ${smuggled}`);
    expect(() => verifyCheckReport(wrapper, VERIFIED_CONFIG, 'report')).toThrow(/report:/);
    const cls = sampleClass.replace('CLEAR rt_items.', `CLEAR rt_items.\n    ${smuggled}`);
    expect(() => screenSource(cls, 'class', { contractMarker: WORKLIST_MARKER })).toThrow(/string-template/);
  });

  it('refuses a class without the contract marker', () => {
    expect(() =>
      screenSource(sampleClass.replace(WORKLIST_MARKER, ''), 'class', { contractMarker: WORKLIST_MARKER }),
    ).toThrow(/contract marker/);
  });

  it('fingerprints the shipped wrapper and ignores comments, blank lines, indentation and keyword case', () => {
    expect(checkReportFacts(sampleReport).fingerprint).toBe(CANONICAL_CHECK_REPORT_FINGERPRINT);
    const reformatted = verifiedReport
      .split('\n')
      .map((line) => (line.startsWith('"') ? line : `  ${line.replace(/\bTYPE\b/g, 'type')}`))
      .join('\n\n');
    expect(verifyCheckReport(`* note\n${reformatted}`, VERIFIED_CONFIG, 'report')).toBe('P_CHECK');
  });

  it.each([
    ['another report', ["VALUE 'RSUPG_AUTO_ADJ_SPAU'", "VALUE 'RSUPG_AUTO_ADJ_SPAX'"]],
    ['check value not X', ["LENGTH 1 VALUE 'X'.", "LENGTH 1 VALUE ' '."]],
    ['check value lower-case x', ["LENGTH 1 VALUE 'X'.", "LENGTH 1 VALUE 'x'."]],
    // Review B1: the old screen accepted these because it matched comments.
    [
      'check value not X behind a comment copy',
      [
        "  c_check_value     TYPE c LENGTH 1 VALUE 'X'.",
        "  c_check_value     TYPE c LENGTH 1 VALUE ' '.\n* c_check_value TYPE c LENGTH 1 VALUE 'X'.",
      ],
    ],
    [
      'a dynamic second selection row',
      [
        '  SUBMIT (c_adjust_report)',
        "  FIELD-SYMBOLS <t> TYPE STANDARD TABLE.\n  ASSIGN ('LT_SEL' && 'ECTION') TO <t>.\n  APPEND VALUE rsparams( selname = 'P_TEST' kind = 'P' low = ' ' ) TO <t>.\n  SUBMIT (c_adjust_report)",
      ],
    ],
    ['a second selection row', ['low = c_check_value ) )', "low = c_check_value ) ( selname = 'P_ADJ' ) )"]],
    ['a job', ['AND RETURN EXPORTING', 'VIA JOB lv_job NUMBER lv_count AND RETURN EXPORTING']],
    [
      'a static parameter',
      ['WITH SELECTION-TABLE lt_selection', 'WITH p_test = space WITH SELECTION-TABLE lt_selection'],
    ],
    ['an extra statement', ['  PERFORM main.', '  PERFORM main.\n  PERFORM x(rsupg_auto_adj_spau).']],
    ['an INCLUDE', ['START-OF-SELECTION.', 'INCLUDE znova_evil.\nSTART-OF-SELECTION.']],
    ['a removed refusal', ['  IF lv_own_package <> c_local_package.', '  IF 1 = 2.']],
    ['a mismatching c_this_report', ["VALUE 'ZNOVA_SPAU_AUTO_ADJ_CHECK'", "VALUE 'ZOTHER'"]],
    [
      'a duplicated parameter slot',
      [
        '  c_check_value     TYPE c',
        "  c_check_parameter TYPE rsscr_name VALUE 'P_CHECK',\n  c_check_value     TYPE c",
      ],
    ],
  ])('refuses a wrapper with %s', (_label, [from, to]) => {
    expect(verifiedReport).toContain(from);
    expect(() => verifyCheckReport(verifiedReport.replace(from, to), VERIFIED_CONFIG, 'report')).toThrow(/report:/);
  });

  it('refuses a wrapper whose filled-in values differ from the configuration', () => {
    expect(() => verifyCheckReport(verifiedReport, { ...VERIFIED_CONFIG, checkParameter: 'P_TEST' }, 'r')).toThrow(
      /not the verified NOVA_SPAU_CHECK_PARAMETER/,
    );
    expect(() => verifyCheckReport(verifiedReport, { ...VERIFIED_CONFIG, localPackage: '$ZOTHER' }, 'r')).toThrow(
      /c_local_package/,
    );
    expect(() => verifyCheckReport(verifiedReport, { ...VERIFIED_CONFIG, checkReport: 'ZOTHER' }, 'r')).toThrow(
      /REPORT name/,
    );
    expect(() => verifyCheckReport(sampleReport, { ...VERIFIED_CONFIG, checkParameter: 'VERIFY_ME' }, 'r')).toThrow(
      /placeholder/,
    );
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
    expect(getClass).toHaveBeenCalledWith('ZCL_NOVA_SPAU_WORKLIST', 'main,definitions,implementations,macros', {
      version: 'active',
    });
    expect(getClass).toHaveBeenCalledTimes(2); // screened before, compared after the run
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

  it('refuses the result when the class changed while it ran', async () => {
    const { ctx } = mockCtx({ classSourceAfter: `${sampleClass}\n` });
    await expect(worklist().handler({}, ctx)).rejects.toThrow(/changed while it ran/);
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
    expect(getProgram).toHaveBeenCalledWith('ZNOVA_SPAU_AUTO_ADJ_CHECK', { version: 'active' });
    expect(getProgram).toHaveBeenCalledTimes(2);
    expect(ctx.programRunCalls).toEqual(['ZNOVA_SPAU_AUTO_ADJ_CHECK']);
    expect(ctx.programRunCalls).not.toContain(SAP_AUTO_ADJUST_REPORT);
    expect(ctx.classRunCalls).toEqual([]);
    expect(res).toMatchObject({
      outcome: 'ok',
      mode: 'check',
      checkModeConfirmedByWrapper: true,
      checkParameter: 'P_CHECK',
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
    await expect(check().handler({}, ctx)).rejects.toThrow(/placeholder VERIFY_ME; nothing was run/);
    expect(ctx.programRunCalls).toEqual([]);
  });

  it('refuses while NOVA_SPAU_CHECK_PARAMETER is not configured', async () => {
    const { ctx, getProgram } = mockCtx();
    await expect(tool('Custom_NovaSpauAutoAdjustCheck', DEFAULT_CONFIG).handler({}, ctx)).rejects.toThrow(
      /NOVA_SPAU_CHECK_PARAMETER is not set/,
    );
    expect(getProgram).not.toHaveBeenCalled();
    expect(ctx.programRunCalls).toEqual([]);
  });

  it('refuses the result when the wrapper changed while it ran', async () => {
    const { ctx } = mockCtx({ reportSourceAfter: `${verifiedReport}\n  WRITE / 'x'.` });
    await expect(check().handler({}, ctx)).rejects.toThrow(/changed while it ran/);
  });

  it('refuses an ok result that does not report its check parameter', async () => {
    const { ctx } = mockCtx({ programRunOutput: checkOutput(['x'], { checkParameter: undefined }) });
    await expect(check().handler({}, ctx)).rejects.toThrow(/reports check parameter '\(none\)'/);
  });

  it('refuses the result when the reported check parameter differs', async () => {
    const { ctx } = mockCtx({ programRunOutput: checkOutput(['x'], { checkParameter: 'P_OTHER' }) });
    await expect(check().handler({}, ctx)).rejects.toThrow(/reports check parameter 'P_OTHER'/);
  });

  it('reports "no_list" as executed but not as evidence of an empty result', async () => {
    const out = [
      header({ operation: 'auto_adjust_check', outcome: 'no_list', report: SAP_AUTO_ADJUST_REPORT, checkMode: false }),
      'NOVA-SPAU|E|0',
    ].join('\n');
    const { ctx } = mockCtx({ programRunOutput: out });
    const res = parse(await check().handler({}, ctx));
    expect(res).toMatchObject({ outcome: 'no_list', executed: true });
    expect(String(res.warning)).toMatch(/NOT evidence/);
  });

  it('refuses before running when the wrapper is not local or fails the screen', async () => {
    const a = mockCtx({ packages: { '/sap/bc/adt/programs/programs/znova_spau_auto_adj_check': 'ZUPG' } });
    await expect(check().handler({}, a.ctx)).rejects.toBeInstanceOf(AdtSafetyError);
    const b = mockCtx({ reportSource: verifiedReport.replace("VALUE 'X'.", "VALUE ' '.") });
    await expect(check().handler({}, b.ctx)).rejects.toThrow(/differs from the canonical/);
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
