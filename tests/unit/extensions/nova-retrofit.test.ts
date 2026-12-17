import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { MemoryFile, Registry } from '@abaplint/core';
import { describe, expect, it, vi } from 'vitest';
import type { AdtClient } from '../../../src/adt/client.js';
import { DataResultScope } from '../../../src/adt/data-result-context.js';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { type NovaRetrofitConfig, readConfig } from '../../../src/extensions/nova-retrofit/config.js';
import {
  CONTRACT_VERSION,
  classifyObject,
  normalizeRequest,
  SERVICE_ID,
} from '../../../src/extensions/nova-retrofit/contract.js';
import { createNovaRetrofitPlugin } from '../../../src/extensions/nova-retrofit/index.js';
import { createNovaRetrofitTools } from '../../../src/extensions/nova-retrofit/tools.js';
import { getToolRegistry, handleToolCall } from '../../../src/handlers/dispatch.js';
import { buildLintConfig } from '../../../src/lint/config-builder.js';
import {
  AdtSafetyError,
  type PluginGates,
  type PluginToolDefinition,
  type ToolContext,
} from '../../../src/public/index.js';
import { createMockToolContext } from '../../../src/public/testing.js';
import { registerPluginTool } from '../../../src/server/plugin-loader.js';
import type { ServerConfig } from '../../../src/server/types.js';

// index.ts reads process.env at import time; the import above needs a valid source system.
vi.hoisted(() => {
  process.env.NOVA_RETROFIT_SOURCE_SYSTEM = 'ECC';
});

const SERVICE = '/sap/bc/znova_retrofit';
const base: NovaRetrofitConfig = readConfig({ NOVA_RETROFIT_SOURCE_SYSTEM: 'ECC' });
const qualified: NovaRetrofitConfig = { ...base, liveQualified: true };
const env = { service: SERVICE_ID, contractVersion: CONTRACT_VERSION, servicePackage: '$ZNOVA' };

function tool(name: string, config = qualified): PluginToolDefinition {
  const found = createNovaRetrofitTools(config).find((t) => t.name === name);
  if (!found) throw new Error(`missing ${name}`);
  return found;
}

function preview(objects: Array<Record<string, string>>, extra: Record<string, unknown> = {}) {
  return {
    ...env,
    request: 'ECCK900010',
    sourceSystem: 'ECC',
    requestType: 'K',
    owner: 'BOB',
    description: 'Fix pricing',
    inTransportDirectory: true,
    alreadyImported: false,
    objects,
    keyCount: 0,
    verdict: 'importable',
    reasons: [],
    ...extra,
  };
}

const customer = [{ pgmid: 'R3TR', type: 'PROG', name: 'ZPRICING', verdict: 'allowed' }];

function openGates(): PluginGates {
  return {
    checkObjectPackage: vi.fn(async () => undefined),
    isObjectPackageAllowed: vi.fn(async () => false),
    checkTransportRequest: vi.fn(),
    checkTransportWrite: vi.fn(),
  };
}

function mockCtx(
  responses: Record<string, unknown>,
  pkg: string | Error = '$ZNOVA',
  gates: PluginGates | null = openGates(),
) {
  const resolveObjectPackage = vi.fn(async () => {
    if (pkg instanceof Error) throw pkg;
    return pkg;
  });
  const ctx = createMockToolContext({
    responses: Object.fromEntries(
      Object.entries(responses).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]),
    ),
    client: { resolveObjectPackage } as unknown as ToolContext['client'],
    requestId: 'req-1',
    ...(gates ? { gates } : {}),
  });
  return { ctx, resolveObjectPackage, gates };
}

const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0].text) as Record<string, unknown>;
const previewPath = `${SERVICE}/preview?request=ECCK900010`;

