/** A service binding update replaces the whole XML: services and versions that were not named must stay. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';
import { StoredObject } from '../../helpers/stored-object.js';
import { createClient, mockFetch } from './setup-undici-mock.js';

const { handleToolCall } = await import('../../../src/handlers/dispatch.js');

/** Live capture of one service with one version. Several versions are synthetic: none was observed live. */
const ONE = readFileSync(new URL('../../fixtures/xml/service-binding.xml', import.meta.url), 'utf8');
const version = (id: string, definition: string) =>
  `<srvb:content srvb:version="${id}" srvb:minorVersion="0" srvb:patchVersion="0" srvb:buildVersion=""><srvb:serviceDefinition adtcore:name="${definition}"/></srvb:content>`;
const TWO = ONE.replace('</srvb:services>', `${version('0002', 'ZSD_2')}</srvb:services>`);
const TWO_SERVICES = ONE.replace(
  '</srvb:services>',
  `</srvb:services><srvb:services srvb:name="ZOTHER">${version('0001', 'ZSD_O')}</srvb:services>`,
);

const sap = new StoredObject();
beforeEach(() => {
  sap.puts.length = 0;
  mockFetch.mockReset();
  mockFetch.mockImplementation(sap.fetch);
});
const update = (stored: string, change: Record<string, unknown>) => {
  sap.xml = stored;
  return handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPWrite', {
    action: 'update',
    type: 'SRVB',
    name: 'ZSB',
    ...change,
  });
};
/** `service version definition` of every version in the written body. */
const written = () => {
  const body = sap.puts[0]!;
  return [...body.matchAll(/<srvb:services srvb:name="([^"]*)">([\s\S]*?)<\/srvb:services>/g)].flatMap(
    ([, name, inner]) =>
      [...inner!.matchAll(/srvb:version="([^"]*)"[\s\S]*?serviceDefinition[^>]*adtcore:name="([^"]*)"/g)].map(
        ([, id, definition]) => `${name} ${id} ${definition}`,
      ),
  );
};
const refused = async (stored: string, change: Record<string, unknown>, reason: string) => {
  const result = await update(stored, change);
  expect(result.isError).toBe(true);
  expect(result.content[0]!.text).toContain(reason);
  expect(result.content[0]!.text).toContain('Nothing was written');
  expect(sap.puts).toHaveLength(0);
};
const SERVICE = '/DMO/UI_TRAVEL_D_D';

describe('SAPWrite update SRVB', () => {
  it('keeps the service name, which is not always the binding name', async () => {
    const result = await update(ONE, { description: 'New text' });
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    expect(written()).toEqual([`${SERVICE} 0001 ${SERVICE}`]);
  });

  it('changes the text and keeps every version', async () => {
    const result = await update(TWO, { description: 'New text' });
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    expect(written()).toEqual([`${SERVICE} 0001 ${SERVICE}`, `${SERVICE} 0002 ZSD_2`]);
  });

  it('changes one version and keeps the other', async () => {
    const result = await update(TWO, { version: '0002', serviceDefinition: 'ZSD_NEW' });
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    expect(written()).toEqual([`${SERVICE} 0001 ${SERVICE}`, `${SERVICE} 0002 ZSD_NEW`]);
  });

  it('keeps every service', async () => {
    const result = await update(TWO_SERVICES, { description: 'New text' });
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    expect(written()).toEqual([`${SERVICE} 0001 ${SERVICE}`, 'ZOTHER 0001 ZSD_O']);
  });

  it('refuses a change that does not say which version, or names one that is not there', async () => {
    await refused(TWO, { serviceDefinition: 'ZSD_NEW' }, '"version"');
    await refused(TWO_SERVICES, { version: '0001', serviceDefinition: 'ZSD_NEW' }, 'more than one service');
    await refused(ONE, { version: '0002', serviceDefinition: 'ZSD_NEW' }, '0001');
  });

  it.each([
    ['another binding type', 'srvb:type="ODATA"', 'srvb:type="INA"', 'INA'],
    ['an unknown category', 'srvb:category="0"', 'srvb:category="7"', 'category'],
    ['no protocol version', 'srvb:version="V4" ', '', 'OData version'],
    ['a minor version', 'srvb:minorVersion="0"', 'srvb:minorVersion="3"', 'minorVersion'],
    [
      'binding data',
      '<adtcore:content adtcore:encoding="base64"/>',
      '<adtcore:content>QQ==</adtcore:content>',
      'binding data',
    ],
    ['no service definition', /<srvb:serviceDefinition[^>]*\/>/, '', 'service definition'],
    ['no services', /<srvb:services[\s\S]*<\/srvb:services>/, '', 'did not return its services'],
  ])('refuses %s, which its body cannot carry', async (_name, from, to, reason) => {
    await refused(ONE.replace(from, to), { description: 'New text' }, reason);
  });
});
