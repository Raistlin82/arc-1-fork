import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryFile, Registry } from '@abaplint/core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../../src/extensions/nova-object-writer/config.js';
import { CONTRACT_VERSION, SERVICE_ID } from '../../../src/extensions/nova-object-writer/contract.js';
import { buildLintConfig } from '../../../src/lint/config-builder.js';

// The ABAP services of ADR-0014 are documentation samples (never installed by ARC-1). This guard keeps
// them parseable by abaplint at SAP_BASIS 7.50 (ECC) and aligned with the extension's wire contract.

const DIR = join(__dirname, '../../../docs/extensions/nova-object-writer/abap');
const files = readdirSync(DIR).filter((f) => f.endsWith('.abap'));
const source = (name: string) => readFileSync(join(DIR, name), 'utf8');
const code = (name: string) =>
  source(name)
    .split('\n')
    .filter((line) => !/^\s*"/.test(line))
    .join('\n');

describe('nova-object-writer ABAP sample', () => {
  it('ships a read pair (installed on ECC and S/4) and a write pair (S/4 only)', () => {
    expect(files.sort()).toEqual([
      'zcl_nova_obj_read_http.clas.abap',
      'zcl_nova_obj_reader.clas.abap',
      'zcl_nova_obj_write_http.clas.abap',
      'zcl_nova_obj_writer.clas.abap',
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

  it('matches the extension contract and configuration defaults', () => {
    const reader = source('zcl_nova_obj_reader.clas.abap');
    expect(reader).toContain(`c_service TYPE string VALUE \`${SERVICE_ID}\``);
    expect(reader).toContain(`c_contract_version TYPE i VALUE ${CONTRACT_VERSION}`);
    expect(reader).toContain(`c_local_package TYPE devclass VALUE '${DEFAULT_CONFIG.localPackage}'`);
    expect(source('zcl_nova_obj_read_http.clas.abap')).toContain(`VALUE '${DEFAULT_CONFIG.readHandlerClass}'`);
    expect(source('zcl_nova_obj_write_http.clas.abap')).toContain(`VALUE '${DEFAULT_CONFIG.writeHandlerClass}'`);
  });

  it('keeps the read side free of any write API', () => {
    for (const f of ['zcl_nova_obj_reader.clas.abap', 'zcl_nova_obj_read_http.clas.abap']) {
      expect(code(f)).not.toMatch(/INSERT|_WRITE'|RS_CORR|ACTIVATE|DELETE|MODIFY|UPDATE|COMMIT|zcl_nova_obj_writer/i);
    }
    expect(code('zcl_nova_obj_read_http.clas.abap')).toContain('<> `GET`');
  });

  it('writes only through the abapGit APIs, never deletes, and ships with both types switched off', () => {
    const writer = code('zcl_nova_obj_writer.clas.abap');
    const fms = [...writer.matchAll(/CALL FUNCTION '([A-Z_]+)'/g)].map((m) => m[1]).sort();
    expect(fms).toEqual([
      'RPY_DYNPRO_INSERT',
      'RS_CORR_INSERT',
      'RS_CUA_INTERNAL_WRITE',
      'RS_INSERT_INTO_WORKING_AREA',
      'RS_WORKING_OBJECTS_ACTIVATE',
    ]);
    expect(writer).not.toMatch(/RS_SCRP_DELETE|DELETE FROM|INSERT \w+ FROM|\bSUBMIT\b|\bGENERATE\b/i);
    expect(writer).toContain('c_dynp_write_enabled TYPE abap_bool VALUE abap_false');
    expect(writer).toContain('c_cuad_write_enabled TYPE abap_bool VALUE abap_false');
    // Transport mandatory (modifiable workbench request), transportable package, S_DEVELOP 02.
    expect(writer).toContain("lv_function <> 'K'");
    expect(writer).toContain("lv_status <> 'D'");
    expect(writer).toContain("devclass(1) = '$'");
    expect(writer.match(/iv_activity = '02'/g)).toHaveLength(2);
  });

  it('checks customer namespace, SAP originals and S_DEVELOP before reading', () => {
    const reader = code('zcl_nova_obj_reader.clas.abap');
    expect(reader).toContain("AUTHORITY-CHECK OBJECT 'S_DEVELOP'");
    expect(reader).toContain("lv_srcsystem = 'SAP'");
    expect(reader).toMatch(/is_customer_name\( es_parent-name \) = abap_false/);
    expect(reader).toContain("initial_components = 'suppress'");
  });
});
