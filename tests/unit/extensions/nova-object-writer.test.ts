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
  readResponseSchema,
  SERVICE_ID,
  type ViewDefinition,
  viewDefinition,
  viewFingerprint,
} from '../../../src/extensions/nova-object-writer/contract.js';
import plugin from '../../../src/extensions/nova-object-writer/index.js';
import { mergeViews } from '../../../src/extensions/nova-object-writer/merge.js';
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
  enabledKinds: ['VIEW_DATABASE', 'VIEW_MAINTENANCE', 'VIEW_PROJECTION'],
};
const SERVICE = DEFAULT_CONFIG.servicePath;
const HANDLER_URL = '/sap/bc/adt/oo/classes/zcl_nova_object_writer_http';
const LOGIC_URL = '/sap/bc/adt/oo/classes/zcl_nova_object_writer';
const READ_PATH = `${SERVICE}/view?name=ZV_ORDERS`;

function tool(name: string, config = ON): PluginToolDefinition {
  const found = createNovaObjectWriterTools(config).find((t) => t.name === name);
  if (!found) throw new Error(`missing ${name}`);
  return found;
}

const definition: ViewDefinition = viewDefinition.parse({
  kind: 'VIEW_DATABASE',
  description: 'Orders with items',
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
});

const createArgs = {
  operation: 'create',
  name: 'zv_orders',
  package: 'zmig',
  transport: 'devk900001',
  definition,
};

function notFound(): Error {
  return new AdtApiError('not found', 404, '/x');
}

const env = (servicePackage = '$ZNOVA') => ({ service: SERVICE_ID, contractVersion: CONTRACT_VERSION, servicePackage });
const readAnswer = (def: ViewDefinition | null = definition, pkg = 'ZMIG', extra: Record<string, unknown> = {}) => ({
  ...env(),
  result: def
    ? {
        name: 'ZV_ORDERS',
        exists: true,
        package: pkg,
        activationState: 'active',
        versionToken: '20261217101500A',
        definition: def,
        ...extra,
      }
    : { name: 'ZV_ORDERS', definition: {} },
});
const writeAnswer = (result: Record<string, unknown>, servicePackage = '$ZNOVA') => ({
  ...env(servicePackage),
  result: {
    objectType: 'VIEW',
    name: 'ZV_ORDERS',
    kind: 'VIEW_DATABASE',
    outcome: 'created',
    package: 'ZMIG',
    transport: 'DEVK900001',
    activation: 'active',
    ...result,
  },
});

interface Setup {
  packages?: Record<string, string | Error>;
  write?: unknown;
  read?: unknown;
  gates?: PluginGates | null;
  allowed?: (pkg: string) => boolean | 'error';
}

function setup(opts: Setup = {}) {
  const packages: Record<string, string | Error> = {
    [HANDLER_URL]: '$ZNOVA',
    [LOGIC_URL]: '$ZNOVA',
    [metadataUrl('ZV_ORDERS')]: notFound(),
    ...opts.packages,
  };
  const resolveObjectPackage = vi.fn(async (url: string) => {
    const v = packages[url];
    if (v instanceof Error) throw v;
    if (v === undefined) throw new Error(`unexpected lookup ${url}`);
    return v;
  });
  const allowed = opts.allowed ?? ((pkg: string) => pkg.startsWith('Z'));
  const decide = async (pkg: string) => {
    const d = allowed(pkg);
    if (d === 'error') throw new AdtSafetyError('hierarchy could not be verified');
    return d;
  };
  const checkObjectPackage = vi.fn(async (pkg: string) => {
    if (!(await decide(pkg))) throw new AdtSafetyError(`package '${pkg}' is not allowed`);
  });
  const isObjectPackageAllowed = vi.fn(decide);
  const checkTransportRequest = vi.fn((tr: string) => {
    if (!tr.startsWith('DEV')) throw new AdtSafetyError(`transport '${tr}' is not allowed`);
  });
  const gates: PluginGates = {
    checkObjectPackage,
    isObjectPackageAllowed,
    checkTransportRequest,
    checkTransportWrite: vi.fn(),
  };
  const json = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
  const responses: Record<string, string> = {};
  if (opts.write !== undefined) responses[`${SERVICE}/view`] = json(opts.write);
  if (opts.read !== undefined) responses[READ_PATH] = json(opts.read);
  const ctx = createMockToolContext({
    responses,
    client: { resolveObjectPackage } as unknown as ToolContext['client'],
    ...(opts.gates === null ? {} : { gates: opts.gates ?? gates }),
    requestId: 'req-1\r\nX-Evil: 1',
  });
  return { ctx, resolveObjectPackage, checkObjectPackage, isObjectPackageAllowed, checkTransportRequest };
}

