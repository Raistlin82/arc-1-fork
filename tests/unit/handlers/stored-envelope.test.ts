/** An update replaces the whole XML: original language, language version and origin stay SAP's. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';
import { rootAttributes, StoredObject } from '../../helpers/stored-object.js';
import { AdtClient, createClient, mockFetch } from './setup-undici-mock.js';

const { handleToolCall } = await import('../../../src/handlers/dispatch.js');
const { buildCreateXml } = await import('../../../src/handlers/write-helpers.js');

/** Live captures, with values that ARC-1's own create body never has. */
const captured = (file: string) =>
  readFileSync(new URL(`../../fixtures/xml/${file}`, import.meta.url), 'utf8')
    .replace(/adtcore:masterLanguage="\w+"/, 'adtcore:masterLanguage="EN"')
    .replace(/adtcore:responsible="\w+"/, 'adtcore:responsible="OWNER"')
    .replace(/adtcore:masterSystem="\w+"/, 'adtcore:masterSystem="DEV"')
    .replace(/adtcore:abapLanguageVersion="\w+"/, 'adtcore:abapLanguageVersion="keyUser"');

const TYPES = [
  { type: 'DOMA', xml: captured('domain-with-fixvalues.xml'), create: { dataType: 'CHAR', length: 1 }, origin: true },
  { type: 'DTEL', xml: captured('dataelement-metadata.xml'), create: { dataType: 'CHAR', length: 1 }, origin: true },
  { type: 'TTYP', xml: captured('tabletype-stringtab.xml'), create: { rowType: 'STRING' }, origin: false },
  { type: 'SRVB', xml: captured('service-binding.xml'), create: { serviceDefinition: 'ZSD' }, origin: false },
];

const sap = new StoredObject();
beforeEach(() => {
  sap.puts.length = 0;
  sap.calls.length = 0;
  sap.languages.length = 0;
  sap.byLanguage = {};
  mockFetch.mockReset();
  mockFetch.mockImplementation(sap.fetch);
});

describe.each(TYPES)('SAPWrite update $type', ({ type, xml, create, origin }) => {
  const update = (stored: string, config = {}, change: Record<string, unknown> = {}) => {
    sap.xml = stored;
    return handleToolCall(createClient(), { ...DEFAULT_CONFIG, username: 'WRITER', ...config }, 'SAPWrite', {
      action: 'update',
      type,
      name: 'ZOBJ',
      description: 'New text',
      ...change,
    });
  };
  const refused = async (stored: string, reason: string, config = {}, change = {}) => {
    const result = await update(stored, config, change);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(reason);
    expect(result.content[0]!.text).toContain('Nothing was written');
    expect(sap.puts).toHaveLength(0);
    expect(sap.calls).toContain('UNLOCK');
  };

  it('keeps language version and origin, and names the user of the connection', async () => {
    const result = await update(xml);
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    expect(rootAttributes(sap.puts[0]!)).toMatchObject({
      'adtcore:description': 'New text',
      'adtcore:masterLanguage': 'EN',
      // ADT keeps the stored owner whatever the body says; a stored owner may no longer be a user.
      'adtcore:responsible': 'WRITER',
      'adtcore:abapLanguageVersion': 'keyUser',
      ...(origin ? { 'adtcore:masterSystem': 'DEV' } : {}),
    });
  });

  const german = xml.replace('masterLanguage="EN"', 'masterLanguage="DE"');

  it('repeats the whole update in the original language of the object', async () => {
    const own = german
      .replace('adtcore:language="EN"', 'adtcore:language="DE"')
      .replace(/(<\w+:(?:text|shortFieldLabel)>)[^<]+/, '$1Deutscher Text');
    sap.byLanguage = { DE: own };
    const result = await update(german, {}, { language: 'DE' });
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    expect(result.content[0]!.text).toContain('original language DE');
    // Nothing is written in the first session; lock, read, write and unlock of the second one are all German.
    expect(sap.languages.map((entry) => entry.replace(/ $/, ' EN'))).toEqual([
      ...['LOCK EN', 'UNLOCK EN'],
      ...['LOCK DE', 'PUT DE', 'UNLOCK DE'],
    ]);
    expect(rootAttributes(sap.puts[0]!)).toMatchObject({
      'adtcore:masterLanguage': 'DE',
      'adtcore:description': 'New text',
    });
    // The other texts are the German ones too, not their translation.
    expect(sap.puts[0]!.includes('Deutscher Text')).toBe(own.includes('Deutscher Text'));
  });

  it('refuses when SAP does not work in the original language', async () => {
    await refused(german, 'original language DE', {}, { language: 'DE' });
    expect(sap.languages.slice(-2)).toEqual(['LOCK DE', 'UNLOCK DE']);
    // Without the language in the answer nothing proves which texts were read.
    await refused(german.replace(/ adtcore:language="\w+"/, ''), 'original language DE', {}, { language: 'DE' });
  });

  it('asks for the language of the texts before it writes them as the originals', async () => {
    const own = german.replace('adtcore:language="EN"', 'adtcore:language="DE"');
    sap.byLanguage = { DE: own };
    await refused(german, 'language="DE"');
    await refused(german, 'original language DE', {}, { language: 'EN' });
    // Also from a session of that language: the caller says that the texts are not in it.
    await refused(own, 'original language DE', { language: 'DE' }, { language: 'EN' });
    expect(sap.languages).not.toContain('LOCK DE');
    // On SAP Cloud too.
    const cloud = { systemType: 'btp' };
    await refused(german, 'language="DE"', cloud);
    expect((await update(german, cloud, { language: 'DE' })).isError).toBeUndefined();
  });

  it('needs no language for a change without texts', async () => {
    sap.byLanguage = { DE: german.replace('adtcore:language="EN"', 'adtcore:language="DE"') };
    const change = {
      DOMA: { length: 2 },
      DTEL: { length: 2 },
      TTYP: { rowType: 'INT4' },
      SRVB: { category: '0' },
    }[type];
    const result = await update(german, {}, { ...change, description: undefined });
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    expect(rootAttributes(sap.puts[0]!)['adtcore:masterLanguage']).toBe('DE');
  });

  it('writes in the original language when the session has it', async () => {
    const result = await update(german.replace('adtcore:language="EN"', 'adtcore:language="DE"'), { language: 'DE' });
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    expect(rootAttributes(sap.puts[0]!)['adtcore:masterLanguage']).toBe('DE');
  });

  it('refuses when SAP does not send what the body needs', async () => {
    await refused(xml.replace(/adtcore:masterLanguage="\w+"/, ''), 'original language');
    if (origin) await refused(xml.replace(/adtcore:masterSystem="\w+"/, ''), 'origin system');
  });

  it('sends no language version when the release has none (7.50)', async () => {
    const result = await update(xml.replace(/adtcore:abapLanguageVersion="\w+"/, ''));
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    expect(sap.puts[0]).not.toContain('abapLanguageVersion');
  });

  it('on SAP Cloud keeps the version and sends neither owner nor origin', async () => {
    const cloud = xml.replace('"keyUser"', '"cloudDevelopment"').replace(/adtcore:responsible="\w+"/, '');
    const result = await update(cloud, { systemType: 'btp' });
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    const root = rootAttributes(sap.puts[0]!);
    expect(root['adtcore:abapLanguageVersion']).toBe('cloudDevelopment');
    expect(root).not.toHaveProperty('adtcore:responsible');
    expect(root).not.toHaveProperty('adtcore:masterSystem');
  });

  it('leaves a create as it was', () => {
    const root = rootAttributes(buildCreateXml(type, 'ZOBJ', '$TMP', 'd', create, 'DE', 'WRITER'));
    expect(root).toMatchObject({ 'adtcore:masterLanguage': 'DE', 'adtcore:responsible': 'WRITER' });
    expect(root['adtcore:masterSystem']).toBe(origin ? 'H00' : undefined);
    expect(root).not.toHaveProperty('adtcore:abapLanguageVersion');
  });
});

