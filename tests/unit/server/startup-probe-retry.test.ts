import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getCachedDiscovery, getCachedFeatures, resetCachedFeatures } from '../../../src/handlers/feature-cache.js';
import { handleSAPManage } from '../../../src/handlers/manage.js';
import { logger } from '../../../src/server/logger.js';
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
const status = (code: number) => () => mockResponse(code, 'x', { 'retry-after': '0' });
const logonPage = () =>
  mockResponse(200, '<!DOCTYPE html><html><title>Logon</title><form><input name="sap-user"></form></html>', {
    'content-type': 'text/html',
  });
const redirect = () => mockResponse(302, '', { location: 'https://idp.example.test/logon' });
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
  const probe = (repeated: boolean) =>
    runStartupProbe({ ...config, ...over }, undefined, undefined, undefined, undefined, repeated);
  const startup = probe(false);
  const call = startupProbeRetry(startup, () => probe(true));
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
  vi.restoreAllMocks();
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

it('asks a SAP that stays down with one request, more and more rarely', async () => {
  const { call, after } = await started(status(503));
  expect(sends).toBe(1);
  call();
  await settle();
  expect(sends, 'not within a minute').toBe(1);
  let last = sends;
  const probed: number[] = [];
  for (let minute = 1; minute <= 120; minute++) {
    await after(MINUTE);
    for (let calls = 0; calls < 20; calls++) call();
    await settle();
    if (sends > last) probed.push(minute);
    expect(sends - last).toBeLessThanOrEqual(1);
    last = sends;
  }
  expect(probed.length).toBeGreaterThan(4);
  expect(probed.length).toBeLessThan(10);
  expect(probed.at(-1)! - probed.at(-2)!).toBeGreaterThanOrEqual(27);
});

it.each([
  ['401', status(401)],
  ['a logon page', logonPage],
  ['a redirect', redirect],
])('logs on once, and never again, when SAP refuses the startup user with %s', async (_, refused) => {
  for (const over of [{}, { ppEnabled: true }]) {
    // at startup: the preflight is skipped with principal propagation, and passes when SAP comes back right after it
    const { call, after } = await started(refused, over);
    expect(sends).toBe(1);
    await after(60 * MINUTE);
    call();
    await settle();
    expect(sends).toBe(1);

    // SAP down at startup, then back
    sends = 0;
    const later = await started(status(503), over);
    answers(refused);
    sends = 0;
    for (let round = 0; round < 6; round++) {
      await later.after(31 * MINUTE);
      later.call();
      await settle();
    }
    expect(sends).toBe(1);
    sends = 0;
  }
});

const onlyDiscovery = (answer: () => Response) => (path: string) =>
  path === '/sap/bc/adt/discovery' ? answer() : healthy(path);
const warnings = () => vi.spyOn(logger, 'warn').mockImplementation(() => {});

it.each([403, 400, 406])('goes on after HTTP %i on the first request: that is no failed logon', async (code) => {
  for (const over of [{}, { ppEnabled: true }]) {
    resetCachedFeatures();
    const warn = warnings();
    await started(onlyDiscovery(status(code)), over);
    expect(getCachedFeatures()?.abapRelease).toBe('758');
    expect(getCachedFeatures()?.abapGit?.available).toBe(true);
    const said = warn.mock.calls.map(([text]) => text).join('\n');
    expect(said).toContain(`HTTP ${code}`);
    expect(said).not.toContain('refused the logon');
  }
});

it.each([
  ['401', status(401)],
  ['a logon page', logonPage],
  ['a redirect', redirect],
])('after such an answer the first refused logon still ends the probe: %s', async (_, refused) => {
  // HTTP 403 does not prove the password: a gateway in front of SAP can send it.
  const answer = (path: string) => (path === '/sap/bc/adt/discovery' && sends === 1 ? status(403)() : refused());
  await started(answer, { ppEnabled: true });
  expect(sends).toBe(2);
  sends = 0;
  answers(answer);
  const { AdtClient } = await import('../../../src/adt/client.js');
  const sap = new AdtClient({ baseUrl: config.url, username: 'TEC', password: 'test-only' });
  await handleSAPManage(sap, config, { action: 'probe' });
  // One more for a 401: the client of a person tries it with a new session.
  expect(sends).toBe(refused().status === 401 ? 3 : 2);
});

