// nova-object-writer extension — wire contract with the Nova ABAP services (contract version 1) and
// the stable document format `nova-object/1` (ADR-0014).
//
// The service answers are validated here; an answer that does not match the expected service/contract
// version is refused, never forwarded verbatim. The matching ABAP source is
// docs/extensions/nova-object-writer/abap/.
//
// Document format `nova-object/1` (what the tools return and accept):
//   { format: 'nova-object/1', type: 'DYNP', program: 'ZPROG', screen: '0100',
//     data: { HEADER: {…}, CONTAINERS: [{…}], FIELDS: [{…}], FLOW_LOGIC: ['PROCESS BEFORE OUTPUT.', …] } }
//   { format: 'nova-object/1', type: 'CUAD', program: 'ZPROG',
//     data: { ADM: {…}, STA: [{…}], FUN: […], MEN: […], MTX: […], ACT: […], BUT: […], PFK: […], SET: […],
//             DOC: […], TIT: […], BIV: […] } }
// Component names are SAP's DDIC names, exactly as abapGit serializes the same structures
// (RPY_DYHEAD/DYCATT/DYFATC, RSMPE_*), so a document maps 1:1 onto abapGit's DYNPROS / CUA XML.
// Initial values are omitted and keys are sorted (canonical form), so two releases that add
// initial components still produce the same document.

import { z } from 'zod';
import type { ObjectType } from './config.js';

export const SERVICE_ID = 'nova-object-writer';
export const CONTRACT_VERSION = 1;
export const DOCUMENT_FORMAT = 'nova-object/1';
/** Largest service answer the extension parses (bytes of the JSON body). */
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export const DYNP_SECTIONS = ['HEADER', 'CONTAINERS', 'FIELDS', 'FLOW_LOGIC'] as const;
export const CUAD_SECTIONS = [
  'ADM',
  'STA',
  'FUN',
  'MEN',
  'MTX',
  'ACT',
  'BUT',
  'PFK',
  'SET',
  'DOC',
  'TIT',
  'BIV',
] as const;
/** Single-structure sections (one object, merged per component); every other section is a table. */
export const STRUCTURE_SECTIONS = new Set(['HEADER', 'ADM']);
/** Tables whose row order carries meaning (kept as given); every other table is sorted canonically. */
export const ORDERED_SECTIONS = new Set(['FIELDS', 'CONTAINERS', 'FLOW_LOGIC']);

const PROGRAM = /^(?:\/[A-Z0-9_]{1,10}\/)?[A-Z0-9_]{1,30}$/;
const FUNCTION_GROUP = /^(?:\/[A-Z0-9_]{1,10}\/)?[A-Z0-9_]{1,26}$/;
export const TRANSPORT = /^[A-Z0-9]{3}K[0-9]{6}$/;
const DDIC_NAME = /^[A-Z][A-Z0-9_]{0,29}$/;

// ── Object identity ─────────────────────────────────────────────────────────────────────────────

export interface ObjectRef {
  readonly type: ObjectType;
  /** Main program that owns the screen / GUI status (`SAPL<group>` for a function group). */
  readonly program: string;
  /** Parent repository object whose package is checked: a program or a function group. */
  readonly parentKind: 'PROG' | 'FUGR';
  readonly parentName: string;
  readonly screen?: string;
}

/** Normalize a dynpro number: 1–4 digits → 4 digits. */
export function normalizeScreen(raw: string): string {
  const s = raw.trim();
  if (!/^[0-9]{1,4}$/.test(s)) throw new Error(`Invalid screen number '${raw}': use 1 to 4 digits.`);
  return s.padStart(4, '0');
}

/** `SAPL<group>`, keeping a /NAMESPACE/ prefix in front: /ACME/FG → /ACME/SAPLFG. */
export function functionGroupProgram(group: string): string {
  const m = /^(\/[A-Z0-9_]{1,10}\/)(.+)$/.exec(group);
  return m ? `${m[1]}SAPL${m[2]}` : `SAPL${group}`;
}

/** True when `name` starts with one of the customer prefixes (Z, Y, /NAMESPACE/). */
export function isCustomerName(name: string, namespaces: readonly string[]): boolean {
  return namespaces.some((ns) => name.startsWith(ns) && name.length > ns.length);
}