describe('nova-retrofit: configuration', () => {
  it('needs the source system and keeps the import off by default', () => {
    expect(() => readConfig({})).toThrow(/NOVA_RETROFIT_SOURCE_SYSTEM/);
    expect(base).toMatchObject({ localPackage: '$ZNOVA', sourceSystem: 'ECC', liveQualified: false });
  });

  it.each([
    ['NOVA_RETROFIT_SERVICE_PATH', '/sap/bc/adt/x'],
    ['NOVA_RETROFIT_PACKAGE', 'ZNOVA'],
    ['NOVA_RETROFIT_SOURCE_SYSTEM', 'EC'],
    ['NOVA_RETROFIT_CUSTOMER_NAMESPACES', 'ACME'],
    ['NOVA_RETROFIT_LIVE_QUALIFIED', 'yes'],
  ])('refuses %s=%j at load time', (key, value) => {
    expect(() => readConfig({ NOVA_RETROFIT_SOURCE_SYSTEM: 'ECC', [key]: value })).toThrow(/nova-retrofit/);
  });

  it('exports two on-prem tools: a read preview and a write import', () => {
    const plugin = createNovaRetrofitPlugin(base);
    expect(plugin.tools.map((t) => [t.name, t.policy])).toEqual([
      ['Custom_NovaRetrofitPreview', { scope: 'read', opType: 'R' }],
      ['Custom_NovaRetrofitImport', { scope: 'write', opType: 'W' }],
    ]);
    expect(plugin.tools.every((t) => t.availableOn === 'onprem')).toBe(true);
  });
});

describe('nova-retrofit: namespace rule', () => {
  it.each([
    [{ pgmid: 'R3TR', type: 'PROG', name: 'ZPRICING' }, 'K', 'allowed'],
    [{ pgmid: 'LIMU', type: 'METH', name: 'ZCL_X                         RUN' }, 'K', 'allowed'],
    [{ pgmid: 'R3TR', type: 'CLAS', name: '/ACME/CL_X' }, 'K', 'allowed'],
    [{ pgmid: 'R3TR', type: 'CLAS', name: '/SAPAPO/CL_X' }, 'K', 'sap_object'],
    [{ pgmid: 'R3TR', type: 'PROG', name: 'SAPMV45A' }, 'K', 'sap_object'],
    [{ pgmid: 'R3TR', type: 'NOTE', name: '0002267308' }, 'K', 'sap_note'],
    [{ pgmid: 'LIMU', type: 'CINS', name: '0002267308' }, 'W', 'sap_note'],
    [{ pgmid: 'R3TR', type: 'TABU', name: 'T001W' }, 'W', 'allowed'],
    [{ pgmid: 'R3TR', type: 'TABU', name: 'T001W' }, 'K', 'sap_object'],
    [{ pgmid: 'CORR', type: 'RELE', name: 'x' }, 'K', 'unsupported'],
    [{ pgmid: 'LIMU', type: 'REPS', name: 'LZFOOU01' }, 'K', 'allowed'],
    [{ pgmid: 'R3TR', type: 'PROG', name: 'SAPMZFOO' }, 'K', 'allowed'],
    [{ pgmid: 'LIMU', type: 'REPS', name: 'SAPLZFOO' }, 'K', 'allowed'],
    [{ pgmid: 'LIMU', type: 'REPS', name: 'LSVIMU01' }, 'K', 'sap_object'],
    [{ pgmid: 'R3TR', type: 'PROG', name: 'SAPMV45A' }, 'W', 'sap_object'],
    [{ pgmid: 'R3TR', type: 'TABU', name: 'AGR_USERS' }, 'W', 'sensitive_table'],
    [{ pgmid: 'R3TR', type: 'TABU', name: 'USR02' }, 'W', 'sensitive_table'],
    [{ pgmid: 'R3TR', type: 'TABU', name: 'RFCDES' }, 'W', 'sensitive_table'],
    [{ pgmid: 'R3TR', type: 'TDAT', name: 'T000' }, 'W', 'sensitive_table'],
  ])('%o in a %s request is %s', (object, type, verdict) => {
    expect(classifyObject(object, type, ['/ACME/'])).toBe(verdict);
  });

  it('accepts only requests numbered for the source system', () => {
    expect(normalizeRequest(' ecck900010 ', 'request', 'ECC')).toBe('ECCK900010');
    expect(() => normalizeRequest('S4DK900010', 'request', 'ECC')).toThrow(/source system/);
    expect(() => normalizeRequest("ECCK900010' OR 1", 'request', 'ECC')).toThrow(/not a CTS request/);
  });
});

