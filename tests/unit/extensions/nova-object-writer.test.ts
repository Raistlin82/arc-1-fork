import { describe, expect, it, vi } from 'vitest';
import { AdtApiError } from '../../../src/adt/errors.js';
import {
  DEFAULT_CONFIG,
  type NovaObjectWriterConfig,
  readConfig,
} from '../../../src/extensions/nova-object-writer/config.js';
import {
  CONTRACT_VERSION,
  isCustomerName,
  MAX_RESPONSE_BYTES,
  normalizeView,
  parseServiceResponse,
  SERVICE_ID,
  type ViewInput,
  viewInput,
} from '../../../src/extensions/nova-object-writer/contract.js';
import plugin from '../../../src/extensions/nova-object-writer/index.js';
import { createNovaObjectWriterTools, metadataUrl } from '../../../src/extensions/nova-object-writer/tools.js';
import {
  AdtSafetyError,
  type PluginGates,
  type PluginToolDefinition,
  type ToolContext,
} from '../../../src/public/index.js';
import { createMockToolContext } from '../../../src/public/testing.js';

const ON: NovaObjectWriterConfig = {
  ...DEFAULT_CONFIG,
  enabledKinds: ['TRAN_REPORT', 'TRAN_PARAMETER', 'VIEW_DATABASE', 'VIEW_MAINTENANCE', 'VIEW_PROJECTION'],
};
const SERVICE = DEFAULT_CONFIG.servicePath;
const CLASS_URL = '/sap/bc/adt/oo/classes/zcl_nova_object_writer_http';

function tool(name: string, config = ON): PluginToolDefinition {
  const found = createNovaObjectWriterTools(config).find((t) => t.name === name);
  if (!found) throw new Error(`missing ${name}`);
  return found;
}

const reportTran = {
  kind: 'TRAN_REPORT',
  name: 'zmy_report',
  description: 'My report',
  package: 'zmig',
  transport: 'devk900001',
  program: 'zr_my_report',
};

const view: Record<string, unknown> = {
  operation: 'create',
  kind: 'VIEW_DATABASE',
  name: 'zv_orders',
  description: 'Orders with items',
  package: 'ZMIG',
  transport: 'DEVK900001',
  baseTables: ['ZORDER', 'ZITEM'],
  fields: [
    { name: 'MANDT', table: 'ZORDER', field: 'MANDT', key: true },
    { name: 'ORDER_ID', table: 'ZORDER', field: 'ORDER_ID', key: true },
    { name: 'ITEM', table: 'ZITEM', field: 'ITEM', key: true },
    { name: 'AMOUNT', table: 'ZITEM', field: 'AMOUNT' },
  ],
  joins: [
    { leftTable: 'ZORDER', leftField: 'MANDT', rightTable: 'ZITEM', rightField: 'MANDT' },
    { leftTable: 'ZORDER', leftField: 'ORDER_ID', rightTable: 'ZITEM', rightField: 'ORDER_ID' },
  ],
};

interface Setup {
  packages?: Record<string, string | Error>;
  answer?: unknown;
  gates?: PluginGates | null;
  allowed?: (pkg: string) => boolean;
}

function notFound(): Error {
  return new AdtApiError('not found', 404, '/x');
}

function setup(opts: Setup = {}) {
  const packages: Record<string, string | Error> = {
    [CLASS_URL]: '$ZNOVA',
    [metadataUrl('TRAN', 'ZMY_REPORT')]: notFound(),
    [metadataUrl('VIEW', 'ZV_ORDERS')]: notFound(),
    ...opts.packages,
  };
  const resolveObjectPackage = vi.fn(async (url: string) => {
    const v = packages[url];
    if (v instanceof Error) throw v;
    if (v === undefined) throw new Error(`unexpected lookup ${url}`);
    return v;
  });
  const allowed = opts.allowed ?? ((pkg: string) => pkg.startsWith('Z'));
  const checkObjectPackage = vi.fn(async (pkg: string) => {
    if (!allowed(pkg)) throw new AdtSafetyError(`blocked ${pkg}`);
  });
  const checkTransportRequest = vi.fn((tr: string) => {
    if (!tr.startsWith('DEV')) throw new AdtSafetyError(`blocked ${tr}`);
  });
  const gates: PluginGates = { checkObjectPackage, checkTransportRequest };
  const responses: Record<string, string> = {};
  if (opts.answer !== undefined) {
    const body = typeof opts.answer === 'string' ? opts.answer : JSON.stringify(opts.answer);
    responses[`${SERVICE}/transaction`] = body;
    responses[`${SERVICE}/view`] = body;
  }
  const ctx = createMockToolContext({
    responses,
    client: { resolveObjectPackage } as unknown as ToolContext['client'],
    ...(opts.gates === null ? {} : { gates: opts.gates ?? gates }),
    requestId: 'req-1\r\nX-Evil: 1',
  });
  return { ctx, resolveObjectPackage, checkObjectPackage, checkTransportRequest };
}