export function resolveObjectRef(
  input: { type: ObjectType; program?: string; functionGroup?: string; screen?: string },
  namespaces: readonly string[],
): ObjectRef {
  const program = input.program?.trim().toUpperCase();
  const group = input.functionGroup?.trim().toUpperCase();
  if ((program ? 1 : 0) + (group ? 1 : 0) !== 1) {
    throw new Error('Give exactly one of program or functionGroup.');
  }
  let ref: Omit<ObjectRef, 'type' | 'screen'>;
  if (program) {
    if (!PROGRAM.test(program) || program.length > 40) throw new Error(`Invalid program name '${input.program}'.`);
    if (/^(?:\/[A-Z0-9_]{1,10}\/)?SAPL/.test(program)) {
      throw new Error(`'${program}' is a function-group main program: use functionGroup instead.`);
    }
    if (!isCustomerName(program, namespaces)) {
      throw new Error(`Program '${program}' is not in a customer namespace (${namespaces.join(', ')}); refused.`);
    }
    ref = { program, parentKind: 'PROG', parentName: program };
  } else {
    const g = group as string;
    if (!FUNCTION_GROUP.test(g)) throw new Error(`Invalid function group name '${input.functionGroup}'.`);
    if (!isCustomerName(g, namespaces)) {
      throw new Error(`Function group '${g}' is not in a customer namespace (${namespaces.join(', ')}); refused.`);
    }
    ref = { program: functionGroupProgram(g), parentKind: 'FUGR', parentName: g };
  }
  if (input.type === 'CUAD') {
    if (input.screen !== undefined) throw new Error('screen applies only to type DYNP.');
    return { type: 'CUAD', ...ref };
  }
  return { type: 'DYNP', ...ref, ...(input.screen !== undefined ? { screen: normalizeScreen(input.screen) } : {}) };
}

export function parentObjectUrl(ref: ObjectRef): string {
  const name = encodeURIComponent(ref.parentName.toLowerCase());
  return ref.parentKind === 'PROG' ? `/sap/bc/adt/programs/programs/${name}` : `/sap/bc/adt/functions/groups/${name}`;
}

// ── Document format ─────────────────────────────────────────────────────────────────────────────

const scalar = z.union([z.string().max(1000), z.number().finite(), z.boolean()]);
const record = z
  .record(z.string().regex(DDIC_NAME), scalar)
  .refine((r) => Object.keys(r).length <= 300, 'too many components');
const table = z.array(record).max(5000);

const dynpData = z
  .object({
    HEADER: record,
    CONTAINERS: table.default([]),
    FIELDS: table.default([]),
    FLOW_LOGIC: z.array(z.string().max(255)).max(20_000).default([]),
  })
  .strict();

const cuadData = z
  .object({
    ADM: record.default({}),
    STA: table.default([]),
    FUN: table.default([]),
    MEN: table.default([]),
    MTX: table.default([]),
    ACT: table.default([]),
    BUT: table.default([]),
    PFK: table.default([]),
    SET: table.default([]),
    DOC: table.default([]),
    TIT: table.default([]),
    BIV: table.default([]),
  })
  .strict();

export type Scalar = z.infer<typeof scalar>;
export type DataRecord = Record<string, Scalar>;
export type DynpData = z.infer<typeof dynpData>;
export type CuadData = z.infer<typeof cuadData>;

export const documentSchema = z.discriminatedUnion('type', [
  z
    .object({
      format: z.literal(DOCUMENT_FORMAT),
      type: z.literal('DYNP'),
      program: z.string().regex(PROGRAM).max(40),
      screen: z.string().regex(/^[0-9]{4}$/),
      data: dynpData,
    })
    .strict(),
  z
    .object({
      format: z.literal(DOCUMENT_FORMAT),
      type: z.literal('CUAD'),
      program: z.string().regex(PROGRAM).max(40),
      data: cuadData,
    })
    .strict(),
]);
export type NovaObjectDocument = z.infer<typeof documentSchema>;

/** CHAR semantics: trailing blanks carry no meaning. Initial values (empty, 0, false, null) are dropped. */
function canonicalRecord(r: Record<string, unknown>): DataRecord {
  const out: DataRecord = {};
  for (const key of Object.keys(r).sort()) {
    let v = r[key];
    if (typeof v === 'string') v = v.replace(/\s+$/, '');
    if (v === '' || v === 0 || v === false || v === null || v === undefined) continue;
    out[key] = v as Scalar;
  }
  return out;
}

const recordKey = (r: DataRecord) => JSON.stringify(r);

function canonicalTable(section: string, rows: readonly Record<string, unknown>[]): DataRecord[] {
  const canon = rows.map(canonicalRecord);
  return ORDERED_SECTIONS.has(section) ? canon : canon.sort((a, b) => (recordKey(a) < recordKey(b) ? -1 : 1));
}

/** Canonical form of a document: sorted keys, initial values dropped, unordered tables sorted. */
export function canonicalDocument(doc: NovaObjectDocument): NovaObjectDocument {
  if (doc.type === 'DYNP') {
    const d = doc.data;
    return {
      format: DOCUMENT_FORMAT,
      type: 'DYNP',
      program: doc.program,
      screen: doc.screen,
      data: {
        HEADER: canonicalRecord(d.HEADER),
        CONTAINERS: canonicalTable('CONTAINERS', d.CONTAINERS),
        FIELDS: canonicalTable('FIELDS', d.FIELDS),
        FLOW_LOGIC: d.FLOW_LOGIC.map((l) => l.replace(/\s+$/, '')),
      },
    };
  }
  const d = doc.data;
  const data = { ADM: canonicalRecord(d.ADM) } as CuadData;
  for (const s of CUAD_SECTIONS) if (s !== 'ADM') data[s] = canonicalTable(s, d[s]);
  return { format: DOCUMENT_FORMAT, type: 'CUAD', program: doc.program, data };
}