describe('nova-retrofit: preview', () => {
  it('GETs the preview after the package check and reports importable customer objects', async () => {
    const { ctx, resolveObjectPackage } = mockCtx({ [previewPath]: preview(customer) });
    const out = parse(await tool('Custom_NovaRetrofitPreview').handler({ request: 'ecck900010' }, ctx));
    expect(resolveObjectPackage).toHaveBeenCalledWith('/sap/bc/adt/oo/classes/zcl_nova_retrofit_http');
    expect(ctx.httpCalls).toEqual([{ method: 'GET', path: previewPath }]);
    expect(out).toMatchObject({ importable: true, reasons: [] });
  });

  it('overrules a service that calls a SAP object allowed', async () => {
    const { ctx } = mockCtx({
      [previewPath]: preview([{ pgmid: 'R3TR', type: 'PROG', name: 'SAPMV45A', verdict: 'allowed' }]),
    });
    const out = parse(await tool('Custom_NovaRetrofitPreview').handler({ request: 'ECCK900010' }, ctx));
    expect(out.importable).toBe(false);
    expect(String(out.reasons)).toContain('SAPMV45A: sap_object');
  });

  it.each([
    [
      'ignores CORR comment entries',
      preview([...customer, { pgmid: 'CORR', type: 'RELE', name: 'x', verdict: 'unsupported' }]),
      true,
      '',
    ],
    ['no objects', preview([{ pgmid: 'CORR', type: 'RELE', name: 'x', verdict: 'unsupported' }]), false, 'no objects'],
    [
      'not in the transport directory',
      preview(customer, { inTransportDirectory: false }),
      false,
      'transport directory',
    ],
    ['another source system', preview(customer, { sourceSystem: 'XYZ' }), false, 'not the configured ECC'],
  ])('%s', async (_label, answer, importable, reason) => {
    const { ctx } = mockCtx({ [previewPath]: answer });
    const out = parse(await tool('Custom_NovaRetrofitPreview').handler({ request: 'ECCK900010' }, ctx));
    expect(out.importable).toBe(importable);
    if (reason) expect(String(out.reasons)).toContain(reason);
  });

  it('refuses an answer for another request or from another package', async () => {
    const other = mockCtx({ [previewPath]: preview(customer, { request: 'ECCK900011' }) });
    await expect(tool('Custom_NovaRetrofitPreview').handler({ request: 'ECCK900010' }, other.ctx)).rejects.toThrow(
      /not ECCK900010/,
    );
    const moved = mockCtx({ [previewPath]: { ...preview(customer), servicePackage: 'ZNOVA' } });
    await expect(
      tool('Custom_NovaRetrofitPreview').handler({ request: 'ECCK900010' }, moved.ctx),
    ).rejects.toBeInstanceOf(AdtSafetyError);
  });

  it('never reaches the service when the handler class is not in the local package', async () => {
    const { ctx } = mockCtx({}, 'ZTRANSPORTABLE');
    await expect(tool('Custom_NovaRetrofitPreview').handler({ request: 'ECCK900010' }, ctx)).rejects.toBeInstanceOf(
      AdtSafetyError,
    );
    expect(ctx.httpCalls).toEqual([]);
  });
});

