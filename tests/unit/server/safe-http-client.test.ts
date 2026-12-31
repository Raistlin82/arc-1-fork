import { describe, expect, it, vi } from 'vitest';

import { AdtClient } from '../../../src/adt/client.js';
import { AdtSafetyError } from '../../../src/adt/errors.js';
import type { AdtHttpClient } from '../../../src/adt/http.js';
import { defaultSafetyConfig, unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import {
  createPluginDataReader,
  createPluginGates,
  createPluginRunOps,
  createReadOnlyAdtClient,
  createSafeHttpClient,
} from '../../../src/server/safe-http-client.js';

const resp = { statusCode: 200, headers: {}, body: 'ok' };

function fakeUnderlying() {
  return {
    get: vi.fn(async () => resp),
    head: vi.fn(async () => resp),
    post: vi.fn(async (_path: string) => ({ ...resp, body: 'console output' })),
    put: vi.fn(async (_path: string) => resp),
    delete: vi.fn(async (_path: string) => resp),
  };
}

const as = (u: ReturnType<typeof fakeUnderlying>) => u as unknown as AdtHttpClient;
const ODATA = '/sap/opu/odata/sap/ZSVC/EntitySet';
const ICF = '/sap/bc/http/sap/zi18n_service';

describe('createSafeHttpClient — reads', () => {
  it('allows GET and HEAD for any tool/opt-in and delegates', async () => {
    const u = fakeUnderlying();
    const c = createSafeHttpClient(as(u), defaultSafetyConfig(), 'Custom_R', 'read', false);
    await expect(c.get('/sap/bc/adt/x', { Accept: 'text/plain' })).resolves.toBe(resp);
    expect(u.get).toHaveBeenCalledWith('/sap/bc/adt/x', { Accept: 'text/plain' });
    await expect(c.head('/sap/bc/adt/x')).resolves.toBe(resp);
  });
});

describe('createSafeHttpClient — gated non-ADT writes (SAP_ALLOW_PLUGIN_RAW_WRITES)', () => {
  it('refuses a write when the raw-writes opt-in is off', async () => {
    const u = fakeUnderlying();
    const c = createSafeHttpClient(as(u), unrestrictedSafetyConfig(), 'Custom_W', 'write', false);
    await expect(c.post(ICF, 'body')).rejects.toBeInstanceOf(AdtSafetyError);
    expect(u.post).not.toHaveBeenCalled();
  });

  it('refuses a write from a non-write-scoped tool (even with the opt-in on)', async () => {
    const u = fakeUnderlying();
    const c = createSafeHttpClient(as(u), unrestrictedSafetyConfig(), 'Custom_R', 'read', true);
    await expect(c.post(ICF, 'body')).rejects.toBeInstanceOf(AdtSafetyError);
    expect(u.post).not.toHaveBeenCalled();
  });

  it('refuses a write when allowWrites=false (server ceiling)', async () => {
    const u = fakeUnderlying();
    const c = createSafeHttpClient(as(u), defaultSafetyConfig(), 'Custom_W', 'write', true);
    await expect(c.post(ICF, 'body')).rejects.toBeInstanceOf(AdtSafetyError);
    expect(u.post).not.toHaveBeenCalled();
  });

  it('refuses a write to an ADT path even when every other gate is open (routes like buildUrl)', async () => {
    const u = fakeUnderlying();
    const c = createSafeHttpClient(as(u), unrestrictedSafetyConfig(), 'Custom_W', 'write', true);
    for (const p of [
      '/sap/bc/adt/oo/classes/zcl_x', // literal
      '/SAP/BC/ADT/oo/classes/zcl_x', // case
      '//sap/bc/adt//oo/classes/zcl_x', // double slashes
      'sap/bc/adt/oo/classes/zcl_x', // NO leading slash — buildUrl prepends it
      '/sap/bc\t/adt/oo/classes/zcl_x', // embedded TAB — new URL strips it
      '/sap/bc/\nadt/oo/classes/zcl_x', // embedded LF — new URL strips it
      '/sap/bc/%61dt/oo/classes/zcl_x', // %-encoded 'a' → decodes to adt
      '/sap/bc/%2561dt/oo/classes/zcl_x', // double-encoded → fully decodes to adt
      '/sap/bc\\adt/oo/classes/zcl_x', // backslash — new URL folds to /
      '/x/../sap/bc/adt/oo/classes/zcl_x', // dot-segment — new URL resolves to adt
      '/sap/bc/%adt/x', // malformed %-encoding → fail-closed refuse
    ]) {
      await expect(c.post(p, 'body')).rejects.toBeInstanceOf(AdtSafetyError);
    }
    expect(u.post).not.toHaveBeenCalled();
  });

  it('refuses a write whose encoded separators hide a dot segment (%2F is not proven harmless on ECC)', async () => {
    const u = fakeUnderlying();
    const c = createSafeHttpClient(as(u), unrestrictedSafetyConfig(), 'Custom_W', 'write', true);
    for (const p of [
      '/sap/bc/zsvc%2F..%2Fadt/oo/classes/zcl_x',
      '/sap/bc/zsvc%2f%2e%2e%2fadt/oo/classes/zcl_x',
      '/sap/bc/zsvc%5C..%5Cadt/oo/classes/zcl_x',
      '/sap/bc/zsvc%252F..%252Fadt/oo/classes/zcl_x', // double-encoded
      '/sap/bc%2F.%2Fadt/oo/classes/zcl_x',
      '/sap/bc/zsvc/..%2Fadt/oo/classes/zcl_x',
      `/sap/bc/zsvc%${'25'.repeat(9)}2F..`, // still changing after eight decodings: undecidable
    ]) {
      await expect(c.post(p, 'body'), p).rejects.toBeInstanceOf(AdtSafetyError);
      await expect(c.put(p, 'body'), p).rejects.toBeInstanceOf(AdtSafetyError);
      await expect(c.delete(p), p).rejects.toBeInstanceOf(AdtSafetyError);
    }
    expect(u.post).not.toHaveBeenCalled();
    expect(u.put).not.toHaveBeenCalled();
    expect(u.delete).not.toHaveBeenCalled();
  });

  it('keeps writes with an encoded slash or dots inside a key, and dots in the query', async () => {
    const u = fakeUnderlying();
    const c = createSafeHttpClient(as(u), unrestrictedSafetyConfig(), 'Custom_W', 'write', true);
    for (const p of [`${ODATA}('A%2FB')`, `${ODATA}('..%2FB')`, `${ODATA}('1..2')`, `${ICF}?path=..%2Fx`]) {
      await expect(c.post(p, 'body'), p).resolves.toBeTruthy();
    }
    expect(u.post).toHaveBeenCalledTimes(4);
  });

  it.each([
    "/sap/opu/odata/UI5/ABAP_REPOSITORY_SRV/Repositories('ZAPP')",
    '/sap/opu/odata/ui5/abap_repository_srv;v=1/Repositories',
    '/sap/opu/odata/UI5/ABAP%5FREPOSITORY%5FSRV/$batch',
    'sap/opu/odata/sap/../UI5/ABAP_REPOSITORY_SRV/Repositories',
  ])('refuses to publish a UI5 app through %s, whatever the switches', async (path) => {
    const u = fakeUnderlying();
    const safety = { ...unrestrictedSafetyConfig(), allowUi5Deploy: true };
    const c = createSafeHttpClient(as(u), safety, 'Custom_W', 'write', true);
    await expect(c.post(path, 'body')).rejects.toThrow('SAPManage deploy_ui5');
    await expect(c.put(path, 'body')).rejects.toBeInstanceOf(AdtSafetyError);
    await expect(c.delete(path)).rejects.toBeInstanceOf(AdtSafetyError);
    expect(u.post.mock.calls.length + u.put.mock.calls.length + u.delete.mock.calls.length).toBe(0);
    await expect(c.get(path)).resolves.toBe(resp);
  });

  it('does NOT over-refuse a non-ADT path that merely contains the substring later', async () => {
    const u = fakeUnderlying();
    const c = createSafeHttpClient(as(u), unrestrictedSafetyConfig(), 'Custom_W', 'write', true);
    await expect(c.post('/sap/opu/odata/sap/ZSVC/to_/sap/bc/adt/decoy', 'b')).resolves.toBeTruthy();
    await expect(c.post("/sap/opu/odata/sap/ZSVC/Set(K='a%20b')", 'b')).resolves.toBeTruthy();
    expect(u.post).toHaveBeenCalledTimes(2);
  });

  it('ALLOWS a POST to a non-ADT (OData/ICF) path when all gates pass, and delegates', async () => {
    const u = fakeUnderlying();
    const c = createSafeHttpClient(as(u), unrestrictedSafetyConfig(), 'Custom_W', 'write', true);
    await expect(c.post(ICF, 'payload', 'application/json')).resolves.toBeTruthy();
    expect(u.post).toHaveBeenCalledWith(ICF, 'payload', 'application/json', undefined, { retryTransientErrors: false });
  });

  it('gates PUT and DELETE the same way (allowed to non-ADT when all gates pass)', async () => {
    const u = fakeUnderlying();
    const c = createSafeHttpClient(as(u), unrestrictedSafetyConfig(), 'Custom_W', 'write', true);
    await expect(c.put(ODATA, 'b')).resolves.toBe(resp);
    await expect(c.delete(ODATA)).resolves.toBe(resp);
    // …and refused to ADT paths
    await expect(c.put('/sap/bc/adt/x', 'b')).rejects.toBeInstanceOf(AdtSafetyError);
    await expect(c.delete('/sap/bc/adt/x')).rejects.toBeInstanceOf(AdtSafetyError);
  });
});

describe('createPluginRunOps.classRun (gated code execution)', () => {
  // (allowExecute, safety, toolScope) → expectation
  it('refuses when the SAP_ALLOW_PLUGIN_EXECUTE opt-in is off', async () => {
    const u = fakeUnderlying();
    const run = createPluginRunOps(as(u), unrestrictedSafetyConfig(), false, 'write', 'Custom_Run');
    await expect(run.classRun('ZCL_X')).rejects.toBeInstanceOf(AdtSafetyError);
    expect(u.post).not.toHaveBeenCalled();
  });

  it('refuses a tool that does not declare write scope (even with the opt-in on)', async () => {
    const u = fakeUnderlying();
    const run = createPluginRunOps(as(u), unrestrictedSafetyConfig(), true, 'read', 'Custom_Run');
    await expect(run.classRun('ZCL_X')).rejects.toBeInstanceOf(AdtSafetyError);
    expect(u.post).not.toHaveBeenCalled();
  });

  it('refuses when allowWrites=false (execution is a mutation vector)', async () => {
    const u = fakeUnderlying();
    const run = createPluginRunOps(as(u), defaultSafetyConfig(), true, 'write', 'Custom_Run');
    await expect(run.classRun('ZCL_X')).rejects.toBeInstanceOf(AdtSafetyError);
    expect(u.post).not.toHaveBeenCalled();
  });

  it('refuses an invalid class name (path-injection guard)', async () => {
    const u = fakeUnderlying();
    const run = createPluginRunOps(as(u), unrestrictedSafetyConfig(), true, 'write', 'Custom_Run');
    await expect(run.classRun('../../etc/passwd')).rejects.toBeInstanceOf(AdtSafetyError);
    await expect(run.classRun('ZCL X')).rejects.toBeInstanceOf(AdtSafetyError);
    expect(u.post).not.toHaveBeenCalled();
  });

  it('POSTs to the classrun endpoint and returns the console output when all gates pass', async () => {
    const u = fakeUnderlying();
    const run = createPluginRunOps(as(u), unrestrictedSafetyConfig(), true, 'write', 'Custom_Run');
    await expect(run.classRun('ZCL_ARC1_RUN_DEMO')).resolves.toBe('console output');
    expect(u.post).toHaveBeenCalledWith('/sap/bc/adt/oo/classrun/zcl_arc1_run_demo', undefined, undefined, undefined, {
      retryTransientErrors: false,
    });
  });
});

describe('createPluginRunOps.programRun (gated report execution)', () => {
  it('refuses when the SAP_ALLOW_PLUGIN_EXECUTE opt-in is off', async () => {
    const u = fakeUnderlying();
    const run = createPluginRunOps(as(u), unrestrictedSafetyConfig(), false, 'write', 'Custom_Run');
    await expect(run.programRun('ZREPORT')).rejects.toBeInstanceOf(AdtSafetyError);
    expect(u.post).not.toHaveBeenCalled();
  });

  it('refuses a tool that does not declare write scope', async () => {
    const u = fakeUnderlying();
    const run = createPluginRunOps(as(u), unrestrictedSafetyConfig(), true, 'read', 'Custom_Run');
    await expect(run.programRun('ZREPORT')).rejects.toBeInstanceOf(AdtSafetyError);
    expect(u.post).not.toHaveBeenCalled();
  });

  it('refuses when allowWrites=false', async () => {
    const u = fakeUnderlying();
    const run = createPluginRunOps(as(u), defaultSafetyConfig(), true, 'write', 'Custom_Run');
    await expect(run.programRun('ZREPORT')).rejects.toBeInstanceOf(AdtSafetyError);
    expect(u.post).not.toHaveBeenCalled();
  });

  it('refuses invalid report names', async () => {
    const u = fakeUnderlying();
    const run = createPluginRunOps(as(u), unrestrictedSafetyConfig(), true, 'write', 'Custom_Run');
    for (const name of ['../../etc/passwd', 'Z REPORT', '/BROKEN', 'Z'.repeat(41)]) {
      await expect(run.programRun(name)).rejects.toBeInstanceOf(AdtSafetyError);
    }
    expect(u.post).not.toHaveBeenCalled();
  });

  it('POSTs to programrun and returns SAP list output when all gates pass', async () => {
    const u = fakeUnderlying();
    const run = createPluginRunOps(as(u), unrestrictedSafetyConfig(), true, 'write', 'Custom_Run');
    await expect(run.programRun('/ACME/Z_REPORT$1')).resolves.toBe('console output');
    expect(u.post).toHaveBeenCalledWith(
      '/sap/bc/adt/programs/programrun/%2Facme%2Fz_report%241',
      undefined,
      undefined,
      undefined,
      { retryTransientErrors: false },
    );
  });
});

describe('createReadOnlyAdtClient (runtime escape-hatch guard, review B1)', () => {
  it.each([
    'withStatefulSession',
    'setApiReleaseState',
    'writeTextElementPart',
    'writeClassTextSymbols',
    'lookupObjectsViaDb',
    'runQueryWithMetrics',
    'runQueryBatch',
    'postDataPreview',
    'postFreestyleQuery',
  ])('does not expose %s from a real client', (name) => {
    const client = new AdtClient();
    const view = createReadOnlyAdtClient(client) as unknown as Record<string, unknown>;
    expect(view[name]).toBeUndefined();
    expect(name in view).toBe(false);
    expect(Object.getOwnPropertyDescriptor(view, name)).toBeUndefined();
  });

  it('does not automatically expose a newly added client capability', () => {
    const client = Object.assign(new AdtClient(), { futureMutation: vi.fn() });
    const view = createReadOnlyAdtClient(client) as unknown as Record<string, unknown>;
    expect(view.futureMutation).toBeUndefined();
    expect(Object.keys(view)).not.toContain('futureMutation');
  });

  // A minimal stand-in for AdtClient: a read method that internally needs `this.http`/`this.safety`,
  // plus the escape-hatch members a plugin must never reach.
  function fakeClient() {
    return {
      http: { get: vi.fn(async (_path: string) => resp) },
      safety: defaultSafetyConfig(),
      withSafety: vi.fn(),
      invalidatePackageHierarchy: vi.fn(),
      // Scope-escalating reads — must NOT be reachable from a read-declared plugin's ctx.client.
      getTableContents: vi.fn(),
      runQuery: vi.fn(),
      runTableQuery: vi.fn(),
      async getProgram(name: string) {
        // Uses `this` — must resolve to the REAL client even when called via the read-only Proxy.
        const r = await this.http.get(`/programs/${name}`);
        return `${name}:${r.body}:${this.safety ? 'safe' : 'nosafe'}`;
      },
    };
  }

  it('blocks http/safety/withSafety/package mutators at runtime (cast yields undefined)', () => {
    const ro = createReadOnlyAdtClient(fakeClient() as unknown as AdtClient) as unknown as Record<string, unknown>;
    expect(ro.http).toBeUndefined();
    expect(ro.safety).toBeUndefined();
    expect(ro.withSafety).toBeUndefined();
    expect(ro.invalidatePackageHierarchy).toBeUndefined();
    expect('http' in ro).toBe(false);
  });

  it('blocks the scope-escalating data/SQL reads (a read tool cannot reach data/sql via ctx.client)', () => {
    const ro = createReadOnlyAdtClient(fakeClient() as unknown as AdtClient) as unknown as Record<string, unknown>;
    expect(ro.getTableContents).toBeUndefined(); // OperationType.Query → data
    expect(ro.runQuery).toBeUndefined(); // OperationType.FreeSQL → sql
    expect(ro.runTableQuery).toBeUndefined(); // OperationType.Query → data
    expect(Object.getOwnPropertyDescriptor(ro, 'runQuery')).toBeUndefined();
    expect('runQuery' in ro).toBe(false);
  });

  it('still runs read methods, bound to the real client so internal this.http works', async () => {
    const ro = createReadOnlyAdtClient(fakeClient() as unknown as AdtClient) as unknown as {
      getProgram(n: string): Promise<string>;
    };
    await expect(ro.getProgram('ZHELLO')).resolves.toBe('ZHELLO:ok:safe');
  });

  it('does not leak blocked members via getOwnPropertyDescriptor or enumeration (descriptor bypass)', () => {
    const ro = createReadOnlyAdtClient(fakeClient() as unknown as AdtClient);
    // The `get` trap alone left this hole: the descriptor path returned the raw client's `.value`.
    expect(Object.getOwnPropertyDescriptor(ro, 'http')).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(ro, 'safety')).toBeUndefined();
    expect(Reflect.getOwnPropertyDescriptor(ro, 'http')).toBeUndefined();
    expect(Object.keys(ro)).not.toContain('http');
    expect(Object.keys(ro)).not.toContain('safety');
    // Nothing http-shaped (a `.post`) escapes through enumeration either.
    expect(Object.values(ro).some((v) => typeof (v as { post?: unknown })?.post === 'function')).toBe(false);
  });

  it('refuses mutation of the wrapped client', () => {
    const ro = createReadOnlyAdtClient(fakeClient() as unknown as AdtClient) as unknown as Record<string, unknown>;
    expect(() => {
      (ro as { http?: unknown }).http = { get: vi.fn() };
    }).toThrow();
  });
});