/** Validate and canonicalize a document received from a caller (merge/write input). */
export function parseDocument(input: unknown): NovaObjectDocument {
  const parsed = documentSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(
      `Not a valid ${DOCUMENT_FORMAT} document: ${first ? `${first.path.join('.') || '(root)'}: ${first.message}` : 'invalid'}.`,
    );
  }
  return canonicalDocument(parsed.data);
}

// ── Service wire format ─────────────────────────────────────────────────────────────────────────
// The ABAP service (de)serializes the SAP structures with `CALL TRANSFORMATION id` in asJSON, with
// initial components suppressed. asJSON names the root member after the transformation parameter:
//   read answer  …"object":{"type":"DYNP","program":"…","screen":"0100","asjson":{"DATA":{…}}}
//   write body   {"PROGRAM":"…","SCREEN":"0100","TRANSPORT":"…","DATA":{…}}   (DYNP)
//                {"PROGRAM":"…","TRANSPORT":"…","DATA":{…}}                   (CUAD)
// In asJSON the flow logic is a table of rows {"LINE":"…"}; the document keeps plain lines.

const envelope = {
  service: z.literal(SERVICE_ID),
  contractVersion: z.literal(CONTRACT_VERSION),
  servicePackage: z.string().max(30),
};

const wireObject = z.object({
  type: z.enum(['DYNP', 'CUAD']),
  program: z.string().max(40),
  screen: z.string().max(4).optional(),
  asjson: z.object({ DATA: z.record(z.string(), z.unknown()) }),
});

export const readResponseSchema = z.object({ ...envelope, object: wireObject });
export type ReadResponse = z.infer<typeof readResponseSchema>;

export const screenListResponseSchema = z.object({
  ...envelope,
  program: z.string().max(40),
  screens: z
    .array(
      z.object({
        screen: z.string().regex(/^[0-9]{4}$/),
        type: z.string().max(1).optional(),
        description: z.string().max(200).optional(),
      }),
    )
    .max(2000),
});

export const writeResponseSchema = z.object({
  ...envelope,
  outcome: z.enum(['written', 'refused', 'failed']),
  transport: z.string().max(20).optional(),
  activated: z.boolean().optional(),
  messages: z.array(z.string().max(2000)).max(50).optional(),
  object: wireObject.optional(),
});
export type WriteResponse = z.infer<typeof writeResponseSchema>;

/** Convert the service's asJSON object into a canonical `nova-object/1` document (validated). */
export function documentFromWire(obj: z.infer<typeof wireObject>): NovaObjectDocument {
  const raw = obj.asjson.DATA;
  const data: Record<string, unknown> = { ...raw };
  if (obj.type === 'DYNP' && Array.isArray(raw.FLOW_LOGIC)) {
    data.FLOW_LOGIC = (raw.FLOW_LOGIC as unknown[]).map((row) =>
      row && typeof row === 'object' && typeof (row as { LINE?: unknown }).LINE === 'string'
        ? (row as { LINE: string }).LINE
        : '',
    );
  }
  const doc = {
    format: DOCUMENT_FORMAT,
    type: obj.type,
    program: obj.program,
    ...(obj.type === 'DYNP' ? { screen: obj.screen } : {}),
    data,
  };
  const parsed = documentSchema.safeParse(doc);
  if (!parsed.success) {
    throw new Error(
      `nova-object-writer: the service returned ${obj.type} data that does not fit ${DOCUMENT_FORMAT} ` +
        `(${parsed.error.issues[0]?.path.join('.') ?? 'unknown'}); refused.`,
    );
  }
  return canonicalDocument(parsed.data);
}

/** Build the asJSON write body for the service from a canonical document. */
export function writeBody(doc: NovaObjectDocument, transport: string): string {
  if (doc.type === 'DYNP') {
    const { FLOW_LOGIC, ...rest } = doc.data;
    return JSON.stringify({
      PROGRAM: doc.program,
      SCREEN: doc.screen,
      TRANSPORT: transport,
      DATA: { ...rest, FLOW_LOGIC: FLOW_LOGIC.map((LINE) => ({ LINE })) },
    });
  }
  return JSON.stringify({ PROGRAM: doc.program, TRANSPORT: transport, DATA: doc.data });
}

/** Parse and validate one service answer. Throws a clear error for anything unexpected. */
export function parseServiceResponse<T>(body: string, schema: z.ZodType<T>, operation: string): T {
  if (Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new Error(`nova-object-writer: the ${operation} answer exceeds ${MAX_RESPONSE_BYTES} bytes; refused.`);
  }
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new Error(
      `nova-object-writer: the ${operation} answer is not JSON; check the service path and installation.`,
    );
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const error = (json as { error?: unknown } | null)?.error;
    throw new Error(
      `nova-object-writer: unrecognized ${operation} answer (expected service '${SERVICE_ID}' contract ` +
        `${CONTRACT_VERSION})${typeof error === 'string' ? `: service says '${error.slice(0, 300)}'` : ''}; ` +
        'check that the installed ABAP service matches this extension.',
    );
  }
  return parsed.data;
}
