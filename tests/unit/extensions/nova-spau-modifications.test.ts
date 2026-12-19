import { describe, expect, it } from 'vitest';
import {
  buildInventory,
  type ClassifyInput,
  classIncludeOf,
  classifyEntry,
  compareSources,
  deltaBase,
  parseSmodilogRow,
  type SMODILOG_COLUMNS,
  splitPaddedSubName,
  versionTargetOf,
} from '../../../src/extensions/nova-spau/modifications.js';

const pad30 = (s: string) => s.padEnd(30, ' ');

function row(fields: Partial<Record<(typeof SMODILOG_COLUMNS)[number], string>>): Record<string, string> {
  return {
    OBJ_TYPE: 'PROG',
    OBJ_NAME: 'SAPMV45A',
    SUB_TYPE: 'REPS',
    SUB_NAME: 'MV45AFZZ',
    INT_TYPE: '',
    INT_NAME: '',
    OPERATION: 'MOD',
    MOD_USER: 'DEV1',
    MOD_DATE: '20260101',
    ...fields,
  };
}

describe('nova-spau modifications — SUB_NAME padded to 30 characters', () => {
  it('splits the owner (first 30 characters) from the component', () => {
    expect(splitPaddedSubName(`${pad30('CL_SALES_HELPER')}CHECK_ORDER`)).toEqual({
      owner: 'CL_SALES_HELPER',
      component: 'CHECK_ORDER',
    });
  });

  it('splits a 30-character owner that has no padding at all', () => {
    const owner = 'CL_A_VERY_LONG_CLASS_NAME_XY30';
    expect(owner).toHaveLength(30);
    expect(splitPaddedSubName(`${owner}RUN`)).toEqual({ owner, component: 'RUN' });
  });

  it('keeps a plain name (30 characters or fewer) whole', () => {
    expect(splitPaddedSubName('MV45AFZZ')).toEqual({ owner: 'MV45AFZZ' });
  });

  it('flags padding collapsed in transit instead of guessing silently', () => {
    expect(splitPaddedSubName('CL_SALES_HELPER CHECK_ORDER')).toEqual({
      owner: 'CL_SALES_HELPER',
      component: 'CHECK_ORDER',
      paddingLost: true,
    });
  });

  it('does not split a trimmed padded name into a fake component', () => {
    // Trailing blanks only: the owner alone.
    expect(splitPaddedSubName(`${pad30('CL_X')}   `)).toEqual({ owner: 'CL_X' });
  });
});

describe('nova-spau modifications — the NOTE operation', () => {
  it('keeps note corrections apart from modifications, never drops them', () => {
    const inv = buildInventory([
      row({ OPERATION: 'MOD' }),
      row({ OPERATION: 'NOTE', INT_NAME: '0002345678' }),
      row({ OPERATION: 'INS', SUB_NAME: 'MV45AFZB' }),
    ]);
    expect(inv.modifications).toHaveLength(2);
    expect(inv.noteCorrections).toHaveLength(1);
    expect(inv.totalRows).toBe(3);
  });

  it('treats a blank operation as a modification, not as a note (a SQL `<> NOTE` filter would lose NULLs)', () => {
    const inv = buildInventory([row({ OPERATION: '' })]);
    expect(inv.modifications).toHaveLength(1);
    expect(inv.modifications[0]?.operation).toBe('');
    expect(inv.noteCorrections).toHaveLength(0);
  });

  it('recognises NOTE regardless of case and padding', () => {
    expect(parseSmodilogRow(row({ OPERATION: ' note ' })).isNote).toBe(true);
  });

  it('parses the note number from INT_NAME without leading zeros', () => {
    expect(parseSmodilogRow(row({ OPERATION: 'NOTE', INT_NAME: '0002345678' })).noteNumber).toBe('2345678');
  });
});

describe('nova-spau modifications — class includes (includes/implementations is the CCIMP)', () => {
  const inc = (cls: string, suffix: string) => `${cls.padEnd(30, '=')}${suffix}`;

  it('maps CCIMP to the ADT include `implementations` (local class implementations, not methods)', () => {
    expect(classIncludeOf(inc('CL_SALES_HELPER', 'CCIMP'))).toEqual({
      className: 'CL_SALES_HELPER',
      adtInclude: 'implementations',
    });
  });

  it.each([
    ['CCDEF', 'definitions'],
    ['CCMAC', 'macros'],
    ['CCAU', 'testclasses'],
    ['CU', 'main'],
    ['CO', 'main'],
    ['CI', 'main'],
    ['CP', 'main'],
  ])('maps %s to %s', (suffix, adtInclude) => {
    expect(classIncludeOf(inc('CL_X', suffix))?.adtInclude).toBe(adtInclude);
  });

  it('maps a method include CMnnn to main and keeps the method include id', () => {
    expect(classIncludeOf(inc('CL_X', 'CM001'))).toEqual({
      className: 'CL_X',
      adtInclude: 'main',
      methodInclude: 'CM001',
    });
  });

  it('returns undefined for a program include', () => {
    expect(classIncludeOf('MV45AFZZ')).toBeUndefined();
  });
});

