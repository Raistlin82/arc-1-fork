// nova-object-writer extension — wire contract with the Nova ABAP service (contract version 1).
//
// Requests are built only from the validated fields below; the service refuses any other key.
// Answers are validated here; an answer that does not match the expected service/contract version
// is refused, never forwarded verbatim. The matching ABAP source is docs/extensions/nova-object-writer/abap/.
// Every SAP-side mapping (function-module parameters, domain values) is marked "verify live" there.

import { z } from 'zod';

export const SERVICE_ID = 'nova-object-writer';
export const CONTRACT_VERSION = 1;
/** Largest service answer the extension parses (bytes of the JSON body). */
export const MAX_RESPONSE_BYTES = 256 * 1024;

// ── Names ────────────────────────────────────────────────────────────────────────────────────────
// Repository names the extension accepts: upper case letters, digits, underscore, optionally one
// leading /NAMESPACE/. Length limits are those of the SAP tables (TSTC-TCODE 20, DD25L-VIEWNAME 16).
// No transforms here: the schema is also the JSON Schema the model sees. The handler upper-cases.
const REPO_NAME = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^(?:\/[A-Za-z0-9_]{1,8}\/)?[A-Za-z0-9_]+$/, 'letters, digits, _ and one /NAMESPACE/ only');

export const transactionCode = REPO_NAME(20);
export const viewName = REPO_NAME(16);
export const packageName = REPO_NAME(30);
export const programName = REPO_NAME(40);
export const tableName = REPO_NAME(30);
export const fieldName = z.string().regex(/^[A-Za-z0-9_/]{1,30}$/, 'field names: letters, digits, _ and /');
export const transportRequest = z.string().regex(/^[A-Za-z0-9]{3}[Kk][0-9]{6}$/, 'a transport request like DEVK900123');
const shortText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}]*$/u, 'no control characters');

/**
 * Customer namespace check (the extension never creates or changes an SAP object): Z or Y names, or
 * names in one of the configured customer namespaces. SAP's own namespaces are refused at config time.
 */
export function isCustomerName(name: string, namespaces: readonly string[]): boolean {
  if (name.startsWith('/')) return namespaces.some((ns) => name.startsWith(ns) && name.length > ns.length);
  return /^[ZY]/.test(name);
}

// ── Transactions (SE93 kinds) ─────────────────────────────────────────────────────────────────────
const guiSupport = z
  .object({ html: z.boolean().optional(), java: z.boolean().optional(), windows: z.boolean().optional() })
  .strict()
  .optional();

const tranCommon = {
  name: transactionCode.describe('Transaction code to create (customer namespace: Z, Y or /NAMESPACE/).'),
  description: shortText(36).describe('Short text (TSTCT, at most 36 characters).'),
  package: packageName.describe('Transportable customer package of the new transaction.'),
  transport: transportRequest.describe('Modifiable workbench request that records the new transaction.'),
  guiSupport,
};

export const transactionInput = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('TRAN_REPORT'),
      ...tranCommon,
      program: programName.describe('Executable report started by the transaction.'),
      screen: z
        .string()
        .regex(/^[0-9]{1,4}$/)
        .default('1000')
        .describe('Selection screen number (default 1000).'),
      reportVariant: z
        .string()
        .regex(/^[A-Za-z0-9_&]{1,14}$/)
        .optional()
        .describe('Optional report variant (RSVAR-VARIANT, at most 14 characters).'),
    })
    .strict(),
  z
    .object({
      kind: z.literal('TRAN_DIALOG'),
      ...tranCommon,
      program: programName.describe('Module pool or program with the initial screen.'),
      screen: z
        .string()
        .regex(/^[0-9]{1,4}$/)
        .describe('Initial screen number.'),
    })
    .strict(),
  z
    .object({
      kind: z.literal('TRAN_PARAMETER'),
      ...tranCommon,
      parentTransaction: transactionCode.describe('Called transaction, e.g. SM30 for a view-maintenance transaction.'),
      skipFirstScreen: z.boolean().default(true),
      parameters: z
        .array(
          z
            .object({
              field: z.string().regex(/^[A-Za-z0-9_\-/]{1,61}$/),
              value: z
                .string()
                .max(132)
                .regex(/^[^\p{Cc}]*$/u),
            })
            .strict(),
        )
        .min(1)
        .max(20)
        .describe('Screen-field defaults of the called transaction, e.g. VIEWNAME=ZV_MY_VIEW and UPDATE=X.'),
    })
    .strict(),
  z
    .object({
      kind: z.literal('TRAN_VARIANT'),
      ...tranCommon,
      parentTransaction: transactionCode.describe('Transaction the variant applies to.'),
      transactionVariant: z
        .string()
        .regex(/^[A-Za-z0-9_/]{1,30}$/)
        .describe('Existing transaction variant (SHD0) to use.'),
    })
    .strict(),
]);
export type TransactionInput = z.infer<typeof transactionInput>;

