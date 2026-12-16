// nova-spau extension — output contract with the Nova ABAP objects (contract version 1).
//
// `ctx.run.classRun` / `ctx.run.programRun` return plain console/list text. The Nova ABAP objects
// print one record per line, each prefixed with `NOVA-SPAU|`:
//
//   NOVA-SPAU|H|{header JSON}     exactly once, first record
//   NOVA-SPAU|I|{item JSON}       worklist items (worklist class only)
//   NOVA-SPAU|L|<text>            list lines of RSUPG_AUTO_ADJ_SPAU (check report only)
//   NOVA-SPAU|E|<record count>    exactly once, last record: number of I/L records
//
// Anything that does not match is refused, never forwarded verbatim; only declared fields reach
// the model. The matching ABAP source is docs/extensions/nova-spau/abap/.

import { z } from 'zod';

export const SERVICE_ID = 'nova-spau';
export const CONTRACT_VERSION = 1;
export const RECORD_PREFIX = 'NOVA-SPAU|';
/** Largest output parsed (characters). Larger outputs are refused, not cut, so no record is silently lost. */
export const MAX_OUTPUT_CHARS = 4 * 1024 * 1024;
/** Most list lines of the check run returned to the model; the rest is reported as cut. */
export const MAX_CHECK_LINES = 2000;

const shortText = z.string().max(2000);

export const headerSchema = z.object({
  service: z.literal(SERVICE_ID),
  contractVersion: z.literal(CONTRACT_VERSION),
  operation: z.enum(['worklist', 'auto_adjust_check']),
  servicePackage: z.string().max(30),
  // ok: records follow; refused: the ABAP object refused (message says why); not_available: the
  // SAP report or API does not exist on this release.
  outcome: z.enum(['ok', 'refused', 'not_available']),
  message: shortText.optional(),
  sapRelease: z.string().max(10).optional(),
  // auto_adjust_check only
  report: z.string().max(40).optional(),
  checkMode: z.boolean().optional(),
  checkParameter: z.string().max(8).optional(),
  // worklist only: SAP's item count before the class's own cap
  total: z.number().int().min(0).optional(),
  truncated: z.boolean().optional(),
});
export type Header = z.infer<typeof headerSchema>;

export const worklistItemSchema = z.object({
  objectType: z.string().min(1).max(4),
  objectName: z.string().min(1).max(120),
  // As SAP's worklist names them (note, with/without Modification Assistant, enhancement, …).
  category: z.string().max(40).optional(),
  adjustmentStatus: z.string().max(40).optional(),
  note: z.string().max(10).optional(),
  transport: z.string().max(20).optional(),
  changedBy: z.string().max(12).optional(),
  changedOn: z.string().max(14).optional(),
});
export type WorklistItem = z.infer<typeof worklistItemSchema>;

export interface ParsedOutput {
  header: Header;
  items: WorklistItem[];
  lines: string[];
}

function fail(operation: string, reason: string): never {
  throw new Error(
    `nova-spau: unrecognized ${operation} output (${reason}); check that the installed ABAP object matches ` +
      `this extension (service '${SERVICE_ID}', contract ${CONTRACT_VERSION}).`,
  );
}