describe('nova-retrofit: import', () => {
  const importArgs = { request: 'ECCK900010', targetRequestType: 'K', targetText: 'Retrofit ECCK900010' };

  it('is off until NOVA_RETROFIT_LIVE_QUALIFIED=true, before any SAP call', async () => {
    const { ctx, resolveObjectPackage } = mockCtx({});
    await expect(tool('Custom_NovaRetrofitImport', base).handler(importArgs, ctx)).rejects.toThrow(
      /NOVA_RETROFIT_LIVE_QUALIFIED/,
    );
    expect(resolveObjectPackage).not.toHaveBeenCalled();
    expect(ctx.httpCalls).toEqual([]);
  });

  it('previews, then POSTs a fixed body with every unconditional mode off by default', async () => {
    const { ctx } = mockCtx({
      [previewPath]: preview(customer),
      [`${SERVICE}/import`]: {
        ...env,
        request: 'ECCK900010',
        outcome: 'imported',
        returnCode: 4,
        steps: [{ step: 'I', returnCode: 4, text: '' }],
        messages: [],
        targetRequest: 'S4DK900100',
        registeredObjects: 1,
        registeredKeys: 0,
      },
    });
    const out = parse(await tool('Custom_NovaRetrofitImport').handler(importArgs, ctx));
    expect(ctx.httpCalls.map((c) => c.method)).toEqual(['GET', 'POST']);
    expect(JSON.parse(String(ctx.httpCalls[1]?.body))).toEqual({
      request: 'ECCK900010',
      targetRequestType: 'K',
      targetText: 'Retrofit ECCK900010',
      options: {
        overwriteOriginals: false,
        overwriteRepairs: false,
        ignoreTransportType: false,
        ignoreTableType: false,
        ignoreComponentVersion: false,
        importAgain: false,
      },
    });
    expect(out).toMatchObject({ outcome: 'imported', targetRequest: 'S4DK900100', returnCode: 4 });
  });

  it('applies the transport ceiling through ctx.gates before any SAP call (fail-closed)', async () => {
    const noGates = mockCtx({}, '$ZNOVA', null);
    await expect(tool('Custom_NovaRetrofitImport').handler(importArgs, noGates.ctx)).rejects.toThrow(/ctx\.gates/);
    expect(noGates.ctx.httpCalls).toEqual([]);

    const noTransportWrites = openGates();
    vi.mocked(noTransportWrites.checkTransportWrite).mockImplementation(() => {
      throw new AdtSafetyError('allowTransportWrites=false');
    });
    const a = mockCtx({}, '$ZNOVA', noTransportWrites);
    await expect(tool('Custom_NovaRetrofitImport').handler(importArgs, a.ctx)).rejects.toThrow(/allowTransportWrites/);
    expect(a.ctx.httpCalls).toEqual([]);
    expect(a.resolveObjectPackage).not.toHaveBeenCalled();

    const restricted = openGates();
    vi.mocked(restricted.checkTransportRequest).mockImplementation(() => {
      throw new AdtSafetyError('not allowed by SAP_ALLOWED_TRANSPORTS.');
    });
    const b = mockCtx({}, '$ZNOVA', restricted);
    await expect(
      tool('Custom_NovaRetrofitImport').handler({ request: 'ECCK900010', targetRequest: 's4dk900099' }, b.ctx),
    ).rejects.toThrow(/SAP_ALLOWED_TRANSPORTS/);
    expect(restricted.checkTransportRequest).toHaveBeenCalledWith('S4DK900099');
    expect(b.ctx.httpCalls).toEqual([]);

    const servicePackageWritable = openGates();
    vi.mocked(servicePackageWritable.isObjectPackageAllowed).mockResolvedValue(true);
    const c = mockCtx({}, '$ZNOVA', servicePackageWritable);
    await expect(tool('Custom_NovaRetrofitImport').handler(importArgs, c.ctx)).rejects.toThrow(/service package/);
    expect(servicePackageWritable.isObjectPackageAllowed).toHaveBeenCalledWith('$ZNOVA');
    expect(c.ctx.httpCalls).toEqual([]);
  });

  it('refuses a request with an SAP note or SAP object without POSTing', async () => {
    const { ctx } = mockCtx({
      [previewPath]: preview([...customer, { pgmid: 'R3TR', type: 'NOTE', name: '0002267308', verdict: 'sap_note' }], {
        verdict: 'refused',
        reasons: ['R3TR NOTE 0002267308: sap_note'],
      }),
    });
    const out = parse(await tool('Custom_NovaRetrofitImport').handler(importArgs, ctx));
    expect(out).toMatchObject({ outcome: 'refused', imported: false });
    expect(ctx.httpCalls.every((c) => c.method === 'GET')).toBe(true);
  });

  it.each([
    [{ request: 'S4DK900010', targetRequestType: 'K', targetText: 'x' }, /source system/],
    [{ request: 'ECCK900010' }, /targetRequest or targetRequestType/],
    [{ request: 'ECCK900010', targetRequestType: 'K' }, /targetText/],
    [{ request: 'ECCK900010', targetRequestType: 'T', targetText: 'x' }, /targetSystem/],
    [{ request: 'ECCK900010', targetRequest: 'ECCK900099' }, /this system/],
    [{ request: 'ECCK900010', targetRequest: 'S4DK900099', targetText: 'x' }, /do not pass/],
  ])('refuses invalid input %o before calling SAP', async (args, error) => {
    const { ctx } = mockCtx({});
    await expect(tool('Custom_NovaRetrofitImport').handler(args, ctx)).rejects.toThrow(error);
    expect(ctx.httpCalls).toEqual([]);
  });

  it('refuses a service that recorded the objects in another request', async () => {
    const { ctx } = mockCtx({
      [previewPath]: preview(customer),
      [`${SERVICE}/import`]: {
        ...env,
        request: 'ECCK900010',
        outcome: 'imported',
        messages: [],
        targetRequest: 'S4DK900200',
      },
    });
    await expect(
      tool('Custom_NovaRetrofitImport').handler({ request: 'ECCK900010', targetRequest: 'S4DK900100' }, ctx),
    ).rejects.toThrow(/not in S4DK900100/);
  });

  const importedAnswer = {
    ...env,
    request: 'ECCK900010',
    outcome: 'imported',
    returnCode: 4,
    steps: [{ step: 'I', returnCode: 4, text: '' }],
    messages: [],
    targetRequest: 'S4DK900100',
  };

  it.each([
    ['return code 8', { returnCode: 8 }],
    ['a step with rc 8', { steps: [{ step: 'G', returnCode: 8, text: '' }] }],
    ['no target request', { targetRequest: '' }],
  ])('refuses an "imported" answer with %s', async (_label, patch) => {
    const { ctx } = mockCtx({
      [previewPath]: preview(customer),
      [`${SERVICE}/import`]: { ...importedAnswer, ...patch },
    });
    await expect(tool('Custom_NovaRetrofitImport').handler(importArgs, ctx)).rejects.toThrow(/inconsistent import/);
  });

  it.each(['import_failed', 'imported_not_registered'])('passes the %s outcome through', async (outcome) => {
    const { ctx } = mockCtx({
      [previewPath]: preview(customer),
      [`${SERVICE}/import`]: {
        ...env,
        request: 'ECCK900010',
        outcome,
        returnCode: 8,
        messages: ['tp rc 8'],
        targetRequest: '',
      },
    });
    const out = parse(await tool('Custom_NovaRetrofitImport').handler(importArgs, ctx));
    expect(out).toMatchObject({ outcome, returnCode: 8 });
    expect(out.targetRequest).toBeUndefined();
  });

  it('forwards importAgain and other chosen modes', async () => {
    const { ctx } = mockCtx({ [previewPath]: preview(customer), [`${SERVICE}/import`]: importedAnswer });
    await tool('Custom_NovaRetrofitImport').handler(
      { ...importArgs, options: { importAgain: true, ignoreComponentVersion: true } },
      ctx,
    );
    expect(JSON.parse(String(ctx.httpCalls[1]?.body)).options).toMatchObject({
      importAgain: true,
      ignoreComponentVersion: true,
      overwriteOriginals: false,
    });
  });

  it('accepts T with a valid targetSystem and refuses a malformed one', async () => {
    const bad = mockCtx({});
    await expect(
      tool('Custom_NovaRetrofitImport').handler(
        { request: 'ECCK900010', targetRequestType: 'T', targetText: 'x', targetSystem: 'S4Q\r\nX: 1' },
        bad.ctx,
      ),
    ).rejects.toThrow(/targetSystem must be/);
    const ok = mockCtx({ [previewPath]: preview(customer), [`${SERVICE}/import`]: importedAnswer });
    await tool('Custom_NovaRetrofitImport').handler(
      { request: 'ECCK900010', targetRequestType: 'T', targetText: 'x', targetSystem: 's4q.100' },
      ok.ctx,
    );
    expect(JSON.parse(String(ok.ctx.httpCalls[1]?.body))).toMatchObject({
      targetRequestType: 'T',
      targetSystem: 'S4Q.100',
    });
  });

  it('rejects extra keys in the input schema', () => {
    const schema = tool('Custom_NovaRetrofitImport').schema;
    expect(schema.safeParse({ ...importArgs, source: 'ECC' }).success).toBe(false);
    expect(schema.safeParse({ ...importArgs, options: { force: true } }).success).toBe(false);
  });
});

