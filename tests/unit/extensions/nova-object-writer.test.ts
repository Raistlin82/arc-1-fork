import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CONFIG,
  type NovaObjectWriterConfig,
  packageAllowed,
  readConfig,
} from '../../../src/extensions/nova-object-writer/config.js';
import {
  CONTRACT_VERSION,
  canonicalDocument,
  DOCUMENT_FORMAT,
  documentFromWire,
  functionGroupProgram,
  type NovaObjectDocument,
  parseDocument,
  parseServiceResponse,
  readResponseSchema,
  resolveObjectRef,
  SERVICE_ID,
  writeBody,
} from '../../../src/extensions/nova-object-writer/contract.js';
import plugin, { createNovaObjectWriterPlugin } from '../../../src/extensions/nova-object-writer/index.js';
import {
  compareDocuments,
  diffHunks,
  mergeDocuments,
  mergeLines,
} from '../../../src/extensions/nova-object-writer/merge.js';
import { createNovaObjectWriterTools } from '../../../src/extensions/nova-object-writer/tools.js';
import { AdtSafetyError, type PluginToolDefinition, type ToolContext } from '../../../src/public/index.js';
import { createMockToolContext } from '../../../src/public/testing.js';

const env = { service: SERVICE_ID, contractVersion: CONTRACT_VERSION, servicePackage: '$ZNOVA' };

const SOURCE: NovaObjectWriterConfig = { ...DEFAULT_CONFIG, readTypes: ['DYNP', 'CUAD'] };
const TARGET: NovaObjectWriterConfig = {
  ...DEFAULT_CONFIG,
  role: 'target',
  readTypes: ['DYNP', 'CUAD'],
  writeTypes: ['DYNP', 'CUAD'],
  allowedPackages: ['ZNOVA_APP*'],
};

function tool(name: string, config: NovaObjectWriterConfig): PluginToolDefinition {
  const found = createNovaObjectWriterTools(config).find((t) => t.name === name);
  if (!found) throw new Error(`missing ${name}`);
  return found;
}

const CLASS_URL = (c: string) => `/sap/bc/adt/oo/classes/${c.toLowerCase()}`;
const PROG_URL = '/sap/bc/adt/programs/programs/zprog';

function mockCtx(responses: Record<string, unknown>, packages: Record<string, string | Error> = {}) {
  const defaults: Record<string, string | Error> = {
    [CLASS_URL('ZCL_NOVA_OBJ_READ_HTTP')]: '$ZNOVA',
    [CLASS_URL('ZCL_NOVA_OBJ_WRITE_HTTP')]: '$ZNOVA',
    [PROG_URL]: 'ZNOVA_APP_MAIN',
    ...packages,
  };
  const resolveObjectPackage = vi.fn(async (url: string) => {
    const v = defaults[url];
    if (v instanceof Error) throw v;
    if (v === undefined) throw new Error(`404 ${url}`);
    return v;
  });
  const ctx = createMockToolContext({
    responses: Object.fromEntries(
      Object.entries(responses).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]),
    ),
    client: { resolveObjectPackage } as unknown as ToolContext['client'],
    requestId: 'req-1\r\nX-Evil: 1',
  });
  return { ctx, resolveObjectPackage };
}

function parse(result: { content: { text: string }[] }): Record<string, unknown> {
  return JSON.parse(result.content[0].text) as Record<string, unknown>;
}

const dynpWire = (data: Record<string, unknown> = {}) => ({
  type: 'DYNP',
  program: 'ZPROG',
  screen: '0100',
  asjson: {
    DATA: {
      HEADER: { PROGRAM: 'ZPROG', SCREEN: '0100', LANGUAGE: 'E', DESCRIPT: 'Main   ', TYPE: 'N', LINES: 20 },
      FIELDS: [
        { NAME: 'OK_CODE', TYPE: 'OKCD', LENGTH: 20 },
        { NAME: 'GV_A', TYPE: 'TEMPLATE', LINE: 1, COLUMN: 2, LENGTH: 10, INPUT_FLD: 'X' },
      ],
      FLOW_LOGIC: [
        { LINE: 'PROCESS BEFORE OUTPUT.' },
        { LINE: '  MODULE status_0100.   ' },
        { LINE: 'PROCESS AFTER INPUT.' },
      ],
      ...data,
    },
  },
});