function answer(result: Record<string, unknown>, servicePackage = '$ZNOVA') {
  return { service: SERVICE_ID, contractVersion: CONTRACT_VERSION, servicePackage, result };
}

const tranCreated = answer({
  objectType: 'TRAN',
  name: 'ZMY_REPORT',
  kind: 'TRAN_REPORT',
  outcome: 'created',
  package: 'ZMIG',
  transport: 'DEVK900001',
  activation: 'not_applicable',
});

async function call(name: string, args: unknown, ctx: ToolContext, config = ON) {
  const t = tool(name, config);
  const parsed = t.schema.parse(args);
  return t.handler(parsed, ctx);
}

describe('nova-object-writer: configuration', () => {
  it('defaults to every kind switched off', () => {
    expect(readConfig({})).toEqual(DEFAULT_CONFIG);
    expect(DEFAULT_CONFIG.enabledKinds).toEqual([]);
    expect(DEFAULT_CONFIG.localPackage).toBe('$ZNOVA');
  });

  it('accepts known kinds and customer namespaces', () => {
    const c = readConfig({
      NOVA_OBJECT_WRITER_KINDS: 'tran_report, VIEW_DATABASE',
      NOVA_OBJECT_WRITER_NAMESPACES: '/nova/',
      NOVA_OBJECT_WRITER_PACKAGE: '$znova_dev',
    });
    expect(c.enabledKinds).toEqual(['TRAN_REPORT', 'VIEW_DATABASE']);
    expect(c.namespaces).toEqual(['/NOVA/']);
    expect(c.localPackage).toBe('$ZNOVA_DEV');
  });

  it.each([
    [{ NOVA_OBJECT_WRITER_SERVICE_PATH: '/sap/bc/adt/x' }, /ICF path/],
    [{ NOVA_OBJECT_WRITER_SERVICE_PATH: '/sap/../x' }, /ICF path/],
    [{ NOVA_OBJECT_WRITER_PACKAGE: 'ZNOVA' }, /local package/],
    [{ NOVA_OBJECT_WRITER_HANDLER_CLASS: 'CL_SAP' }, /customer class/],
    [{ NOVA_OBJECT_WRITER_KINDS: 'TRAN_OO' }, /unknown kinds/],
    [{ NOVA_OBJECT_WRITER_KINDS: 'TRAN_REPORT,' }, /empty entry/],
    [{ NOVA_OBJECT_WRITER_NAMESPACES: '/SAP/' }, /customer namespaces/],
    [{ NOVA_OBJECT_WRITER_NAMESPACES: 'NOVA' }, /customer namespaces/],
  ])('refuses %j', (env, message) => {
    expect(() => readConfig(env)).toThrow(message);
  });

  it('the default export loads with tools for transactions and views', () => {
    expect(plugin.name).toBe('nova-object-writer');
    expect(plugin.tools.map((t) => t.name)).toEqual(['Custom_NovaTransactionCreate', 'Custom_NovaViewWrite']);
    for (const t of plugin.tools) {
      expect(t.policy.scope).toBe('write');
      expect(t.availableOn).toBe('onprem');
    }
  });
});