describe('nova-retrofit: boundary and dispatch (ADR-0015)', () => {
  const SRC = join(__dirname, '../../../src');
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory() ? walk(full) : full.endsWith('.ts') ? [full] : [];
    });

  it('imports only the public API, zod and its own files; one POST, no ABAP execution', () => {
    const files = walk(join(SRC, 'extensions/nova-retrofit'));
    for (const file of files) {
      for (const [, spec] of readFileSync(file, 'utf8').matchAll(/from\s+['"]([^'"]+)['"]/g)) {
        const ok = spec === 'zod' || spec.startsWith('./') || spec === '../../public/index.js';
        expect(ok, `${relative(SRC, file)} imports ${spec}`).toBe(true);
      }
    }
    const code = files.map((f) => readFileSync(f, 'utf8')).join('\n');
    expect(code).not.toMatch(/ctx\.run\b|classRun|programRun|ctx\.http\.(put|delete)\b/);
    expect(code.match(/ctx\.http\.post\(/g)).toHaveLength(1);
  });

  it('is scope-gated and deniable by name through the dispatcher', async () => {
    for (const def of createNovaRetrofitTools(qualified)) {
      if (!getToolRegistry().has(def.name)) registerPluginTool(getToolRegistry(), 'nova-retrofit', def);
    }
    const client = { http: {}, safety: unrestrictedSafetyConfig() } as unknown as AdtClient;
    const auth = (scopes: string[]) => ({ token: 't', scopes, clientId: 'c', extra: {} }) as never;
    const config = { systemType: 'onprem', denyActions: [] } as unknown as ServerConfig;
    const read = await handleToolCall(
      client,
      config,
      'Custom_NovaRetrofitImport',
      { request: 'ECCK900010' },
      auth(['read']),
    );
    expect(read.content[0].text).toMatch(/Insufficient scope: 'write'/);
    const denied = await handleToolCall(
      client,
      { ...config, denyActions: ['Custom_NovaRetrofitImport'] } as ServerConfig,
      'Custom_NovaRetrofitImport',
      { request: 'ECCK900010' },
      auth(['admin']),
    );
    expect(denied.content[0].text).toMatch(/SAP_DENY_ACTIONS/);
  });

  it('needs SAP_ALLOW_TRANSPORT_WRITES through the real ctx.gates, before any SAP call', async () => {
    for (const def of createNovaRetrofitTools(qualified)) {
      if (!getToolRegistry().has(def.name)) registerPluginTool(getToolRegistry(), 'nova-retrofit', def);
    }
    const post = vi.fn();
    const resolveObjectPackage = vi.fn(async () => '$ZNOVA');
    const client = {
      http: { post, get: vi.fn() },
      safety: { ...unrestrictedSafetyConfig(), allowTransportWrites: false },
      resolveObjectPackage,
      createDataResultScope: () => new DataResultScope(1024 * 1024),
    } as unknown as AdtClient;
    const config = { systemType: 'onprem', denyActions: [], allowPluginRawWrites: true } as unknown as ServerConfig;
    const result = await handleToolCall(
      client,
      config,
      'Custom_NovaRetrofitImport',
      { request: 'ECCK900010', targetRequestType: 'K', targetText: 'Retrofit' },
      { token: 't', scopes: ['admin'], clientId: 'c', extra: {} } as never,
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/allowTransportWrites=false/);
    expect(post).not.toHaveBeenCalled();
    expect(resolveObjectPackage).not.toHaveBeenCalled();
  });
});