/** Parse and validate the console/list output of a Nova ABAP object. Throws on anything unexpected. */
export function parseOutput(output: string, operation: Header['operation']): ParsedOutput {
  if (output.length > MAX_OUTPUT_CHARS) fail(operation, `more than ${MAX_OUTPUT_CHARS} characters`);
  const records = output
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s+/, ''))
    .filter((line) => line.startsWith(RECORD_PREFIX))
    .map((line) => ({
      kind: line.charAt(RECORD_PREFIX.length),
      separator: line.charAt(RECORD_PREFIX.length + 1),
      rest: line.slice(RECORD_PREFIX.length + 2),
    }));
  if (records.some((r) => r.separator !== '|' || !'HILE'.includes(r.kind) || r.kind === '')) {
    fail(operation, 'malformed record');
  }
  const first = records[0];
  const last = records[records.length - 1];
  if (first?.kind !== 'H') fail(operation, 'no header record first');
  if (last?.kind !== 'E' || records.length < 2) fail(operation, 'no end record last');
  if (records.filter((r) => r.kind === 'H' || r.kind === 'E').length !== 2) fail(operation, 'repeated header/end');

  let headerJson: unknown;
  try {
    headerJson = JSON.parse(first.rest);
  } catch {
    fail(operation, 'header is not JSON');
  }
  const header = headerSchema.safeParse(headerJson);
  if (!header.success) fail(operation, 'header does not match');
  if (header.data.operation !== operation) fail(operation, `header is for '${header.data.operation}'`);

  const body = records.slice(1, -1);
  const expected = Number(last.rest.trim());
  if (!/^[0-9]+$/.test(last.rest.trim()) || expected !== body.length) {
    fail(operation, `end record announces ${last.rest.trim()} records, ${body.length} received`);
  }

  const items: WorklistItem[] = [];
  const lines: string[] = [];
  for (const record of body) {
    if (operation === 'worklist' && record.kind === 'I') {
      let json: unknown;
      try {
        json = JSON.parse(record.rest);
      } catch {
        fail(operation, 'item is not JSON');
      }
      const item = worklistItemSchema.safeParse(json);
      if (!item.success) fail(operation, 'item does not match');
      items.push(item.data);
    } else if (operation === 'auto_adjust_check' && record.kind === 'L') {
      lines.push(record.rest.replace(/\s+$/, ''));
    } else {
      fail(operation, `unexpected record kind '${record.kind}'`);
    }
  }
  if (header.data.outcome !== 'ok' && body.length > 0)
    fail(operation, `records after outcome '${header.data.outcome}'`);
  return { header: header.data, items, lines };
}

// ---------------------------------------------------------------------------------------------
// Source screen. Before running a Nova ABAP object, the extension reads its active source through
// ADT and refuses statements that do not belong in a read-only or check-only object. This is a
// tripwire against an object edited after installation, not a proof: ABAP can hide intent, and the
// real gates remain the local package, SAP authorizations and the human owner of SPAU.
// ---------------------------------------------------------------------------------------------

/**
 * Strip ABAP comments; uppercase; collapse whitespace. Literals become `LIT`, or with `keepLiterals`
 * keep their content (function-module and class names are usually written as literals). String
 * template expressions (`{ … }`) are always kept as code.
 */
