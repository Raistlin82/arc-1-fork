import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryFile, Registry } from '@abaplint/core';
import { describe, expect, it } from 'vitest';
import { OBJECT_KINDS } from '../../../src/extensions/nova-object-writer/config.js';
import { CONTRACT_VERSION, SERVICE_ID } from '../../../src/extensions/nova-object-writer/contract.js';
import { buildLintConfig } from '../../../src/lint/config-builder.js';

// The ABAP service of ADR-0016 is a documentation sample (never installed by ARC-1). This guard keeps
// it parseable by abaplint at SAP_BASIS 7.50 and aligned with the extension's wire contract.

const DIR = join(__dirname, '../../../docs/extensions/nova-object-writer/abap');
const files = readdirSync(DIR).filter((f) => f.endsWith('.abap'));
const source = (name: string) => readFileSync(join(DIR, name), 'utf8');
const code = (name: string) =>
  source(name)
    .split('\n')
    .filter((line) => !/^\s*"/.test(line))
    .join('\n');

describe('nova-object-writer ABAP sample', () => {
  it('ships the logic class and the HTTP handler', () => {
    expect(files.sort()).toEqual(['zcl_nova_object_writer.clas.abap', 'zcl_nova_object_writer_http.clas.abap']);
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

  it('matches the extension contract', () => {
    const http = source('zcl_nova_object_writer_http.clas.abap');
    const logic = source('zcl_nova_object_writer.clas.abap');
    expect(http).toContain(`c_service TYPE string VALUE \`${SERVICE_ID}\``);
    expect(http).toContain(`c_contract_version TYPE i VALUE ${CONTRACT_VERSION}`);
    expect(logic).toContain("c_local_package TYPE devclass VALUE '$ZNOVA'");
    expect(logic).toContain("c_logic_class TYPE sobj_name VALUE 'ZCL_NOVA_OBJECT_WRITER'");
    expect(logic).toContain('c_allow_sap_base_tables TYPE abap_bool VALUE abap_false');
    for (const kind of OBJECT_KINDS) expect(logic).toContain(`\`${kind}\``);
  });

  it('ships every kind switched off until the live qualification', () => {
    const logic = source('zcl_nova_object_writer.clas.abap');
    const switches = [...logic.matchAll(/c_verified_\w+ TYPE abap_bool VALUE (abap_\w+)/g)].map((m) => m[1]);
    expect(switches).toHaveLength(OBJECT_KINDS.length);
    expect(new Set(switches)).toEqual(new Set(['abap_false']));
  });

  it('calls only the fixed SAP APIs and never deletes, generates or dispatches', () => {
    const logic = code('zcl_nova_object_writer.clas.abap');
    const http = code('zcl_nova_object_writer_http.clas.abap');
    const called = [...`${logic}\n${http}`.matchAll(/CALL FUNCTION\s+('[A-Z_]+'|\S+)/g)].map((m) => m[1]);
    expect(called.sort()).toEqual(["'DDIF_VIEW_ACTIVATE'", "'DDIF_VIEW_GET'", "'DDIF_VIEW_PUT'", "'RS_CORR_INSERT'"]);
    expect(`${logic}\n${http}`).not.toMatch(
      /\bDELETE\s|\bSUBMIT\b|GENERATE SUBROUTINE|VIEW_MAINTENANCE_|CALL METHOD \(|CALL TRANSACTION|INSERT REPORT|_DELETE'/,
    );
  });

  it('reads the newest version and re-checks the version token and view class before an update', () => {
    const logic = code('zcl_nova_object_writer.clas.abap');
    expect(logic).toMatch(/state\s+= 'M'/);
    expect(logic).toMatch(/is_view-expected_version <> version_token\( is_view-name \)/);
    expect(logic).toMatch(/an update may not change the view class/);
    expect(source('zcl_nova_object_writer_http.clas.abap')).toContain('|expectedVersion|');
  });

  it('pins both service classes to the local package in check_environment', () => {
    const logic = code('zcl_nova_object_writer.clas.abap');
    expect(logic).toMatch(/obj_name = @c_handler_class/);
    expect(logic).toMatch(/obj_name = @c_logic_class/);
  });

  it('refuses requests without the CSRF headers and with unknown keys', () => {
    const http = source('zcl_nova_object_writer_http.clas.abap');
    expect(http).toContain('x-nova-request-id');
    expect(http).toContain('application/json');
    expect(http).toMatch(/only_known_keys\( iv_body = lv_body iv_allowed = c_view_keys \)/);
  });
});