async function call(name: string, args: unknown, ctx: ToolContext, config = ON) {
  const t = tool(name, config);
  return t.handler(t.schema.parse(args), ctx);
}
const out = (res: { content: { text: string }[] }) => JSON.parse(res.content[0].text);

describe('nova-object-writer: configuration', () => {
  it('defaults to every kind switched off and customer basis tables only', () => {
    expect(readConfig({})).toEqual(DEFAULT_CONFIG);
    expect(DEFAULT_CONFIG.enabledKinds).toEqual([]);
    expect(DEFAULT_CONFIG.baseTables).toBe('customer');
    expect(DEFAULT_CONFIG.logicClass).toBe('ZCL_NOVA_OBJECT_WRITER');
  });

  it('accepts known kinds, namespaces and the base-table policy', () => {
    const c = readConfig({
      NOVA_OBJECT_WRITER_KINDS: 'view_database, VIEW_MAINTENANCE',
      NOVA_OBJECT_WRITER_NAMESPACES: '/nova/',
      NOVA_OBJECT_WRITER_BASE_TABLES: 'ANY',
    });
    expect(c.enabledKinds).toEqual(['VIEW_DATABASE', 'VIEW_MAINTENANCE']);
    expect(c.namespaces).toEqual(['/NOVA/']);
    expect(c.baseTables).toBe('any');
  });

  it.each([
    [{ NOVA_OBJECT_WRITER_SERVICE_PATH: '/sap/bc/adt/x' }, /ICF path/],
    [{ NOVA_OBJECT_WRITER_PACKAGE: 'ZNOVA' }, /local package/],
    [{ NOVA_OBJECT_WRITER_HANDLER_CLASS: 'CL_SAP' }, /customer class/],
    [{ NOVA_OBJECT_WRITER_LOGIC_CLASS: 'ZCL_NOVA_OBJECT_WRITER_HTTP' }, /other than the handler/],
    [{ NOVA_OBJECT_WRITER_KINDS: 'TRAN_REPORT' }, /unknown kinds/],
    [{ NOVA_OBJECT_WRITER_KINDS: 'VIEW_DATABASE,' }, /empty entry/],
    [{ NOVA_OBJECT_WRITER_NAMESPACES: '/SAP/' }, /customer namespaces/],
    [{ NOVA_OBJECT_WRITER_BASE_TABLES: 'some' }, /'customer' or 'any'/],
    [{ NOVA_OBJECT_WRITER_DDIC_READ: 'yes' }, /true or false/],
  ])('refuses %j', (e, message) => {
    expect(() => readConfig(e)).toThrow(message);
  });

  it('the default export has the read, DDIC read, merge and write tools only', () => {
    expect(plugin.tools.map((t) => [t.name, t.policy.scope])).toEqual([
      ['Custom_NovaViewRead', 'read'],
      ['Custom_NovaViewReadDdic', 'data'],
      ['Custom_NovaViewMerge', 'read'],
      ['Custom_NovaViewWrite', 'write'],
    ]);
  });
});