describe('nova-retrofit ABAP sample', () => {
  const DIR = join(__dirname, '../../../docs/extensions/nova-retrofit/abap');
  const files = readdirSync(DIR).filter((f) => f.endsWith('.abap'));
  const source = (name: string) => readFileSync(join(DIR, name), 'utf8');

  it('parses without abaplint syntax errors at 7.50', () => {
    const reg = new Registry(buildLintConfig({ abapRelease: '750' }));
    for (const f of files) reg.addFile(new MemoryFile(f, source(f)));
    reg.parse();
    const errors = reg
      .findIssues()
      .filter((i) => i.getKey() === 'parser_error')
      .map((i) => `${i.getFilename()}:${i.getStart().getRow()} ${i.getMessage()}`);
    expect(errors).toEqual([]);
  });

  it('matches the contract and refuses until qualified', () => {
    const http = source('zcl_nova_retrofit_http.clas.abap');
    const logic = source('zcl_nova_retrofit.clas.abap');
    expect(http).toContain(`c_service TYPE string VALUE \`${SERVICE_ID}\``);
    expect(http).toContain(`c_contract_version TYPE i VALUE ${CONTRACT_VERSION}`);
    expect(logic).toContain("c_local_package TYPE devclass VALUE '$ZNOVA'");
    expect(logic).toContain("c_source_system TYPE sysysid VALUE 'VERIFY'");
    expect(logic).toContain('c_live_qualified TYPE abap_bool VALUE abap_false');
    expect(logic).toContain('sy-sysid = c_source_system');
    // No source-system call, no report execution, no dynamic function module name.
    const code = logic
      .split('\n')
      .filter((line) => !/^\s*"/.test(line))
      .join('\n');
    expect(code).not.toMatch(/DESTINATION|SUBMIT|CALL FUNCTION \(/i);
    expect([...code.matchAll(/CALL FUNCTION '([A-Z_]+)'/g)].map((m) => m[1]).sort()).toEqual([
      'TMS_MGR_FORWARD_TR_REQUEST',
      'TMS_MGR_IMPORT_TR_REQUEST',
      'TMS_MGR_READ_TRANSPORT_REQUEST',
      'TR_APPEND_TO_COMM_OBJS_KEYS',
      'TR_INSERT_REQUEST_WITH_TASKS',
      'TR_READ_GLOBAL_INFO_OF_REQUEST',
    ]);
  });
});
