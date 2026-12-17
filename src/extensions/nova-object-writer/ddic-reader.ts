// nova-object-writer extension — read a classic DDIC view from the DDIC tables, without any ABAP on
// the system (product-owner decision 17 December 2026: ECC gets no Nova service).
//
// It produces the SAME canonical definition and fingerprint as Custom_NovaViewRead (service,
// DDIF_VIEW_GET), so the three-way merge is identical for ECC and S/4HANA. It reads only the tables in
// DDIC_TABLES, only through ctx.data (core TABLE_QUERY: SAP_ALLOW_PLUGIN_DATA_READ,
// SAP_ALLOW_DATA_PREVIEW, SAP_BLOCKED_DATA_SOURCES, data scope, response limits), only with equality
// conditions on the one view name. Column names and stored value formats: VERIFY LIVE on ECC (FEAT-107).

import type { PluginDataReader } from '../../public/index.js';
import { canonicalView, type ViewDefinition, viewProblems } from './contract.js';

/** The only tables this module may read (fixed allowlist, checked on every call). */
export const DDIC_TABLES = ['DD25L', 'DD25T', 'DD26S', 'DD27S', 'DD28J', 'DD28S', 'TADIR'] as const;
type DdicTable = (typeof DDIC_TABLES)[number];

/** Row cap per table; a view has at most 10 basis tables, 200 fields and 50 conditions in the contract. */
const MAX_ROWS = 400;

export interface DdicReadResult {
  exists: boolean;
  package?: string;
  activationState?: 'active' | 'inactive' | 'active_with_inactive_version';
  /** Present only when the mapping is complete and faithful; otherwise see `mappingProblems`. */
  definition?: ViewDefinition;
  /** Why no definition is returned (fail-closed): truncation, negation, unsupported operator or class,
   *  unmapped joins, a pending inactive version. A partial definition would mislead the merge. */
  mappingProblems: string[];
  /** Consistency problems of a complete definition (as from Custom_NovaViewRead). */
  problems: string[];
  /** Tables read, for the audit trail of the answer. */
  tablesRead: DdicTable[];
}

const KIND_BY_CLASS: Record<string, ViewDefinition['kind']> = {
  D: 'VIEW_DATABASE',
  P: 'VIEW_PROJECTION',
  C: 'VIEW_MAINTENANCE',
};
const STATUS_BY_GRANT: Record<string, ViewDefinition['maintenanceStatus']> = {
  R: 'read_only',
  U: 'read_change_restricted',
  '': 'read_change',
};
const OPERATORS = new Set(['EQ', 'NE', 'GT', 'GE', 'LT', 'LE', 'LIKE', 'NOT LIKE']);
const DELIVERY_CLASSES = new Set(['A', 'C', 'L', 'G', 'E', 'S', 'W']);

const val = (row: Record<string, string>, col: string): string => (row[col] ?? row[col.toLowerCase()] ?? '').trim();
const num = (row: Record<string, string>, col: string): number => Number.parseInt(val(row, col), 10) || 0;

/** `'O''BRIEN'` → `O'BRIEN`: strip the outer quotes, then unescape doubled quotes (same as the service). */
export function unquoteConstant(stored: string): string {
  const inner = /^'(.*)'$/s.exec(stored)?.[1] ?? stored;
  return inner.replace(/''/g, "'");
}

