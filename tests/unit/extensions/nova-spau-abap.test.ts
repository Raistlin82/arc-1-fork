import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryFile, Registry } from '@abaplint/core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, SAP_AUTO_ADJUST_REPORT } from '../../../src/extensions/nova-spau/config.js';
import { CONTRACT_VERSION, SERVICE_ID, worklistItemSchema } from '../../../src/extensions/nova-spau/contract.js';
import { CHECK_MARKER, PARAMETER_PLACEHOLDER, WORKLIST_MARKER } from '../../../src/extensions/nova-spau/tools.js';
import { buildLintConfig } from '../../../src/lint/config-builder.js';

// The ABAP objects of ADR-0013 are documentation samples (never installed by ARC-1). This guard keeps
// them parseable by abaplint and aligned with the extension's output contract and boundaries.

const DIR = join(__dirname, '../../../docs/extensions/nova-spau/abap');
const files = readdirSync(DIR).filter((f) => f.endsWith('.abap'));
const source = (name: string) => readFileSync(join(DIR, name), 'utf8');

describe('nova-spau ABAP samples', () => {
  it('ships the worklist class, its tests and the check wrapper', () => {
    expect(files.sort()).toEqual([
      'zcl_nova_spau_worklist.clas.abap',
      'zcl_nova_spau_worklist.clas.testclasses.abap',
      'znova_spau_auto_adj_check.prog.abap',
    ]);
  });

  it('parses without abaplint syntax errors at 7.58', () => {
    const reg = new Registry(buildLintConfig({ abapRelease: '758' }));
    for (const f of files) reg.addFile(new MemoryFile(f, source(f)));
    reg.parse();
    const parserErrors = reg
      .findIssues()
      .filter((i) => i.getKey() === 'parser_error')
      .map((i) => `${i.getFilename()}:${i.getStart().getRow()} ${i.getMessage()}`);
    expect(parserErrors).toEqual([]);
  });

  it('matches the extension configuration and contract', () => {
    const cls = source('zcl_nova_spau_worklist.clas.abap');
    const prog = source('znova_spau_auto_adj_check.prog.abap');
    for (const src of [cls, prog]) {
      expect(src).toMatch(new RegExp(`c_service\\s+TYPE string VALUE \`${SERVICE_ID}\``));
      expect(src).toMatch(new RegExp(`c_contract\\s+TYPE i VALUE ${CONTRACT_VERSION}`));
      expect(src).toMatch(/c_local_package\s+TYPE devclass VALUE '\$ZNOVA'/);
    }
    expect(DEFAULT_CONFIG.localPackage).toBe('$ZNOVA');
    expect(cls.startsWith(WORKLIST_MARKER)).toBe(true);
    expect(prog.startsWith(CHECK_MARKER)).toBe(true);
    expect(cls).toContain(`c_this_class TYPE seoclsname VALUE '${DEFAULT_CONFIG.worklistClass}'`);
    expect(prog).toContain(`REPORT ${DEFAULT_CONFIG.checkReport.toLowerCase()} `);
    expect(prog).toMatch(new RegExp(`c_this_report\\s+TYPE progname VALUE '${DEFAULT_CONFIG.checkReport}'`));
    expect(prog).toContain(`'${SAP_AUTO_ADJUST_REPORT}'`);
  });

  it('item records carry exactly the contract fields', () => {
    const cls = source('zcl_nova_spau_worklist.clas.abap');
    const method = cls.match(/METHOD item_record\.([\s\S]*?)ENDMETHOD\./)?.[1] ?? '';
    const keys = [...method.matchAll(/"([a-zA-Z]+)":/g)].map((m) => m[1]).sort();
    expect(keys).toEqual(Object.keys(worklistItemSchema.shape).sort());
  });

  it('refuses a radio-button check parameter before SUBMIT (only checkbox or plain parameter)', () => {
    const prog = source('znova_spau_auto_adj_check.prog.abap');
    const radioGuard = prog.search(
      /lt_info\[ name = c_check_parameter kind = 'P' \]-radio IS NOT INITIAL\.\s+lv_message = [^\n]+\s+PERFORM refuse USING `refused`/,
    );
    expect(radioGuard).toBeGreaterThan(0);
    expect(radioGuard).toBeLessThan(prog.indexOf('SUBMIT (c_adjust_report)'));
  });

  it('ships both placeholders that refuse until Basis verified them on the release', () => {
    expect(source('znova_spau_auto_adj_check.prog.abap')).toContain(
      `c_check_parameter TYPE rsscr_name VALUE '${PARAMETER_PLACEHOLDER}'`,
    );
    expect(source('zcl_nova_spau_worklist.clas.abap')).toContain(
      'CONSTANTS c_collector_verified TYPE abap_bool VALUE abap_false.',
    );
  });
});
