/**
 * GHSA-r7hv-jxhp-8xh8 on the fork's own surfaces: a caller-supplied value never changes the SAP
 * path of the request, and the read-only defaults do not open another resource of the same host.
 */
import { describe, expect, it } from 'vitest';
import { defaultSafetyConfig } from '../../../src/adt/safety.js';
import { viewName } from '../../../src/extensions/nova-object-writer/contract.js';
import { normalizeRequest } from '../../../src/extensions/nova-retrofit/contract.js';
import { normalizeNoteNumber } from '../../../src/extensions/nova-sap-notes/contract.js';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';
import { mockResponse } from '../../helpers/mock-fetch.js';
import { AdtClient, createClient, mockFetch } from './setup-undici-mock.js';

const { handleToolCall } = await import('../../../src/handlers/dispatch.js');
const { createReadOnlyAdtClient, createSafeHttpClient } = await import('../../../src/server/safe-http-client.js');

const HOSTILE_NAMES = ['.', '..'];
const requestedPaths = () => mockFetch.mock.calls.map((call) => new URL(String(call[0])).pathname);

/** The defaults of a read-only instance: no writes, no data preview, no free SQL. */
function createReadOnlyInstanceClient() {
  return new AdtClient({ baseUrl: 'http://sap:8000', username: 'u', password: 'p', safety: defaultSafetyConfig() });
}

describe('SAPDiagnose ids on a read-only instance', () => {
  it.each([
    ['dumps', '/sap/bc/adt/runtime/dump/'],
    ['traces', '/sap/bc/adt/runtime/traces/abaptraces/'],
  ])('%s: a hostile id reaches no other resource and no query', async (action, prefix) => {
    mockFetch.mockReset();
    mockFetch.mockImplementation(async () => mockResponse(200, '<x/>'));
    await handleToolCall(createReadOnlyInstanceClient(), DEFAULT_CONFIG, 'SAPDiagnose', {
      action,
      id: '%20/../../../../../../../sap/opu/odata/sap/ZSVC/Items?$format=json&x=',
      includeFullText: true,
    });
    expect(mockFetch).toHaveBeenCalled();
    for (const path of requestedPaths()) expect(path.startsWith(prefix)).toBe(true);
    for (const call of mockFetch.mock.calls) expect(String(call[0])).not.toContain('$format');
  });
});

describe('fork-only reads', () => {
  it.each(HOSTILE_NAMES)('CHANGED_AT refuses the name %s before any request', async (name) => {
    for (const objectType of ['CLAS', 'TABL', 'PROG', 'DDLS']) {
      mockFetch.mockReset();
      const result = await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPRead', {
        type: 'CHANGED_AT',
        name,
        objectType,
      });
      expect(result.isError).toBe(true);
      expect(mockFetch).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['released_list', { ids: ['..'] }],
    ['released_list', { ids: ['DEVK900123/../..'] }],
    ['import_status', { ids: ['..'], system: 'PRD' }],
    ['get', { id: '..' }],
  ])('SAPTransport %s %j sends no request', async (action, input) => {
    mockFetch.mockReset();
    const result = await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPTransport', { action, ...input });
    expect(result.isError).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each(['..', '%2e%2e', '1/../2'])('SAPDiagnose atc_results refuses the id %s', async (id) => {
    mockFetch.mockReset();
    const result = await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPDiagnose', { action: 'atc_results', id });
    expect(result.isError).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('extension surfaces', () => {
  const readOnly = () => createReadOnlyAdtClient(createClient());

  it.each(HOSTILE_NAMES)('ctx.client refuses the name %s before any request', async (name) => {
    const client = readOnly();
    const reads: Array<() => Promise<unknown>> = [
      () => client.getProgram(name),
      () => client.getInclude(name),
      () => client.getClass(name),
      () => client.getClassInclude(name, 'definitions'),
      () => client.getFunction(name, 'Z_FM'),
      () => client.getFunction('ZFG', name),
      () => client.getRevisions('PROG', name),
      () => client.getSourceAtObjectUrl(`/sap/bc/adt/oo/classes/${name}`),
      () => client.getObjectMetadata(`/sap/bc/adt/oo/classes/${name}`),
      () => client.resolveObjectPackage(`/sap/bc/adt/oo/classes/${name}`),
    ];
    for (const read of reads) {
      mockFetch.mockReset();
      await expect(read()).rejects.toThrow();
      expect(mockFetch).not.toHaveBeenCalled();
    }
  });

  it.each([
    '/sap/opu/odata/sap/ZSVC/Items',
    '/sap/bc/znova_sap_notes/status',
    'https://evil.example/sap/bc/adt/oo/classes/ZCL_X',
    '//evil.example/sap/bc/adt/x',
    '/sap/bc/adt/oo/classes/ZCL_X%2F..%2F..',
  ])('ctx.client reads by address refuse %s before any request', async (url) => {
    const client = readOnly();
    mockFetch.mockReset();
    await expect(client.getObjectMetadata(url)).rejects.toThrow('canonical host-relative ADT path');
    await expect(client.getSourceAtObjectUrl(url)).rejects.toThrow('canonical host-relative ADT path');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('ctx.client reads by address keep a namespaced object and a version', async () => {
    const client = readOnly();
    mockFetch.mockReset();
    mockFetch.mockImplementation(async () => mockResponse(200, '* text'));
    await client.getObjectMetadata('/sap/bc/adt/oo/classes/%2FDMO%2FZCL_X?version=inactive');
    await client.getSourceAtObjectUrl('/sap/bc/adt/oo/classes/%2FDMO%2FZCL_X', { version: 'inactive' });
    const urls = mockFetch.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('/oo/classes/%2FDMO%2FZCL_X?version=inactive'))).toBe(true);
    expect(urls.some((url) => url.includes('/oo/classes/%2FDMO%2FZCL_X/source/main?version=inactive'))).toBe(true);
  });

  it.each([
    '/sap/bc/znova_sap_notes/../adt/oo/classes/ZCL_X',
    '/sap/bc/znova_sap_notes/%2e%2e/adt/oo/classes/ZCL_X',
    '/sap/bc/znova_sap_notes/.\t./adt/oo/classes/ZCL_X',
    '/sap/bc/znova_sap_notes\\..\\adt',
  ])('ctx.http.get refuses the path %j before any request', async (path) => {
    const http = createSafeHttpClient(createClient().http, defaultSafetyConfig(), 'Custom_T', 'read', false);
    mockFetch.mockReset();
    await expect(http.get(path)).rejects.toThrow('dot segments');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each(['.', '..', '%2e%2e', 'A/../B', 'A?x=1', 'A#b'])('the Nova extension inputs refuse %s', (value) => {
    expect(viewName.safeParse(value).success).toBe(false);
    expect(() => normalizeNoteNumber(value)).toThrow();
    expect(() => normalizeRequest(value, 'request')).toThrow();
  });
});