const dynpDoc = (): NovaObjectDocument => documentFromWire(dynpWire() as never);

describe('nova-object-writer: configuration', () => {
  it('defaults to a read-only source with every type switched off', () => {
    expect(readConfig({})).toEqual(DEFAULT_CONFIG);
    expect(DEFAULT_CONFIG.role).toBe('source');
    expect(DEFAULT_CONFIG.readTypes).toEqual([]);
    expect(DEFAULT_CONFIG.writeTypes).toEqual([]);
    expect(DEFAULT_CONFIG.localPackage).toBe('$ZNOVA');
  });

  it('accepts a target configuration', () => {
    const c = readConfig({
      NOVA_OBJECT_WRITER_ROLE: 'TARGET',
      NOVA_OBJECT_WRITER_WRITE_TYPES: 'dynp',
      NOVA_OBJECT_WRITER_READ_TYPES: 'DYNP,CUAD',
      NOVA_OBJECT_WRITER_ALLOWED_PACKAGES: 'ZAPP*, /ACME/MAIN',
      NOVA_OBJECT_WRITER_NAMESPACES: 'Z,/ACME/',
    });
    expect(c.role).toBe('target');
    expect(c.writeTypes).toEqual(['DYNP']);
    expect(c.allowedPackages).toEqual(['ZAPP*', '/ACME/MAIN']);
    expect(c.namespaces).toEqual(['Z', '/ACME/']);
  });

  it.each([
    [{ NOVA_OBJECT_WRITER_ROLE: 'both' }],
    [{ NOVA_OBJECT_WRITER_WRITE_TYPES: 'DYNP', NOVA_OBJECT_WRITER_ALLOWED_PACKAGES: 'ZAPP' }],
    [{ NOVA_OBJECT_WRITER_ROLE: 'target', NOVA_OBJECT_WRITER_WRITE_TYPES: 'DYNP' }],
    [
      {
        NOVA_OBJECT_WRITER_ROLE: 'target',
        NOVA_OBJECT_WRITER_WRITE_TYPES: 'TRAN',
        NOVA_OBJECT_WRITER_ALLOWED_PACKAGES: 'Z*',
      },
    ],
    [{ NOVA_OBJECT_WRITER_ALLOWED_PACKAGES: '$ZNOVA' }],
    [{ NOVA_OBJECT_WRITER_ALLOWED_PACKAGES: '*' }],
    [{ NOVA_OBJECT_WRITER_ALLOWED_PACKAGES: 'SAPPKG' }],
    [{ NOVA_OBJECT_WRITER_ALLOWED_PACKAGES: 'Z1,,Z2' }],
    [{ NOVA_OBJECT_WRITER_NAMESPACES: 'S' }],
    [{ NOVA_OBJECT_WRITER_PACKAGE: 'ZNOVA' }],
    [{ NOVA_OBJECT_WRITER_READ_PATH: '/sap/bc/adt/oo/classrun/x' }],
    [{ NOVA_OBJECT_WRITER_WRITE_PATH: '/sap/bc/../adt' }],
    [{ NOVA_OBJECT_WRITER_READ_HANDLER: 'CL_SAP_CLASS' }],
  ])('refuses %j at load time', (cfg) => {
    expect(() => readConfig(cfg as Record<string, string>)).toThrow(/nova-object-writer/);
  });

  it('matches packages exactly or by prefix only', () => {
    expect(packageAllowed('ZAPP_1', ['ZAPP*'])).toBe(true);
    expect(packageAllowed('ZAPP', ['ZAPP'])).toBe(true);
    expect(packageAllowed('ZAPPX', ['ZAPP'])).toBe(false);
    expect(packageAllowed('ZOTHER', ['ZAPP*'])).toBe(false);
  });

  it('exports a valid plugin; the default (source) has no write tool', () => {
    expect(plugin.apiVersion).toBe(1);
    expect(plugin.name).toBe('nova-object-writer');
    expect(plugin.tools.map((t) => t.name)).toEqual(['Custom_NovaObjectRead', 'Custom_NovaObjectMerge']);
    expect(createNovaObjectWriterPlugin(TARGET).tools.map((t) => t.name)).toEqual([
      'Custom_NovaObjectRead',
      'Custom_NovaObjectMerge',
      'Custom_NovaObjectWrite',
    ]);
  });

  it('declares read scope for read/merge and write scope for the write', () => {
    expect(tool('Custom_NovaObjectRead', TARGET).policy).toEqual({ scope: 'read', opType: 'R' });
    expect(tool('Custom_NovaObjectMerge', TARGET).policy).toEqual({ scope: 'read', opType: 'R' });
    expect(tool('Custom_NovaObjectWrite', TARGET).policy).toEqual({ scope: 'write', opType: 'U' });
  });
});

