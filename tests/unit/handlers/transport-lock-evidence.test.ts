import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';
import { mockResponse } from '../../helpers/mock-fetch.js';
import { createClient, mockFetch } from './setup-undici-mock.js';

const { handleToolCall } = await import('../../../src/handlers/dispatch.js');
const TASK_ONLY = '<LOCK_HOLDER><CTS_TASK_HEADER><TRKORR>DEVK900002</TRKORR></CTS_TASK_HEADER></LOCK_HOLDER>';
const CONFLICTING = ['DEVK900001', 'DEVK900003']
  .map((id) => `<LOCK_HOLDER><REQ_HEADER><TRKORR>${id}</TRKORR><AS4USER>DEV</AS4USER></REQ_HEADER></LOCK_HOLDER>`)
  .join('');
const info = (locks = '') =>
  `<asx:abap xmlns:asx="http://www.sap.com/abapxml"><asx:values><DATA><DEVCLASS>ZPKG</DEVCLASS><RECORDING>X</RECORDING><RESULT>S</RESULT><LOCKS>${locks}</LOCKS></DATA></asx:values></asx:abap>`;

beforeEach(() => {
  vi.resetAllMocks();
  mockFetch.mockResolvedValue(mockResponse(200, '', { 'x-csrf-token': 'T' }));
});

it.each(['empty', 'denied'] as const)('does not claim no lock when package metadata is %s', async (kind) => {
  const client = createClient();
  const resolve = vi.spyOn(client, 'resolveObjectPackage');
  if (kind === 'empty') resolve.mockResolvedValue('');
  else resolve.mockRejectedValue(new Error('unavailable'));
  const result = await handleToolCall(client, DEFAULT_CONFIG, 'SAPTransport', {
    action: 'history',
    type: 'INTF',
    name: 'ZIF_TEST',
  });
  const history = JSON.parse(result.content[0].text);
  expect(history.lockStatusUnknown).toBe(true);
  expect(history.summary).toContain('could not be verified');
  expect(history.summary).not.toMatch(/no (active|current) lock/);
});

it.each([
  ['task-only', TASK_ONLY],
  ['conflicting', CONFLICTING],
])('does not present %s lock evidence as free or uniquely assigned', async (_kind, locks) => {
  mockFetch.mockImplementation(async (url: string) =>
    mockResponse(200, String(url).includes('/transportchecks') ? info(locks) : '', { 'x-csrf-token': 'T' }),
  );
  const client = createClient();
  vi.spyOn(client, 'resolveObjectPackage').mockResolvedValue('ZPKG');
  const result = await handleToolCall(client, DEFAULT_CONFIG, 'SAPTransport', {
    action: 'history',
    type: 'INTF',
    name: 'ZIF_TEST',
  });
  const history = JSON.parse(result.content[0].text);
  expect(history.lockStatusUnknown).toBe(true);
  expect(history).not.toHaveProperty('lockedTransport');
  const check = await handleToolCall(client, DEFAULT_CONFIG, 'SAPTransport', {
    action: 'check',
    type: 'INTF',
    name: 'ZIF_TEST',
    package: 'ZPKG',
    operation: 'modify',
  });
  expect(check.isError).toBe(true);
  expect(check.content[0].text).toContain('ambiguous CTS lock holders');
});

it('reports a failed transportchecks fallback as unverified', async () => {
  mockFetch.mockImplementation(async (url: string) =>
    mockResponse(String(url).includes('/transportchecks') ? 403 : 200, '', { 'x-csrf-token': 'T' }),
  );
  const client = createClient();
  vi.spyOn(client, 'resolveObjectPackage').mockResolvedValue('ZPKG');
  const result = await handleToolCall(client, DEFAULT_CONFIG, 'SAPTransport', {
    action: 'history',
    type: 'INTF',
    name: 'ZIF_TEST',
  });
  expect(JSON.parse(result.content[0].text).lockStatusUnknown).toBe(true);
});

it('does not guess standalone ownership from a repository miss', async () => {
  const client = createClient();
  vi.spyOn(client, 'lookupObjects').mockResolvedValue([{ name: 'ZINCLUDE', found: false, matches: [] }]);
  vi.spyOn(client, 'resolveObjectPackage').mockResolvedValue('$TMP');
  const result = await handleToolCall(client, DEFAULT_CONFIG, 'SAPTransport', {
    action: 'history',
    type: 'INCL',
    name: 'ZINCLUDE',
  });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain('Provide "group" explicitly');
  expect(mockFetch).not.toHaveBeenCalled();
});

