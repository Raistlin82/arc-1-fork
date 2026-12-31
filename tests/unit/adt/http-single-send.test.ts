/**
 * "One send" against a real HTTP server: the fetch of undici repeats a write by itself on 421 and on a redirect
 * that keeps the method, below every retry switch of this client, and a mocked fetch cannot show it.
 * What a redirect gives to the caller: http-write-redirect.test.ts.
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdtClient } from '../../../src/adt/client.js';
import { postCreate } from '../../../src/adt/create-request.js';
import { DataResponseBudget } from '../../../src/adt/data-result-context.js';
import { AdtApiError, AdtNetworkError } from '../../../src/adt/errors.js';
import { AdtHttpClient, type AdtHttpConfig } from '../../../src/adt/http.js';
import type { AdtRequestOptions } from '../../../src/adt/http-deadline.js';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { handleToolCall } from '../../../src/handlers/dispatch.js';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';
import { makeSamlMaterial } from '../../helpers/saml-material.js';

type Answer = number | 'close-before' | 'close-during' | 'close-after';
type Write = 'POST' | 'PUT' | 'DELETE';

let server: Server;
/** Every write the server received, with the bytes of its body. */
let writes: string[];
let reads: string[];
/** The answers to the writes, in order; the last one repeats. */
let answers: Answer[];
let readAnswers: number[];
let answerHeaders: Record<string, string>;

function send(res: ServerResponse, answer: Answer) {
  if (answer === 'close-before') return void res.destroy();
  if (answer === 'close-during') {
    res.writeHead(200, { 'content-length': '100' });
    res.write('part', () => res.destroy());
    return;
  }
  if (answer === 'close-after') return void res.writeHead(200).end('done', () => res.destroy());
  res.writeHead(answer, answerHeaders).end(answer < 300 ? 'done' : 'refused');
}