describe('nova-object-writer: contract', () => {
  it('recognizes customer names only', () => {
    expect(isCustomerName('ZV_X', [])).toBe(true);
    expect(isCustomerName('YTX', [])).toBe(true);
    expect(isCustomerName('SE38', [])).toBe(false);
    expect(isCustomerName('/NOVA/X', ['/NOVA/'])).toBe(true);
    expect(isCustomerName('/NOVA/', ['/NOVA/'])).toBe(false);
    expect(isCustomerName('/OTHER/X', ['/NOVA/'])).toBe(false);
  });

  it('rejects unknown keys, bad names and quotes in selection values', () => {
    expect(() => tool('Custom_NovaTransactionCreate').schema.parse({ ...reportTran, implement: true })).toThrow();
    expect(() => tool('Custom_NovaTransactionCreate').schema.parse({ ...reportTran, kind: 'TRAN_OO' })).toThrow();
    expect(() => tool('Custom_NovaTransactionCreate').schema.parse({ ...reportTran, name: 'Z;DROP' })).toThrow();
    expect(() =>
      viewInput.parse({ ...view, selections: [{ table: 'ZITEM', field: 'X', operator: 'EQ', value: "A' OR '1" }] }),
    ).toThrow();
    expect(() =>
      tool('Custom_NovaTransactionCreate').schema.parse({ ...reportTran, transport: 'DEV900001' }),
    ).toThrow();
  });

  it('checks view consistency after upper-casing', () => {
    const ok = normalizeView(viewInput.parse(view) as ViewInput);
    expect(ok.name).toBe('ZV_ORDERS');
    const bad = (patch: Record<string, unknown>) => () =>
      normalizeView(viewInput.parse({ ...view, ...patch }) as ViewInput);
    expect(bad({ joins: [] })).toThrow(/needs join conditions/);
    expect(bad({ kind: 'VIEW_PROJECTION' })).toThrow(/exactly one basis table/);
    expect(bad({ baseTables: ['ZORDER', 'zorder'] })).toThrow(/duplicates/);
    expect(
      bad({
        fields: [
          { name: 'A', table: 'ZORDER', field: 'A' },
          { name: 'B', table: 'ZORDER', field: 'B', key: true },
        ],
      }),
    ).toThrow(/Key fields must be listed before/);
    expect(bad({ fields: [{ name: 'A', table: 'ZOTHER', field: 'A', key: true }] })).toThrow(/not a basis table/);
    expect(bad({ deliveryClass: 'A' })).toThrow(/maintenance views only/);
  });

  it('refuses foreign, malformed and oversized answers', () => {
    expect(() => parseServiceResponse('<html/>')).toThrow(/not JSON/);
    expect(() => parseServiceResponse(JSON.stringify({ ...tranCreated, service: 'other' }))).toThrow(/unrecognized/);
    expect(() => parseServiceResponse(' '.repeat(MAX_RESPONSE_BYTES + 1))).toThrow(/exceeds/);
  });
});