describe('createPluginGates (ADR-0016)', () => {
  const clientWith = (safety: ReturnType<typeof defaultSafetyConfig>, resolver: unknown = null) =>
    ({ safety, getPackageHierarchyResolver: () => resolver }) as unknown as AdtClient;

  it('applies SAP_ALLOWED_PACKAGES exactly like core, fail-closed', async () => {
    const gates = createPluginGates(clientWith({ ...defaultSafetyConfig(), allowedPackages: ['Z*'] }), 'Custom_X');
    await expect(gates.checkObjectPackage('zmig')).resolves.toBeUndefined();
    await expect(gates.checkObjectPackage('$ZNOVA')).rejects.toThrow(AdtSafetyError);
    await expect(gates.checkObjectPackage('SAPPKG')).rejects.toThrow(
      /'SAPPKG' is not allowed by SAP_ALLOWED_PACKAGES\.$/,
    );
    await expect(gates.isObjectPackageAllowed('$ZNOVA')).resolves.toBe(false);
    await expect(gates.isObjectPackageAllowed('ZX')).resolves.toBe(true);
    await expect(gates.checkObjectPackage('bad name!')).rejects.toThrow(/invalid ABAP package name/);
  });

  it('resolves subtree rules through the client hierarchy resolver', async () => {
    const resolver = {
      isDescendantOrSelf: vi.fn(async (root: string, pkg: string) => root === 'ZROOT' && pkg === 'ZCHILD'),
    };
    const gates = createPluginGates(
      clientWith({ ...defaultSafetyConfig(), allowedPackages: ['ZROOT/**'] }, resolver),
      'Custom_X',
    );
    await expect(gates.checkObjectPackage('ZCHILD')).resolves.toBeUndefined();
    await expect(gates.checkObjectPackage('ZOTHER')).rejects.toThrow(AdtSafetyError);
    await expect(gates.isObjectPackageAllowed('ZOTHER')).resolves.toBe(false);
  });

  it('never answers "not allowed" when the hierarchy cannot be resolved (fail-closed)', async () => {
    const resolver = {
      isDescendantOrSelf: vi.fn(async () => {
        throw new Error('timeout');
      }),
    };
    const gates = createPluginGates(
      clientWith({ ...defaultSafetyConfig(), allowedPackages: ['ZROOT/**'] }, resolver),
      'Custom_X',
    );
    await expect(gates.isObjectPackageAllowed('$ZNOVA')).rejects.toThrow(/could not be verified/);
    await expect(gates.checkObjectPackage('ZCHILD')).rejects.toThrow(/could not be verified/);
  });

  it('refuses in multi-target mode instead of approximating its rules', async () => {
    const gates = createPluginGates(
      clientWith({ ...defaultSafetyConfig(), multiTargetWrite: { allowedPackages: ['Z*'] } } as never),
      'Custom_X',
    );
    await expect(gates.isObjectPackageAllowed('ZX')).rejects.toThrow(/multi-target/);
  });

  it('applies SAP_ALLOWED_TRANSPORTS and validates the request number', () => {
    const open = createPluginGates(clientWith(defaultSafetyConfig()), 'Custom_X');
    expect(() => open.checkTransportRequest('devk900001')).not.toThrow();
    expect(() => open.checkTransportRequest('*')).toThrow(/invalid transport request/);
    const restricted = createPluginGates(
      clientWith({ ...defaultSafetyConfig(), allowedTransports: ['DEVK9*'] }),
      'Custom_X',
    );
    expect(() => restricted.checkTransportRequest('DEVK900001')).not.toThrow();
    expect(() => restricted.checkTransportRequest('QASK900001')).toThrow(/not allowed by SAP_ALLOWED_TRANSPORTS\.$/);
    const denyAll = createPluginGates(clientWith({ ...defaultSafetyConfig(), allowedTransports: [''] }), 'Custom_X');
    expect(() => denyAll.checkTransportRequest('DEVK900001')).toThrow(AdtSafetyError);
  });

  it('checkTransportWrite needs SAP_ALLOW_WRITES and SAP_ALLOW_TRANSPORT_WRITES', () => {
    const off = createPluginGates(clientWith(defaultSafetyConfig()), 'Custom_X');
    expect(() => off.checkTransportWrite()).toThrow(/allowWrites=false/);
    const writesOnly = createPluginGates(clientWith({ ...defaultSafetyConfig(), allowWrites: true }), 'Custom_X');
    expect(() => writesOnly.checkTransportWrite()).toThrow(/allowTransportWrites=false/);
    const on = createPluginGates(
      clientWith({ ...defaultSafetyConfig(), allowWrites: true, allowTransportWrites: true }),
      'Custom_X',
    );
    expect(() => on.checkTransportWrite()).not.toThrow();
  });

  it('is frozen and exposes no configuration', () => {
    const gates = createPluginGates(clientWith(defaultSafetyConfig()), 'Custom_X');
    expect(Object.isFrozen(gates)).toBe(true);
    expect(Object.keys(gates).sort()).toEqual([
      'checkObjectPackage',
      'checkTransportRequest',
      'checkTransportWrite',
      'isObjectPackageAllowed',
    ]);
  });
});

