/**
 * A write (POST, PUT, DELETE) that SAP answers with a redirect is never a success. Real HTTP server, because the
 * fetch of undici follows redirects by itself and a mocked fetch cannot show it.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveCookies } from '../../../src/adt/cookies.js';
import { withLockedMutation } from '../../../src/adt/crud.js';
import { AdtNetworkError } from '../../../src/adt/errors.js';
import { AdtHttpClient, type AdtHttpConfig } from '../../../src/adt/http.js';
import type { AdtRequestOptions } from '../../../src/adt/http-deadline.js';
import { RequestAttemptBudget } from '../../../src/adt/request-attempt-budget.js';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';

const LOCATION = '/logon?SAMLRequest=secret-value';
const LOGON = '<!DOCTYPE html><html><form name="logonform"></form></html>';
const PATH = '/sap/bc/adt/x';

let server: Server;
let seen: { method: string; path: string; cookie: string; token: string }[];
let reply: (req: IncomingMessage, res: ServerResponse, path: string) => void;

beforeEach(async () => {
  seen = [];
  server = createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* Drain the body. */
    }
    const url = new URL(req.url ?? '/', 'http://sap.invalid');
    const path = url.searchParams.has('_action') ? `${url.pathname}#${url.searchParams.get('_action')}` : url.pathname;
    seen.push({
      method: req.method ?? '',
      path,
      cookie: req.headers.cookie ?? '',
      token: String(req.headers['x-csrf-token'] ?? ''),
    });
    if (path === '/logon') return void res.writeHead(200, { 'content-type': 'text/html' }).end(LOGON);
    reply(req, res, path);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const port = () => (server.address() as AddressInfo).port;
const direct = (extra: Partial<AdtHttpConfig> = {}) =>
  new AdtHttpClient({ baseUrl: `http://127.0.0.1:${port()}`, ...extra });
const proxied = (extra: Partial<AdtHttpConfig> = {}) =>
  new AdtHttpClient({
    baseUrl: 'http://virtual.example:443',
    btpProxy: { protocol: 'http', host: '127.0.0.1', port: port(), getProxyToken: async () => 'token' },
    ...extra,
  });
const isWrite = (method = '') => !['GET', 'HEAD'].includes(method);
const writes = () => seen.filter((r) => isWrite(r.method)).map((r) => `${r.method} ${r.path}`);
const send = (client: AdtHttpClient, method: 'POST' | 'PUT' | 'DELETE', options?: AdtRequestOptions) =>
  method === 'DELETE'
    ? client.delete(PATH, {}, options)
    : client[method === 'POST' ? 'post' : 'put'](PATH, 'body', 'text/plain', {}, options);
const failure = (promise: Promise<unknown>) =>
  promise.then(
    (value) => expect.fail(`seen as a success: ${JSON.stringify(value)}`),
    (error: unknown) => error as AdtNetworkError,
  );

