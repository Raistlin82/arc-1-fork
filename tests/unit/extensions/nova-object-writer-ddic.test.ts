import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, type NovaObjectWriterConfig } from '../../../src/extensions/nova-object-writer/config.js';
import {
  CONTRACT_VERSION,
  SERVICE_ID,
  type ViewDefinition,
  viewDefinition,
  viewFingerprint,
} from '../../../src/extensions/nova-object-writer/contract.js';
import {
  DDIC_TABLES,
  readViewFromDdic,
  unquoteConstant,
} from '../../../src/extensions/nova-object-writer/ddic-reader.js';
import { createNovaObjectWriterTools } from '../../../src/extensions/nova-object-writer/tools.js';
import type { PluginDataReader, PluginTableQuery, ToolContext } from '../../../src/public/index.js';
import { createMockToolContext } from '../../../src/public/testing.js';

type Rows = Record<string, Record<string, string>[]>;

/** DDIC rows of a maintenance view ZV_ORDERS as data preview would return them (shuffled order). */
function ddicRows(extra: Partial<Rows> = {}): Rows {
  return {
    DD25L: [
      { VIEWNAME: 'ZV_ORDERS', AS4LOCAL: 'A', VIEWCLASS: 'C', VIEWGRANT: '', ROOTTAB: 'ZORDER', CUSTOMAUTH: 'C' },
    ],
    TADIR: [{ DEVCLASS: 'ZMIG' }],
    DD25T: [
      { DDLANGUAGE: 'D', DDTEXT: 'Aufträge' },
      { DDLANGUAGE: 'E', DDTEXT: 'Orders with items' },
    ],
    DD26S: [
      { TABNAME: 'ZITEM', TABPOS: '0002', FORTABNAME: '', FORFIELD: '' },
      { TABNAME: 'ZORDER', TABPOS: '0001', FORTABNAME: '', FORFIELD: '' },
    ],
    DD27S: [
      {
        OBJPOS: '0003',
        VIEWFIELD: 'AMOUNT',
        TABNAME: 'ZITEM',
        FIELDNAME: 'AMOUNT',
        KEYFLAG: '',
        ROLLNAMEVI: 'ZAMOUNT',
        RDONLY: 'R',
      },
      {
        OBJPOS: '0001',
        VIEWFIELD: 'MANDT',
        TABNAME: 'ZORDER',
        FIELDNAME: 'MANDT',
        KEYFLAG: 'X',
        ROLLNAMEVI: '',
        RDONLY: '',
      },
      {
        OBJPOS: '0002',
        VIEWFIELD: 'ORDER_ID',
        TABNAME: 'ZORDER',
        FIELDNAME: 'ORDER_ID',
        KEYFLAG: 'X',
        ROLLNAMEVI: '',
        RDONLY: '',
      },
    ],
    DD28J: [
      { POSITION: '0001', LTAB: 'ZORDER', LFIELD: 'ORDER_ID', OPERATOR: 'EQ', RTAB: 'ZITEM', RFIELD: 'ORDER_ID' },
    ],
    DD28S: [
      {
        POSITION: '0002',
        TABNAME: 'ZITEM',
        FIELDNAME: 'STATUS',
        OPERATOR: 'NE',
        CONSTANTS: "'X'",
        AND_OR: '',
        NEGATION: '',
      },
      {
        POSITION: '0001',
        TABNAME: 'ZITEM',
        FIELDNAME: 'TYPE',
        OPERATOR: 'EQ',
        CONSTANTS: "'A'",
        AND_OR: 'OR',
        NEGATION: '',
      },
    ],
    ...extra,
  } as Rows;
}

/** The same view as the service would return it (canonical JSON from DDIF_VIEW_GET). */
const serviceDefinition: ViewDefinition = viewDefinition.parse({
  kind: 'VIEW_MAINTENANCE',
  description: 'Orders with items',
  maintenanceStatus: 'read_change',
  deliveryClass: 'C',
  baseTables: ['ZORDER', 'ZITEM'],
  fields: [
    { name: 'MANDT', table: 'ZORDER', field: 'MANDT', key: true },
    { name: 'ORDER_ID', table: 'ZORDER', field: 'ORDER_ID', key: true },
    { name: 'AMOUNT', table: 'ZITEM', field: 'AMOUNT', dataElement: 'ZAMOUNT', maintenanceFlag: 'R' },
  ],
  joins: [{ leftTable: 'ZORDER', leftField: 'ORDER_ID', rightTable: 'ZITEM', rightField: 'ORDER_ID' }],
  selections: [
    { table: 'ZITEM', field: 'TYPE', operator: 'EQ', value: 'A', connector: 'OR' },
    { table: 'ZITEM', field: 'STATUS', operator: 'NE', value: 'X', connector: 'AND' },
  ],
});