it('allows a new include name in a create check', async () => {
  const client = createClient();
  vi.spyOn(client, 'lookupObjects').mockResolvedValue([{ name: 'ZINCLUDE', found: false, matches: [] }]);
  mockFetch.mockResolvedValue(mockResponse(200, info(), { 'x-csrf-token': 'T' }));
  const result = await handleToolCall(client, DEFAULT_CONFIG, 'SAPTransport', {
    action: 'check',
    type: 'INCL',
    name: 'ZINCLUDE',
    package: 'ZPKG',
    operation: 'create',
  });
  expect(result.isError).toBeUndefined();
  expect(JSON.parse(result.content[0].text).transportAssignmentRequired).toBe(true);
});

it('resolves an exact namespaced function-group include', async () => {
  const client = createClient();
  vi.spyOn(client, 'lookupObjects').mockResolvedValue([
    {
      name: '/TEST/LTOP',
      found: true,
      matches: [
        {
          objectName: '/TEST/LTOP',
          objectType: 'FUGR/I',
          description: '',
          packageName: '$TMP',
          uri: '/sap/bc/adt/functions/groups/%2ftest%2fgroup/includes/%2ftest%2fltop',
        },
      ],
    },
  ]);
  vi.spyOn(client, 'resolveObjectPackage').mockResolvedValue('$TMP');
  const result = await handleToolCall(client, DEFAULT_CONFIG, 'SAPTransport', {
    action: 'history',
    type: 'INCL',
    name: '/TEST/LTOP',
  });
  expect(result.isError).toBeUndefined();
  expect(JSON.parse(result.content[0].text).object.uri).toBe(
    '/sap/bc/adt/functions/groups/%2Ftest%2Fgroup/includes/%2Ftest%2Fltop',
  );
});

it('does not choose a group from conflicting exact lookup hits', async () => {
  const client = createClient();
  vi.spyOn(client, 'lookupObjects').mockResolvedValue([
    {
      name: 'LZTOP',
      found: true,
      matches: ['ZFIRST', 'ZSECOND'].map((group) => ({
        objectName: 'LZTOP',
        objectType: 'FUGR/I',
        description: '',
        packageName: '$TMP',
        uri: `/sap/bc/adt/functions/groups/${group}/includes/LZTOP`,
      })),
    },
  ]);
  const result = await handleToolCall(client, DEFAULT_CONFIG, 'SAPTransport', {
    action: 'history',
    type: 'INCL',
    name: 'LZTOP',
  });
  expect(result.isError).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
});

it.each(['history', 'check'] as const)('ignores a non-include namesake for standalone %s', async (action) => {
  const client = createClient();
  const source = {
    objectName: 'ZINCLUDE',
    objectType: 'PROG/I',
    description: '',
    packageName: '$TMP',
    uri: '/sap/bc/adt/programs/includes/zinclude',
  };
  const other = { ...source, objectType: 'DEVC/K', uri: '/sap/bc/adt/packages/zinclude' };
  vi.spyOn(client, 'lookupObjects').mockResolvedValue([{ name: 'ZINCLUDE', found: true, matches: [other, source] }]);
  vi.spyOn(client, 'resolveObjectPackage').mockResolvedValue('$TMP');
  mockFetch.mockResolvedValue(mockResponse(200, info(), { 'x-csrf-token': 'T' }));
  const result = await handleToolCall(client, DEFAULT_CONFIG, 'SAPTransport', {
    action,
    type: 'INCL',
    name: 'ZINCLUDE',
    ...(action === 'check' ? { package: '$TMP', operation: 'modify' } : {}),
  });
  expect(result.isError).toBeUndefined();
  if (action === 'history')
    expect(JSON.parse(result.content[0].text).object.uri).toBe('/sap/bc/adt/programs/includes/ZINCLUDE');
});

it('allows creating a standalone include when only a non-include namesake exists', async () => {
  const client = createClient();
  vi.spyOn(client, 'lookupObjects').mockResolvedValue([
    {
      name: 'ZINCLUDE',
      found: true,
      matches: [
        {
          objectName: 'ZINCLUDE',
          objectType: 'DTEL/DE',
          description: '',
          packageName: 'ZPKG',
          uri: '/sap/bc/adt/ddic/dataelements/zinclude',
        },
      ],
    },
  ]);
  mockFetch.mockResolvedValue(mockResponse(200, info(), { 'x-csrf-token': 'T' }));
  const result = await handleToolCall(client, DEFAULT_CONFIG, 'SAPTransport', {
    action: 'check',
    type: 'INCL',
    name: 'ZINCLUDE',
    package: 'ZPKG',
    operation: 'create',
  });
  expect(result.isError).toBeUndefined();
  expect(JSON.parse(result.content[0].text).transportAssignmentRequired).toBe(true);
});