/** Read one view from the DDIC tables and map it to the canonical format. */
export async function readViewFromDdic(
  data: PluginDataReader,
  name: string,
  language: string,
): Promise<DdicReadResult> {
  const tablesRead: DdicTable[] = [];
  const mappingProblems: string[] = [];
  const read = async (
    table: DdicTable,
    columns: string[],
    where: Array<{ field: string; value: string }>,
  ): Promise<Record<string, string>[]> => {
    if (!(DDIC_TABLES as readonly string[]).includes(table))
      throw new Error(`nova-object-writer: table ${table} is not allowed.`);
    tablesRead.push(table);
    const res = await data.tableQuery(table, {
      columns,
      where: where.map((w) => ({ field: w.field, op: '=', value: w.value })),
      maxRows: MAX_ROWS,
    });
    if (res.rows.length >= MAX_ROWS) mappingProblems.push(`${table}: ${MAX_ROWS} rows or more; definition incomplete.`);
    return res.rows;
  };

  const header = await read(
    'DD25L',
    ['VIEWNAME', 'AS4LOCAL', 'VIEWCLASS', 'VIEWGRANT', 'ROOTTAB', 'CUSTOMAUTH'],
    [{ field: 'VIEWNAME', value: name }],
  );
  const active = header.find((r) => val(r, 'AS4LOCAL') === 'A');
  if (!active) {
    if (header.length === 0) return { exists: false, mappingProblems, problems: [], tablesRead };
    return {
      exists: true,
      activationState: 'inactive',
      mappingProblems: [...mappingProblems, 'only an inactive version exists'],
      problems: [],
      tablesRead,
    };
  }
  const activationState = header.some((r) => val(r, 'AS4LOCAL') !== 'A') ? 'active_with_inactive_version' : 'active';
  if (activationState !== 'active') {
    // The service read returns the newest (inactive) version: no comparable active definition.
    mappingProblems.push('an inactive version is pending; activate or discard it, then read again');
  }
  const tadir = await read(
    'TADIR',
    ['DEVCLASS'],
    [
      { field: 'PGMID', value: 'R3TR' },
      { field: 'OBJECT', value: 'VIEW' },
      { field: 'OBJ_NAME', value: name },
    ],
  );
  const pkg = tadir[0] ? val(tadir[0], 'DEVCLASS') : undefined;

  const viewClass = val(active, 'VIEWCLASS');
  const kind = KIND_BY_CLASS[viewClass];
  if (!kind) {
    return {
      exists: true,
      ...(pkg ? { package: pkg } : {}),
      activationState,
      mappingProblems: [
        ...mappingProblems,
        `view class '${viewClass}' is not supported (database, projection and maintenance views only)`,
      ],
      problems: [],
      tablesRead,
    };
  }

  const activeOnly = [{ field: 'AS4LOCAL', value: 'A' }];
  const texts = await read('DD25T', ['DDLANGUAGE', 'DDTEXT'], [{ field: 'VIEWNAME', value: name }, ...activeOnly]);
  const wanted = language.toUpperCase();
  // VERIFY LIVE: data preview may show the 1-character language key or its 2-character ISO form.
  // No fallback to another language: the service reads the text in its logon language, so a
  // different language here would change the fingerprint.
  const text =
    texts.find((r) => val(r, 'DDLANGUAGE').toUpperCase() === wanted) ??
    texts.find((r) => val(r, 'DDLANGUAGE').toUpperCase().slice(0, 1) === wanted.slice(0, 1));
  const description = text ? val(text, 'DDTEXT') : '';

  const tables = await read(
    'DD26S',
    ['TABNAME', 'TABPOS', 'FORTABNAME', 'FORFIELD'],
    [{ field: 'VIEWNAME', value: name }, ...activeOnly],
  );
  tables.sort((a, b) => num(a, 'TABPOS') - num(b, 'TABPOS'));

  const fieldRows = await read(
    'DD27S',
    ['OBJPOS', 'VIEWFIELD', 'TABNAME', 'FIELDNAME', 'KEYFLAG', 'ROLLNAMEVI', 'RDONLY'],
    [{ field: 'VIEWNAME', value: name }, ...activeOnly],
  );
  fieldRows.sort((a, b) => num(a, 'OBJPOS') - num(b, 'OBJPOS'));

  const joinRows = await read(
    'DD28J',
    ['POSITION', 'LTAB', 'LFIELD', 'OPERATOR', 'RTAB', 'RFIELD'],
    [{ field: 'VIEWNAME', value: name }, ...activeOnly],
  );
  joinRows.sort((a, b) => num(a, 'POSITION') - num(b, 'POSITION'));

  const condRows = await read(
    'DD28S',
    ['POSITION', 'TABNAME', 'FIELDNAME', 'OPERATOR', 'CONSTANTS', 'AND_OR', 'NEGATION'],
    [{ field: 'CONDNAME', value: name }, ...activeOnly],
  );
  condRows.sort((a, b) => num(a, 'POSITION') - num(b, 'POSITION'));

  if (kind === 'VIEW_MAINTENANCE' && joinRows.length === 0 && tables.some((t) => val(t, 'FORTABNAME'))) {
    mappingProblems.push('maintenance-view joins are held as foreign-key relations (DD26S) and are not mapped.');
  }

  const selections: ViewDefinition['selections'] = [];
  for (const r of condRows) {
    const operator = val(r, 'OPERATOR').toUpperCase();
    if (val(r, 'NEGATION')) {
      mappingProblems.push(`condition on ${val(r, 'FIELDNAME')}: negation is not supported.`);
      continue;
    }
    if (!OPERATORS.has(operator)) {
      mappingProblems.push(`condition on ${val(r, 'FIELDNAME')}: operator '${operator}' is not supported.`);
      continue;
    }
    selections.push({
      table: val(r, 'TABNAME'),
      field: val(r, 'FIELDNAME'),
      operator: operator as ViewDefinition['selections'][number]['operator'],
      value: unquoteConstant(val(r, 'CONSTANTS')),
      connector: val(r, 'AND_OR').toUpperCase() === 'OR' ? 'OR' : 'AND',
    });
  }

  const deliveryClass = val(active, 'CUSTOMAUTH');
  const raw: ViewDefinition = {
    kind,
    description,
    maintenanceStatus: STATUS_BY_GRANT[val(active, 'VIEWGRANT')] ?? 'read_change',
    ...(kind === 'VIEW_MAINTENANCE' && DELIVERY_CLASSES.has(deliveryClass)
      ? { deliveryClass: deliveryClass as NonNullable<ViewDefinition['deliveryClass']> }
      : {}),
    baseTables: tables.map((t) => val(t, 'TABNAME')),
    fields: fieldRows.map((f) => {
      const flag = val(f, 'RDONLY');
      const dataElement = val(f, 'ROLLNAMEVI');
      return {
        name: val(f, 'VIEWFIELD'),
        table: val(f, 'TABNAME'),
        field: val(f, 'FIELDNAME'),
        key: val(f, 'KEYFLAG') === 'X',
        ...(dataElement ? { dataElement } : {}),
        ...(flag === 'R' || flag === 'S' || flag === 'H' ? { maintenanceFlag: flag } : {}),
      };
    }),
    joins: joinRows.map((j) => ({
      leftTable: val(j, 'LTAB'),
      leftField: val(j, 'LFIELD'),
      rightTable: val(j, 'RTAB'),
      rightField: val(j, 'RFIELD'),
    })),
    selections,
  };
  if (mappingProblems.length > 0) {
    // Fail closed: a partial definition would read as "ECC removed it" in the merge.
    return {
      exists: true,
      ...(pkg ? { package: pkg } : {}),
      activationState,
      mappingProblems,
      problems: [],
      tablesRead,
    };
  }
  const definition = canonicalView(raw);
  return {
    exists: true,
    ...(pkg ? { package: pkg } : {}),
    activationState,
    definition,
    mappingProblems,
    problems: viewProblems(definition),
    tablesRead,
  };
}