describe('nova-object-writer: object identity', () => {
  it('maps a function group to its main program, keeping the namespace first', () => {
    expect(functionGroupProgram('ZFG')).toBe('SAPLZFG');
    expect(functionGroupProgram('/ACME/FG')).toBe('/ACME/SAPLFG');
    expect(resolveObjectRef({ type: 'CUAD', functionGroup: 'zfg' }, ['Z'])).toEqual({
      type: 'CUAD',
      program: 'SAPLZFG',
      parentKind: 'FUGR',
      parentName: 'ZFG',
    });
  });

  it('normalizes the screen number', () => {
    expect(resolveObjectRef({ type: 'DYNP', program: 'zprog', screen: '100' }, ['Z']).screen).toBe('0100');
  });

  it.each([
    [{ type: 'DYNP', program: 'SAPMV45A' }, /customer namespace/],
    [{ type: 'DYNP', program: 'SAPLZFG' }, /use functionGroup/],
    [{ type: 'DYNP', program: 'ZP', functionGroup: 'ZFG' }, /exactly one/],
    [{ type: 'DYNP' }, /exactly one/],
    [{ type: 'DYNP', program: 'Z P' }, /Invalid program/],
    [{ type: 'DYNP', program: 'ZP', screen: '12345' }, /Invalid screen/],
    [{ type: 'CUAD', program: 'ZP', screen: '0100' }, /only to type DYNP/],
    [{ type: 'CUAD', functionGroup: 'SD_HEAD' }, /customer namespace/],
  ])('refuses %j', (input, error) => {
    expect(() => resolveObjectRef(input as never, ['Z', 'Y'])).toThrow(error);
  });
});

