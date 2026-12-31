/** A domain update replaces the whole XML: the three attributes without a SAPWrite input must keep SAP's values. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { mockResponse } from '../../helpers/mock-fetch.js';
import { createClient, mockFetch } from './setup-undici-mock.js';

const { DEFAULT_CONFIG } = await import('../../../src/server/types.js');
const { handleToolCall } = await import('../../../src/handlers/dispatch.js');

const LOCK =
  '<asx:abap xmlns:asx="http://www.sap.com/abapxml"><asx:values><DATA><LOCK_HANDLE>H1</LOCK_HANDLE><CORRNR/><IS_LOCAL>X</IS_LOCAL></DATA></asx:values></asx:abap>';
/** Live capture with all three attributes at their initial values, in the language of the session. */
const CAPTURED = readFileSync(new URL('../../fixtures/xml/domain-with-fixvalues.xml', import.meta.url), 'utf8').replace(
  'masterLanguage="DE"',
  'masterLanguage="EN"',
);
const SET = CAPTURED.replace('<doma:style>00<', '<doma:style>03<').replace(
  '<doma:ampmFormat>false<',
  '<doma:ampmFormat>true<',
);

let stored = SET;
let puts: string[] = [];
let calls: string[] = [];
beforeEach(() => {
  puts = [];
  calls = [];
  mockFetch.mockReset();
  mockFetch.mockImplementation(async (url: string | URL, init?: { method?: string; body?: unknown }) => {
    const action = /_action=(\w+)/.exec(String(url))?.[1];
    calls.push(action ?? init?.method ?? 'GET');
    if (init?.method === 'PUT') puts.push(String(init.body));
    return mockResponse(200, action === 'LOCK' ? LOCK : stored, { 'x-csrf-token': 'T' });
  });
});

const update = (extra: Record<string, unknown>) =>
  handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPWrite', {
    action: 'update',
    type: 'DOMA',
    name: 'BAPI_MTYPE',
    ...extra,
  });

