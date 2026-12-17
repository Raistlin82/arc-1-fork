// nova-object-writer extension — wire contract with the Nova ABAP service (contract version 1).
//
// One canonical, JSON-serializable view definition is used everywhere: what the service reads from
// SAP (ECC or S/4HANA), what the three-way merge compares, and what a write sends. Its fingerprint
// (SHA-256 of the canonical JSON) detects a definition that changed between read and write.
// Answers are validated here; an unexpected answer is refused, never forwarded verbatim. The
// matching ABAP source is docs/extensions/nova-object-writer/abap/ (every SAP mapping: VERIFY LIVE).

import { createHash } from 'node:crypto';
import { z } from 'zod';

export const SERVICE_ID = 'nova-object-writer';
export const CONTRACT_VERSION = 1;
/** Largest service answer the extension parses (bytes of the JSON body). */
export const MAX_RESPONSE_BYTES = 512 * 1024;

// ── Names ────────────────────────────────────────────────────────────────────────────────────────
// No transforms in input schemas: they are also the JSON Schema the model sees. Code upper-cases.
const REPO_NAME = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^(?:\/[A-Za-z0-9_]{1,8}\/)?[A-Za-z0-9_]+$/, 'letters, digits, _ and one /NAMESPACE/ only');

export const viewName = REPO_NAME(16);
export const packageName = REPO_NAME(30);
export const tableName = REPO_NAME(30);
export const dataElementName = REPO_NAME(30);
export const fieldName = z.string().regex(/^[A-Za-z0-9_/]{1,30}$/, 'field names: letters, digits, _ and /');
export const transportRequest = z.string().regex(/^[A-Za-z0-9]{3}[Kk][0-9]{6}$/, 'a transport request like DEVK900123');
export const fingerprint = z.string().regex(/^[a-f0-9]{64}$/, 'a fingerprint returned by Custom_NovaViewRead');
const shortText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}"\\]*$/u, 'no control characters, quotes or backslashes');

/**
 * Customer namespace check (the extension never writes an SAP object): Z or Y names, or names in one
 * of the configured customer namespaces. SAP's own namespaces are refused at config time.
 */
export function isCustomerName(name: string, namespaces: readonly string[]): boolean {
  if (name.startsWith('/')) return namespaces.some((ns) => name.startsWith(ns) && name.length > ns.length);
  return /^[ZY]/.test(name);
}

// ── Canonical view definition ────────────────────────────────────────────────────────────────────
const selectionValue = z
  .string()
  .max(30)
  .regex(/^[A-Za-z0-9 _.\-*%+:]*$/, 'constant values: letters, digits, space and _ . - * % + : only (no quotes)');

const maintenanceStatus = z.enum(['read_only', 'read_change', 'read_change_restricted']);
const deliveryClass = z.enum(['A', 'C', 'L', 'G', 'E', 'S', 'W']);

export const viewField = z
  .object({
    name: fieldName.describe('View field name.'),
    table: tableName,
    field: fieldName.describe('Field of the basis table.'),
    key: z.boolean().default(false),
    dataElement: dataElementName.optional().describe('Replacement data element of the view field, if any.'),
    maintenanceFlag: z.enum(['R', 'S', 'H']).optional().describe('Maintenance views: R read-only, S subset, H hidden.'),
  })
  .strict();
export const viewJoin = z
  .object({ leftTable: tableName, leftField: fieldName, rightTable: tableName, rightField: fieldName })
  .strict();
export const viewSelection = z
  .object({
    table: tableName,
    field: fieldName,
    operator: z.enum(['EQ', 'NE', 'GT', 'GE', 'LT', 'LE', 'LIKE', 'NOT LIKE']),
    value: selectionValue,
    connector: z.enum(['AND', 'OR']).default('AND').describe('Connector to the NEXT condition.'),
  })
  .strict();

export const viewDefinition = z
  .object({
    kind: z.enum(['VIEW_DATABASE', 'VIEW_PROJECTION', 'VIEW_MAINTENANCE']),
    description: shortText(60).describe('Short text (DD25T, at most 60 characters).'),
    maintenanceStatus: maintenanceStatus.default('read_only').describe('DD25L-VIEWGRANT; default read_only.'),
    deliveryClass: deliveryClass.optional().describe('Maintenance views only.'),
    baseTables: z.array(tableName).min(1).max(10).describe('Basis tables, primary table first.'),
    fields: z.array(viewField).min(1).max(200),
    joins: z.array(viewJoin).max(50).default([]),
    selections: z.array(viewSelection).max(50).default([]),
  })
  .strict();
