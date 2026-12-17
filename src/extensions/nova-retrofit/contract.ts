// nova-retrofit extension — wire contract with the Nova ABAP retrofit service (contract version 1)
// and the customer-namespace rule shared with the ABAP sample (docs/extensions/nova-retrofit/abap/).
//
// Service answers are validated here; anything that does not match is refused, never forwarded.

import { z } from 'zod';

export const SERVICE_ID = 'nova-retrofit';
export const CONTRACT_VERSION = 1;
/** Largest service answer the extension parses (bytes of the JSON body). */
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** Objects per request the service lists; a larger request is refused (handled by a person). */
export const MAX_OBJECTS = 5_000;

const TRKORR = /^[A-Z][A-Z0-9]{2}K\d{6}$/;

/** Validate a CTS request number and, when given, its source-system prefix. */
export function normalizeRequest(raw: string, field: string, sourceSystem?: string): string {
  const id = raw.trim().toUpperCase();
  if (!TRKORR.test(id)) throw new Error(`nova-retrofit: "${field}" is not a CTS request number (e.g. ECCK900123).`);
  if (sourceSystem && !id.startsWith(`${sourceSystem}K`)) {
    throw new Error(
      `nova-retrofit: request ${id} does not come from the configured source system ${sourceSystem}; refused.`,
    );
  }
  return id;
}

/** E071 object types that carry SAP notes or correction instructions: always for a person. */
const NOTE_TYPES = new Set(['NOTE', 'CINS']);
/** E071 object types that carry table contents (Customizing). */
const TABLE_CONTENT_TYPES = new Set(['TABU', 'TDAT', 'VDAT', 'CDAT']);

export type ObjectVerdict = 'allowed' | 'sap_note' | 'sap_object' | 'sensitive_table' | 'unsupported';

/**
 * Tables whose contents are never imported automatically, even in a Customizing request: users,
 * roles, RFC destinations, transport and client control, security stores (same list as the ABAP
 * sample's is_sensitive_table).
 */
const SENSITIVE_TABLE = /^(?:USR|UST|USH|USL|AGR_|PRGN|RFC|TMS|E07|SSF|STRUST)|^(?:T000|TPALOG|TVARVC)$/;

export function isSensitiveTable(name: string): boolean {
  return SENSITIVE_TABLE.test(name.trim().toUpperCase());
}

/** Function-group programs/includes and module pools carry the customer name after a prefix. */
function stripProgramPrefix(name: string): string {
  if (/^SAP[LM][ZY]/.test(name)) return name.slice(4);
  if (/^L[ZY]/.test(name)) return name.slice(1);
  return name;
}

/** The owner name of an E071 entry: LIMU sub-objects carry it in their first 30 characters. */
function ownerName(pgmid: string, name: string): string {
  const head = pgmid === 'LIMU' ? name.slice(0, 30) : name;
  return head.trim().split(/\s+/)[0] ?? '';
}

function isCustomerName(name: string, namespaces: readonly string[]): boolean {
  const upper = name.toUpperCase();
  if (/^[ZY]/.test(upper)) return true;
  return namespaces.some((ns) => upper.startsWith(ns));
}

/**
 * Classify one E071 entry for automatic retrofit (same rule as the ABAP sample's `classify`):
 * customer-namespace repository objects (including `LZ…`/`SAPLZ…`/`SAPMZ…` function-group and
 * module-pool programs) are allowed; table contents are allowed in a Customizing request (type W),
 * otherwise only for customer tables, and never for the sensitive tables above; SAP notes / correction instructions and
 * anything SAP-owned go to a person. CORR comment entries are ignored by the caller.
 */
export function classifyObject(
  object: { pgmid: string; type: string; name: string },
  requestType: string,
  namespaces: readonly string[],
): ObjectVerdict {
  const pgmid = object.pgmid.trim().toUpperCase();
  const type = object.type.trim().toUpperCase();
  if (NOTE_TYPES.has(type)) return 'sap_note';
  if (!['R3TR', 'LIMU', 'R3OB'].includes(pgmid)) return 'unsupported';
  const owner = ownerName(pgmid, object.name).toUpperCase();
  if (TABLE_CONTENT_TYPES.has(type)) {
    if (isSensitiveTable(owner)) return 'sensitive_table';
    if (requestType === 'W') return 'allowed';
  }
  return isCustomerName(stripProgramPrefix(owner), namespaces) ? 'allowed' : 'sap_object';
}

const envelope = {
  service: z.literal(SERVICE_ID),
  contractVersion: z.literal(CONTRACT_VERSION),
  servicePackage: z.string().max(30),
};
const shortText = z.string().max(2000);
const trkorr = z.string().regex(TRKORR);

const objectSchema = z.object({
  pgmid: z.string().max(4),
  type: z.string().max(4),
  name: z.string().max(120),
  verdict: z.enum(['allowed', 'sap_note', 'sap_object', 'sensitive_table', 'unsupported']),
});

export const previewResponseSchema = z.object({
  ...envelope,
  request: trkorr,
  sourceSystem: z.string().max(10),
  requestType: z.string().max(1),
  owner: z.string().max(12).optional(),
  description: shortText.optional(),
  /** The request's files were found in the transport directory. */
  inTransportDirectory: z.boolean(),
  /** The request is already in this system's import history (E070/TPALOG). */
  alreadyImported: z.boolean(),
  objects: z.array(objectSchema).max(MAX_OBJECTS),
  keyCount: z.number().int().min(0),
  verdict: z.enum(['importable', 'refused']),
  reasons: z.array(shortText).max(50),
});
export type PreviewResponse = z.infer<typeof previewResponseSchema>;

export const importResponseSchema = z.object({
  ...envelope,
  request: trkorr,
  outcome: z.enum(['imported', 'refused', 'import_failed', 'imported_not_registered']),
  /** tp return code of the import (0/4 ok, 8 errors, 12+ aborted). */
  returnCode: z.number().int().optional(),
  steps: z
    .array(z.object({ step: z.string().max(40), returnCode: z.number().int(), text: shortText.optional() }))
    .max(50)
    .optional(),
  messages: z.array(shortText).max(50),
  // /UI2/CL_JSON writes an initial TRKORR as ""; it means no target request.
  targetRequest: z
    .union([trkorr, z.literal('')])
    .optional()
    .transform((v) => v || undefined),
  registeredObjects: z.number().int().min(0).optional(),
  registeredKeys: z.number().int().min(0).optional(),
});
export type ImportResponse = z.infer<typeof importResponseSchema>;

/** Parse and validate one service answer. Throws a clear error for anything unexpected. */
export function parseServiceResponse<T>(body: string, schema: z.ZodType<T>, operation: string): T {
  if (Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new Error(`nova-retrofit: the ${operation} answer exceeds ${MAX_RESPONSE_BYTES} bytes; refused.`);
  }
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new Error(`nova-retrofit: the ${operation} answer is not JSON; check the service path and installation.`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      `nova-retrofit: unrecognized ${operation} answer (expected service '${SERVICE_ID}' contract ` +
        `${CONTRACT_VERSION}); check that the installed ABAP service matches this extension.`,
    );
  }
  return parsed.data;
}