describe('nova-spau modifications — version targets', () => {
  it('a class CCIMP include reads the `implementations` versions', () => {
    const entry = parseSmodilogRow(
      row({ OBJ_TYPE: 'CLAS', OBJ_NAME: 'CL_X', SUB_TYPE: 'REPS', SUB_NAME: `${'CL_X'.padEnd(30, '=')}CCIMP` }),
    );
    expect(versionTargetOf(entry)).toEqual({ type: 'CLAS', name: 'CL_X', include: 'implementations' });
  });

  it('a method (METH, padded SUB_NAME) reads the class main versions', () => {
    const entry = parseSmodilogRow(
      row({ OBJ_TYPE: 'CLAS', OBJ_NAME: 'CL_X', SUB_TYPE: 'METH', SUB_NAME: `${pad30('CL_X')}RUN` }),
    );
    expect(entry.subOwner).toBe('CL_X');
    expect(entry.subComponent).toBe('RUN');
    expect(versionTargetOf(entry)).toEqual({ type: 'CLAS', name: 'CL_X', include: 'main' });
  });

  it('a program include reads INCL, the main program reads PROG', () => {
    expect(versionTargetOf(parseSmodilogRow(row({})))).toEqual({ type: 'INCL', name: 'MV45AFZZ' });
    expect(versionTargetOf(parseSmodilogRow(row({ SUB_NAME: 'SAPMV45A' })))).toEqual({
      type: 'PROG',
      name: 'SAPMV45A',
    });
  });

  it('a function module reads FUNC with its group', () => {
    const entry = parseSmodilogRow(row({ OBJ_TYPE: 'FUGR', OBJ_NAME: 'V45A', SUB_TYPE: 'FUNC', SUB_NAME: 'Z_FM' }));
    expect(versionTargetOf(entry)).toEqual({ type: 'FUNC', name: 'Z_FM', group: 'V45A' });
  });

  it('anything else has no version target (no guess)', () => {
    expect(
      versionTargetOf(parseSmodilogRow(row({ OBJ_TYPE: 'TABL', SUB_TYPE: 'TABD', SUB_NAME: 'VBAK' }))),
    ).toBeUndefined();
  });
});

describe('nova-spau modifications — author "SAP" decides whether the delta can be reconstructed', () => {
  it('uses the newest SAP-authored version as the base', () => {
    const base = deltaBase([
      { author: 'SAP', timestamp: '2024-01-01T00:00:00Z', uri: '/v/1' },
      { author: 'DEV1', timestamp: '2025-01-01T00:00:00Z', uri: '/v/2' },
      { author: 'SAP', timestamp: '2026-01-01T00:00:00Z', uri: '/v/3' },
    ]);
    expect(base).toEqual({ reconstructable: true, baseUri: '/v/3', baseTimestamp: '2026-01-01T00:00:00Z' });
  });

  it('is not reconstructable without an SAP-authored version', () => {
    expect(deltaBase([{ author: 'DEV1', timestamp: '2025-01-01T00:00:00Z', uri: '/v/2' }]).reconstructable).toBe(false);
  });

  it('matches the author exactly: SAPUSER or DDIC is not SAP', () => {
    expect(
      deltaBase([
        { author: 'SAPUSER', timestamp: '2025-01-01T00:00:00Z', uri: '/v/1' },
        { author: 'DDIC', timestamp: '2025-01-01T00:00:00Z', uri: '/v/2' },
      ]).reconstructable,
    ).toBe(false);
    expect(deltaBase([{ author: ' sap ', timestamp: '2025-01-01T00:00:00Z', uri: '/v/1' }]).reconstructable).toBe(true);
  });
});