describe('nova-object-writer: document format', () => {
  it('converts the asJSON wire form into a canonical document', () => {
    const doc = dynpDoc();
    expect(doc.format).toBe(DOCUMENT_FORMAT);
    if (doc.type !== 'DYNP') throw new Error('type');
    expect(Object.keys(doc.data.HEADER)).toEqual(['DESCRIPT', 'LANGUAGE', 'LINES', 'PROGRAM', 'SCREEN', 'TYPE']);
    expect(doc.data.HEADER.DESCRIPT).toBe('Main');
    expect(doc.data.FLOW_LOGIC).toEqual(['PROCESS BEFORE OUTPUT.', '  MODULE status_0100.', 'PROCESS AFTER INPUT.']);
    expect(doc.data.FIELDS[0]).toEqual({ LENGTH: 20, NAME: 'OK_CODE', TYPE: 'OKCD' });
  });

  it('drops initial values so releases with extra initial components compare equal', () => {
    const a = dynpDoc();
    const b = documentFromWire(
      dynpWire({ HEADER: { ...dynpWire().asjson.DATA.HEADER, NEW_FLAG: '', ZERO: 0 } }) as never,
    );
    expect(compareDocuments(a, b)).toEqual([]);
  });

  it('round-trips through the write body (flow logic back to LINE rows)', () => {
    const doc = dynpDoc();
    const body = JSON.parse(writeBody(doc, 'S4DK900001')) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(['PROGRAM', 'SCREEN', 'TRANSPORT', 'DATA']);
    const back = documentFromWire({
      type: 'DYNP',
      program: 'ZPROG',
      screen: '0100',
      asjson: { DATA: body.DATA as never },
    });
    expect(back).toEqual(doc);
  });

  it('refuses malformed documents', () => {
    expect(() => parseDocument({ ...dynpDoc(), format: 'abapgit' })).toThrow(/nova-object\/1/);
    expect(() => parseDocument({ ...dynpDoc(), data: { ...(dynpDoc().data as object), EXTRA: [] } })).toThrow();
    expect(() =>
      parseDocument({ ...dynpDoc(), data: { ...(dynpDoc().data as object), HEADER: { 'bad key': 'x' } } }),
    ).toThrow();
    expect(() =>
      parseDocument({ ...dynpDoc(), data: { ...(dynpDoc().data as object), FIELDS: [{ A: { b: 1 } }] } }),
    ).toThrow();
  });

  it('sorts unordered CUA tables canonically', () => {
    const doc = canonicalDocument({
      format: DOCUMENT_FORMAT,
      type: 'CUAD',
      program: 'ZPROG',
      data: {
        ADM: {},
        STA: [{ CODE: 'S2' }, { CODE: 'S1' }],
        FUN: [],
        MEN: [],
        MTX: [],
        ACT: [],
        BUT: [],
        PFK: [],
        SET: [],
        DOC: [],
        TIT: [],
        BIV: [],
      },
    });
    if (doc.type !== 'CUAD') throw new Error('type');
    expect(doc.data.STA).toEqual([{ CODE: 'S1' }, { CODE: 'S2' }]);
  });

  it('refuses answers from another service or contract', () => {
    expect(() => parseServiceResponse('<html/>', readResponseSchema, 'read')).toThrow(/not JSON/);
    expect(() =>
      parseServiceResponse(JSON.stringify({ ...env, contractVersion: 2 }), readResponseSchema, 'read'),
    ).toThrow(/unrecognized read answer/);
    expect(() =>
      parseServiceResponse(JSON.stringify({ service: SERVICE_ID, error: 'no S_DEVELOP' }), readResponseSchema, 'read'),
    ).toThrow(/no S_DEVELOP/);
  });
});

