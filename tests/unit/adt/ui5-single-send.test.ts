/**
 * One upload is one send, against a real HTTP server: a mocked fetch cannot show what undici repeats by itself.
 * The general cases of the client are in http-single-send.test.ts.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AdtHttpClient } from '../../../src/adt/http.js';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { TempFile } from '../../../src/adt/temp-file.js';
import { deleteUi5App, uploadUi5App } from '../../../src/adt/ui5-repository.js';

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

const upload = async (http: AdtHttpClient, mode: 'create' | 'update') => {
  const archive = await TempFile.create();
  await archive.append(Buffer.alloc(300_000, 7));
  const safety = { ...unrestrictedSafetyConfig(), allowUi5Deploy: true };
  const app = { name: 'ZAPP', package: '$TMP', description: 'd', archive, testMode: false };
  await http.fetchCsrfToken();
  try {
    return await uploadUi5App(http, safety, { mode, ...app });
  } finally {
    await archive.close();
  }
};

describe.each([
  ['direct', direct],
  ['Connectivity proxy', proxied],
] as const)('%s', (_route, client) => {
  it.each([401, 403, 407, 408, 421, 429, 500, 503, 302, 307])(
    'HTTP %i ends the upload after one send',
    async (status) => {
      answer = { status, headers: { 'retry-after': '0', location: '/y', 'www-authenticate': 'Basic realm="x"' } };
      await expect(upload(client(), 'create')).rejects.toThrow();
      await expect(upload(client(), 'update')).rejects.toThrow();
      const [post, put] = received;
      expect(received).toHaveLength(2);
      expect(post).toMatch(/^POST 40\d{4}$/);
      expect(put).toMatch(/^PUT 40\d{4}$/);
    },
  );

  it('a removal is one send too', async () => {
    answer = { status: 421 };
    const http = client();
    const removal = deleteUi5App(http, { ...unrestrictedSafetyConfig(), allowUi5Deploy: true }, 'ZAPP', undefined);
    await expect(removal).rejects.toThrow();
    expect(received).toEqual(['DELETE 0']);
  });
});