// ── DDIC views (SE11 definition only; the SE54 maintenance dialog is never generated) ───────────────
const selectionValue = z
  .string()
  .max(30)
  .regex(/^[A-Za-z0-9 _.\-*%+:]*$/, 'constant values: letters, digits, space and _ . - * % + : only (no quotes)');

export const viewInput = z
  .object({
    operation: z.enum(['create', 'update']).describe("'create' a new view or 'update' (replace) an existing one."),
    kind: z.enum(['VIEW_DATABASE', 'VIEW_PROJECTION', 'VIEW_MAINTENANCE']),
    name: viewName.describe('DDIC view name (customer namespace, at most 16 characters).'),
    description: shortText(60).describe('Short text (DD25T, at most 60 characters).'),
    package: packageName.describe('Transportable customer package; for update it must be the view’s real package.'),
    transport: transportRequest.describe('Modifiable workbench request that records the view.'),
    maintenanceStatus: z
      .enum(['read_only', 'read_change', 'read_change_restricted'])
      .optional()
      .describe('Maintenance status of the view (DD25L-VIEWGRANT).'),
    deliveryClass: z
      .enum(['A', 'C', 'L', 'G', 'E', 'S', 'W'])
      .optional()
      .describe('Delivery class (maintenance views only).'),
    baseTables: z.array(tableName).min(1).max(10).describe('Basis tables, primary table first.'),
    fields: z
      .array(
        z
          .object({
            name: fieldName.describe('View field name.'),
            table: tableName,
            field: fieldName.describe('Field of the basis table.'),
            key: z.boolean().default(false),
          })
          .strict(),
      )
      .min(1)
      .max(200),
    joins: z
      .array(
        z.object({ leftTable: tableName, leftField: fieldName, rightTable: tableName, rightField: fieldName }).strict(),
      )
      .max(50)
      .default([]),
    selections: z
      .array(
        z
          .object({
            table: tableName,
            field: fieldName,
            operator: z.enum(['EQ', 'NE', 'GT', 'GE', 'LT', 'LE', 'LIKE', 'NOT LIKE']),
            value: selectionValue,
            connector: z.enum(['AND', 'OR']).default('AND').describe('Connector to the NEXT condition.'),
          })
          .strict(),
      )
      .max(50)
      .default([]),
  })
  .strict();
export type ViewInput = z.infer<typeof viewInput>;

const up = (s: string): string => s.trim().toUpperCase();

/** Upper-case every repository name of a transaction request (descriptions and values stay as given). */
export function normalizeTransaction(t: TransactionInput): TransactionInput {
  const base = { ...t, name: up(t.name), package: up(t.package), transport: up(t.transport) };
  switch (base.kind) {
    case 'TRAN_REPORT':
      return {
        ...base,
        program: up(base.program),
        ...(base.reportVariant ? { reportVariant: up(base.reportVariant) } : {}),
      };
    case 'TRAN_DIALOG':
      return { ...base, program: up(base.program) };
    case 'TRAN_PARAMETER':
      return {
        ...base,
        parentTransaction: up(base.parentTransaction),
        parameters: base.parameters.map((p) => ({ field: up(p.field), value: p.value })),
      };
    case 'TRAN_VARIANT':
      return {
        ...base,
        parentTransaction: up(base.parentTransaction),
        transactionVariant: up(base.transactionVariant),
      };
  }
}

/**
 * Upper-case every repository name of a view request and check the definition's consistency (SAP's
 * table-view rules the extension can check without the system). Throws one error listing all problems.
 */