it.each([
  ['FUGR/I', '/sap/bc/adt/functions/groups/zgroup/includes/other'],
  ['PROG/I', '/sap/bc/adt/functions/groups/zgroup/includes/zinclude'],
  ['FUGR/I', 'https://external.example/sap/bc/adt/functions/groups/zgroup/includes/zinclude'],
])('refuses malformed include identity %s %s', async (objectType, uri) => {
  const client = createClient();
  vi.spyOn(client, 'lookupObjects').mockResolvedValue([
    {
      name: 'ZINCLUDE',
      found: true,
      matches: [{ objectName: 'ZINCLUDE', objectType, description: '', packageName: '$TMP', uri }],
    },
  ]);
  const result = await handleToolCall(client, DEFAULT_CONFIG, 'SAPTransport', {
    action: 'history',
    type: 'INCL',
    name: 'ZINCLUDE',
  });
  expect(result.isError).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
});

it.each(['', 'E'])('does not infer no lock from an unacknowledged CTS result %s', async (status) => {
  const client = createClient();
  vi.spyOn(client, 'resolveObjectPackage').mockResolvedValue('ZPKG');
  mockFetch.mockImplementation(async (url: string) =>
    mockResponse(
      200,
      String(url).includes('/transportchecks')
        ? info().replace('<RESULT>S</RESULT>', `<RESULT>${status}</RESULT>`)
        : '',
      { 'x-csrf-token': 'T' },
    ),
  );
  const result = await handleToolCall(client, DEFAULT_CONFIG, 'SAPTransport', {
    action: 'history',
    type: 'INTF',
    name: 'ZIF_TEST',
  });
  expect(JSON.parse(result.content[0].text).lockStatusUnknown).toBe(true);
});

it('says the object left the request itself when a transport of copies holds it (no task)', async () => {
  const copies =
    '<tm:root xmlns:tm="http://www.sap.com/cts/transports"><tm:request tm:number="DEVK900009" tm:owner="DEV" tm:desc="Copies" tm:status="D" tm:type="T">' +
    '<tm:abap_object tm:pgmid="R3TR" tm:type="CLAS" tm:name="ZCL_HELD" tm:obj_desc="Class" tm:lock_status="" tm:position="000003"/></tm:request></tm:root>';
  mockFetch.mockResolvedValue(mockResponse(200, copies, { 'x-csrf-token': 'T' }));
  const config = { ...DEFAULT_CONFIG, allowWrites: true, allowTransportWrites: true };
  const result = await handleToolCall(createClient(), config, 'SAPTransport', {
    action: 'remove_object',
    id: 'DEVK900009',
    pgmid: 'R3TR',
    type: 'CLAS',
    name: 'ZCL_HELD',
  });
  expect(result.isError).toBeFalsy();
  expect(result.content[0].text).toBe(
    'Removed R3TR CLAS ZCL_HELD from request DEVK900009 (transport DEVK900009 kept).',
  );
});

it('names both the task and the request when the object was recorded in both', async () => {
  const both =
    '<tm:root xmlns:tm="http://www.sap.com/cts/transports"><tm:request tm:number="DEVK900010" tm:owner="DEV" tm:desc="Both" tm:status="D" tm:type="K">' +
    '<tm:abap_object tm:pgmid="R3TR" tm:type="CLAS" tm:name="ZCL_HELD" tm:obj_desc="Class" tm:lock_status="" tm:position="000001"/>' +
    '<tm:task tm:number="DEVK900011" tm:owner="DEV" tm:desc="Task" tm:status="D">' +
    '<tm:abap_object tm:pgmid="R3TR" tm:type="CLAS" tm:name="ZCL_HELD" tm:obj_desc="Class" tm:lock_status="" tm:position="000002"/></tm:task></tm:request></tm:root>';
  mockFetch.mockResolvedValue(mockResponse(200, both, { 'x-csrf-token': 'T' }));
  const config = { ...DEFAULT_CONFIG, allowWrites: true, allowTransportWrites: true };
  const result = await handleToolCall(createClient(), config, 'SAPTransport', {
    action: 'remove_object',
    id: 'DEVK900010',
    pgmid: 'R3TR',
    type: 'CLAS',
    name: 'ZCL_HELD',
  });
  expect(result.content[0].text).toBe(
    'Removed R3TR CLAS ZCL_HELD from task DEVK900011 and request DEVK900010 (transport DEVK900010 kept).',
  );
});
