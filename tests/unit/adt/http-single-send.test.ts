/**
 * "One send" against a real HTTP server: the fetch of undici repeats a write by itself on 421 and on a redirect
 * that keeps the method, below every retry switch of this client, and a mocked fetch cannot show it.
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AdtClient } from '../../../src/adt/client.js';
import { postCreate } from '../../../src/adt/create-request.js';
import { AdtApiError, AdtNetworkError } from '../../../src/adt/errors.js';
import { AdtHttpClient, type AdtHttpConfig } from '../../../src/adt/http.js';
import type { AdtRequestOptions } from '../../../src/adt/http-deadline.js';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { handleToolCall } from '../../../src/handlers/dispatch.js';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';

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

  it('a POST answered 302 is still followed by a GET (a logon page), never by a POST', async () => {
    answers = [302];
    answerHeaders = { location: '/logon' };
    expect((await direct().post('/x', 'body', 'text/plain')).statusCode).toBe(200);
    expect(writes).toEqual(['POST 4']);
    expect(reads.at(-1)).toBe('GET /logon');
  });

  it('a retry of this client gets its own single send: 403, then 421', async () => {
    answers = [403, 421];
    await failure(write(direct(), 'POST'));
    expect(writes).toEqual(['POST 4', 'POST 4']);
  });

  it('a client with its own dispatcher (custom TLS) sends once too', async () => {
    answers = [421];
    await failure(write(direct({ insecure: true }), 'PUT'));
    expect(writes).toEqual(['PUT 4']);
  });
});

describe('the blocked repetition is an unknown outcome for the caller', () => {
  it('names it as the cause; a create is marked unknown', async () => {
    answers = [421];
    const error = (await failure(postCreate(direct(), '/x', 'body', 'text/plain'))) as AdtNetworkError;
    expect(error).toBeInstanceOf(AdtNetworkError);
    expect(error.lowLevelCause?.code).toBe('SECOND_SEND_BLOCKED');
    expect(error.creationOutcome).toBe('unknown');
  });

  it('Connectivity route: SAP or the Cloud Connector answers 421 and the caller sees that status', async () => {
    answers = [421];
    const error = (await failure(write(proxied(), 'PUT'))) as AdtApiError;
    expect(error).toBeInstanceOf(AdtApiError);
    expect(error.statusCode).toBe(421);
  });

  it.each([false, true])('SAPWrite delete says the outcome is not known (minimalErrors=%s)', async (minimalErrors) => {
    answers = [421];
    const client = new AdtClient({ baseUrl: `http://127.0.0.1:${port()}`, safety: unrestrictedSafetyConfig() });
    const result = await handleToolCall(
      client,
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
});
