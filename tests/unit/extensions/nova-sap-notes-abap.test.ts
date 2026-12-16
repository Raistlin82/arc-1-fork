import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryFile, Registry } from '@abaplint/core';
import { describe, expect, it } from 'vitest';
import { CONTRACT_VERSION, SERVICE_ID } from '../../../src/extensions/nova-sap-notes/contract.js';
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
});