describe('nova-spau modifications — source comparison', () => {
  it('ignores line endings and trailing blanks only', () => {
    expect(compareSources('A = 1.  \r\nB = 2.', 'A = 1.\nB = 2.').equal).toBe(true);
  });
  it('any other difference is a difference', () => {
    expect(compareSources('a = 1.', 'A = 1.').equal).toBe(false);
    expect(compareSources('A = 1.', ' A = 1.').equal).toBe(false);
  });
  it('reports both hashes', () => {
    const c = compareSources('x', 'y');
    expect(c.currentSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(c.sapSha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('nova-spau modifications — deterministic classification (R1–R6)', () => {
  const sapOld = { author: 'SAP', timestamp: '2024-01-01T00:00:00Z', uri: '/v/1' };
  const custMod = { author: 'DEV1', timestamp: '2025-01-01T00:00:00Z', uri: '/v/2' };
  const sapNew = { author: 'SAP', timestamp: '2026-01-01T00:00:00Z', uri: '/v/3' };
  const modification: ClassifyInput = { isNote: false };
  const note: ClassifyInput = { isNote: true, noteNumber: '2345678' };

  it('R1: a customer change followed by an SAP version is a conflict, before any reset proof', () => {
    const result = classifyEntry({
      ...modification,
      revisions: [sapOld, custMod, sapNew],
      comparison: compareSources('same', 'same'),
    });
    expect(result.classification).toBe('conflict');
    expect(result.rule).toBe('R1');
  });

  it('R1: a manual modification and a note on the same object is a conflict, even for the note', () => {
    expect(classifyEntry({ ...note, noteLinked: true, overlapsOtherOrigin: true }).classification).toBe('conflict');
  });

  it('R2: reset only with proof that the source equals the SAP version', () => {
    const result = classifyEntry({
      ...note,
      noteLinked: true,
      revisions: [custMod, sapNew],
      comparison: compareSources('a', 'a'),
    });
    expect(result.classification).toBe('reset_candidate');
    expect(result.rule).toBe('R2');
  });

  it('R2: no reset without the comparison, even when everything else suggests it', () => {
    const result = classifyEntry({ ...note, noteLinked: true, revisions: [custMod, sapNew] });
    expect(result.classification).not.toBe('reset_candidate');
  });

  it('R2: no reset when the sources differ', () => {
    expect(
      classifyEntry({ ...note, noteLinked: true, revisions: [sapNew], comparison: compareSources('a', 'b') })
        .classification,
    ).not.toBe('reset_candidate');
  });

  it('R2: no reset when the comparison is against a non-SAP version', () => {
    expect(
      classifyEntry({ ...note, noteLinked: true, revisions: [custMod], comparison: compareSources('a', 'a') })
        .classification,
    ).not.toBe('reset_candidate');
  });

  it('R3: a note without a verified link is "adopt, not verified"', () => {
    const result = classifyEntry({ ...note });
    expect(result.classification).toBe('adopt_unverified');
    expect(result.rule).toBe('R3');
    expect(classifyEntry({ isNote: true }).classification).toBe('adopt_unverified');
  });

  it('R4: a note with a verified link is "adopt"', () => {
    expect(classifyEntry({ ...note, noteLinked: true }).classification).toBe('adopt_note');
  });

  it('R5: a modification with an SAP base is "adjust" (delta reconstructable)', () => {
    const result = classifyEntry({
      ...modification,
      revisions: [sapOld, custMod],
      comparison: compareSources('a', 'b'),
    });
    expect(result.classification).toBe('adjust');
    expect(result.rule).toBe('R5');
  });

  it('R6: a modification without an SAP base needs review', () => {
    const result = classifyEntry({ ...modification, revisions: [custMod] });
    expect(result.classification).toBe('review');
    expect(result.rule).toBe('R6');
    expect(classifyEntry(modification).classification).toBe('review');
  });

  it('always leaves the decision to a person and lists the reasons', () => {
    const result = classifyEntry(modification);
    expect(result.decision).toBe('person');
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it('is deterministic: revision order does not matter', () => {
    const a = classifyEntry({ ...modification, revisions: [sapOld, custMod, sapNew] });
    const b = classifyEntry({ ...modification, revisions: [sapNew, sapOld, custMod] });
    expect(a).toEqual(b);
  });
});

describe('nova-spau modifications — inventory grouping', () => {
  it('groups rows per object and marks objects touched by both a modification and a note', () => {
    const inv = buildInventory([
      row({ OPERATION: 'MOD' }),
      row({ OPERATION: 'NOTE', INT_NAME: '0002345678' }),
      row({ OBJ_NAME: 'SAPMV45B', SUB_NAME: 'MV45BFZZ', OPERATION: 'NOTE', INT_NAME: '1' }),
    ]);
    const a = inv.objects.find((o) => o.objName === 'SAPMV45A');
    const b = inv.objects.find((o) => o.objName === 'SAPMV45B');
    expect(a?.origins).toEqual(['modification', 'note']);
    expect(b?.origins).toEqual(['note']);
    expect(a?.notes).toEqual(['2345678']);
  });

  it('an SMODILOG row without OBJ_NAME is refused, not silently skipped', () => {
    expect(() => parseSmodilogRow(row({ OBJ_NAME: '' }))).toThrow(/OBJ_NAME/);
  });
});
