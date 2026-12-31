/** A data element field that SAP does not send must not be written back as "no" or empty. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';
import { StoredObject } from '../../helpers/stored-object.js';
import { createClient, mockFetch } from './setup-undici-mock.js';

const { handleToolCall } = await import('../../../src/handlers/dispatch.js');

const XML = readFileSync(new URL('../../fixtures/xml/dataelement-metadata.xml', import.meta.url), 'utf8').replace(
  'masterLanguage="DE"',
  'masterLanguage="EN"',
);
const without = (field: string) => XML.replace(new RegExp(`<dtel:${field}>[^<]*</dtel:${field}>`), '');

const sap = new StoredObject();
beforeEach(() => {
  sap.puts.length = 0;
  mockFetch.mockReset();
  mockFetch.mockImplementation(sap.fetch);
});
const update = (stored: string, change: Record<string, unknown> = { description: 'New text' }) => {
  sap.xml = stored;
  return handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPWrite', {
    action: 'update',
    type: 'DTEL',
    name: 'BUKRS',
    ...change,
  });
};

describe('SAPWrite update DTEL', () => {
  it.each([
    'typeKind',
    'typeName',
    'dataType',
    'dataTypeLength',
    'dataTypeDecimals',
    'shortFieldLabel',
    'shortFieldLength',
    'mediumFieldLabel',
    'longFieldLabel',
    'headingFieldLabel',
    'headingFieldLength',
    'searchHelp',
    'searchHelpParameter',
    'setGetParameter',
    'defaultComponentName',
    'deactivateInputHistory',
    'changeDocument',
    'leftToRightDirection',
    'deactivateBIDIFiltering',
  ])('refuses when SAP does not send %s', async (field) => {
    const result = await update(without(field));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(field);
    expect(result.content[0]!.text).toContain('Nothing was written');
    expect(sap.puts).toHaveLength(0);
  });

  it('refuses a flag that is neither true nor false', async () => {
    const result = await update(XML.replace('<dtel:changeDocument>true<', '<dtel:changeDocument>X<'));
    expect(result.isError).toBe(true);
    expect(sap.puts).toHaveLength(0);
  });

  it('writes when the caller gives the missing field', async () => {
    const result = await update(without('changeDocument'), { changeDocument: true });
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    expect(sap.puts[0]).toContain('<dtel:changeDocument>true</dtel:changeDocument>');
  });

  it('takes an empty element as empty', async () => {
    const result = await update(
      XML.replace('<dtel:setGetParameter>BUK</dtel:setGetParameter>', '<dtel:setGetParameter/>'),
    );
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    expect(sap.puts[0]).toContain('<dtel:setGetParameter></dtel:setGetParameter>');
  });
});