function reader(rows: Rows) {
  const calls: Array<{ table: string; query: PluginTableQuery }> = [];
  const data: PluginDataReader = {
    tableQuery: vi.fn(async (table: string, query: PluginTableQuery) => {
      calls.push({ table, query });
      return { columns: query.columns, rows: rows[table] ?? [] };
    }),
  };
  return { data, calls };
}

describe('nova-object-writer: DDIC-table read', () => {
  it('produces the same canonical definition and fingerprint as the service read', async () => {
    const { data } = reader(ddicRows());
    const r = await readViewFromDdic(data, 'ZV_ORDERS', 'E');
    expect(r).toMatchObject({ exists: true, package: 'ZMIG', activationState: 'active' });
    expect(r.definition).toEqual(serviceDefinition);
    expect(viewFingerprint(r.definition as ViewDefinition)).toBe(viewFingerprint(serviceDefinition));
    expect(r.problems).toEqual([]);
  });

  it('reads only allowlisted tables, with explicit columns and equality on the one view', async () => {
    const { data, calls } = reader(ddicRows());
    await readViewFromDdic(data, 'ZV_ORDERS', 'E');
    for (const { table, query } of calls) {
      expect(DDIC_TABLES).toContain(table);
      expect(query.columns.length).toBeGreaterThan(0);
      for (const w of query.where ?? []) {
        expect(w.op).toBe('=');
        expect(['ZV_ORDERS', 'A', 'R3TR', 'VIEW']).toContain(w.value);
      }
    }
    expect(new Set(calls.map((c) => c.table))).toEqual(new Set(DDIC_TABLES));
  });

  it('reports an absent view, an inactive-only view and an inactive version', async () => {
    expect((await readViewFromDdic(reader({ DD25L: [] }).data, 'ZV_X', 'E')).exists).toBe(false);
    const onlyInactive = await readViewFromDdic(
      reader({ DD25L: [{ AS4LOCAL: 'N', VIEWCLASS: 'D' }] }).data,
      'ZV_X',
      'E',
    );
    expect(onlyInactive).toMatchObject({
      exists: true,
      activationState: 'inactive',
      mappingProblems: ['only an inactive version exists'],
    });
    expect(onlyInactive.definition).toBeUndefined();
    const both = ddicRows();
    both.DD25L = [...both.DD25L, { ...both.DD25L[0], AS4LOCAL: 'N' }];
    const pending = await readViewFromDdic(reader(both).data, 'ZV_ORDERS', 'E');
    expect(pending.activationState).toBe('active_with_inactive_version');
    // Not comparable with the service read (which returns the newest version): no definition.
    expect(pending.definition).toBeUndefined();
  });

  it('fails closed (no definition, no fingerprint) on anything it cannot map faithfully', async () => {
    const help = await readViewFromDdic(
      reader(ddicRows({ DD25L: [{ AS4LOCAL: 'A', VIEWCLASS: 'H' }] })).data,
      'ZV',
      'E',
    );
    expect(help).toMatchObject({ exists: true });
    expect(help.definition).toBeUndefined();
    expect(help.mappingProblems.join(' ')).toMatch(/view class 'H' is not supported/);
    const rows = ddicRows({ DD28J: [] });
    rows.DD26S = rows.DD26S.map((t) =>
      t.TABNAME === 'ZITEM' ? { ...t, FORTABNAME: 'ZORDER', FORFIELD: 'ORDER_ID' } : t,
    );
    rows.DD28S = [{ ...rows.DD28S[0], NEGATION: 'X' }];
    const r = await readViewFromDdic(reader(rows).data, 'ZV_ORDERS', 'E');
    expect(r.definition).toBeUndefined();
    expect(r.mappingProblems.join(' ')).toMatch(/negation is not supported/);
    expect(r.mappingProblems.join(' ')).toMatch(/foreign-key relations/);
    const op = ddicRows();
    op.DD28S = [{ ...op.DD28S[0], OPERATOR: 'BT' }];
    expect((await readViewFromDdic(reader(op).data, 'ZV_ORDERS', 'E')).definition).toBeUndefined();
    const many = ddicRows();
    many.DD27S = Array.from({ length: 400 }, (_, i) => ({ ...many.DD27S[1], OBJPOS: String(i), VIEWFIELD: `F${i}` }));
    const truncated = await readViewFromDdic(reader(many).data, 'ZV_ORDERS', 'E');
    expect(truncated.definition).toBeUndefined();
    expect(truncated.mappingProblems.join(' ')).toMatch(/400 rows or more/);
  });

  it('unescapes doubled quotes like the service, and never falls back to another language', async () => {
    expect(unquoteConstant("'O''BRIEN'")).toBe("O'BRIEN");
    expect(unquoteConstant("'A'")).toBe('A');
    expect(unquoteConstant('X')).toBe('X');
    const rows = ddicRows({ DD25T: [{ DDLANGUAGE: 'D', DDTEXT: 'Aufträge' }] });
    const r = await readViewFromDdic(reader(rows).data, 'ZV_ORDERS', 'E');
    expect(r.definition?.description).toBe('');
    const iso = ddicRows({ DD25T: [{ DDLANGUAGE: 'EN', DDTEXT: 'Orders with items' }] });
    expect((await readViewFromDdic(reader(iso).data, 'ZV_ORDERS', 'E')).definition?.description).toBe(
      'Orders with items',
    );
  });

  it('the tool is off by default, needs ctx.data, and declares data scope', async () => {
    const ON: NovaObjectWriterConfig = { ...DEFAULT_CONFIG, ddicRead: true };
    const off = createNovaObjectWriterTools(DEFAULT_CONFIG).find((t) => t.name === 'Custom_NovaViewReadDdic');
    const on = createNovaObjectWriterTools(ON).find((t) => t.name === 'Custom_NovaViewReadDdic');
    if (!off || !on) throw new Error('missing tool');
    expect(on.policy.scope).toBe('data');
    const { data } = reader(ddicRows());
    await expect(off.handler({ name: 'ZV_ORDERS', language: 'E' }, createMockToolContext({ data }))).rejects.toThrow(
      /switched off/,
    );
    await expect(on.handler({ name: 'ZV_ORDERS', language: 'E' }, createMockToolContext())).rejects.toThrow(
      /ctx\.data/,
    );
    const ctx = createMockToolContext({ data });
    const out = JSON.parse((await on.handler(on.schema.parse({ name: 'zv_orders' }), ctx)).content[0].text);
    expect(out).toMatchObject({ source: 'ddic', exists: true, fingerprint: viewFingerprint(serviceDefinition) });
    expect(ctx.httpCalls).toEqual([]);
  });

  it('gives the same fingerprint as Custom_NovaViewRead on the service answer', async () => {
    const read = createNovaObjectWriterTools(DEFAULT_CONFIG).find((t) => t.name === 'Custom_NovaViewRead');
    if (!read) throw new Error('missing tool');
    const ctx = createMockToolContext({
      responses: {
        [`${DEFAULT_CONFIG.servicePath}/view?name=ZV_ORDERS`]: JSON.stringify({
          service: SERVICE_ID,
          contractVersion: CONTRACT_VERSION,
          servicePackage: '$ZNOVA',
          result: {
            name: 'ZV_ORDERS',
            exists: true,
            package: 'ZMIG',
            activationState: 'active',
            definition: serviceDefinition,
          },
        }),
      },
      client: { resolveObjectPackage: async () => '$ZNOVA' } as unknown as ToolContext['client'],
    });
    const out = JSON.parse((await read.handler({ name: 'ZV_ORDERS' }, ctx)).content[0].text);
    const { data } = reader(ddicRows());
    const ddic = await readViewFromDdic(data, 'ZV_ORDERS', 'E');
    expect(out.fingerprint).toBe(viewFingerprint(ddic.definition as ViewDefinition));
  });
});