describe('nova-object-writer: canonical format', () => {
  it('recognizes customer names only', () => {
    expect(isCustomerName('ZV_X', [])).toBe(true);
    expect(isCustomerName('MARA', [])).toBe(false);
    expect(isCustomerName('/NOVA/X', ['/NOVA/'])).toBe(true);
    expect(isCustomerName('/OTHER/X', ['/NOVA/'])).toBe(false);
  });

  it('fingerprints are stable across case and defaults', () => {
    const lower = viewDefinition.parse({
      ...definition,
      baseTables: ['zorder', 'zitem'],
      fields: definition.fields.map((f) => ({ ...f, name: f.name.toLowerCase() })),
    });
    expect(viewFingerprint(lower)).toBe(viewFingerprint(definition));
    expect(viewFingerprint({ ...definition, description: 'Other' })).not.toBe(viewFingerprint(definition));
  });

  it('checks consistency', () => {
    const bad = (patch: Partial<ViewDefinition>) => () => normalizeView({ ...definition, ...patch });
    expect(bad({ joins: [] })).toThrow(/needs join conditions/);
    expect(bad({ kind: 'VIEW_PROJECTION' })).toThrow(/exactly one basis table/);
    expect(bad({ fields: [{ name: 'A', table: 'ZORDER', field: 'A', key: false }] })).toThrow(/At least one key/);
    expect(bad({ deliveryClass: 'A' })).toThrow(/maintenance views only/);
  });

  it('rejects quotes in selection values and unknown keys', () => {
    expect(() =>
      viewDefinition.parse({
        ...definition,
        selections: [{ table: 'ZITEM', field: 'X', operator: 'EQ', value: "A' OR '1" }],
      }),
    ).toThrow();
    expect(() => tool('Custom_NovaViewWrite').schema.parse({ ...createArgs, extra: 1 })).toThrow();
    expect(() => tool('Custom_NovaViewWrite').schema.parse({ ...createArgs, package: '$TMP' })).toThrow();
    expect(() => viewDefinition.parse({ ...definition, description: 'say "hi":' })).toThrow(/quotes/);
  });

  it('refuses foreign, malformed and oversized answers, and surfaces service refusals', () => {
    expect(() => parseServiceResponse('<html/>', readResponseSchema)).toThrow(/not JSON/);
    expect(() => parseServiceResponse(JSON.stringify({ ...readAnswer(), service: 'x' }), readResponseSchema)).toThrow(
      /unrecognized/,
    );
    expect(() => parseServiceResponse(' '.repeat(MAX_RESPONSE_BYTES + 1), readResponseSchema)).toThrow(/exceeds/);
    expect(() =>
      parseServiceResponse(
        JSON.stringify({ ...env(), error: 'client 100 is not a development client' }),
        readResponseSchema,
      ),
    ).toThrow(/service refused the request: client 100/);
  });
});