describe('nova-object-writer: transaction create', () => {
  it('runs every gate, then POSTs only the validated fields', async () => {
    const { ctx, checkObjectPackage, checkTransportRequest } = setup({ answer: tranCreated });
    const res = await call('Custom_NovaTransactionCreate', reportTran, ctx);
    const out = JSON.parse(res.content[0].text);
    expect(out).toMatchObject({ operation: 'create', outcome: 'created', name: 'ZMY_REPORT' });
    expect(checkTransportRequest).toHaveBeenCalledWith('DEVK900001');
    // The service package must be refused by the ceiling, the object package allowed.
    expect(checkObjectPackage.mock.calls.map((c) => c[0])).toEqual(['$ZNOVA', 'ZMIG']);
    const posts = ctx.httpCalls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0].path).toBe(`${SERVICE}/transaction`);
    expect(JSON.parse(posts[0].body ?? '')).toEqual({
      kind: 'TRAN_REPORT',
      name: 'ZMY_REPORT',
      description: 'My report',
      package: 'ZMIG',
      transport: 'DEVK900001',
      program: 'ZR_MY_REPORT',
      screen: '1000',
    });
  });

  it('refuses a kind that is switched off before any SAP call', async () => {
    const { ctx, resolveObjectPackage } = setup({ answer: tranCreated });
    await expect(
      call('Custom_NovaTransactionCreate', reportTran, ctx, { ...ON, enabledKinds: ['VIEW_DATABASE'] }),
    ).rejects.toThrow(/TRAN_REPORT writes are switched off/);
    expect(resolveObjectPackage).not.toHaveBeenCalled();
    expect(ctx.httpCalls).toEqual([]);
  });

  it.each([
    [{ name: 'SE38X' }, /not in the customer namespace/],
    [{ package: '$TMP' }, /letters, digits/],
    [{ package: 'SAPPKG' }, /not a customer package/],
  ])('refuses %j before any SAP call', async (patch, message) => {
    const { ctx } = setup({ answer: tranCreated });
    await expect(call('Custom_NovaTransactionCreate', { ...reportTran, ...patch }, ctx)).rejects.toThrow(message);
    expect(ctx.httpCalls).toEqual([]);
  });

  it('refuses without ctx.gates (older host)', async () => {
    const { ctx } = setup({ answer: tranCreated, gates: null });
    await expect(call('Custom_NovaTransactionCreate', reportTran, ctx)).rejects.toThrow(/ctx.gates/);
  });

  it('refuses a transport outside SAP_ALLOWED_TRANSPORTS', async () => {
    const { ctx } = setup({ answer: tranCreated });
    await expect(call('Custom_NovaTransactionCreate', { ...reportTran, transport: 'QASK900001' }, ctx)).rejects.toThrow(
      /blocked QASK900001/,
    );
    expect(ctx.httpCalls).toEqual([]);
  });

  it('refuses when SAP_ALLOWED_PACKAGES would let core write the Nova service package', async () => {
    const { ctx } = setup({ answer: tranCreated, allowed: () => true });
    await expect(call('Custom_NovaTransactionCreate', reportTran, ctx)).rejects.toThrow(
      /service package stays outside/,
    );
    expect(ctx.httpCalls).toEqual([]);
  });

  it('refuses a package outside SAP_ALLOWED_PACKAGES', async () => {
    const { ctx } = setup({ answer: tranCreated, allowed: (p) => p === 'ZOTHER' });
    await expect(call('Custom_NovaTransactionCreate', reportTran, ctx)).rejects.toThrow(/blocked ZMIG/);
  });

  it('refuses an existing transaction and an unverifiable lookup', async () => {
    const exists = setup({ packages: { [metadataUrl('TRAN', 'ZMY_REPORT')]: 'ZMIG' }, answer: tranCreated });
    await expect(call('Custom_NovaTransactionCreate', reportTran, exists.ctx)).rejects.toThrow(/already exists/);
    const broken = setup({
      packages: { [metadataUrl('TRAN', 'ZMY_REPORT')]: new Error('timeout') },
      answer: tranCreated,
    });
    await expect(call('Custom_NovaTransactionCreate', reportTran, broken.ctx)).rejects.toThrow(/cannot check/);
    expect(broken.ctx.httpCalls).toEqual([]);
  });

  it('refuses when the service class is not in the local package', async () => {
    const { ctx } = setup({ packages: { [CLASS_URL]: 'ZTRANSPORTABLE' }, answer: tranCreated });
    await expect(call('Custom_NovaTransactionCreate', reportTran, ctx)).rejects.toThrow(/not in the local package/);
    expect(ctx.httpCalls).toEqual([]);
  });

  it('refuses answers from another package, for another object or with another transport', async () => {
    const wrongPkg = setup({ answer: { ...tranCreated, servicePackage: 'ZX' } });
    await expect(call('Custom_NovaTransactionCreate', reportTran, wrongPkg.ctx)).rejects.toThrow(/package 'ZX'/);
    const other = setup({ answer: answer({ ...tranCreated.result, name: 'ZOTHER' }) });
    await expect(call('Custom_NovaTransactionCreate', reportTran, other.ctx)).rejects.toThrow(
      /not for TRAN ZMY_REPORT/,
    );
    const tr = setup({ answer: answer({ ...tranCreated.result, transport: 'DEVK900002' }) });
    await expect(call('Custom_NovaTransactionCreate', reportTran, tr.ctx)).rejects.toThrow(/reports package/);
  });

  it('passes a refusal from the service through', async () => {
    const { ctx } = setup({
      answer: answer({
        objectType: 'TRAN',
        name: 'ZMY_REPORT',
        kind: 'TRAN_REPORT',
        outcome: 'refused',
        messages: [{ severity: 'E', text: 'kind TRAN_REPORT is switched off in this service' }],
      }),
    });
    const out = JSON.parse((await call('Custom_NovaTransactionCreate', reportTran, ctx)).content[0].text);
    expect(out.outcome).toBe('refused');
    expect(out.messages[0].text).toMatch(/switched off/);
  });

  it('sends a parameter transaction with upper-cased fields and verbatim values', async () => {
    const { ctx } = setup({
      packages: { [metadataUrl('TRAN', 'ZSM30_ORDERS')]: notFound() },
      answer: answer({
        objectType: 'TRAN',
        name: 'ZSM30_ORDERS',
        kind: 'TRAN_PARAMETER',
        outcome: 'created',
        package: 'ZMIG',
        transport: 'DEVK900001',
      }),
    });
    await call(
      'Custom_NovaTransactionCreate',
      {
        kind: 'TRAN_PARAMETER',
        name: 'zsm30_orders',
        description: 'Maintain orders',
        package: 'ZMIG',
        transport: 'DEVK900001',
        parentTransaction: 'sm30',
        parameters: [
          { field: 'viewname', value: 'ZV_ORDERS' },
          { field: 'update', value: 'X' },
        ],
      },
      ctx,
    );
    const body = JSON.parse(ctx.httpCalls.find((c) => c.method === 'POST')?.body ?? '');
    expect(body).toMatchObject({
      parentTransaction: 'SM30',
      skipFirstScreen: true,
      parameters: [
        { field: 'VIEWNAME', value: 'ZV_ORDERS' },
        { field: 'UPDATE', value: 'X' },
      ],
    });
  });
});

