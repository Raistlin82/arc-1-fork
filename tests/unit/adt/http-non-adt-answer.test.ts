/** Mid-session a redirect, an HTML page or an empty answer must never read as source, "none" or "does not exist". */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdtClient } from '../../../src/adt/client.js';
import { AdtHttpClient } from '../../../src/adt/http.js';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { CachingLayer } from '../../../src/cache/caching-layer.js';
import { MemoryCache } from '../../../src/cache/memory.js';
import { handleToolCall } from '../../../src/handlers/dispatch.js';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';

const PAGE =
  '<!DOCTYPE html><html><head><title>System Logon</title></head><body><form id="LOGIN_FORM"><input name="sap-user"></form></body></html>';
type Answer = [number, Record<string, string>, string];
const REDIRECT: Answer = [302, { location: '/logon' }, ''];
const UNTYPED_PAGE: Answer = [200, {}, PAGE];
const DISPATCHER: Answer = [200, { 'content-type': 'text/html' }, '<!-- ICM --><h1>500 Dispatching Error</h1>'];
let server: Server;
const OBJECT = '<p:abapProgram xmlns:p="x" name="ZX"><packageRef name="$TMP"/></p:abapProgram>';
let answer: Answer | undefined;
let answerFor: ((url: string) => Answer) | undefined;
let cookies: (string | undefined)[] = [];
beforeEach(async () => {
  answer = undefined;
  answerFor = undefined;
  server = createServer(async (req, res) => {
    for await (const _ of req);
    cookies.push(req.headers.cookie);
    const [status, headers, body] = req.url?.endsWith('/logon')
      ? ([200, { 'content-type': 'text/html' }, PAGE] as Answer)
      : (answerFor?.(req.url ?? '') ??
        answer ?? [
          200,
          {
            'x-csrf-token': 'T',
            'content-type': 'text/plain',
            etag: 'E1',
            'set-cookie': 'SAP_SESSIONID_X_100=old; Path=/',
          },
          'REPORT zok.',
        ]);
    res.writeHead(status, headers).end(req.method === 'HEAD' ? undefined : body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
});
const port = () => (server.address() as AddressInfo).port;
const ROUTES = {
  direct: () => new AdtHttpClient({ baseUrl: `http://127.0.0.1:${port()}` }),
  Connectivity: () =>
    new AdtHttpClient({
      baseUrl: 'http://virtual.example:443',
      btpProxy: { protocol: 'http', host: '127.0.0.1', port: port(), getProxyToken: async () => 't' },
    }),
};
async function session(route: keyof typeof ROUTES) {
  const http = ROUTES[route]();
  const cache = new CachingLayer(new MemoryCache());
  const client = new AdtClient({ baseUrl: 'http://virtual.example:443', safety: unrestrictedSafetyConfig() });
  Object.assign(client, { http });
  await http.get('/sap/bc/adt/programs/programs/zw/source/main');
  await http.post('/sap/bc/adt/x', '');
  const call = (tool: string, args: Record<string, unknown>) =>
    handleToolCall(
      client,
      {
        ...DEFAULT_CONFIG,
        allowWrites: true,
        allowedPackages: ['*'],
        allowDataPreview: true,
        allowFreeSQL: true,
        allowTransportHistoryRead: true,
      },
      tool,
      args,
      undefined,
      undefined,
      cache,
    );
  return { call, cache };
}
const READS: [string, string, Record<string, unknown>][] = [
  ['source', 'SAPRead', { type: 'PROG', name: 'ZX' }],
  ['CDS said to have no source', 'SAPRead', { type: 'DDLS', name: 'ZI_X' }],
  ['zero rows', 'SAPQuery', { sql: 'SELECT * FROM T000' }],
  ['zero released requests, complete', 'SAPTransport', { action: 'released_list', source: 'tables' }],
  ['zero usages', 'SAPNavigate', { action: 'references', type: 'CLAS', name: 'ZCL_X' }],
  ['no object found', 'SAPSearch', { query: 'ZX*' }],
  ['object missing', 'SAPSearch', { searchType: 'tadir_lookup', names: ['ZX'] }],
  ['no ATC result', 'SAPDiagnose', { action: 'atc_results' }],
  ['no syntax error', 'SAPDiagnose', { action: 'syntax', type: 'PROG', name: 'ZX' }],
  ['no unit test', 'SAPDiagnose', { action: 'unittest', type: 'CLAS', name: 'ZCL_X', resultFormat: 'structured' }],
  ['no inactive object', 'SAPRead', { type: 'INACTIVE_OBJECTS' }],
  ['no dump', 'SAPDiagnose', { action: 'dumps' }],
  ['no gateway error', 'SAPDiagnose', { action: 'gateway_errors' }],
  ['no UI5 app', 'SAPRead', { type: 'BSP', name: '' }],
  ['no component', 'SAPRead', { type: 'COMPONENTS' }],
  ['no draft', 'SAPDiagnose', { action: 'object_state', type: 'CLAS', name: 'ZCL_X' }],
  ['the text of a UI5 file', 'SAPRead', { type: 'BSP', name: 'ZAPP', include: 'index.html' }],
  ['source for editing', 'SAPRead', { type: 'CLAS', name: 'ZCL_X', format: 'editable' }],
  ['table', 'SAPRead', { type: 'TABL', name: 'ZT' }],
  ['function group', 'SAPRead', { type: 'FUGR', name: 'ZFG' }],
  ['domain', 'SAPRead', { type: 'DOMA', name: 'ZD' }],
  ['data element', 'SAPRead', { type: 'DTEL', name: 'ZE' }],
  ['message class', 'SAPRead', { type: 'MSAG', name: 'ZM' }],
  ['not released', 'SAPRead', { type: 'API_STATE', name: 'ZCL_X', objectType: 'CLAS' }],
  ['no version', 'SAPRead', { type: 'VERSIONS', name: 'ZX', objectType: 'PROG' }],
  ['never changed', 'SAPRead', { type: 'CHANGED_AT', name: 'ZX', objectType: 'PROG' }],
  ['no request', 'SAPTransport', { action: 'list', user: '*' }],
  ['request', 'SAPTransport', { action: 'get', id: 'DEVK900001' }],
  ['no ATC finding', 'SAPDiagnose', { action: 'atc', type: 'PROG', name: 'ZX', variant: 'Z' }],
  ['no ATC variant', 'SAPDiagnose', { action: 'atc_variants' }],
  ['no transport needed', 'SAPTransport', { action: 'check', type: 'PROG', name: 'ZX', package: 'ZP' }],
];
/** Reads whose answer is always a document. SAP's own empty answer, when "none" is a possible answer. */
const DOCUMENTS: [string, string, Record<string, unknown>, string?][] = [
  ['no syntax error', 'SAPDiagnose', { action: 'syntax', type: 'PROG', name: 'ZX' }],
  ['no unit test', 'SAPDiagnose', { action: 'unittest', type: 'PROG', name: 'ZX' }],
  ['object missing', 'SAPSearch', { searchType: 'tadir_lookup', names: ['ZX'] }, '<objectReferences/>'],
  ['no object found', 'SAPSearch', { query: 'ZX*' }, '<adtcore:objectReferences xmlns:adtcore="x"/>'],
  ['no ATC result', 'SAPDiagnose', { action: 'atc_results' }, '<?xml version="1.0"?><resultList/>'],
  ['no ATC variant', 'SAPDiagnose', { action: 'atc_variants' }, '<namedItemList/>'],
  ['no transport layer', 'SAPTransport', { action: 'layers' }, '<namedItemList/>'],
  ['no transport target', 'SAPTransport', { action: 'targets' }, '<namedItemList/>'],
  ['no transport needed', 'SAPTransport', { action: 'check', type: 'PROG', name: 'ZX', package: 'ZP' }],
  ['not released', 'SAPRead', { type: 'API_STATE', name: 'ZCL_X', objectType: 'CLAS' }],
  ['domain', 'SAPRead', { type: 'DOMA', name: 'ZD' }],
  ['data element', 'SAPRead', { type: 'DTEL', name: 'ZE' }],
  ['function group', 'SAPRead', { type: 'FUGR', name: 'ZFG' }],
  ['message class', 'SAPRead', { type: 'MSAG', name: 'ZM' }],
  ['service binding', 'SAPRead', { type: 'SRVB', name: 'ZS' }],
  ['transaction', 'SAPRead', { type: 'TRAN', name: 'ZT' }],
  ['class metadata', 'SAPRead', { type: 'CLAS', name: 'ZCL_X', format: 'structured' }],
  ['never changed', 'SAPRead', { type: 'CHANGED_AT', name: 'ZX', objectType: 'PROG' }],
  ['no component', 'SAPRead', { type: 'COMPONENTS' }, '<atom:feed xmlns:atom="x"/>'],
  ['system', 'SAPRead', { type: 'SYSTEM' }],
  ['no UI5 app', 'SAPRead', { type: 'BSP', name: '' }, '<feed/>'],
  ['no dump', 'SAPDiagnose', { action: 'dumps' }, '<feed/>'],
  ['no gateway error', 'SAPDiagnose', { action: 'gateway_errors' }, '<feed/>'],
];
const xml = (body: string): Answer => [200, { 'content-type': 'application/xml', 'x-csrf-token': 'T' }, body];

describe.each(['direct', 'Connectivity'] as const)('%s', (route) => {
  it.each(DOCUMENTS)('without a document: not "%s"', async (_n, tool, args) => {
    const { call } = await session(route);
    for (const body of ['', '\n', '<?xml version="1.0"?>', 'not a document']) {
      answer = xml(body);
      expect((await call(tool, args)).isError, JSON.stringify(body)).toBe(true);
    }
  });
  it.each(DOCUMENTS.filter((row) => row[3]))('the empty document of SAP is still an answer: %s', async (...row) => {
    const [, tool, args, empty] = row;
    const { call } = await session(route);
    answer = xml(empty as string);
    const result = await call(tool, args);
    expect(result.isError, result.content[0]?.text).toBeFalsy();
  });
  it.each([
    ['PROG', {}],
    ['CLAS', {}],
    ['INTF', {}],
    ['PROG', { grep: 'WRITE' }],
  ])('an empty %s source is given with a signal, not as an error', async (type, extra) => {
    const { call } = await session(route);
    answer = [200, { 'content-type': 'text/plain' }, ''];
    const result = await call('SAPRead', { type, name: 'ZX', ...extra });
    expect(result.isError).toBeFalsy();
    expect(result.content.map((c) => c.text).join('\n')).toContain('SAP answered HTTP 200 with an empty source');
  });
  it('an empty source for editing says so in its JSON', async () => {
    const { call } = await session(route);
    answer = [200, { 'content-type': 'text/plain' }, ''];
    const result = await call('SAPRead', { type: 'PROG', name: 'ZX', format: 'editable' });
    expect(JSON.parse(result.content[0]!.text!)).toMatchObject({ source: '', emptySource: true });
  });
  it.each([
    ['page', UNTYPED_PAGE, /Could not be read: zinc \(ZX line 2, HTTP (?:200|401)\)/],
    ['redirect', REDIRECT, /Could not be read: zinc \(ZX line 2, HTTP (?:302|401)\)/],
    ['empty body', [200, { 'content-type': 'text/plain' }, ''] as Answer, /empty source: zinc \(ZX line 2\)/],
  ])('expand_includes: an include answered with a %s is named', async (_n, given, message) => {
    const { call } = await session(route);
    answerFor = (url) =>
      url.includes('/includes/')
        ? given
        : [200, { 'content-type': 'text/plain' }, 'REPORT zx.\nINCLUDE zinc.\nWRITE 1.'];
    const result = await call('SAPRead', { type: 'PROG', name: 'ZX', expand_includes: true });
    expect(result.content[0]?.text).toMatch(message);
  });
  it.each([
    ['page', UNTYPED_PAGE],
    ['redirect', REDIRECT],
    ['empty body', [200, {}, ''] as Answer],
  ])('probe: a feature answered with a %s is not available', async (_n, given) => {
    const { call } = await session(route);
    answer = given;
    const features = JSON.parse((await call('SAPManage', { action: 'probe' })).content[0]!.text!);
    for (const id of ['hana', 'abapGit', 'gcts', 'rap', 'ui5', 'transport', 'ui5repo', 'flp'])
      expect(features[id], id).toMatchObject({ available: false });
    expect(features.authProbe).toMatchObject({ searchAccess: false, transportAccess: false });
  });
  it('a page after an activation leaves the activated source in the cache, within the 120 seconds and after', async () => {
    const { call, cache } = await session(route);
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now });
    try {
      cache.markActivated('PROG', 'ZX', 'REPORT zactivated.');
      answer = UNTYPED_PAGE;
      expect((await call('SAPRead', { type: 'PROG', name: 'ZX' })).content[0]?.text).toContain('REPORT zactivated.');
      vi.setSystemTime(now + 121_000);
      expect((await call('SAPRead', { type: 'PROG', name: 'ZX' })).isError).toBe(true);
      expect(cache.getCachedSource('PROG', 'ZX')?.source).toBe('REPORT zactivated.');
    } finally {
      vi.useRealTimers();
    }
  });
  it('SAPActivate does not keep a page read in the place of the draft', async () => {
    const { call, cache } = await session(route);
    answerFor = (url) =>
      url.includes('/activation')
        ? xml('<chkl:messages xmlns:chkl="x"/>')
        : url.includes('/source/')
          ? UNTYPED_PAGE
          : xml(OBJECT);
    const result = await call('SAPActivate', { type: 'PROG', name: 'ZX' });
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    expect(cache.getCachedSource('PROG', 'ZX')?.source ?? '').not.toContain('<html');
  });
  for (const [fault, given] of [
    ['redirect to logon', REDIRECT],
    ['redirect 307 with a page', [307, { location: '/logon', 'content-type': 'text/html' }, PAGE] as Answer],
    ['logon page as text/plain', [200, { 'content-type': 'text/plain' }, PAGE] as Answer],
    ['logon page without a type', UNTYPED_PAGE],
    ['dispatcher page', DISPATCHER],
  ] as const)
    it.each(READS)(`${fault}: not "%s"`, async (_n, tool, args) => {
      const { call } = await session(route);
      answer = given;
      expect((await call(tool, args)).isError).toBe(true);
    });
  it.each([
    ['SAPQuery', { sql: 'SELECT * FROM T000' }],
    ['SAPNavigate', { action: 'references', type: 'CLAS', name: 'ZCL_X' }],
  ])('empty answer: %s is not zero', async (tool, args) => {
    const { call } = await session(route);
    answer = [200, {}, ''];
    expect((await call(tool, args)).isError).toBe(true);
  });
  it('a logon page is never kept in the cache in the place of the source', async () => {
    const { call, cache } = await session(route);
    await call('SAPRead', { type: 'PROG', name: 'ZX' });
    answer = UNTYPED_PAGE;
    await call('SAPRead', { type: 'PROG', name: 'ZX' });
    expect(cache.getCachedSource('PROG', 'ZX')?.source).toBe('REPORT zok.');
  });
  it('a 304 still gives the cached source', async () => {
    const { call } = await session(route);
    await call('SAPRead', { type: 'PROG', name: 'ZX' });
    answer = [304, {}, ''];
    expect((await call('SAPRead', { type: 'PROG', name: 'ZX' })).content[0]?.text).toContain('REPORT zok.');
  });
  it('a session that ended is opened again by the read after the redirect, user and password', async () => {
    const { call } = await session(route);
    answer = [302, { location: '/logon' }, ''];
    expect((await call('SAPRead', { type: 'PROG', name: 'ZX' })).isError).toBe(true);
    cookies = [];
    answer = undefined;
    expect((await call('SAPRead', { type: 'PROG', name: 'ZX' })).content[0]?.text).toContain('REPORT zok.');
    expect(cookies[0]).toBeUndefined();
  });
  it('a real index.html of a UI5 app is read as it is', async () => {
    const { call } = await session(route);
    const html = '<!DOCTYPE html><html><script id="sap-ui-bootstrap" src="x.js"></script></html>';
    answer = [200, { 'content-type': 'text/html' }, html];
    const result = await call('SAPRead', { type: 'BSP', name: 'ZAPP', include: 'index.html' });
    expect(result.content[0]?.text).toBe(html);
  });
});