describe('nova-object-writer: three-way merge', () => {
  const field = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    table: 'ZITEM',
    field: name,
    key: false,
    ...extra,
  });

  it('takes one-sided changes from both sides', () => {
    const current = { ...definition, description: 'Adjusted in S/4' };
    const incoming = { ...definition, fields: [...definition.fields, field('CURRENCY')] };
    const r = mergeViews(definition, current, incoming);
    expect(r.clean).toBe(true);
    expect(r.merged.description).toBe('Adjusted in S/4');
    expect(r.merged.fields.map((f) => f.name)).toEqual(['MANDT', 'ORDER_ID', 'ITEM', 'AMOUNT', 'CURRENCY']);
  });

  it('reports conflicting changes and keeps current', () => {
    const current = {
      ...definition,
      fields: definition.fields.map((f) => (f.name === 'AMOUNT' ? { ...f, dataElement: 'ZAMOUNT_S4' } : f)),
    };
    const incoming = {
      ...definition,
      fields: definition.fields.map((f) => (f.name === 'AMOUNT' ? { ...f, field: 'NETWR' } : f)),
    };
    const r = mergeViews(definition, current, incoming);
    expect(r.clean).toBe(false);
    expect(r.conflicts).toEqual([expect.objectContaining({ section: 'fields', key: 'AMOUNT' })]);
    expect(r.merged.fields.find((f) => f.name === 'AMOUNT')?.dataElement).toBe('ZAMOUNT_S4');
  });

  it('treats removal versus change as a conflict and removal on one side as removal', () => {
    const removed = { ...definition, fields: definition.fields.filter((f) => f.name !== 'AMOUNT') };
    const changed = {
      ...definition,
      fields: definition.fields.map((f) => (f.name === 'AMOUNT' ? { ...f, field: 'NETWR' } : f)),
    };
    expect(mergeViews(definition, removed, changed).conflicts[0]).toMatchObject({ section: 'fields', key: 'AMOUNT' });
    const r = mergeViews(definition, removed, definition);
    expect(r.clean).toBe(true);
    expect(r.merged.fields.map((f) => f.name)).not.toContain('AMOUNT');
  });

  it('merges selections as one ordered section (connector order carries the logic)', () => {
    const sel = (field: string, connector: 'AND' | 'OR' = 'AND') => ({
      table: 'ZITEM',
      field,
      operator: 'EQ' as const,
      value: 'X',
      connector,
    });
    const base = { ...definition, selections: [sel('X'), sel('Y')] };
    const current = { ...definition, selections: [sel('X'), sel('Y', 'OR'), sel('W')] };
    const incoming = { ...definition, selections: [sel('X'), sel('Y'), sel('Z')] };
    const r = mergeViews(base, current, incoming);
    expect(r.clean).toBe(false);
    expect(r.conflicts).toEqual([expect.objectContaining({ section: 'selections' })]);
    expect(r.merged.selections.map((s) => s.field)).toEqual(['X', 'Y', 'W']);
    expect(mergeViews(base, base, incoming).merged.selections.map((s) => s.field)).toEqual(['X', 'Y', 'Z']);
  });

  it('a primary-table swap against a removal is a conflict, not a silent merge', () => {
    const swapped = { ...definition, baseTables: ['ZITEM', 'ZORDER'] };
    const reduced = { ...definition, baseTables: ['ZORDER'] };
    expect(mergeViews(definition, swapped, reduced).conflicts.map((c) => c.section)).toEqual(['baseTables']);
  });

  it('reports problems of the inputs (duplicates would otherwise be collapsed)', () => {
    const dup = { ...definition, fields: [...definition.fields, definition.fields[3]] };
    const r = mergeViews(definition, dup, definition);
    expect(r.inputProblems.current.join(' ')).toMatch(/Duplicate view field AMOUNT/);
    expect(r.clean).toBe(false);
  });

  it('conflicts on a changed primary table and reports consistency problems', () => {
    const c = { ...definition, baseTables: ['ZITEM', 'ZORDER'] };
    const n = { ...definition, baseTables: ['ZORDER2', 'ZITEM'] };
    expect(mergeViews(definition, c, n).conflicts.map((x) => x.section)).toContain('baseTables');
    const nonKeyFirst = { ...definition, fields: [field('X'), ...definition.fields] };
    const r = mergeViews(definition, nonKeyFirst, definition);
    expect(r.problems.join(' ')).toMatch(/Key fields must be listed before/);
    expect(r.clean).toBe(false);
  });

  it('the merge tool calls no SAP API', async () => {
    const { ctx } = setup();
    const r = out(
      await call('Custom_NovaViewMerge', { base: definition, current: definition, incoming: definition }, ctx),
    );
    expect(r).toMatchObject({ operation: 'merge', clean: true, fingerprint: viewFingerprint(definition) });
    expect(ctx.httpCalls).toEqual([]);
  });
});