describe('nova-object-writer: view write', () => {
  const viewCreated = answer({
    objectType: 'VIEW',
    name: 'ZV_ORDERS',
    kind: 'VIEW_DATABASE',
    outcome: 'created',
    package: 'ZMIG',
    transport: 'DEVK900001',
    activation: 'active',
  });

  it('creates a view after all gates', async () => {
    const { ctx } = setup({ answer: viewCreated });
    const out = JSON.parse((await call('Custom_NovaViewWrite', view, ctx)).content[0].text);
    expect(out).toMatchObject({ operation: 'create', outcome: 'created', activation: 'active' });
    const post = ctx.httpCalls.find((c) => c.method === 'POST');
    expect(post?.path).toBe(`${SERVICE}/view`);
    expect(JSON.parse(post?.body ?? '').baseTables).toEqual(['ZORDER', 'ZITEM']);
  });

  it('updates only an existing view in its real package', async () => {
    const updated = answer({ ...viewCreated.result, outcome: 'updated' });
    const missing = setup({ answer: updated });
    await expect(call('Custom_NovaViewWrite', { ...view, operation: 'update' }, missing.ctx)).rejects.toThrow(
      /does not exist/,
    );
    const moved = setup({ packages: { [metadataUrl('VIEW', 'ZV_ORDERS')]: 'ZOTHER' }, answer: updated });
    await expect(call('Custom_NovaViewWrite', { ...view, operation: 'update' }, moved.ctx)).rejects.toThrow(
      /is in package ZOTHER/,
    );
    const ok = setup({ packages: { [metadataUrl('VIEW', 'ZV_ORDERS')]: 'ZMIG' }, answer: updated });
    const out = JSON.parse(
      (await call('Custom_NovaViewWrite', { ...view, operation: 'update' }, ok.ctx)).content[0].text,
    );
    expect(out.outcome).toBe('updated');
  });

  it('reports that the maintenance dialog is not generated', async () => {
    const { ctx } = setup({
      answer: answer({
        ...viewCreated.result,
        kind: 'VIEW_MAINTENANCE',
        maintenanceDialog: 'not_generated',
      }),
    });
    const out = JSON.parse(
      (await call('Custom_NovaViewWrite', { ...view, kind: 'VIEW_MAINTENANCE', deliveryClass: 'C' }, ctx)).content[0]
        .text,
    );
    expect(out.maintenanceDialog).toBe('not_generated');
  });

  it('refuses an inconsistent definition before any SAP call', async () => {
    const { ctx } = setup({ answer: viewCreated });
    await expect(call('Custom_NovaViewWrite', { ...view, joins: [] }, ctx)).rejects.toThrow(/join conditions/);
    expect(ctx.httpCalls).toEqual([]);
  });
});