describe('createPluginDataReader (ADR-0016)', () => {
  const fakeClient = () => {
    const runTableQuery = vi.fn(async () => ({ columns: ['A'], rows: [{ A: '1' }] }));
    return { client: { runTableQuery } as unknown as AdtClient, runTableQuery };
  };

  it('is off unless SAP_ALLOW_PLUGIN_DATA_READ is set', async () => {
    const { client, runTableQuery } = fakeClient();
    const reader = createPluginDataReader(client, {
      allowPluginDataRead: false,
      toolScope: 'data',
      opLabel: 'Custom_X',
      dataTables: ['DD25L'],
    });
    await expect(reader.tableQuery('DD25L', { columns: ['VIEWNAME'] })).rejects.toThrow(/SAP_ALLOW_PLUGIN_DATA_READ/);
    expect(runTableQuery).not.toHaveBeenCalled();
  });

  it('needs a data-scoped tool and explicit columns', async () => {
    const { client, runTableQuery } = fakeClient();
    await expect(
      createPluginDataReader(client, {
        allowPluginDataRead: true,
        toolScope: 'read',
        opLabel: 'Custom_X',
        dataTables: ['DD25L'],
      }).tableQuery('DD25L', { columns: ['VIEWNAME'] }),
    ).rejects.toThrow(/needs scope 'data'/);
    await expect(
      createPluginDataReader(client, {
        allowPluginDataRead: true,
        toolScope: 'data',
        opLabel: 'Custom_X',
        dataTables: ['DD25L'],
      }).tableQuery('DD25L', { columns: [] }),
    ).rejects.toThrow(/explicit columns/);
    expect(runTableQuery).not.toHaveBeenCalled();
  });

  it("delegates to core's TABLE_QUERY path with copies of the arguments", async () => {
    const { client, runTableQuery } = fakeClient();
    const where = [{ field: 'VIEWNAME', op: '=', value: 'ZV' }];
    await createPluginDataReader(client, {
      allowPluginDataRead: true,
      toolScope: 'sql',
      opLabel: 'Custom_X',
      dataTables: ['DD25L'],
    }).tableQuery('DD25L', {
      columns: ['VIEWNAME'],
      where,
      maxRows: 5,
    });
    expect(runTableQuery).toHaveBeenCalledWith('DD25L', { columns: ['VIEWNAME'], where, maxRows: 5 });
  });

  it('honors SAP_DENY_ACTIONS on table queries', async () => {
    const { client, runTableQuery } = fakeClient();
    for (const deny of ['SAPRead.TABLE_QUERY', 'SAPRead.TABLE_*', 'SAPRead']) {
      await expect(
        createPluginDataReader(client, {
          allowPluginDataRead: true,
          toolScope: 'data',
          opLabel: 'Custom_X',
          denyActions: [deny],
          dataTables: ['DD25L'],
        }).tableQuery('DD25L', { columns: ['VIEWNAME'] }),
      ).rejects.toThrow(/SAP_DENY_ACTIONS/);
    }
    expect(runTableQuery).not.toHaveBeenCalled();
  });

  it('honors the hyperfocused SAP.read denial and the per-request safety deny list', async () => {
    const { client, runTableQuery } = fakeClient();
    const opts = { allowPluginDataRead: true, toolScope: 'data' as const, opLabel: 'Custom_X', dataTables: ['DD25L'] };
    await expect(
      createPluginDataReader(client, { ...opts, denyActions: ['SAP.read'] }).tableQuery('DD25L', { columns: ['A'] }),
    ).rejects.toThrow(/SAP_DENY_ACTIONS/);
    const denied = { runTableQuery, safety: { denyActions: ['SAPRead.TABLE_QUERY'] } } as unknown as AdtClient;
    await expect(createPluginDataReader(denied, opts).tableQuery('DD25L', { columns: ['A'] })).rejects.toThrow(
      /SAP_DENY_ACTIONS/,
    );
    expect(runTableQuery).not.toHaveBeenCalled();
  });

  it('reads only the tables the tool declared (none declared = none)', async () => {
    const { client, runTableQuery } = fakeClient();
    const base = { allowPluginDataRead: true, toolScope: 'data' as const, opLabel: 'Custom_X' };
    await expect(createPluginDataReader(client, base).tableQuery('DD25L', { columns: ['A'] })).rejects.toThrow(
      /declared dataTables/,
    );
    const reader = createPluginDataReader(client, { ...base, dataTables: ['dd25l', 'DD26S'] });
    await expect(reader.tableQuery('USR02', { columns: ['BNAME'] })).rejects.toThrow(/declared dataTables/);
    expect(runTableQuery).not.toHaveBeenCalled();
    await reader.tableQuery(' dd25l ', { columns: ['A'] });
    expect(runTableQuery).toHaveBeenCalledWith('DD25L', { columns: ['A'] });
  });

  it('still needs SAP_ALLOW_DATA_PREVIEW through the real client', async () => {
    const client = new AdtClient({ safety: { ...defaultSafetyConfig(), allowDataPreview: false } } as never);
    await expect(
      createPluginDataReader(client, {
        allowPluginDataRead: true,
        toolScope: 'data',
        opLabel: 'Custom_X',
        dataTables: ['DD25L'],
      }).tableQuery('DD25L', { columns: ['VIEWNAME'] }),
    ).rejects.toThrow(AdtSafetyError);
  });
});