describe('nova-object-writer: read', () => {
  it('reads the canonical definition with its fingerprint after the package check', async () => {
    const { ctx, resolveObjectPackage } = setup({ read: readAnswer() });
    const r = out(await call('Custom_NovaViewRead', { name: 'zv_orders' }, ctx));
    expect(r).toMatchObject({ exists: true, package: 'ZMIG', fingerprint: viewFingerprint(definition) });
    expect(resolveObjectPackage).toHaveBeenCalledWith(LOGIC_URL);
    expect(ctx.httpCalls).toEqual([{ method: 'GET', path: READ_PATH }]);
  });

  it('reads, and reports instead of refusing, a definition a write would reject', async () => {
    const odd = { ...definition, description: '', fields: definition.fields.map((f) => ({ ...f, key: false })) };
    const { ctx } = setup({ read: readAnswer(odd as ViewDefinition) });
    const r = out(await call('Custom_NovaViewRead', { name: 'ZV_ORDERS' }, ctx));
    expect(r.exists).toBe(true);
    expect(r.problems.join(' ')).toMatch(/At least one key field/);
  });

  it('gives no fingerprint when the newest version is inactive', async () => {
    const { ctx } = setup({
      read: readAnswer(definition, 'ZMIG', { activationState: 'active_with_inactive_version' }),
    });
    const r = out(await call('Custom_NovaViewRead', { name: 'ZV_ORDERS' }, ctx));
    expect(r.fingerprint).toBeUndefined();
    expect(r.mappingProblems).toEqual(['an inactive version is pending; no fingerprint']);
  });

  it('reports an absent view', async () => {
    const { ctx } = setup({ read: readAnswer(null) });
    expect(out(await call('Custom_NovaViewRead', { name: 'ZV_ORDERS' }, ctx))).toMatchObject({ exists: false });
  });

  it('refuses when the logic class is not in the local package', async () => {
    const { ctx } = setup({ packages: { [LOGIC_URL]: 'ZTRANSPORTABLE' }, read: readAnswer() });
    await expect(call('Custom_NovaViewRead', { name: 'ZV_ORDERS' }, ctx)).rejects.toThrow(
      /ZCL_NOVA_OBJECT_WRITER is in package/,
    );
    expect(ctx.httpCalls).toEqual([]);
  });
});