export function normalizeAbap(source: string, keepLiterals = false): string {
  return source
    .split(/\r?\n/)
    .filter((line) => !/^\*/.test(line))
    .map((line) => {
      let out = '';
      let quote: string | null = null;
      let embedded = false; // inside `{ … }` of a string template: code, kept
      let escaped = false; // `\|`, `\{` … inside a string template
      for (const ch of line) {
        if (escaped) {
          escaped = false;
          continue;
        }
        if (embedded) {
          if (ch === '}') {
            embedded = false;
            out += ' ';
          } else out += ch;
          continue;
        }
        if (quote) {
          if (quote === '|' && ch === '\\') escaped = true;
          else if (quote === '|' && ch === '{') {
            embedded = true;
            out += ' ';
          } else if (ch === quote) {
            quote = null;
            out += ' ';
          } else if (keepLiterals) out += ch;
          continue;
        }
        if (ch === '"') break; // end-of-line comment
        if (ch === "'" || ch === '`' || ch === '|') {
          quote = ch;
          out += keepLiterals ? ' ' : ' LIT ';
          continue;
        }
        out += ch;
      }
      return out;
    })
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

/** Statements no Nova SPAU object may contain (matched on the code without literals). */
const FORBIDDEN_STATEMENTS: readonly [RegExp, string][] = [
  [/\bCOMMIT WORK\b/, 'COMMIT WORK'],
  [/\bCALL TRANSACTION\b/, 'CALL TRANSACTION'],
  [/\bLEAVE TO TRANSACTION\b/, 'LEAVE TO TRANSACTION'],
  [/\bIN UPDATE TASK\b/, 'update task'],
  [/\bIN BACKGROUND TASK\b/, 'background task'],
  [/\bSTARTING NEW TASK\b/, 'parallel task'],
  [/\bDESTINATION\b/, 'RFC destination'],
  [/\bEXEC SQL\b/, 'native SQL'],
  [/\bINSERT REPORT\b|\bGENERATE SUBROUTINE\b|\bDELETE REPORT\b/, 'program generation'],
  [/\bINSERT TEXTPOOL\b|\bDELETE TEXTPOOL\b/, 'text pool change'],
  [/\bOPEN DATASET\b|\bDELETE DATASET\b/, 'file access'],
  [
    /\bCALL FUNCTION (?!LIT\b)|\bCALL METHOD \(|->\(|=>\(|\bCREATE OBJECT [A-Z0-9_]+ TYPE \(|\bPERFORM \(|\bIN PROGRAM\b/,
    'dynamic call',
  ],
  [/\bINSERT INTO [A-Z0-9_/]+ VALUES\b|\bINSERT [A-Z0-9_/]+ FROM\b/, 'database insert'],
  [/\bUPDATE [A-Z0-9_/]+ (?:SET|FROM)\b/, 'database update'],
  [/\bMODIFY [A-Z0-9_/]+ FROM\b/, 'database modify'],
  [/\bDELETE FROM\b|\bDELETE [A-Z0-9_/]+ FROM\b/, 'database delete'],
  [/\bVIA JOB\b/, 'background job'],
];

/** Names no Nova SPAU object may mention, even as a literal (matched with literal contents kept). */
const FORBIDDEN_NAMES: readonly [RegExp, string][] = [
  [/\bCL_SQL_STATEMENT\b|\bCL_SQL_CONNECTION\b/, 'ADBC'],
  [/\bJOB_OPEN\b|\bJOB_CLOSE\b|\bJOB_SUBMIT\b|\bBP_JOB_/, 'background job'],
  [/\bSPAU_CORRECTION_INSERT\b|\bSPAU_OBJECTS_ACTIVATION\b|\bSPAU_PROPOSE_/, 'SPAU decision function'],
  [/\bSPAU_CHANGE_DEFAULT_TRANSPORT\b|\bSPAU_UI_START\b|\bSPAU_START\b/, 'SPAU dialog or transport change'],
  [/\bIF_SPAU_OBJECT_PROCESSOR\b|\bCL_SPAU_PROCESSOR_|\bCL_SPAU_OBJECT_PROCESSOR\b/, 'SPAU object processor'],
  [/\bIF_SPAU_ACTIVATION_HANDLE\b/, 'SPAU activation'],
  [/\bSCWB_NOTE_IMPLEMENT\b|\bSCWN_NOTE_IMPLEMENT\b|\bDEIMPLEMENT\b|\bSCWB_NOTE_DELETE\b/, 'note implementation'],
  [/\bTR_INSERT_REQUEST|\bTRINT_|\bTR_RELEASE_REQUEST|\bTR_REQUEST_CHOICE|\bTR_APPEND_TO_COMM/, 'transport change'],
];

/** Throws with every violation found; `contractMarker` must appear in the raw source. */
export function screenSource(
  source: string,
  objectLabel: string,
  options: { contractMarker: string; allowedSubmit?: RegExp },
): void {
  const problems: string[] = [];
  if (!source.includes(options.contractMarker)) problems.push(`contract marker '${options.contractMarker}' missing`);
  const code = normalizeAbap(source);
  const names = normalizeAbap(source, true);
  for (const [pattern, label] of FORBIDDEN_STATEMENTS) if (pattern.test(code)) problems.push(label);
  for (const [pattern, label] of FORBIDDEN_NAMES) if (pattern.test(names)) problems.push(label);
  const submits = code.match(/\bSUBMIT\b[^.]*\./g) ?? [];
  if (options.allowedSubmit) {
    if (submits.length !== 1 || !options.allowedSubmit.test(submits[0] ?? '')) {
      problems.push(`expected exactly one SUBMIT of the fixed check form, found ${submits.length}`);
    }
  } else if (submits.length > 0) {
    problems.push('SUBMIT');
  }
  if (problems.length > 0) {
    throw new Error(`${objectLabel}: ${problems.join('; ')}`);
  }
}
