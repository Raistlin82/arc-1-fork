/** The exact file read through the Connectivity proxy, over a real socket: its text path alters binaries. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { readBspExact } from '../../../src/adt/bsp-file.js';
import { AdtHttpClient } from '../../../src/adt/http.js';
import { defaultSafetyConfig } from '../../../src/adt/safety.js';

const BYTES = Buffer.from(Array.from({ length: 1024 }, (_, index) => index % 256));
let proxy: Server;
const seen: string[] = [];

beforeAll(async () => {
  proxy = createServer((req, res) => {
    seen.push(String(req.url));
    res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(BYTES);
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
});
afterAll(() => new Promise((resolve) => proxy.close(resolve)));

it('keeps every byte', async () => {
  const http = new AdtHttpClient({
    baseUrl: 'http://virtual.example:443',
    btpProxy: {
      protocol: 'http',
      host: '127.0.0.1',
      port: (proxy.address() as AddressInfo).port,
      getProxyToken: async () => 'token',
    },
  });
  const file = await readBspExact(http, defaultSafetyConfig(), 'ZAPP', 'img/a b.png');
  expect(file.kind === 'file' && Buffer.isBuffer(file.content) && file.content.equals(BYTES)).toBe(true);
  expect(seen).toEqual([
    'http://virtual.example:443/sap/bc/adt/filestore/ui5-bsp/objects/ZAPP%2Fimg%2Fa%20b.png/content',
  ]);
});