export type ViewDefinition = z.infer<typeof viewDefinition>;

/** Sections an update may replace. `kind` is fixed by the existing view. */
export const viewChanges = z
  .object({
    description: shortText(60).optional(),
    maintenanceStatus: maintenanceStatus.optional(),
    deliveryClass: deliveryClass.optional(),
    baseTables: z.array(tableName).min(1).max(10).optional(),
    fields: z.array(viewField).min(1).max(200).optional(),
    joins: z.array(viewJoin).max(50).optional(),
    selections: z.array(viewSelection).max(50).optional(),
  })
  .strict();
export type ViewChanges = z.infer<typeof viewChanges>;

export const viewWriteInput = z.discriminatedUnion('operation', [
  z
    .object({
      operation: z.literal('create'),
      name: viewName.describe('DDIC view name (customer namespace, at most 16 characters).'),
      package: packageName.describe('Transportable customer package of the new view.'),
      transport: transportRequest.describe('Modifiable workbench request owned by the caller.'),
      definition: viewDefinition,
    })
    .strict(),
  z
    .object({
      operation: z.literal('update'),
      name: viewName,
      package: packageName.describe('The view’s real package.'),
      transport: transportRequest,
      expectedFingerprint: fingerprint.describe(
        'Fingerprint of the definition this change is based on (Custom_NovaViewRead on this system).',
      ),
      changes: viewChanges.describe('Only the sections to replace; each listed section replaces the whole section.'),
    })
    .strict(),
]);
export type ViewWriteInput = z.infer<typeof viewWriteInput>;

const up = (s: string): string => s.trim().toUpperCase();

/** Upper-case every repository name and fill defaults, in a fixed key order (canonical form). */
export function canonicalView(raw: ViewDefinition): ViewDefinition {
  return {
    kind: raw.kind,
    description: raw.description,
    maintenanceStatus: raw.maintenanceStatus ?? 'read_only',
    ...(raw.deliveryClass ? { deliveryClass: raw.deliveryClass } : {}),
    baseTables: raw.baseTables.map(up),
    fields: raw.fields.map((f) => ({
      name: up(f.name),
      table: up(f.table),
      field: up(f.field),
      key: f.key ?? false,
      ...(f.dataElement ? { dataElement: up(f.dataElement) } : {}),
      ...(f.maintenanceFlag ? { maintenanceFlag: f.maintenanceFlag } : {}),
    })),
    joins: (raw.joins ?? []).map((j) => ({
      leftTable: up(j.leftTable),
      leftField: up(j.leftField),
      rightTable: up(j.rightTable),
      rightField: up(j.rightField),
    })),
    selections: (raw.selections ?? []).map((s) => ({
      table: up(s.table),
      field: up(s.field),
      operator: s.operator,
      value: s.value,
      connector: s.connector ?? 'AND',
    })),
  };
}

/** SHA-256 of the canonical JSON: equal definitions have equal fingerprints. */
export function viewFingerprint(def: ViewDefinition): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalView(def)))
    .digest('hex');
}

/** SAP's table-view consistency rules the extension can check without the system. */
export function viewProblems(v: ViewDefinition): string[] {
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
    if (f.maintenanceFlag && v.kind !== 'VIEW_MAINTENANCE') {
      problems.push(`Field ${f.name}: maintenanceFlag needs a maintenance view.`);
    }
  }
  for (const j of v.joins) {
    if (!tables.has(j.leftTable) || !tables.has(j.rightTable)) {
      problems.push(`Join ${j.leftTable}-${j.rightTable}: both tables must be basis tables.`);
    }
  }
  for (const s of v.selections) {
    if (!tables.has(s.table)) problems.push(`Selection on ${s.table}: not a basis table.`);
  }
  const firstNonKey = v.fields.findIndex((f) => !f.key);
  if (firstNonKey >= 0 && v.fields.slice(firstNonKey).some((f) => f.key)) {
    problems.push('Key fields must be listed before all non-key fields.');
  }
  if (!v.fields.some((f) => f.key)) problems.push('At least one key field is required.');
  if (v.deliveryClass && v.kind !== 'VIEW_MAINTENANCE')
    problems.push('deliveryClass applies to maintenance views only.');
  return problems;
}