describe('SAPWrite update DOMA', () => {
  it.each([
    ['the description', { description: 'New text' }],
    ['the length', { length: 2 }],
    ['the fixed values', { fixedValues: [{ low: 'X', description: 'x' }] }],
  ])('changing %s keeps output style and AM/PM format', async (_name, change) => {
    stored = SET;
    const result = await update(change);
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toContain('<doma:style>03</doma:style>');
    expect(puts[0]).toContain('<doma:ampmFormat>true</doma:ampmFormat>');
    expect(puts[0]).toContain('<doma:appendExists>false</doma:appendExists>');
  });

  it('sends initial values back as they are', async () => {
    stored = CAPTURED;
    await update({ description: 'New text' });
    for (const field of ['<doma:style>00<', '<doma:ampmFormat>false<', '<doma:appendExists>false<']) {
      expect(puts[0]).toContain(field);
    }
  });

  it.each([
    ['output style', '<doma:style>03</doma:style>', ''],
    ['output style', '<doma:style>03</doma:style>', '<doma:style/>'],
    ['output style', '<doma:style>03</doma:style>', '<doma:style>3x</doma:style>'],
    ['AM/PM format', '<doma:ampmFormat>true</doma:ampmFormat>', ''],
    ['AM/PM format', '<doma:ampmFormat>true</doma:ampmFormat>', '<doma:ampmFormat>X</doma:ampmFormat>'],
    ['append flag', '<doma:appendExists>false</doma:appendExists>', ''],
  ])('refuses when the %s cannot be read (%s -> "%s")', async (label, from, to) => {
    stored = SET.replace(from, to);
    const result = await update({ description: 'New text' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(label);
    expect(result.content[0]!.text).toContain('Nothing was written');
    expect(puts).toHaveLength(0);
    expect(calls).toContain('UNLOCK');
  });

  it.each([
    ['conversionExit', { conversionExit: 'ALPHA' }],
    ['signExists', { signExists: true }],
    ['lowercase', { lowercase: true }],
  ])('refuses when SAP does not send %s, unless the caller gives it', async (field, given) => {
    stored = SET.replace(new RegExp(`<doma:${field}(?:/>|>[^<]*</doma:${field}>)`), '');
    expect(stored).not.toBe(SET);
    const result = await update({ description: 'New text' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(field);
    expect(result.content[0]!.text).toContain('Nothing was written');
    expect(puts).toHaveLength(0);
    expect((await update(given)).isError).toBeUndefined();
    expect(puts).toHaveLength(1);
  });

  it('an empty conversion exit is a value', async () => {
    stored = SET.replace(/<doma:conversionExit(?:\/>|>[^<]*<\/doma:conversionExit>)/, '<doma:conversionExit/>');
    expect((await update({ description: 'New text' })).isError).toBeUndefined();
    expect(puts[0]).toContain('<doma:conversionExit></doma:conversionExit>');
  });

  it.each([
    ['only the length changes', { length: 2 }],
    ['only the description changes', { description: 'New text' }],
    ['the caller sends the fixed values', { fixedValues: [{ low: 'X', description: 'x' }] }],
  ])('refuses a domain with fixed value appends when %s', async (_name, change) => {
    stored = SET.replace('<doma:appendExists>false<', '<doma:appendExists>true<');
    const result = await update(change);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('fixed value append');
    expect(result.content[0]!.text).toContain('Nothing was written');
    expect(puts).toHaveLength(0);
    expect(calls.filter((entry) => entry === 'LOCK' || entry === 'UNLOCK')).toEqual(['LOCK', 'UNLOCK']);
  });

  it('SAPRead always has the three fields, null when SAP does not send them', async () => {
    stored = SET.replace(/<doma:(style|ampmFormat|appendExists)>[^<]*<\/doma:\1>/g, '');
    const read = await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPRead', { type: 'DOMA', name: 'BAPI_MTYPE' });
    expect(JSON.parse(read.content[0]!.text)).toMatchObject({
      outputStyle: null,
      ampmFormat: null,
      appendExists: null,
    });
  });

  it('SAPRead shows what SAP stores', async () => {
    stored = SET.replace('<doma:appendExists>false<', '<doma:appendExists>true<');
    const read = await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPRead', { type: 'DOMA', name: 'BAPI_MTYPE' });
    expect(JSON.parse(read.content[0]!.text)).toMatchObject({
      outputStyle: '03',
      ampmFormat: true,
      appendExists: true,
    });
  });
});

it('a new domain still starts with initial values', async () => {
  const { buildDomainXml } = await import('../../../src/adt/ddic-xml.js');
  const xml = buildDomainXml({ name: 'ZD', description: 'd', package: '$TMP', dataType: 'CHAR', length: 1 });
  for (const field of ['<doma:style>00<', '<doma:ampmFormat>false<', '<doma:appendExists>false<']) {
    expect(xml).toContain(field);
  }
});

describe('SAPWrite create DOMA', () => {
  const create = async (extra: Record<string, unknown>, action = 'create') => {
    const posts: string[] = [];
    mockFetch.mockImplementation(async (_url: string | URL, init?: { method?: string; body?: unknown }) => {
      if (init?.method === 'POST' && String(init.body).includes('<doma:domain')) posts.push(String(init.body));
      return mockResponse(200, CAPTURED, { 'x-csrf-token': 'T' });
    });
    const domain = { type: 'DOMA', name: 'ZCOPY', dataType: 'TIMS', length: 6, ...extra };
    const args =
      action === 'create' ? { action, package: '$TMP', ...domain } : { action, package: '$TMP', objects: [domain] };
    return { result: await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPWrite', args), posts };
  };

  it.each(['create', 'batch_create'])(
    '%s writes output style and AM/PM format as SAPRead returns them',
    async (action) => {
      const { posts } = await create({ outputStyle: '03', ampmFormat: true }, action);
      expect(posts).toHaveLength(1);
      expect(posts[0]).toContain('<doma:style>03</doma:style>');
      expect(posts[0]).toContain('<doma:ampmFormat>true</doma:ampmFormat>');
    },
  );

  it('without them the body stays as it was', async () => {
    const { posts } = await create({});
    expect(posts[0]).toContain('<doma:style>00</doma:style>');
    expect(posts[0]).toContain('<doma:ampmFormat>false</doma:ampmFormat>');
    expect(posts[0]).toContain('<doma:appendExists>false</doma:appendExists>');
  });

  it.each([
    ['a style that is not two digits', { outputStyle: '3' }, 'outputStyle'],
    // SAP derives it from the fixed value appends when it activates the domain.
    ['the append flag', { appendExists: true }, 'appendExists'],
  ])('refuses %s', async (_name, extra, text) => {
    const { result, posts } = await create(extra);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(text);
    expect(posts).toHaveLength(0);
  });
});

it('an update can change output style and AM/PM format, also when SAP does not send the old ones', async () => {
  stored = SET.replace(/<doma:(style|ampmFormat)>[^<]*<\/doma:\1>/g, '');
  const result = await update({ outputStyle: '01', ampmFormat: false });
  expect(result.isError, result.content[0]!.text).toBeUndefined();
  expect(puts[0]).toContain('<doma:style>01</doma:style>');
  expect(puts[0]).toContain('<doma:ampmFormat>false</doma:ampmFormat>');
});