beforeEach(async () => {
  writes = [];
  reads = [];
  readAnswers = [200];
  answerHeaders = {};
  server = createServer(async (req, res) => {
    let size = 0;
    for await (const chunk of req) size += chunk.length;
    if (req.method === 'GET' || req.method === 'HEAD') {
      reads.push(`${req.method} ${new URL(req.url ?? '/', 'http://sap.invalid').pathname}`);
      const status = (readAnswers.length > 1 ? readAnswers.shift() : readAnswers[0]) as number;
      return void res.writeHead(status, { 'x-csrf-token': 'T' }).end();
    }
    writes.push(`${req.method} ${size}`);
    send(res, (answers.length > 1 ? answers.shift() : answers[0]) as Answer);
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
const proxied = () =>
  new AdtHttpClient({
    baseUrl: 'http://virtual.example:443',
    btpProxy: { protocol: 'http', host: '127.0.0.1', port: port(), getProxyToken: async () => 'token' },
  });
const ROUTES = [
  ['direct', direct],
  ['Connectivity proxy', proxied],
] as const;
const METHODS: Write[] = ['POST', 'PUT', 'DELETE'];
const ONCE: Record<Write, string> = { POST: 'POST 4', PUT: 'PUT 4', DELETE: 'DELETE 0' };

function write(client: AdtHttpClient, method: Write, options?: AdtRequestOptions) {
  if (method === 'DELETE') return client.delete('/x', {}, options);
  return client[method === 'POST' ? 'post' : 'put']('/x', 'body', 'text/plain', {}, options);
}
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.fail('the write must fail'),
    (error: unknown) => error,
  );

describe.each(ROUTES)('%s: a write reaches SAP once', (_route, client) => {
  it.each([
    ['no option: every ordinary write', undefined],
    ['noReplay', { noReplay: true }],
    ['noReplay with its own time limit', { noReplay: true, fetchTimeoutMs: 420_000 }],
    ['retryTransientErrors: false', { retryTransientErrors: false }],
  ] as [string, AdtRequestOptions | undefined][])('421 and 307 with %s', async (_name, options) => {
    for (const status of [421, 307, 308]) {
      answers = [status];
      answerHeaders = status === 421 ? {} : { location: '/y' };
      for (const method of METHODS) {
        writes = [];
        await write(client(), method, options).catch(() => {});
        expect(writes, `${method} ${status}`).toEqual([ONCE[method]]);
      }
    }
  });

  it.each(METHODS)('%s: the connection closes before, during or after the answer', async (method) => {
    for (const close of ['close-before', 'close-during'] as const) {
      answers = [close];
      writes = [];
      expect(await failure(write(client(), method)), close).toBeInstanceOf(AdtNetworkError);
      expect(writes, close).toEqual([ONCE[method]]);
    }
    answers = ['close-after'];
    writes = [];
    expect((await write(client(), method)).body).toBe('done');
    expect(writes).toEqual([ONCE[method]]);
  });

  it('a connection SAP closed after one write does not make the next one go twice', async () => {
    const one = client();
    answers = ['close-after'];
    await write(one, 'POST');
    await write(one, 'PUT');
    expect(writes).toEqual(['POST 4', 'PUT 4']);
  });

  it.each([401, 403, 407, 408, 429, 500, 503])('HTTP %i with noReplay', async (status) => {
    answers = [status];
    answerHeaders = { 'retry-after': '0', 'www-authenticate': 'Basic realm="x"' };
    for (const method of METHODS) {
      writes = [];
      await failure(write(client(), method, { noReplay: true }));
      expect(writes, method).toEqual([ONCE[method]]);
    }
  });

  it.each([408, 500])('HTTP %i without options', async (status) => {
    answers = [status];
    await failure(write(client(), 'PUT'));
    expect(writes).toEqual(['PUT 4']);
  });

  it.each([401, 403, 406, 415, 429, 503])('the retry of this client on HTTP %i stays: two sends', async (status) => {
    answers = [status, 200];
    answerHeaders = { 'retry-after': '0' };
    const accept = { Accept: 'application/vnd.sap.x+xml' };
    const response = await client().post('/x', 'body', 'application/vnd.sap.x+xml', accept);
    expect(response.body).toBe('done');
    expect(writes).toEqual(['POST 4', 'POST 4']);
  });
});

describe('direct route: what is not a repeated write is unchanged', () => {
  it('a read is still repeated by fetch on 421', async () => {
    readAnswers = [421, 200];
    expect((await direct().get('/r')).statusCode).toBe(200);
    expect(reads).toEqual(['GET /r', 'GET /r']);
  });

  it('a retry of this client gets its own single send: 403, then 421', async () => {
    answers = [403, 421];
    await failure(write(direct(), 'POST'));
    expect(writes).toEqual(['POST 4', 'POST 4']);
  });

  it('a client with its own dispatcher sends once too, over HTTPS with a private certificate', async () => {
    const { privateKeyPem, certificatePem, cleanup } = makeSamlMaterial();
    const requests: string[] = [];
    const tls = createHttpsServer({ key: privateKeyPem, cert: certificatePem }, (req, res) => {
      requests.push(req.method ?? '');
      req.resume().on('end', () => res.writeHead(req.method === 'PUT' ? 421 : 200, { 'x-csrf-token': 'T' }).end());
    });
    await new Promise<void>((resolve) => tls.listen(0, '127.0.0.1', resolve));
    try {
      const baseUrl = `https://127.0.0.1:${(tls.address() as AddressInfo).port}`;
      const error = await failure(write(new AdtHttpClient({ baseUrl, insecure: true }), 'PUT'));
      expect((error as AdtNetworkError).lowLevelCause?.code).toBe('SECOND_SEND_BLOCKED');
      expect(requests).toEqual(['HEAD', 'PUT']);
    } finally {
      tls.closeAllConnections();
      await new Promise((resolve) => tls.close(resolve));
      cleanup();
    }
  });

  it.each([200, 421, 302])('a write through a forward proxy (HTTP_PROXY) answered %i goes once', async (status) => {
    answers = [status];
    answerHeaders = status === 302 ? { location: '/logon' } : {};
    vi.stubEnv('HTTP_PROXY', `http://127.0.0.1:${port()}`);
    vi.stubEnv('http_proxy', `http://127.0.0.1:${port()}`);
    vi.stubEnv('NO_PROXY', '');
    vi.stubEnv('no_proxy', '');
    const client = new AdtHttpClient({ baseUrl: 'http://sap.invalid:8000', forwardProxyFromEnv: true });
    vi.unstubAllEnvs();
    if (status === 200) expect((await write(client, 'PUT')).body).toBe('done');
    else
      expect(((await failure(write(client, 'PUT'))) as AdtNetworkError).lowLevelCause?.code).toBe(
        status === 421 ? 'SECOND_SEND_BLOCKED' : 'WRITE_REDIRECTED',
      );
    expect(writes).toEqual(['PUT 4']);
  });

  it('a 421 while the CSRF token is read is not reported as a blocked write', async () => {
    readAnswers = [421];
    answers = [200];
    const error = (await failure(write(direct(), 'POST'))) as AdtNetworkError;
    expect(error.lowLevelCause?.code).not.toBe('SECOND_SEND_BLOCKED');
    expect(reads.length).toBeGreaterThan(1);
    expect(writes).toEqual([]);
  });
});

describe.each(ROUTES)('%s: a 421 on a write is an unknown outcome for the caller', (route, client) => {
  const seen = async (promise: Promise<unknown>) => {
    const error = (await failure(promise)) as AdtNetworkError;
    return { type: error.name, message: error.message, cause: error.lowLevelCause };
  };
  const BLOCKED = {
    type: 'AdtNetworkError',
    message:
      'ADT network error: SAP answered with HTTP 421 and ARC-1 did not send the write again; the write is not confirmed. ' +
      'Read the state back before repeating it',
    cause: { code: 'SECOND_SEND_BLOCKED', message: '' },
  };

  it.each(METHODS)('%s: the same error on both routes, with every option', async (method) => {
    answers = [421];
    for (const options of [
      undefined,
      { noReplay: true },
      { retryTransientErrors: false },
      { responseBudget: new DataResponseBudget(1024) },
    ])
      expect(await seen(write(client(), method, options))).toEqual(BLOCKED);
  });

  it('a create is marked unknown', async () => {
    answers = [421];
    const error = (await failure(postCreate(client(), '/x', 'body', 'text/plain'))) as AdtNetworkError;
    expect(error.creationOutcome).toBe('unknown');
  });

  it('inside a lock session the next request still goes', async () => {
    answers = [421, 200];
    await client().withStatefulSession(async (session) => {
      expect(await seen(write(session, 'PUT'))).toEqual(BLOCKED);
      expect((await write(session, 'POST')).body).toBe('done');
    });
    expect(writes).toEqual(['PUT 4', 'POST 4']);
  });

  it.each([false, true])('SAPWrite delete says so in its text (minimalErrors=%s)', async (minimalErrors) => {
    answers = [421];
    const adt = new AdtClient({ baseUrl: 'http://virtual.example:443', safety: unrestrictedSafetyConfig() });
    Object.assign(adt, { http: client() });
    const result = await handleToolCall(
      adt,
      { ...DEFAULT_CONFIG, allowWrites: true, allowedPackages: ['*'], minimalErrors },
      'SAPWrite',
      { action: 'delete', type: 'PROG', name: 'ZTEST_ONCE' },
    );
    const text = result.content[0]?.text ?? '';
    expect(result.isError).toBe(true);
    expect(writes).toHaveLength(1);
    expect(text).toMatch(/^ADT network error/);
    expect(text).toContain('SECOND_SEND_BLOCKED');
    expect(text).toContain('outcome is not known');
    expect(text).not.toContain('Cannot reach the SAP system');
  });

  it('the connection of a 421 whose body never ends is closed', async () => {
    let closed: () => void;
    const done = new Promise<void>((resolve) => (closed = resolve));
    server.removeAllListeners('request');
    server.on('request', (req, res) => {
      req.resume();
      if (req.method === 'HEAD') return void res.writeHead(200, { 'x-csrf-token': 'T' }).end();
      res.on('close', closed);
      res.writeHead(421).write('part');
    });
    const options = { responseBudget: new DataResponseBudget(1024) };
    expect(await seen(write(client(), 'POST', options))).toEqual(BLOCKED);
    await done;
  });

  it('a read answered 421 is not one', async () => {
    readAnswers = [421];
    const error = (await failure(client().get('/r'))) as AdtApiError;
    expect(error).toBeInstanceOf(AdtApiError);
    expect(error.statusCode).toBe(421);
    expect(reads).toHaveLength(route === 'direct' ? 2 : 1);
  });
});