const logonPage403 = () =>
  mockResponse(403, '<!DOCTYPE html><html><title>Logon</title><form><input name="sap-user"></form></html>', {
    'content-type': 'text/html',
  });
const probedByPerson = async () => {
  const { AdtClient } = await import('../../../src/adt/client.js');
  const sap = new AdtClient({ baseUrl: config.url, username: 'TEC', password: 'test-only' });
  return JSON.parse((await handleSAPManage(sap, config, { action: 'probe' })).content[0]!.text!);
};

it('a logon page with HTTP 403 is a refused logon, another 403 is not', async () => {
  const warn = warnings();
  await started(logonPage403, { ppEnabled: true });
  expect(sends).toBe(1);
  expect(warn.mock.calls.join()).toContain('refused the logon of the startup user (a logon page, HTTP 403)');
  sends = 0;
  answers(logonPage403);
  expect((await probedByPerson()).abapGit).toMatchObject({
    available: false,
    message: expect.stringMatching(/cannot determine/),
  });
  expect(sends).toBe(1);
  // Also when it comes later, and when an ADT error only quotes such a form.
  sends = 0;
  await started((path) => (path === '/sap/bc/adt/discovery' && sends === 1 ? status(403)() : logonPage403()), {
    ppEnabled: true,
  });
  expect(sends).toBe(2);
  sends = 0;
  await started(() => mockResponse(403, '<exc:exception><message>logonform</message></exc:exception>'), {
    ppEnabled: true,
  });
  expect(sends).toBeGreaterThan(10);
});

it.each([
  ['a text of a gateway', 'Logon failed'],
  ['nothing', ''],
  ['a page cut at its start', '<ht'],
  ['another document', '<app:other/>'],
  ['a discovery document that is cut', '<app:service><app:workspace><app:collection href="/sap/bc/adt/oo/classes"/>'],
])('HTTP 200 with %s does not start the probes together', async (_, body) => {
  const first = (path: string) => path === '/sap/bc/adt/discovery' && sends === 1;
  for (const probe of [
    () => started((path) => (first(path) ? mockResponse(200, body) : status(401)()), { ppEnabled: true }),
    async () => {
      answers((path) => (first(path) ? mockResponse(200, body) : status(401)()));
      await probedByPerson();
    },
  ]) {
    sends = 0;
    await probe();
    // The check, one refused logon, and the second try of a person with a new session.
    expect(sends).toBeLessThanOrEqual(3);
  }
  sends = 0;
  await started((path) => (first(path) ? mockResponse(200, body) : healthy(path)), { ppEnabled: true });
  expect(getCachedFeatures()?.abapRelease).toBe('758');
});

it('starts the probes together only after the discovery document', async () => {
  let open = 0;
  let most = 0;
  const { call } = await started(async (path) => {
    most = Math.max(most, ++open);
    await new Promise((resolve) => setTimeout(resolve, 10));
    open--;
    return healthy(path);
  });
  call();
  expect(most).toBeGreaterThan(5);
});

it('takes HTTP 429 for an outage and learns SAP later', async () => {
  const warn = warnings();
  const { call, after } = await started(status(429));
  expect(sends).toBe(1);
  expect(warn.mock.calls.join()).toContain('SAP is unavailable (HTTP 429)');
  answers(healthy);
  await after(MINUTE);
  call();
  await settle();
  expect(getCachedFeatures()?.abapRelease).toBe('758');
});