describe('nova-object-writer: merge', () => {
  it('diffs lines with an LCS', () => {
    expect(diffHunks(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual([
      { baseStart: 1, baseEnd: 2, sideStart: 1, sideEnd: 2 },
    ]);
    expect(diffHunks(['a'], ['a'])).toEqual([]);
  });

  it('merges non-overlapping changes and keeps identical ones', () => {
    const base = ['1', '2', '3', '4', '5', '6'];
    const r = mergeLines(base, ['1', 'S', '3', '4', '5', '6'], ['1', '2', '3', '4', 'T', '6', '7']);
    expect(r.conflicts).toEqual([]);
    expect(r.lines).toEqual(['1', 'S', '3', '4', 'T', '6', '7']);
    expect(mergeLines(base, ['X', ...base.slice(1)], ['X', ...base.slice(1)]).lines[0]).toBe('X');
  });

  it('reports overlapping different changes as a conflict and never picks a side', () => {
    const r = mergeLines(['a', 'b', 'c'], ['a', 'S', 'c'], ['a', 'T', 'c']);
    expect(r.conflicts).toEqual([{ baseLine: 1, base: ['b'], source: ['S'], target: ['T'] }]);
    expect(r.lines).toEqual(['a', 'c']);
  });

  it('merges per header component and per field row', () => {
    const base = dynpDoc();
    if (base.type !== 'DYNP') throw new Error('type');
    const source = parseDocument({
      ...base,
      data: {
        ...base.data,
        HEADER: { ...base.data.HEADER, LINES: 25 },
        FLOW_LOGIC: [...base.data.FLOW_LOGIC, '  MODULE user_command_0100.'],
      },
    });
    const target = parseDocument({
      ...base,
      data: { ...base.data, HEADER: { ...base.data.HEADER, DESCRIPT: 'Main screen' } },
    });
    const r = mergeDocuments(base, source, target);
    expect(r.conflicts).toEqual([]);
    if (r.merged?.type !== 'DYNP') throw new Error('merged');
    expect(r.merged.data.HEADER.LINES).toBe(25);
    expect(r.merged.data.HEADER.DESCRIPT).toBe('Main screen');
    expect(r.merged.data.FLOW_LOGIC.at(-1)).toBe('  MODULE user_command_0100.');
  });

  it('refuses to merge documents of different objects', () => {
    const a = dynpDoc();
    const b = parseDocument({ ...a, screen: '0200' });
    expect(() => compareDocuments(a, b)).toThrow(/different objects/);
  });
});

describe('nova-object-writer: read tool', () => {
  const read = (config = SOURCE) => tool('Custom_NovaObjectRead', config);

  it('reads one dynpro after verifying the service package', async () => {
    const { ctx, resolveObjectPackage } = mockCtx({
      '/sap/bc/znova_obj_read/dynpro?program=ZPROG&screen=0100': { ...env, object: dynpWire() },
    });
    const out = parse(await read().handler({ type: 'DYNP', program: 'zprog', screen: '100' }, ctx));
    expect(resolveObjectPackage).toHaveBeenCalledWith(CLASS_URL('ZCL_NOVA_OBJ_READ_HTTP'));
    expect(out.role).toBe('source');
    expect((out.document as { screen: string }).screen).toBe('0100');
    expect(ctx.httpCalls).toEqual([{ method: 'GET', path: '/sap/bc/znova_obj_read/dynpro?program=ZPROG&screen=0100' }]);
  });

  it('lists screens when no screen is given and encodes namespaces', async () => {
    const { ctx } = mockCtx({
      '/sap/bc/znova_obj_read/screens?program=%2FACME%2FSAPLFG': {
        ...env,
        program: '/ACME/SAPLFG',
        screens: [{ screen: '0100', type: 'N', description: 'x' }],
      },
    });
    const out = parse(
      await read({ ...SOURCE, namespaces: ['/ACME/'] }).handler({ type: 'DYNP', functionGroup: '/ACME/FG' }, ctx),
    );
    expect(out.screens).toHaveLength(1);
  });

  it('refuses a type that is switched off, before any SAP call', async () => {
    const { ctx, resolveObjectPackage } = mockCtx({});
    await expect(
      read({ ...SOURCE, readTypes: ['CUAD'] }).handler({ type: 'DYNP', program: 'ZPROG', screen: '1' }, ctx),
    ).rejects.toThrow(/switched off/);
    expect(resolveObjectPackage).not.toHaveBeenCalled();
    expect(ctx.httpCalls).toEqual([]);
  });

  it('refuses when the handler class is not in the local package', async () => {
    const { ctx } = mockCtx({}, { [CLASS_URL('ZCL_NOVA_OBJ_READ_HTTP')]: 'ZTRANSPORTABLE' });
    await expect(read().handler({ type: 'CUAD', program: 'ZPROG' }, ctx)).rejects.toBeInstanceOf(AdtSafetyError);
    expect(ctx.httpCalls).toEqual([]);
  });

  it('refuses an answer for another object or from another package', async () => {
    const other = mockCtx({
      '/sap/bc/znova_obj_read/dynpro?program=ZPROG&screen=0100': { ...env, object: { ...dynpWire(), screen: '0200' } },
    });
    await expect(read().handler({ type: 'DYNP', program: 'ZPROG', screen: '100' }, other.ctx)).rejects.toThrow(
      /another object/,
    );
    const pkg = mockCtx({ '/sap/bc/znova_obj_read/cua?program=ZPROG': { ...env, servicePackage: 'ZX', object: {} } });
    await expect(read().handler({ type: 'CUAD', program: 'ZPROG' }, pkg.ctx)).rejects.toThrow();
  });

  it('rejects extra input keys', () => {
    expect(read().schema.safeParse({ type: 'DYNP', program: 'ZP', path: '/x' }).success).toBe(false);
  });
});

describe('nova-object-writer: write tool', () => {
  const write = (config = TARGET) => tool('Custom_NovaObjectWrite', config);
  const okAnswer = { ...env, outcome: 'written', transport: 'S4DK900001', activated: true, object: dynpWire() };
  const args = () => ({ program: 'ZPROG', transport: 's4dk900001', document: dynpDoc() });

  it('writes after every gate, sends only the asJSON body and verifies the read-back', async () => {
    const { ctx, resolveObjectPackage } = mockCtx({ '/sap/bc/znova_obj_write/dynpro': okAnswer });
    const out = parse(await write().handler(args(), ctx));
    expect(out).toMatchObject({ outcome: 'written', verified: true, activated: true, parentPackage: 'ZNOVA_APP_MAIN' });
    expect(resolveObjectPackage.mock.calls.map((c) => c[0])).toEqual([PROG_URL, CLASS_URL('ZCL_NOVA_OBJ_WRITE_HTTP')]);
    expect(ctx.httpCalls).toHaveLength(1);
    const body = JSON.parse(ctx.httpCalls[0].body ?? '{}') as Record<string, unknown>;
    expect(body.TRANSPORT).toBe('S4DK900001');
    expect(ctx.httpCalls[0]).toMatchObject({ method: 'POST', path: '/sap/bc/znova_obj_write/dynpro' });
  });

  it('flags a read-back that differs', async () => {
    const changed = { ...okAnswer, object: dynpWire({ FLOW_LOGIC: [{ LINE: 'PROCESS BEFORE OUTPUT.' }] }) };
    const { ctx } = mockCtx({ '/sap/bc/znova_obj_write/dynpro': changed });
    const out = parse(await write().handler(args(), ctx));
    expect(out.verified).toBe(false);
    expect(out.differences).toBeDefined();
  });

  it.each([
    ['type switched off', { ...TARGET, writeTypes: ['CUAD'] as const }, {}, {}, /switched off/],
    ['missing transport', TARGET, { transport: 'TMP' }, {}, /transport request/],
    ['$ parent package', TARGET, {}, { [PROG_URL]: '$TMP' }, /transportable/],
    ['parent outside the allowlist', TARGET, {}, { [PROG_URL]: 'ZOTHER' }, /ALLOWED_PACKAGES/],
    ['parent missing', TARGET, {}, { [PROG_URL]: new Error('404') }, /cannot verify/],
    ['handler not local', TARGET, {}, { [CLASS_URL('ZCL_NOVA_OBJ_WRITE_HTTP')]: 'ZAPP' }, /local package/],
    [
      'document for another program',
      TARGET,
      { program: 'ZOTHER' },
      { '/sap/bc/adt/programs/programs/zother': 'ZNOVA_APP' },
      /not 'ZOTHER'/,
    ],
    ['SAP program', TARGET, { program: 'SAPMV45A' }, {}, /customer namespace/],
  ])('refuses: %s (no POST)', async (_label, config, override, packages, error) => {
    const { ctx } = mockCtx({ '/sap/bc/znova_obj_write/dynpro': okAnswer }, packages as never);
    await expect(write(config as NovaObjectWriterConfig).handler({ ...args(), ...override }, ctx)).rejects.toThrow(
      error,
    );
    expect(ctx.httpCalls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('refuses a document whose HEADER names another screen', async () => {
    const doc = dynpDoc();
    if (doc.type !== 'DYNP') throw new Error('type');
    const bad = { ...doc, data: { ...doc.data, HEADER: { ...doc.data.HEADER, SCREEN: '0200' } } };
    const { ctx } = mockCtx({});
    await expect(write().handler({ ...args(), document: bad }, ctx)).rejects.toThrow(/HEADER/);
    expect(ctx.httpCalls).toEqual([]);
  });

  it('refuses an answer from a service in another package', async () => {
    const { ctx } = mockCtx({ '/sap/bc/znova_obj_write/dynpro': { ...okAnswer, servicePackage: 'ZAPP' } });
    await expect(write().handler(args(), ctx)).rejects.toThrow(/result refused/);
  });

  it('rejects extra input keys', () => {
    expect(write().schema.safeParse({ ...args(), activate: false }).success).toBe(false);
  });
});

describe('nova-object-writer: merge tool', () => {
  it('compares without base and merges with base', async () => {
    const merge = tool('Custom_NovaObjectMerge', SOURCE);
    const a = dynpDoc();
    const cmp = parse(await merge.handler({ source: a, target: a }, createMockToolContext()));
    expect(cmp).toMatchObject({ operation: 'compare', identical: true });
    const m = parse(await merge.handler({ source: a, target: a, base: a }, createMockToolContext()));
    expect(m).toMatchObject({ operation: 'merge', status: 'clean' });
  });
});