describe('nova-object-writer: write (create)', () => {
  it('runs every gate, then POSTs the canonical definition only', async () => {
    const { ctx, checkObjectPackage, isObjectPackageAllowed, checkTransportRequest } = setup({
      write: writeAnswer({}),
    });
    const res = await call('Custom_NovaViewWrite', createArgs, ctx);
    expect(res.isError).toBeUndefined();
    expect(out(res)).toMatchObject({
      operation: 'create',
      outcome: 'created',
      fingerprint: viewFingerprint(definition),
    });
    expect(checkTransportRequest).toHaveBeenCalledWith('DEVK900001');
    expect(isObjectPackageAllowed).toHaveBeenCalledWith('$ZNOVA');
    expect(checkObjectPackage).toHaveBeenCalledWith('ZMIG');
    const posts = ctx.httpCalls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(1);
    const body = JSON.parse(posts[0].body ?? '');
    expect(Object.keys(body).sort()).toEqual(
      [
        'baseTables',
        'description',
        'fields',
        'joins',
        'kind',
        'maintenanceStatus',
        'name',
        'operation',
        'package',
        'selections',
        'transport',
      ].sort(),
    );
    expect(body).toMatchObject({
      name: 'ZV_ORDERS',
      package: 'ZMIG',
      transport: 'DEVK900001',
      maintenanceStatus: 'read_only',
    });
  });

  it('refuses a kind that is switched off before any SAP call', async () => {
    const { ctx, resolveObjectPackage } = setup({ write: writeAnswer({}) });
    await expect(
      call('Custom_NovaViewWrite', createArgs, ctx, { ...ON, enabledKinds: ['VIEW_MAINTENANCE'] }),
    ).rejects.toThrow(/VIEW_DATABASE writes are switched off/);
    expect(resolveObjectPackage).not.toHaveBeenCalled();
  });

  it.each([
    [{ name: 'V_SAPVIEW' }, /not in the customer namespace/],
    [{ package: 'SAPPKG' }, /not a customer package/],
    [{ transport: 'QASK900001' }, /transport 'QASK900001' is not allowed/],
  ])('refuses %j before any SAP write', async (patch, message) => {
    const { ctx } = setup({ write: writeAnswer({}) });
    await expect(call('Custom_NovaViewWrite', { ...createArgs, ...patch }, ctx)).rejects.toThrow(message);
    expect(ctx.httpCalls).toEqual([]);
  });

  it('refuses SAP basis tables unless NOVA_OBJECT_WRITER_BASE_TABLES=any', async () => {
    const sapDef = {
      ...definition,
      baseTables: ['VBAK', 'ZITEM'],
      fields: definition.fields.map((f) => (f.table === 'ZORDER' ? { ...f, table: 'VBAK' } : f)),
      joins: [{ leftTable: 'VBAK', leftField: 'MANDT', rightTable: 'ZITEM', rightField: 'MANDT' }],
    };
    const a = setup({ write: writeAnswer({}) });
    await expect(call('Custom_NovaViewWrite', { ...createArgs, definition: sapDef }, a.ctx)).rejects.toThrow(
      /VBAK are not customer tables/,
    );
    const b = setup({ write: writeAnswer({}) });
    await expect(
      call('Custom_NovaViewWrite', { ...createArgs, definition: sapDef }, b.ctx, { ...ON, baseTables: 'any' }),
    ).resolves.toBeDefined();
  });

  it('refuses without ctx.gates', async () => {
    const { ctx } = setup({ write: writeAnswer({}), gates: null });
    await expect(call('Custom_NovaViewWrite', createArgs, ctx)).rejects.toThrow(/ctx.gates/);
  });

  it('refuses when the allowlist admits the service package, or cannot decide it (no fail-open)', async () => {
    const open = setup({ write: writeAnswer({}), allowed: () => true });
    await expect(call('Custom_NovaViewWrite', createArgs, open.ctx)).rejects.toThrow(/service package stays outside/);
    const unknown = setup({ write: writeAnswer({}), allowed: (p) => (p === '$ZNOVA' ? 'error' : true) });
    await expect(call('Custom_NovaViewWrite', createArgs, unknown.ctx)).rejects.toThrow(/could not be verified/);
    expect(unknown.ctx.httpCalls).toEqual([]);
  });

  it('refuses an existing view, an unverifiable lookup and a service class outside $ZNOVA', async () => {
    const exists = setup({ packages: { [metadataUrl('ZV_ORDERS')]: 'ZMIG' }, write: writeAnswer({}) });
    await expect(call('Custom_NovaViewWrite', createArgs, exists.ctx)).rejects.toThrow(/already exists/);
    const broken = setup({ packages: { [metadataUrl('ZV_ORDERS')]: new Error('timeout') }, write: writeAnswer({}) });
    await expect(call('Custom_NovaViewWrite', createArgs, broken.ctx)).rejects.toThrow(/cannot check/);
    const moved = setup({ packages: { [HANDLER_URL]: 'ZX' }, write: writeAnswer({}) });
    await expect(call('Custom_NovaViewWrite', createArgs, moved.ctx)).rejects.toThrow(/not in the local package/);
    expect(moved.ctx.httpCalls).toEqual([]);
  });

  it('refuses answers from another package, object or transport', async () => {
    const a = setup({ write: writeAnswer({}, 'ZX') });
    await expect(call('Custom_NovaViewWrite', createArgs, a.ctx)).rejects.toThrow(/package 'ZX'/);
    const b = setup({ write: writeAnswer({ name: 'ZOTHER' }) });
    await expect(call('Custom_NovaViewWrite', createArgs, b.ctx)).rejects.toThrow(/answer is for VIEW ZOTHER/);
    const c = setup({ write: writeAnswer({ transport: 'DEVK900002' }) });
    await expect(call('Custom_NovaViewWrite', createArgs, c.ctx)).rejects.toThrow(/reports package/);
  });

  it('marks refused, failed and not-activated outcomes as errors', async () => {
    const refused = setup({
      write: writeAnswer({
        outcome: 'refused',
        package: undefined,
        messages: [{ severity: 'E', text: 'switched off' }],
      }),
    });
    const r1 = await call('Custom_NovaViewWrite', createArgs, refused.ctx);
    expect(r1.isError).toBe(true);
    const inactive = setup({ write: writeAnswer({ activation: 'failed' }) });
    expect((await call('Custom_NovaViewWrite', createArgs, inactive.ctx)).isError).toBe(true);
  });

  it('turns a 4xx service refusal into a readable error', async () => {
    const { ctx } = setup();
    ctx.http.post = async () => {
      throw new AdtApiError(
        'bad',
        409,
        '/x',
        JSON.stringify({ ...env(), error: 'client 100 is not a development client' }),
      );
    };
    await expect(call('Custom_NovaViewWrite', createArgs, ctx)).rejects.toThrow(
      /service refused the request: client 100/,
    );
  });
});

