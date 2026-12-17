import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryFile, Registry } from '@abaplint/core';
import { describe, expect, it } from 'vitest';
import {
  CONTRACT_VERSION,
  downloadResponseSchema,
  SERVICE_ID,
  statusResponseSchema,
  textResponseSchema,
} from '../../../src/extensions/nova-sap-notes/contract.js';
import { buildLintConfig } from '../../../src/lint/config-builder.js';

// The ABAP service of ADR-0012 is a documentation sample (never installed by ARC-1). This guard keeps
// it parseable by abaplint at SAP_BASIS 7.50 and aligned with the extension's wire contract.

const DIR = join(__dirname, '../../../docs/extensions/nova-sap-notes/abap');
const files = readdirSync(DIR).filter((f) => f.endsWith('.abap'));
const source = (name: string) => readFileSync(join(DIR, name), 'utf8');

describe('nova-sap-notes ABAP sample', () => {
  it('ships the logic class, its ABAP Unit tests and the HTTP handler', () => {
    expect(files.sort()).toEqual([
      'zcl_nova_sap_notes.clas.abap',
      'zcl_nova_sap_notes.clas.testclasses.abap',
      'zcl_nova_sap_notes_http.clas.abap',
    ]);
  });

  it('parses without abaplint syntax errors at 7.50', () => {
    const reg = new Registry(buildLintConfig({ abapRelease: '750' }));
    for (const f of files) reg.addFile(new MemoryFile(f, source(f)));
    reg.parse();
    const parserErrors = reg
      .findIssues()
      .filter((i) => i.getKey() === 'parser_error')
      .map((i) => `${i.getFilename()}:${i.getStart().getRow()} ${i.getMessage()}`);
    expect(parserErrors).toEqual([]);
  });

  it('matches the extension contract and keeps the download-only boundary', () => {
    const http = source('zcl_nova_sap_notes_http.clas.abap');
    const logic = source('zcl_nova_sap_notes.clas.abap');
    expect(http).toContain(`c_service TYPE string VALUE \`${SERVICE_ID}\``);
    expect(http).toContain(`c_contract_version TYPE i VALUE ${CONTRACT_VERSION}`);
    expect(logic).toContain("c_local_package TYPE devclass VALUE '$ZNOVA'");
    expect(logic).toContain('c_max_notes TYPE i VALUE 20');
    // The only report it submits is the fixed download report; no dynamic name comes from a request.
    expect(logic.match(/SUBMIT\s+\(([a-z_]+)\)/gi)).toEqual(['SUBMIT (c_download_report)']);
    // No note implementation, reset or deletion API is referenced.
    const code = logic
      .split('\n')
      .filter((line) => !/^\s*"/.test(line))
      .join('\n');
    expect(code).not.toMatch(/SCWB_NOTE_IMPLEMENT|SCWN_NOTE_IMPLEMENT|DEIMPLEMENT|SCWB_NOTE_DELETE/i);
    // Refuses to schedule until Basis confirmed the selection parameter on the live system.
    expect(logic).toContain("c_note_parameter TYPE rsscr_name VALUE 'VERIFY_ME'");
  });

  it('re-checks for a concurrent job after JOB_OPEN and before SUBMIT', () => {
    const logic = source('zcl_nova_sap_notes.clas.abap');
    const open = logic.indexOf("CALL FUNCTION 'JOB_OPEN'");
    const recheck = logic.search(/jobname = @lv_job_name AND jobcount <> @lv_job_count/);
    const submit = logic.indexOf('SUBMIT (c_download_report)');
    expect(open).toBeGreaterThan(0);
    expect(recheck).toBeGreaterThan(open);
    expect(submit).toBeGreaterThan(recheck);
    // Released/ready/running jobs always count; unreleased ('P') ones only when recent, so a leftover
    // from a dump cannot block the note forever.
    expect(logic.slice(recheck, submit)).toContain("status IN ('S','Y','Z','R')");
    expect(logic.slice(recheck, submit)).toMatch(/status = 'P' AND \( sdldate > @lv_since_date/);
    expect(logic).toContain('DATA(lv_since_time) = CONV t( sy-uzeit - 600 ).');
    // Our own job is removed when another one exists.
    expect(logic.slice(recheck, submit)).toMatch(
      /delete_job\( iv_job_name = lv_job_name iv_job_count = lv_job_count \)/,
    );
  });

  it('decides the JOB_CLOSE message from the saved return code, not from delete_job', () => {
    const logic = source('zcl_nova_sap_notes.clas.abap');
    expect(logic).toContain('DATA(lv_close_rc) = sy-subrc.');
    expect(logic).toContain('WHEN lv_close_rc <> 0 THEN `JOB_CLOSE failed`');
    expect(logic).not.toMatch(/WHEN sy-subrc <> 0 THEN `JOB_CLOSE failed`/);
  });

  // /ui2/cl_json with pretty_mode-camel_case: abc_def → abcDef.
  const camel = (name: string) => name.toLowerCase().replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
  function abapComponents(src: string, typeName: string): string[] {
    const block = src.match(new RegExp(`BEGIN OF ${typeName},([\\s\\S]*?)END OF ${typeName}`, 'i'));
    if (!block) throw new Error(`no TYPES block ${typeName}`);
    return [...block[1].matchAll(/^\s*([a-z_]+)\s+TYPE\b/gim)].map((m) => camel(m[1])).sort();
  }
  const keys = (schema: { shape: Record<string, unknown> }) => Object.keys(schema.shape).sort();
  const envelopeKeys = ['contractVersion', 'service', 'servicePackage'];

  it('ABAP structure components map exactly to the TypeScript contract keys', () => {
    const logic = source('zcl_nova_sap_notes.clas.abap');
    const http = source('zcl_nova_sap_notes_http.clas.abap');
    const dl = downloadResponseSchema.shape.results.element;
    const st = statusResponseSchema.shape.notes.element;
    const job = st.shape.jobs.unwrap().element;
    expect(abapComponents(logic, 'ty_download_result')).toEqual(keys(dl));
    expect(abapComponents(logic, 'ty_status')).toEqual(keys(st));
    expect(abapComponents(logic, 'ty_job')).toEqual(keys(job));
    expect([...abapComponents(logic, 'ty_text'), ...envelopeKeys].sort()).toEqual(keys(textResponseSchema));
    expect(abapComponents(http, 'ty_download_answer')).toEqual(keys(downloadResponseSchema));
    expect(abapComponents(http, 'ty_status_answer')).toEqual(keys(statusResponseSchema));
  });

  it('accepts realistic /ui2/cl_json answers (all keys, empty CHAR fields, false booleans)', () => {
    const env = { service: SERVICE_ID, contractVersion: 1, servicePackage: '$ZNOVA' };
    expect(
      downloadResponseSchema.safeParse({
        ...env,
        results: [{ note: '0002267308', outcome: 'refused', jobName: '', jobCount: '', message: 'x' }],
      }).success,
    ).toBe(true);
    const empty = {
      note: '0000000012',
      downloaded: false,
      version: '',
      language: '',
      title: '',
      processingStatus: '',
      processingStatusText: '',
      implementationStatus: '',
      validityRanges: 0,
      correctionObjects: 0,
      jobs: [],
    };
    const full = {
      ...empty,
      note: '0002267308',
      downloaded: true,
      version: '0012',
      language: 'E',
      jobs: [{ jobName: 'ZNOVA_NOTE_0002267308', jobCount: '10101010', status: 'F', startedAt: '20261216101500' }],
    };
    expect(statusResponseSchema.safeParse({ ...env, notes: [full, empty] }).success).toBe(true);
    expect(
      textResponseSchema.safeParse({
        ...env,
        note: '0002267308',
        version: '0012',
        language: 'E',
        title: '',
        format: 'html',
        text: 'x',
      }).success,
    ).toBe(true);
  });
});