export function normalizeView(raw: ViewInput): ViewInput {
  const v: ViewInput = {
    ...raw,
    name: up(raw.name),
    package: up(raw.package),
    transport: up(raw.transport),
    baseTables: raw.baseTables.map(up),
    fields: raw.fields.map((f) => ({ ...f, name: up(f.name), table: up(f.table), field: up(f.field) })),
    joins: raw.joins.map((j) => ({
      leftTable: up(j.leftTable),
      leftField: up(j.leftField),
      rightTable: up(j.rightTable),
      rightField: up(j.rightField),
    })),
    selections: raw.selections.map((s) => ({ ...s, table: up(s.table), field: up(s.field) })),
  };
  const problems: string[] = [];
  const tables = new Set(v.baseTables);
  if (tables.size !== v.baseTables.length) problems.push('baseTables has duplicates.');
  if (v.kind === 'VIEW_PROJECTION' && (v.baseTables.length !== 1 || v.joins.length > 0)) {
    problems.push('A projection view has exactly one basis table and no joins.');
  }
  if (v.kind === 'VIEW_DATABASE' && v.baseTables.length > 1 && v.joins.length === 0) {
    problems.push('A database view over several tables needs join conditions.');
  }
  const names = new Set<string>();
  for (const f of v.fields) {
    if (!tables.has(f.table)) problems.push(`Field ${f.name}: table ${f.table} is not a basis table.`);
    if (names.has(f.name)) problems.push(`Duplicate view field ${f.name}.`);
    names.add(f.name);
  }
  for (const j of v.joins) {
    if (!tables.has(j.leftTable) || !tables.has(j.rightTable)) {
      problems.push(`Join ${j.leftTable}-${j.rightTable}: both tables must be basis tables.`);
    }
  }
  for (const s of v.selections) {
    if (!tables.has(s.table)) problems.push(`Selection on ${s.table}: not a basis table.`);
  }
  // Key fields must come first (SAP rule for table views).
  const firstNonKey = v.fields.findIndex((f) => !f.key);
  if (firstNonKey >= 0 && v.fields.slice(firstNonKey).some((f) => f.key)) {
    problems.push('Key fields must be listed before all non-key fields.');
  }
  if (!v.fields.some((f) => f.key)) problems.push('At least one key field is required.');
  if (v.deliveryClass && v.kind !== 'VIEW_MAINTENANCE')
    problems.push('deliveryClass applies to maintenance views only.');
  if (problems.length > 0) throw new Error(`nova-object-writer: invalid view definition: ${problems.join(' ')}`);
  return v;
}

// ── Answers ──────────────────────────────────────────────────────────────────────────────────────
const message = z.object({ severity: z.enum(['S', 'I', 'W', 'E', 'A']), text: z.string().max(500) }).strict();

export const writeResponseSchema = z.object({
  service: z.literal(SERVICE_ID),
  contractVersion: z.literal(CONTRACT_VERSION),
  // Package of the service's own handler class (TADIR), compared with the configured local package.
  servicePackage: z.string().max(30),
  result: z.object({
    objectType: z.enum(['TRAN', 'VIEW']),
    name: z.string().max(30),
    kind: z.string().max(20),
    outcome: z.enum(['created', 'updated', 'refused', 'failed']),
    package: z.string().max(30).optional(),
    transport: z.string().max(20).optional(),
    activation: z.enum(['active', 'inactive', 'failed', 'not_applicable']).optional(),
    maintenanceDialog: z.literal('not_generated').optional(),
    messages: z.array(message).max(50).default([]),
  }),
});
export type WriteResponse = z.infer<typeof writeResponseSchema>;

/** Parse and validate one service answer. Throws a clear error for anything unexpected. */
export function parseServiceResponse(body: string): WriteResponse {
  if (Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new Error(`nova-object-writer: the service answer exceeds ${MAX_RESPONSE_BYTES} bytes; refused.`);
  }
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new Error('nova-object-writer: the service answer is not JSON; check the service path and installation.');
  }
  const parsed = writeResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      `nova-object-writer: unrecognized service answer (expected service '${SERVICE_ID}' contract ` +
        `${CONTRACT_VERSION}); check that the installed ABAP service matches this extension.`,
    );
  }
  return parsed.data;
}