describe('language of the texts', () => {
  it.each([
    ['DTEL', 'dataelement-metadata.xml', { shortLabel: 'Short' }],
    ['DTEL', 'dataelement-metadata.xml', { headingLabel: 'Head' }],
    ['DOMA', 'domain-with-fixvalues.xml', { fixedValues: [{ low: 'X', description: 'Value' }] }],
  ])('%s: counts every text of the call (%s)', async (type, file, change) => {
    sap.xml = captured(file).replace('masterLanguage="EN"', 'masterLanguage="DE"');
    const args = { action: 'update', type, name: 'ZOBJ', ...change };
    const result = await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPWrite', args);
    expect(result.content[0]!.text).toContain('language="DE"');
    expect(sap.puts).toHaveLength(0);
  });

  it.each([
    ['create', 'DOMA'],
    ['delete', 'DTEL'],
    ['update', 'TABL'],
  ])('is not an input of %s %s', async (action, type) => {
    const args = { action, type, name: 'ZOBJ', language: 'DE', source: 'x', dataType: 'CHAR', length: 1 };
    const result = await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPWrite', args);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('language requires');
    expect(sap.calls).toEqual([]);
  });
});

it.each([
  ['in the configuration', { cookies: { 'sap-usercontext': 'sap-language=EN&sap-client=100', MYSAPSSO2: 'ticket' } }],
])('the session in another language does not send the language cookie that is %s', async (_name, extra) => {
  const german = captured('domain-with-fixvalues.xml').replace('masterLanguage="EN"', 'masterLanguage="DE"');
  sap.xml = german;
  sap.byLanguage = { DE: german.replace('adtcore:language="EN"', 'adtcore:language="DE"') };
  sap.cookies.length = 0;
  const client = new AdtClient({ baseUrl: 'http://sap:8000', safety: unrestrictedSafetyConfig(), ...extra });
  const args = { action: 'update', type: 'DOMA', name: 'ZOBJ', description: 'Text', language: 'DE' };
  const result = await handleToolCall(client, DEFAULT_CONFIG, 'SAPWrite', args);
  expect(result.isError, result.content[0]!.text).toBeUndefined();
  const [lock, unlock, ...second] = sap.cookies;
  expect([lock, unlock].every((cookie) => cookie!.includes('sap-usercontext'))).toBe(true);
  expect(second).toHaveLength(3);
  for (const cookie of second) {
    expect(cookie).not.toContain('sap-usercontext');
    expect(cookie).toContain('MYSAPSSO2=ticket');
  }
});