describe('nova-object-writer: write (update)', () => {
  const fp = viewFingerprint(definition);
  const updateArgs = {
    operation: 'update',
    name: 'ZV_ORDERS',
    package: 'ZMIG',
    transport: 'DEVK900001',
    expectedFingerprint: fp,
    changes: { description: 'Adjusted for S/4HANA' },
  };
  const existing = { [metadataUrl('ZV_ORDERS')]: 'ZMIG' };

  it('applies only the given sections to the current definition', async () => {
    const { ctx } = setup({ packages: existing, read: readAnswer(), write: writeAnswer({ outcome: 'updated' }) });
    const r = out(await call('Custom_NovaViewWrite', updateArgs, ctx));
    expect(r).toMatchObject({
      outcome: 'updated',
      fingerprint: viewFingerprint({ ...definition, description: 'Adjusted for S/4HANA' }),
    });
    const body = JSON.parse(ctx.httpCalls.find((c) => c.method === 'POST')?.body ?? '');
    expect(body.description).toBe('Adjusted for S/4HANA');
    expect(body.fields).toHaveLength(4);
    expect(body.joins).toHaveLength(2);
  });

  it('sends the service version token so the service re-checks it before writing', async () => {
    const { ctx } = setup({ packages: existing, read: readAnswer(), write: writeAnswer({ outcome: 'updated' }) });
    await call('Custom_NovaViewWrite', updateArgs, ctx);
    const body = JSON.parse(ctx.httpCalls.find((c) => c.method === 'POST')?.body ?? '');
    expect(body.expectedVersion).toBe('20261217101500A');
  });

  it('refuses a view with an inactive version, or without a version token', async () => {
    const inactive = setup({
      packages: existing,
      read: readAnswer(definition, 'ZMIG', { activationState: 'active_with_inactive_version' }),
      write: writeAnswer({ outcome: 'updated' }),
    });
    await expect(call('Custom_NovaViewWrite', updateArgs, inactive.ctx)).rejects.toThrow(/inactive version/);
    const noToken = setup({
      packages: existing,
      read: readAnswer(definition, 'ZMIG', { versionToken: undefined }),
      write: writeAnswer({ outcome: 'updated' }),
    });
    await expect(call('Custom_NovaViewWrite', updateArgs, noToken.ctx)).rejects.toThrow(/no version token/);
    expect(noToken.ctx.httpCalls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('refuses an update of a switched-off kind right after the read', async () => {
    const { ctx } = setup({ packages: existing, read: readAnswer(), write: writeAnswer({ outcome: 'updated' }) });
    await expect(
      call('Custom_NovaViewWrite', updateArgs, ctx, { ...ON, enabledKinds: ['VIEW_MAINTENANCE'] }),
    ).rejects.toThrow(/VIEW_DATABASE writes are switched off/);
  });

  it('refuses when the view changed since it was read (lost-update guard)', async () => {
    const changed = { ...definition, description: 'Changed by someone else' };
    const { ctx } = setup({
      packages: existing,
      read: readAnswer(changed),
      write: writeAnswer({ outcome: 'updated' }),
    });
    await expect(call('Custom_NovaViewWrite', updateArgs, ctx)).rejects.toThrow(/fingerprint mismatch/);
    expect(ctx.httpCalls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('refuses a missing view, a moved view and an inconsistent result', async () => {
    const missing = setup({ read: readAnswer(), write: writeAnswer({}) });
    await expect(call('Custom_NovaViewWrite', updateArgs, missing.ctx)).rejects.toThrow(/does not exist/);
    const moved = setup({
      packages: { [metadataUrl('ZV_ORDERS')]: 'ZOTHER' },
      read: readAnswer(),
      write: writeAnswer({}),
    });
    await expect(call('Custom_NovaViewWrite', updateArgs, moved.ctx)).rejects.toThrow(/is in package ZOTHER/);
    const broken = setup({ packages: existing, read: readAnswer(), write: writeAnswer({}) });
    await expect(call('Custom_NovaViewWrite', { ...updateArgs, changes: { joins: [] } }, broken.ctx)).rejects.toThrow(
      /needs join conditions/,
    );
  });
});
