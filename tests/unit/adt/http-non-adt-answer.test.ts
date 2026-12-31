/** Mid-session a redirect, an HTML page or an empty answer must never read as source, "none" or "does not exist". */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
let answer: Answer | undefined;
let cookies: (string | undefined)[] = [];
beforeEach(async () => {
  answer = undefined;
  server = createServer(async (req, res) => {
    for await (const _ of req);
    cookies.push(req.headers.cookie);
    const [status, headers, body] = req.url?.endsWith('/logon')
      ? ([200, { 'content-type': 'text/html' }, PAGE] as Answer)
      : (answer ?? [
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
      { ...DEFAULT_CONFIG, allowDataPreview: true, allowFreeSQL: true, allowTransportHistoryRead: true },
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
describe.each(['direct', 'Connectivity'] as const)('%s', (route) => {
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
