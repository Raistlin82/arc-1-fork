import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getCachedDiscovery, getCachedFeatures, resetCachedFeatures } from '../../../src/handlers/feature-cache.js';
import { createServer, runStartupProbe } from '../../../src/server/server.js';
import { startupProbeRetry } from '../../../src/server/startup-probe-retry.js';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';
import { mockResponse } from '../../helpers/mock-fetch.js';

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }));
vi.mock('undici', async (original) => ({ ...(await original<typeof import('undici')>()), fetch: mockFetch }));

const config = { ...DEFAULT_CONFIG, url: 'https://sap.example.test', username: 'STARTUP', password: 'test-only' };
const MINUTE = 60_000;
let sends = 0;
const answers = (answer: (path: string) => Response | Promise<Response>) =>
  mockFetch.mockImplementation(async (input) => {
    sends++;
    return answer(new URL(String(input)).pathname);
  });
const status = (code: number) => () => mockResponse(code, '<html>x</html>', { 'retry-after': '0' });
const healthy = (path: string) => {
  if (path === '/sap/bc/adt/system/components')
    return mockResponse(
      200,
      '<feed><entry><id>SAP_BASIS</id><title>758;SAPK-75802;0002;SAP Basis</title></entry></feed>',
    );
  if (path.endsWith('/discovery'))
    return mockResponse(
      200,
      '<app:service><app:workspace><app:collection href="/sap/bc/adt/oo/classes"/></app:workspace></app:service>',
    );
  return path.endsWith('/abapgit/repos') ? mockResponse(200, '<root/>') : mockResponse(404, '<error>Not found</error>');
};
/** Start with SAP answering like that; `call` is a tool call, `after` moves the clock. */
async function started(answer: (path: string) => Response | Promise<Response>, over = {}) {
  answers(answer);
  const probe = () => runStartupProbe({ ...config, ...over });
  const startup = probe();
  const call = startupProbeRetry(startup, probe);
  await settle();
  await startup;
  return { call, after: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
}
const settle = () => vi.advanceTimersByTimeAsync(5_000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'Date'] });
  sends = 0;
});
afterEach(() => {
  vi.useRealTimers();
  resetCachedFeatures();
  mockFetch.mockReset();
});

it.each([
  ['503', status(503)],
  ['500', status(500)],
  ['a network error', () => Promise.reject(new TypeError('fetch failed'))],
])('learns SAP once it is back after %s at startup', async (_, down) => {
  const { call, after } = await started(down);
  expect(getCachedFeatures()?.abapRelease).toBeUndefined();
  answers(healthy);
  await after(MINUTE);
  call();
  await settle();
  expect(getCachedFeatures()?.abapRelease).toBe('758');
  expect(getCachedFeatures()?.abapGit?.available).toBe(true);
  expect(getCachedFeatures()?.gcts?.available).toBe(false);
  expect(getCachedDiscovery().size).toBe(1);
  const known = sends;
  await after(60 * MINUTE);
  call();
  await settle();
  expect(sends).toBe(known);
});

it('asks a SAP that stays down more and more rarely, one probe at a time', async () => {
  const { call, after } = await started(status(503));
  let last = sends;
  call();
  await settle();
  expect(sends, 'not within a minute').toBe(last);
  const probed: number[] = [];
  for (let minute = 1; minute <= 120; minute++) {
    await after(MINUTE);
    call();
    call();
    await settle();
    if (sends > last) probed.push(minute);
    expect(sends - last).toBeLessThanOrEqual(28);
    last = sends;
  }
  expect(probed.length).toBeGreaterThan(4);
  expect(probed.length).toBeLessThan(10);
  expect(probed.at(-1)! - probed.at(-2)!).toBeGreaterThanOrEqual(27);
});

it.each([401, 403])('never repeats HTTP %i: it could lock the startup user', async (code) => {
  for (const over of [{}, { ppEnabled: true }]) {
    const { call, after } = await started(status(code), over);
    const first = sends;
    await after(60 * MINUTE);
    call();
    await settle();
    expect(sends).toBe(first);
    resetCachedFeatures();
  }
});

it('is asked at a tool call, which does not wait for it', async () => {
  vi.useRealTimers();
  const retryStartupProbe = vi.fn();
  answers(healthy);
  const server = createServer(config, { retryStartupProbe });
  const client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  await client.callTool({ name: 'SAPRead', arguments: { type: 'COMPONENTS' } });
  expect(retryStartupProbe).toHaveBeenCalledTimes(1);
  await client.close();
});
