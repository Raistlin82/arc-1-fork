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

import { createHash } from 'node:crypto';
import { z } from 'zod';

export const SERVICE_ID = 'nova-spau';
export const CONTRACT_VERSION = 1;
export const RECORD_PREFIX = 'NOVA-SPAU|';
/** Largest output parsed (characters). Larger outputs are refused, not cut, so no record is silently lost. */
export const MAX_OUTPUT_CHARS = 4 * 1024 * 1024;
/** Most list lines of the check run returned to the model; the rest is reported as cut. */
export const MAX_CHECK_LINES = 500;
/** Longest list line returned to the model (characters). */
export const MAX_LINE_CHARS = 1000;

const shortText = z.string().max(2000);

export const headerSchema = z.object({
  service: z.literal(SERVICE_ID),
  contractVersion: z.literal(CONTRACT_VERSION),
  operation: z.enum(['worklist', 'auto_adjust_check']),
  servicePackage: z.string().max(30),
  // ok: records follow; refused: the ABAP object refused (message says why); not_available: the
  // SAP report or API does not exist on this release; no_list: the check ran but no list was
  // captured (not evidence of an empty result).
  outcome: z.enum(['ok', 'refused', 'not_available', 'no_list']),
  message: shortText.optional(),
  sapRelease: z.string().max(10).optional(),
  // auto_adjust_check only
  report: z.string().max(40).optional(),
  checkMode: z.boolean().optional(),
  checkParameter: z.string().max(30).optional(),
  // worklist only: SAP's item count before the class's own cap
  total: z.number().int().min(0).optional(),
  truncated: z.boolean().optional(),
});
export type Header = z.infer<typeof headerSchema>;