it.each([
  ['429 in seconds', 429, () => String(10 * 60)],
  ['503 as a date', 503, () => new Date(Date.now() + 10 * MINUTE).toUTCString()],
])('does not come back before the Retry-After of %s', async (_, code, header) => {
  const { call, after } = await started(() => mockResponse(code, 'x', { 'retry-after': header() }));
  answers(healthy);
  sends = 0;
  for (let minute = 1; minute <= 9; minute++) {
    await after(MINUTE);
    call();
  }
  expect(sends).toBe(0);
  await after(2 * MINUTE);
  call();
  await settle();
  expect(getCachedFeatures()?.abapRelease).toBe('758');
});

it('a short Retry-After does not make the retries more frequent', async () => {
  const { call, after } = await started(() => mockResponse(429, 'x', { 'retry-after': '1' }));
  for (let minute = 1; minute <= 60; minute++) {
    await after(MINUTE);
    call();
    await settle();
  }
  expect(sends).toBeLessThan(8);
});

it.each([
  ['HTTP 401', status(401)],
  ['a logon page', logonPage],
  ['a redirect', redirect],
])('the log names %s as the reason', async (reason, refused) => {
  const warn = warnings();
  await started(refused, { ppEnabled: true });
  expect(warn.mock.calls.join()).toMatch(new RegExp(`refused the logon of the startup user \\(${reason}`));
});

it('stops at the first refused logon also when the password expires between the check and the probe', async () => {
  const { call, after } = await started(status(503));
  answers((path) => (path === '/sap/bc/adt/discovery' && sends === 1 ? healthy(path) : status(401)()));
  sends = 0;
  await after(MINUTE);
  call();
  await settle();
  expect(sends).toBe(2);
});

it('asks again for what a SAP that was still starting did not say, and keeps what it said', async () => {
  const { call, after } = await started((path) =>
    path.endsWith('/discovery') || path.endsWith('/abapgit/repos') ? healthy(path) : status(503)(),
  );
  expect(getCachedFeatures()?.abapRelease).toBeUndefined();
  expect(getCachedFeatures()?.abapGit?.available).toBe(true);
  // one request at a time: the tools share their slots with it
  let open = 0;
  let most = 0;
  mockFetch.mockImplementation(async (input) => {
    most = Math.max(most, ++open);
    await new Promise((resolve) => setTimeout(resolve, 10));
    open--;
    return healthy(new URL(String(input)).pathname);
  });
  await after(MINUTE);
  call();
  await settle();
  expect(getCachedFeatures()?.abapRelease).toBe('758');
  expect(getCachedFeatures()?.gcts?.available).toBe(false);
  expect(most).toBe(1);
});

it('does not repeat a probe where the services are not there', async () => {
  const { call, after } = await started(status(404));
  const first = sends;
  await after(60 * MINUTE);
  call();
  await settle();
  expect(sends).toBe(first);
});

it.each([
  ['401', status(401), 2], // the second one with a new session, as for every tool call
  ['a logon page', logonPage, 1],
  ['a redirect', redirect, 1],
])('a probe asked by a person answered with %s does not log on for each feature', async (_, refused, logons) => {
  answers(refused);
  const { AdtClient } = await import('../../../src/adt/client.js');
  const sap = new AdtClient({ baseUrl: config.url, username: 'TEC', password: 'test-only' });
  const result = await handleSAPManage(sap, config, { action: 'probe' });
  expect(sends).toBe(logons);
  const said = JSON.parse(result.content[0]!.text!);
  for (const id of ['abapGit', 'gcts', 'rap', 'transport', 'flp'])
    expect(said[id], id).toMatchObject({ available: false, message: expect.stringMatching(/cannot determine/) });
});

it('a probe asked by a person still says which authorization is missing where', async () => {
  answers((path) => (path === '/sap/bc/adt/discovery' ? status(403)() : healthy(path)));
  const { AdtClient } = await import('../../../src/adt/client.js');
  const sap = new AdtClient({ baseUrl: config.url, username: 'TEC', password: 'test-only' });
  const said = JSON.parse((await handleSAPManage(sap, config, { action: 'probe' })).content[0]!.text!);
  expect(said.abapRelease).toBe('758');
  expect(said.abapGit.available).toBe(true);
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
