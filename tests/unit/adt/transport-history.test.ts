import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseTransportList } from '../../../src/adt/transport.js';
import {
  filterSortPage,
  formatReleaseMoment,
  normalizeRequestIds,
  parseReleaseBoundary,
  type ReleasedListFilters,
  type ReleasedTransport,
  releasedFromAdtRequest,
} from '../../../src/adt/transport-history.js';

const fixture = readFileSync(join(import.meta.dirname, '../../fixtures/xml/transport-released-a4h-758.xml'), 'utf-8');

function item(id: string, releasedAt: string | null, extra: Partial<ReleasedTransport> = {}): ReleasedTransport {
  return {
    id,
    origin: id.slice(0, 3),
    description: '',
    owner: 'DEV',
    type: 'K',
    status: 'R',
    target: 'S4Q',
    releasedAt,
    objects: [],
    objectsComplete: true,
    ...extra,
  };
}

const allTypes: ReleasedListFilters = { requestTypes: ['K', 'W'] };

describe('parseReleaseBoundary', () => {
  it('expands a bare date to the start (from) or end (to) of the day', () => {
    expect(parseReleaseBoundary('2026-12-01', 'from')).toEqual({ date: '20261201', time: '000000' });
    expect(parseReleaseBoundary('2026-12-01', 'to')).toEqual({ date: '20261201', time: '235959' });
    expect(parseReleaseBoundary('20261201', 'from')).toEqual({ date: '20261201', time: '000000' });
  });

  it('accepts date-times and the compact 14-digit form', () => {
    expect(parseReleaseBoundary('2026-12-01T08:30:15', 'from')).toEqual({ date: '20261201', time: '083015' });
    expect(parseReleaseBoundary('2026-12-01T08:30', 'to')).toEqual({ date: '20261201', time: '083059' });
    expect(parseReleaseBoundary('20261201083015', 'from')).toEqual({ date: '20261201', time: '083015' });
  });

  it('returns undefined for an omitted bound', () => {
    expect(parseReleaseBoundary(undefined, 'from')).toBeUndefined();
    expect(parseReleaseBoundary('  ', 'to')).toBeUndefined();
  });

  it('refuses time zones, impossible dates and times', () => {
    expect(() => parseReleaseBoundary('2026-12-01T08:30:00Z', 'from')).toThrow(/SAP system time/);
    expect(() => parseReleaseBoundary('2026-02-30', 'from')).toThrow(/calendar date/);
    expect(() => parseReleaseBoundary('2026-12-01T25:00', 'from')).toThrow(/invalid time/);
    expect(() => parseReleaseBoundary('yesterday', 'to')).toThrow(/releasedTo/);
  });
});

describe('normalizeRequestIds', () => {
  it('upper-cases, trims and de-duplicates', () => {
    expect(normalizeRequestIds([' devk900001', 'DEVK900001', 'S4QK000123'], 'ids', 10)).toEqual([
      'DEVK900001',
      'S4QK000123',
    ]);
  });

  it('refuses non-arrays, malformed numbers and oversized lists', () => {
    expect(() => normalizeRequestIds('DEVK900001', 'ids', 10)).toThrow(/array/);
    expect(() => normalizeRequestIds(["DEVK900001' OR '1'='1"], 'ids', 10)).toThrow(/not a CTS request number/);
    expect(() => normalizeRequestIds(['DEVK900001', 'DEVK900002'], 'excludeIds', 1)).toThrow(/at most 1/);
  });
});

describe('formatReleaseMoment', () => {
  it('formats E070 date/time and rejects empty dates', () => {
    expect(formatReleaseMoment('20261201', '083015')).toBe('2026-12-01T08:30:15');
    expect(formatReleaseMoment('2026-12-01', '08:30:15')).toBe('2026-12-01T08:30:15');
    expect(formatReleaseMoment('00000000', '000000')).toBeNull();
    expect(formatReleaseMoment('', '')).toBeNull();
  });
});

describe('filterSortPage', () => {
  const items = [
    item('DEVK900003', '2026-12-03T10:00:00'),
    item('DEVK900001', '2026-12-01T10:00:00', { owner: 'ALICE' }),
    item('DEVK900002', '2026-12-02T10:00:00', { type: 'W', target: 'S4Q', targetClient: '100' }),
    item('DEVK900004', null),
    item('DEVK900005', '2026-12-04T10:00:00', { status: 'D' }),
  ];

  it('sorts by release time (undated last), drops unreleased, and pages', () => {
    const first = filterSortPage(items, allTypes, { offset: 0, limit: 2 });
    expect(first.total).toBe(4);
    expect(first.page.map((t) => t.id)).toEqual(['DEVK900001', 'DEVK900002']);
    expect(first.nextOffset).toBe(2);
    const second = filterSortPage(items, allTypes, { offset: 2, limit: 2 });
    expect(second.page.map((t) => t.id)).toEqual(['DEVK900003', 'DEVK900004']);
    expect(second.nextOffset).toBeUndefined();
  });

  it('applies exclude, only, owner, type and SYS.CLIENT target filters', () => {
    expect(
      filterSortPage(items, { ...allTypes, excludeIds: ['DEVK900001'] }, { offset: 0, limit: 10 }).page.map(
        (t) => t.id,
      ),
    ).toEqual(['DEVK900002', 'DEVK900003', 'DEVK900004']);
    expect(
      filterSortPage(items, { ...allTypes, ids: ['DEVK900003', 'DEVK900005'] }, { offset: 0, limit: 10 }).page.map(
        (t) => t.id,
      ),
    ).toEqual(['DEVK900003']);
    expect(
      filterSortPage(items, { ...allTypes, owner: 'alice' }, { offset: 0, limit: 10 }).page.map((t) => t.id),
    ).toEqual(['DEVK900001']);
    expect(filterSortPage(items, { requestTypes: ['W'] }, { offset: 0, limit: 10 }).page.map((t) => t.id)).toEqual([
      'DEVK900002',
    ]);
    expect(
      filterSortPage(items, { ...allTypes, target: 's4q.100' }, { offset: 0, limit: 10 }).page.map((t) => t.id),
    ).toEqual(['DEVK900002']);
  });

  it('filters inclusively by release time and counts undated entries as incomplete', () => {
    const result = filterSortPage(
      items,
      {
        ...allTypes,
        releasedFrom: { date: '20261202', time: '100000' },
        releasedTo: { date: '20261203', time: '100000' },
      },
      { offset: 0, limit: 10 },
    );
    expect(result.page.map((t) => t.id)).toEqual(['DEVK900002', 'DEVK900003']);
    expect(result.undated).toBe(1);
  });
});

describe('ADT mapping of a released request (live a4h 758 fixture)', () => {
  it('keeps lastChanged, drops the CORR RELE comment and reports releasedAt', () => {
    const [request] = parseTransportList(fixture, '/sap/bc/adt/cts/transportrequests/A4HK906291');
    expect(request?.lastChanged).toBe('20260623112344');
    const released = releasedFromAdtRequest(request!);
    expect(released).toMatchObject({
      id: 'A4HK906291',
      type: 'K',
      status: 'R',
      owner: 'MARIAN',
      releasedAt: '2026-06-23T11:23:44',
    });
    expect(released.objects).toEqual([{ pgmid: 'LIMU', type: 'METH', name: 'ZCL_ARC1_DEMO_CALC            SUBTRACT' }]);
  });
});