export const worklistItemSchema = z.object({
  objectType: z.string().min(1).max(4),
  objectName: z.string().min(1).max(120),
  // As SAP's worklist names them (note, with/without Modification Assistant, enhancement, …).
  category: z.string().max(120).optional(),
  adjustmentStatus: z.string().max(120).optional(),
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
      lines.push(record.rest.replace(/\s+$/, '').slice(0, MAX_LINE_CHARS));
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
          if (ch === "'" || ch === '`' || ch === '|' || ch === '"' || ch === '{') {
            throw new Error('unsupported string-template expression (literal, comment or nesting inside { })');
          }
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
      if (quote || embedded) throw new Error('a literal or string template is not closed on its line');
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
  [
    /\b(?:INSERT|UPDATE|MODIFY|DELETE)(?: FROM| INTO)? [A-Z0-9_/]+ (?:USING CLIENT|CLIENT SPECIFIED|CONNECTION)\b/,
    'database change',
  ],
  [/\bCONNECTION\b/, 'secondary database connection'],
  [/\bCALL BADI\b|\bGET BADI\b/, 'BAdI call'],
  [/\bMODIFY [A-Z0-9_/]+ FROM\b/, 'database modify'],
  [/\bDELETE FROM\b|\bDELETE [A-Z0-9_/]+ FROM\b/, 'database delete'],
  [/\bVIA JOB\b/, 'background job'],
  [/\bCOMMIT CONNECTION\b|\bCOMMIT\b/, 'COMMIT'],
  [/\bPERFORM\b/, 'PERFORM (subroutines, incl. external ones in SAP programs)'],
  [/\bINCLUDE (?!TYPE\b|STRUCTURE\b)/, 'INCLUDE (unscreened code)'],
  [/\bCALL LIT\b/, 'kernel call'],
  [
    /\bASSIGN \(|\bASSIGN COMPONENT\b|\bASSIGN [A-Z0-9_]+->\(|\bNEW \(|\bCREATE DATA [A-Z0-9_]+ TYPE \(/,
    'dynamic access',
  ],
  [/\b(?:INSERT|UPDATE|MODIFY|DELETE)(?: FROM| INTO)? \(/, 'dynamic database change'],
  [/\b(?:INSERT|UPDATE|MODIFY|DELETE) [A-Z0-9_/]+ ?\./, 'short-form database change'],
  [/\bENTITIES\b|\bENTITY\b/, 'EML (RAP entity access)'],
  [/\bBY DATABASE\b/, 'AMDP'],
  [/\bSET UPDATE TASK\b|\bCALL DIALOG\b|\bCALL SCREEN\b|\bCALL SELECTION-SCREEN\b/, 'dialog or update control'],
];

/** Names no Nova SPAU object may mention, even as a literal (matched with literal contents kept). */
const FORBIDDEN_NAMES: readonly [RegExp, string][] = [
  [/\bCL_SQL_STATEMENT\b|\bCL_SQL_CONNECTION\b/, 'ADBC'],
  [/\bDB_COMMIT\b|\bBAPI_TRANSACTION_COMMIT\b|\bCL_OS_TRANSACTION\b|\bCL_OS_SYSTEM\b/, 'COMMIT'],
  [/\bRSUPG_AUTO_ADJ_SPAU\b/, 'the SAP adjustment report'],
  [/\bJOB_OPEN\b|\bJOB_CLOSE\b|\bJOB_SUBMIT\b|\bBP_JOB_/, 'background job'],
  [/\bSPAU_CORRECTION_INSERT\b|\bSPAU_OBJECTS_ACTIVATION\b|\bSPAU_PROPOSE_/, 'SPAU decision function'],
  [/\bSPAU_CHANGE_DEFAULT_TRANSPORT\b|\bSPAU_UI_START\b|\bSPAU_START\b/, 'SPAU dialog or transport change'],
  [/\bIF_SPAU_OBJECT_PROCESSOR\b|\bCL_SPAU_PROCESSOR_|\bCL_SPAU_OBJECT_PROCESSOR\b/, 'SPAU object processor'],
  [/\bIF_SPAU_ACTIVATION_HANDLE\b/, 'SPAU activation'],
  [/\bSCWB_NOTE_IMPLEMENT\b|\bSCWN_NOTE_IMPLEMENT\b|\bDEIMPLEMENT\b|\bSCWB_NOTE_DELETE\b/, 'note implementation'],
  [/\bTR_INSERT_REQUEST|\bTRINT_|\bTR_RELEASE_REQUEST|\bTR_REQUEST_CHOICE|\bTR_APPEND_TO_COMM/, 'transport change'],
];

/** Throws with every violation found; `contractMarker` must appear in the raw source. */
export function screenSource(source: string, objectLabel: string, options: { contractMarker: string }): void {
  const problems: string[] = [];
  if (!source.includes(options.contractMarker)) problems.push(`contract marker '${options.contractMarker}' missing`);
  const code = normalizeAbap(source);
  const names = normalizeAbap(source, true);
  for (const [pattern, label] of FORBIDDEN_STATEMENTS) if (pattern.test(code)) problems.push(label);
  for (const [pattern, label] of FORBIDDEN_NAMES) if (pattern.test(names)) problems.push(label);
  if (/\bSUBMIT\b/.test(code)) problems.push('SUBMIT');
  if (problems.length > 0) {
    throw new Error(`${objectLabel}: ${[...new Set(problems)].join('; ')}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Canonical check wrapper. The wrapper is not screened but compared: its active code must be the
// shipped sample (docs/extensions/nova-spau/abap/znova_spau_auto_adj_check.prog.abap) with only the
// report name, the local package and the verified check parameter filled in. Comments, blank lines,
// indentation and keyword case do not matter; everything else does.
// ---------------------------------------------------------------------------------------------

/** Comments stripped, literals kept verbatim (case-sensitive), code uppercased, whitespace collapsed. */
export function canonicalAbap(source: string): string {
  return source
    .split(/\r?\n/)
    .filter((line) => !/^\*/.test(line))
    .map((line) => {
      let out = '';
      let quote: string | null = null;
      let embedded = false;
      let escaped = false;
      for (const ch of line) {
        if (escaped) {
          escaped = false;
          out += ch;
          continue;
        }
        if (embedded) {
          if (ch === "'" || ch === '`' || ch === '|' || ch === '"' || ch === '{') {
            throw new Error('unsupported string-template expression (literal, comment or nesting inside { })');
          }
          if (ch === '}') embedded = false;
          out += ch === '}' ? ch : ch.toUpperCase();
          continue;
        }
        if (quote) {
          if (quote === '|' && ch === '\\') escaped = true;
          else if (quote === '|' && ch === '{') embedded = true;
          else if (ch === quote) quote = null;
          out += ch;
          continue;
        }
        if (ch === '"') break;
        if (ch === "'" || ch === '`' || ch === '|') quote = ch;
        out += quote ? ch : ch.toUpperCase();
      }
      if (quote || embedded) throw new Error('a literal or string template is not closed on its line');
      return out;
    })
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface CheckReportFacts {
  reportName: string;
  localPackage: string;
  checkParameter: string;
  /** sha256 of the canonical code with the three values masked. */
  fingerprint: string;
}

const REPORT_SLOT = /^REPORT ([A-Z0-9_/]+) /;
const PACKAGE_SLOT = /C_LOCAL_PACKAGE TYPE DEVCLASS VALUE '([^']*)'/;
const THIS_REPORT_SLOT = /C_THIS_REPORT TYPE PROGNAME VALUE '([^']*)'/;
const PARAMETER_SLOT = /C_CHECK_PARAMETER TYPE RSSCR_NAME VALUE '([^']*)'/;

/** Extract the free values of a wrapper and fingerprint everything else. */
export function checkReportFacts(source: string): CheckReportFacts {
  let code = canonicalAbap(source);
  const take = (slot: RegExp, label: string): string => {
    const all = [...code.matchAll(new RegExp(slot.source, 'g'))];
    if (all.length !== 1 || all[0]?.[1] === undefined) throw new Error(`${label} must appear exactly once`);
    return all[0][1];
  };
  const reportName = take(REPORT_SLOT, 'REPORT statement');
  const localPackage = take(PACKAGE_SLOT, 'c_local_package');
  const thisReport = take(THIS_REPORT_SLOT, 'c_this_report');
  const checkParameter = take(PARAMETER_SLOT, 'c_check_parameter');
  if (thisReport !== reportName) throw new Error('c_this_report differs from the REPORT name');
  code = code
    .replace(REPORT_SLOT, 'REPORT <REPORT> ')
    .replace(PACKAGE_SLOT, "C_LOCAL_PACKAGE TYPE DEVCLASS VALUE '<PACKAGE>'")
    .replace(THIS_REPORT_SLOT, "C_THIS_REPORT TYPE PROGNAME VALUE '<REPORT>'")
    .replace(PARAMETER_SLOT, "C_CHECK_PARAMETER TYPE RSSCR_NAME VALUE '<PARAMETER>'");
  return {
    reportName,
    localPackage,
    checkParameter,
    fingerprint: createHash('sha256').update(code, 'utf8').digest('hex'),
  };
}