/** Canonicalize and check; throws one error listing every problem. */
export function normalizeView(raw: ViewDefinition): ViewDefinition {
  const v = canonicalView(raw);
  const problems = viewProblems(v);
  if (problems.length > 0) throw new Error(`nova-object-writer: invalid view definition: ${problems.join(' ')}`);
  return v;
}

/** Apply an update's sections to the current definition (each given section replaces the old one). */
export function applyChanges(current: ViewDefinition, changes: ViewChanges): ViewDefinition {
  const next: ViewDefinition = { ...current };
  for (const [key, value] of Object.entries(changes)) {
    if (value !== undefined) (next as Record<string, unknown>)[key] = value;
  }
  return next;
}

// ── Answers ──────────────────────────────────────────────────────────────────────────────────────
const envelope = {
  service: z.literal(SERVICE_ID),
  contractVersion: z.literal(CONTRACT_VERSION),
  // Package of the service's own classes (TADIR), compared with the configured local package.
  servicePackage: z.string().max(30),
};
const message = z.object({ severity: z.enum(['S', 'I', 'W', 'E', 'A']), text: z.string().max(500) }).strict();

/** What the service reads may hold what a write would refuse (empty text, blank constants); it is
 *  accepted here and reported as problems, never thrown away. */
const readDefinition = viewDefinition.extend({
  description: z.string().max(60).default(''),
  selections: z
    .array(viewSelection.extend({ value: z.string().max(60).default('') }))
    .max(50)
    .default([]),
});

export const readResponseSchema = z.object({
  ...envelope,
  result: z.object({
    name: z.string().max(30),
    exists: z.boolean().default(false),
    package: z.string().max(30).optional(),
    activationState: z.enum(['active', 'inactive', 'active_with_inactive_version']).optional(),
    /** Opaque change token of the stored definition (DD25L date/time); echoed on update. */
    versionToken: z
      .string()
      .regex(/^[0-9A-Za-z:_-]{1,40}$/)
      .optional(),
    // `/ui2/cl_json` may serialize an absent definition as `{}`.
    definition: z.preprocess(
      (v) => (v && typeof v === 'object' && Object.keys(v).length === 0 ? undefined : v),
      readDefinition.optional(),
    ),
    messages: z.array(message).max(50).default([]),
  }),
});
export type ReadResponse = z.infer<typeof readResponseSchema>;

export const writeResponseSchema = z.object({
  ...envelope,
  result: z.object({
    objectType: z.literal('VIEW'),
    name: z.string().max(30),
    kind: z.string().max(20),
    outcome: z.enum(['created', 'updated', 'refused', 'failed']),
    package: z.string().max(30).optional(),
    transport: z.string().max(20).optional(),
    activation: z.enum(['active', 'inactive', 'failed']).optional(),
    maintenanceDialog: z.literal('not_generated').optional(),
    messages: z.array(message).max(50).default([]),
  }),
});
export type WriteResponse = z.infer<typeof writeResponseSchema>;

const refusalSchema = z.object({
  service: z.literal(SERVICE_ID),
  contractVersion: z.literal(CONTRACT_VERSION),
  error: z.string().max(500),
});

/** Parse and validate one service answer. Throws a clear error for anything unexpected. */
export function parseServiceResponse<T>(body: string, schema: z.ZodType<T>): T {
  if (Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new Error(`nova-object-writer: the service answer exceeds ${MAX_RESPONSE_BYTES} bytes; refused.`);
  }
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new Error('nova-object-writer: the service answer is not JSON; check the service path and installation.');
  }
  const parsed = schema.safeParse(json);
  if (parsed.success) return parsed.data;
  const refusal = refusalSchema.safeParse(json);
  if (refusal.success) throw new Error(`nova-object-writer: the service refused the request: ${refusal.data.error}`);
  throw new Error(
    `nova-object-writer: unrecognized service answer (expected service '${SERVICE_ID}' contract ` +
      `${CONTRACT_VERSION}); check that the installed ABAP service matches this extension.`,
  );
}
