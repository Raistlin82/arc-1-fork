/** Regressions of the first single-send version, found by an independent review. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdtClient } from '../../../src/adt/client.js';
import { lockObject } from '../../../src/adt/crud.js';
import { AdtHttpClient } from '../../../src/adt/http.js';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { handleToolCall } from '../../../src/handlers/dispatch.js';
import { logger } from '../../../src/server/logger.js';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';

let server: Server;
let log: string[];
beforeEach(async () => {
  log = [];
  server = createServer(async (q, r) => {
    for await (const _ of q);
    log.push(`${q.method} ${q.url}`);
    if (q.method === 'POST') return void r.writeHead(421, { 'set-cookie': 'sap-contextid=CTX' }).end();
    r.writeHead(200, { 'x-csrf-token': 'T' }).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
  vi.restoreAllMocks();
});
const proxied = () =>
  new AdtHttpClient({
    baseUrl: 'http://virtual.example:443',
    btpProxy: {
      protocol: 'http',
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      getProxyToken: async () => 't',
    },
  });
const tool = (t: string, a: Record<string, unknown>, cfg = {}) => {
  const c = new AdtClient({ baseUrl: 'http://virtual.example:443', safety: unrestrictedSafetyConfig() });
  Object.assign(c, { http: proxied() });
  return handleToolCall(
    c,
    { ...DEFAULT_CONFIG, allowWrites: true, allowFreeSQL: true, allowedPackages: ['*'], ...cfg },
    t,
    a,
  );
};
it.each(['Connectivity', 'direct'])(
  'R1 %s: LOCK answered 421 with a context: the SAP session is closed',
  async (route) => {
    const client =
      route === 'direct'
        ? new AdtHttpClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })
        : proxied();
    await client
      .withStatefulSession((s) => lockObject(s, unrestrictedSafetyConfig(), '/sap/bc/adt/programs/programs/zx'))
      .catch(() => {});
    expect(log.some((l) => l.includes('core/http/sessions'))).toBe(true);
  },
);
it('R2 a 421 on a write is in the http_request audit', async () => {
  const spy = vi.spyOn(logger, 'emitAudit');
  await proxied()
    .post('/x', 'b', 'text/plain')
    .catch(() => {});
  expect(spy.mock.calls.map(([e]) => e).some((e) => e.event === 'http_request' && e.method === 'POST')).toBe(true);
});
it('R3 multi-target read: not "could not reach"', async () => {
  const r = await tool('SAPQuery', { sql: 'SELECT * FROM T000' }, { targetId: 'DEV-100', ppEnabled: true });
  expect(r.content[0]?.text).not.toContain('could not reach');
});
it('R4 batch_create names the reason', async () => {
  const r = await tool('SAPWrite', {
    action: 'batch_create',
    package: '$TMP',
    lintBeforeWrite: false,
    objects: [{ type: 'PROG', name: 'ZA', source: 'REPORT za.' }],
  });
  const text = r.content.map((c) => c.text).join(' ');
  expect(text).toMatch(/421|SECOND_SEND/);
});
it.each([false, true])('batch_create names the code of the blocked write (minimalErrors=%s)', async (minimalErrors) => {
  const result = await tool(
    'SAPWrite',
    {
      action: 'batch_create',
      package: '$TMP',
      lintBeforeWrite: false,
      objects: [{ type: 'PROG', name: 'ZA', source: 'REPORT za.' }],
    },
    { minimalErrors },
  );
  expect(result.content.map((c) => c.text).join(' ')).toContain('(SECOND_SEND_BLOCKED)');
});
