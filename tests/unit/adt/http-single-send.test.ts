/**
 * "One send" against a real HTTP server: the fetch of undici repeats a request by itself on 421, below
 * every retry switch of this client, and a mocked fetch cannot show it.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AdtNetworkError } from '../../../src/adt/errors.js';
import { AdtHttpClient } from '../../../src/adt/http.js';
import type { AdtRequestOptions } from '../../../src/adt/http-deadline.js';

let server: Server;
let received: string[];
let answer: { status: number; headers?: Record<string, string> };

beforeEach(async () => {
  received = [];
  server = createServer(async (req, res) => {
    let size = 0;
    for await (const chunk of req) size += chunk.length;
    if (req.method === 'GET' || req.method === 'HEAD') return void res.writeHead(200, { 'x-csrf-token': 'T' }).end();
    received.push(`${req.method} ${size}`);
    res.writeHead(answer.status, answer.headers).end('refused');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterEach(() => new Promise((resolve) => server.close(resolve)));

const port = () => (server.address() as AddressInfo).port;
const direct = () => new AdtHttpClient({ baseUrl: `http://127.0.0.1:${port()}` });
const proxied = () =>
  new AdtHttpClient({
    baseUrl: 'http://virtual.example:443',
    btpProxy: { protocol: 'http', host: '127.0.0.1', port: port(), getProxyToken: async () => 'token' },
  });

const ONE_SEND: [string, AdtRequestOptions][] = [
  ['noReplay', { noReplay: true }],
  ['noReplay with its own time limit', { noReplay: true, fetchTimeoutMs: 420_000 }],
  ['retryTransientErrors: false', { retryTransientErrors: false }],
];

for (const [route, client] of [
  ['direct', direct],
  ['Connectivity proxy', proxied],
] as const) {
  it.each(ONE_SEND)(`${route}: a 421 is not repeated with %s`, async (_name, options) => {
    answer = { status: 421 };
    await expect(client().post('/x', 'body', 'text/plain', {}, options)).rejects.toThrow();
    await expect(client().put('/x', 'body', 'text/plain', {}, options)).rejects.toThrow();
    await expect(client().delete('/x', {}, options)).rejects.toThrow();
    expect(received).toEqual(['POST 4', 'PUT 4', 'DELETE 0']);
  });

  it.each([401, 407, 408, 429, 503])(`${route}: HTTP %i is not repeated with noReplay`, async (status) => {
    answer = { status, headers: { 'retry-after': '0', 'www-authenticate': 'Basic realm="x"' } };
    await expect(client().post('/x', 'body', 'text/plain', {}, { noReplay: true })).rejects.toThrow();
    expect(received).toEqual(['POST 4']);
  });

  it(`${route}: a redirect is not followed with noReplay`, async () => {
    answer = { status: 307, headers: { location: '/y' } };
    await client()
      .post('/x', 'body', 'text/plain', {}, { noReplay: true })
      .catch(() => {});
    expect(received).toEqual(['POST 4']);
  });
}

it('names the blocked repetition as the cause', async () => {
  answer = { status: 421 };
  const error = await direct()
    .post('/x', 'body', 'text/plain', {}, { noReplay: true })
    .catch((caught: AdtNetworkError) => caught);
  expect((error as AdtNetworkError).lowLevelCause?.code).toBe('SECOND_SEND_BLOCKED');
});