describe.each([
  ['direct', direct],
  ['Connectivity proxy', proxied],
] as const)('%s: a redirected write', (route, client) => {
  it.each([301, 302, 303, 307, 308])('HTTP %i is an unknown outcome, sent once and not followed', async (status) => {
    reply = (req, res) =>
      isWrite(req.method)
        ? void res.writeHead(status, { location: LOCATION }).end('moved')
        : void res.writeHead(200, { 'x-csrf-token': 'T' }).end();
    for (const method of ['POST', 'PUT', 'DELETE'] as const)
      for (const options of [undefined, { noReplay: true }, { retryTransientErrors: false }]) {
        seen = [];
        const error = await failure(send(client(), method, options));
        expect(error).toBeInstanceOf(AdtNetworkError);
        expect(error.lowLevelCause?.code).toBe('WRITE_REDIRECTED');
        expect(error.message).toContain(`redirect (HTTP ${status}), possibly to its logon page`);
        expect(error.message).toContain('before repeating');
        expect(`${error.message} ${error.lowLevelCause?.message}`).not.toMatch(/logon\?|SAMLRequest|secret-value/);
        expect(writes()).toEqual([`${method} ${PATH}`]);
        expect(seen.some((r) => r.path === '/logon')).toBe(false);
      }
  });

  it.each(['POST', 'PUT', 'DELETE'] as const)('%s answered 304 is an unknown outcome too', async (method) => {
    reply = (req, res) => void res.writeHead(isWrite(req.method) ? 304 : 200, { 'x-csrf-token': 'T' }).end();
    const error = await failure(send(client(), method));
    expect(error).toBeInstanceOf(AdtNetworkError);
    expect(error.lowLevelCause?.code).toBe('WRITE_NOT_CONFIRMED');
    expect(error.message).toContain('SAP answered with HTTP 304; the write is not confirmed');
    expect(writes()).toEqual([`${method} ${PATH}`]);
  });

  it('a caller that reports the status by itself still gets the 304', async () => {
    reply = (req, res) => void res.writeHead(isWrite(req.method) ? 304 : 200, { 'x-csrf-token': 'T' }).end();
    expect((await send(client(), 'PUT', { reportsNotModified: true })).statusCode).toBe(304);
  });

  it('a 201 with a Location header stays a success (ATC and ABAP Unit runs)', async () => {
    reply = (req, res) =>
      void res
        .writeHead(isWrite(req.method) ? 201 : 200, { 'x-csrf-token': 'T', location: '/sap/bc/adt/runs/1' })
        .end();
    const response = await client().post('/sap/bc/adt/runs', '<run/>', 'application/xml');
    expect(response).toMatchObject({ statusCode: 201, headers: { location: '/sap/bc/adt/runs/1' } });
  });

  it('a bounded read by POST keeps its own error with the status', async () => {
    reply = (req, res) =>
      isWrite(req.method)
        ? void res.writeHead(302, { location: LOCATION }).end()
        : void res.writeHead(200, { 'x-csrf-token': 'T' }).end();
    const attemptBudget = new RequestAttemptBudget(3);
    await expect(client().post(PATH, '<read/>', 'text/xml', {}, { attemptBudget })).rejects.toMatchObject({
      name: 'AdtApiError',
      statusCode: 302,
    });
  });

  it('a read is followed on the direct route only, and is never a success', async () => {
    reply = (_req, res) => void res.writeHead(302, { location: LOCATION }).end();
    if (route === 'direct') await expect(client().get(PATH)).rejects.toMatchObject({ statusCode: 401 });
    else await expect(client().get(PATH)).rejects.toMatchObject({ name: 'AdtApiError', statusCode: 302 });
  });

  describe('the logon is renewed by the next call, never the write', () => {
    const SESSION = 'SAP_SESSIONID_PROOF_001';
    let directory: string;
    let cookieFile: string;
    const rotate = (value: string) =>
      writeFileSync(cookieFile, `# Netscape HTTP Cookie File\n127.0.0.1\tFALSE\t/\tFALSE\t0\t${SESSION}\t${value}\n`);
    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), 'arc1-redirect-'));
      cookieFile = join(directory, 'cookies.txt');
      rotate('one');
    });
    afterEach(() => rmSync(directory, { recursive: true, force: true }));

    let alive: string;
    /** SAP with one live session: anything else is redirected to the logon page. */
    const sessions = () => {
      alive = 'one';
      reply = (req, res, path) => {
        if (!req.headers.cookie?.includes(`${SESSION}=${alive}`))
          return void res.writeHead(302, { location: LOCATION }).end();
        if (isWrite(req.method) && req.headers['x-csrf-token'] !== `T-${alive}`) return void res.writeHead(403).end();
        const headers: Record<string, string> = { 'x-csrf-token': `T-${alive}` };
        if (path.endsWith('#LOCK')) headers['set-cookie'] = 'sap-contextid=ctx-1; Path=/';
        res
          .writeHead(200, headers)
          .end(
            path.endsWith('#LOCK') ? '<asx><values><DATA><LOCK_HANDLE>LH</LOCK_HANDLE></DATA></values></asx>' : 'ok',
          );
      };
    };
    const cookieClient = () => client({ cookieFile, cookies: resolveCookies(cookieFile, undefined) });

    it.each(['write', 'read'] as const)('SAP_COOKIE_FILE: the next %s uses the refreshed cookies', async (next) => {
      sessions();
      const sap = cookieClient();
      expect((await send(sap, 'PUT')).statusCode).toBe(200);
      alive = 'two';
      seen = [];
      expect((await failure(send(sap, 'PUT'))).lowLevelCause?.code).toBe('WRITE_REDIRECTED');
      expect(writes()).toEqual([`PUT ${PATH}`]);
      rotate('two');
      seen = [];
      const response = next === 'write' ? await send(sap, 'PUT') : await sap.get(PATH);
      expect(response).toMatchObject({ statusCode: 200, body: 'ok' });
      expect(writes()).toEqual(next === 'write' ? [`PUT ${PATH}`] : []);
      expect(seen.every((r) => r.cookie.includes('=two'))).toBe(true);
    });

    it('user and password: the next write starts a new session with a new CSRF token', async () => {
      let issued = 0;
      alive = 'none';
      reply = (req, res) => {
        const own = /SAP_SESSIONID_PROOF_001=(\S+?)(;|$)/.exec(req.headers.cookie ?? '')?.[1];
        // An old session is redirected; without one, the credentials open a new session.
        if (own && own !== alive) return void res.writeHead(302, { location: LOCATION }).end();
        if (!own) alive = `s${++issued}`;
        if (isWrite(req.method) && req.headers['x-csrf-token'] !== `T-${alive}`) return void res.writeHead(403).end();
        res.writeHead(200, { 'x-csrf-token': `T-${alive}`, 'set-cookie': `${SESSION}=${alive}; Path=/` }).end('ok');
      };
      const sap = client({ username: 'u', password: 'p' });
      expect((await send(sap, 'PUT')).statusCode).toBe(200);
      alive = 'ended';
      await failure(send(sap, 'PUT'));
      seen = [];
      expect((await send(sap, 'PUT')).statusCode).toBe(200);
      expect(writes()).toEqual([`PUT ${PATH}`]);
    });

    it('a lock is released in the same session when the PUT is redirected; the next call renews the logon', async () => {
      sessions();
      const live = reply;
      reply = (req, res, path) =>
        req.method === 'PUT' ? void res.writeHead(302, { location: LOCATION }).end() : live(req, res, path);
      const sap = cookieClient();
      await sap.fetchCsrfToken(); // The client already holds a token and cookies of its own.
      seen = [];
      const error = await failure(
        withLockedMutation(sap, unrestrictedSafetyConfig(), PATH, (session) =>
          session.put(`${PATH}/source`, 'body', 'text/plain'),
        ),
      );
      expect(error.lowLevelCause?.code).toBe('WRITE_REDIRECTED');
      expect(writes()).toEqual([`POST ${PATH}#LOCK`, `PUT ${PATH}/source`, `POST ${PATH}#UNLOCK`]);
      const [lock, put, unlock] = seen.filter((r) => isWrite(r.method));
      expect(unlock).toMatchObject({ cookie: put?.cookie, token: lock?.token });
      expect(unlock?.cookie).toContain('sap-contextid=ctx-1');

      rotate('two');
      alive = 'two';
      reply = live;
      seen = [];
      expect((await send(sap, 'PUT')).statusCode).toBe(200);
      expect(seen.every((r) => r.cookie.includes('=two'))).toBe(true);
    });

    it('a session that ended under a lock: the unlock fails too, and the next call renews the logon', async () => {
      sessions();
      const sap = cookieClient();
      await send(sap, 'PUT'); // The client already holds a CSRF token and cookies of its own.
      seen = [];
      const error = await failure(
        withLockedMutation(sap, unrestrictedSafetyConfig(), PATH, (session) => {
          alive = 'two';
          rotate('two');
          return session.put(`${PATH}/source`, 'body', 'text/plain');
        }),
      );
      expect(error.lowLevelCause?.code).toBe('WRITE_REDIRECTED');
      expect(writes()).toEqual([`POST ${PATH}#LOCK`, `PUT ${PATH}/source`, `POST ${PATH}#UNLOCK`]);
      seen = [];
      expect((await send(sap, 'PUT')).statusCode).toBe(200);
      expect(seen.every((r) => r.cookie.includes('=two'))).toBe(true);
    });
  });
});
