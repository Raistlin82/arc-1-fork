// nova-sap-notes extension — wire contract with the Nova ABAP service (contract version 1).
//
// The service's JSON answers are validated here; an answer that does not match the expected
// service/contract version is refused, never forwarded verbatim. Only the fields declared below
// reach the model. The matching ABAP source is docs/extensions/nova-sap-notes/abap/.

import { z } from 'zod';

export const SERVICE_ID = 'nova-sap-notes';
export const CONTRACT_VERSION = 1;
/** Largest service answer the extension parses (bytes of the JSON body). The HTTP client has already
 *  buffered the body at this point: this bounds parsing and what reaches the model, not memory. */
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** Largest note text returned to the model; longer texts are cut with an explicit marker. */
export const MAX_TEXT_CHARS = 100_000;

/**
 * SAP note numbers: digits only, 1–10 digits, normalized to the 10-digit form SNOTE stores
 * (`2267308` → `0002267308`). Anything else (letters, signs, spaces, KBA prefixes) is refused.
 */
export const NOTE_NUMBER = /^[0-9]{1,10}$/;

export function normalizeNoteNumber(raw: string): string {
  const trimmed = raw.trim();
  if (!NOTE_NUMBER.test(trimmed) || /^0+$/.test(trimmed)) {
    throw new Error(`Invalid SAP note number '${raw}': use 1 to 10 digits only.`);
  }
  return trimmed.padStart(10, '0');
}

/** Normalize, de-duplicate and cap a list of note numbers (order kept). */
export function normalizeNoteList(raw: readonly string[], max: number): string[] {
  const notes = [...new Set(raw.map(normalizeNoteNumber))];
  if (notes.length === 0) throw new Error('Give at least one SAP note number.');
  if (notes.length > max) {
    throw new Error(`Too many SAP notes: ${notes.length} given, at most ${max} per call.`);
  }
  return notes;
}

// `servicePackage` is the package the service reports for its own handler class (TADIR); the
// extension compares it with the configured local package, a second check beside the ADT lookup.
const envelope = {
  service: z.literal(SERVICE_ID),
  contractVersion: z.literal(CONTRACT_VERSION),
  servicePackage: z.string().max(30),
};
const shortText = z.string().max(2000);
const note10 = z.string().regex(/^[0-9]{10}$/);

export const downloadResponseSchema = z.object({
  ...envelope,
  results: z
    .array(
      z.object({
        note: note10,
        outcome: z.enum(['scheduled', 'refused', 'failed']),
        jobName: z.string().max(32).optional(),
        jobCount: z.string().max(8).optional(),
        message: shortText.optional(),
      }),
    )
    .max(100),
});
export type DownloadResponse = z.infer<typeof downloadResponseSchema>;

const jobSchema = z.object({
  jobName: z.string().max(32),
  jobCount: z.string().max(8),
  status: z.string().max(1).optional(),
  startedAt: z.string().max(32).optional(),
});

export const statusResponseSchema = z.object({
  ...envelope,
  notes: z
    .array(
      z.object({
        note: note10,
        downloaded: z.boolean(),
        // CWBNTHEAD / CWBNTSTXT
        version: z.string().max(10).optional(),
        language: z.string().max(2).optional(),
        title: shortText.optional(),
        // CWBNTCUST (+ CWBPRSTATT text)
        processingStatus: z.string().max(10).optional(),
        processingStatusText: shortText.optional(),
        implementationStatus: z.string().max(10).optional(),
        // CWBNTVALID / CWBCIOBJ (counts only: the content stays in SAP)
        validityRanges: z.number().int().min(0).optional(),
        correctionObjects: z.number().int().min(0).optional(),
        // Download jobs this service scheduled for the note (TBTCO)
        jobs: z.array(jobSchema).max(20).optional(),
      }),
    )
    .max(100),
});
export type StatusResponse = z.infer<typeof statusResponseSchema>;

export const textResponseSchema = z.object({
  ...envelope,
  note: note10,
  version: z.string().max(10).optional(),
  language: z.string().max(2).optional(),
  title: shortText.optional(),
  format: z.enum(['text', 'html']),
  text: z.string(),
});
export type TextResponse = z.infer<typeof textResponseSchema>;

/** Parse and validate one service answer. Throws a clear error for anything unexpected. */
export function parseServiceResponse<T>(body: string, schema: z.ZodType<T>, operation: string): T {
  if (Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new Error(`nova-sap-notes: the ${operation} answer exceeds ${MAX_RESPONSE_BYTES} bytes; refused.`);
  }
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new Error(`nova-sap-notes: the ${operation} answer is not JSON; check the service path and installation.`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      `nova-sap-notes: unrecognized ${operation} answer (expected service '${SERVICE_ID}' contract ` +
        `${CONTRACT_VERSION}); check that the installed ABAP service matches this extension.`,
    );
  }
  return parsed.data;
}
