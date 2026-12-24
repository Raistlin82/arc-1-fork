import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionSystemOf } from '../../../src/adt/session-system.js';
import { mockResponse } from '../../helpers/mock-fetch.js';

const mockFetch = vi.fn();
vi.mock('undici', async (importOriginal) => ({
  ...(await importOriginal<typeof import('undici')>()),
  fetch: mockFetch,
}));
const { AdtClient } = await import('../../../src/adt/client.js');

describe('sessionSystemOf', () => {
  it('reads SID and client from the name of the SAP session cookie', () => {
    expect(sessionSystemOf(['sap-usercontext', 'SAP_SESSIONID_A4H_001'])).toEqual({ sid: 'A4H', client: '001' });
  });

  it.each([
    ['no cookie', []],
    ['only other cookies', ['sap-contextid', 'JSESSIONID', 'MYSAPSSO2']],
    ['two systems', ['SAP_SESSIONID_A4H_001', 'SAP_SESSIONID_B4H_001']],
    ['two clients of one system', ['SAP_SESSIONID_A4H_001', 'SAP_SESSIONID_A4H_100']],
    ['a lower-case SID', ['SAP_SESSIONID_a4h_001']],
    ['a SID starting with a digit', ['SAP_SESSIONID_4HA_001']],
    ['a longer name', ['SAP_SESSIONID_A4H_001_X']],
  ])('is not known with %s', (_label, names) => {
    expect(sessionSystemOf(names)).toBeUndefined();
  });
});

describe('SAPRead SYSTEM names the SAP system of the live session', () => {
  const systemInfo = async (cookies: string[], overrides: Record<string, unknown> = {}) => {
    mockFetch.mockResolvedValue(mockResponse(200, '<service/>', {}, cookies));
    return new AdtClient({
      baseUrl: 'https://sap.example.test',
      username: 'user',
      password: 'secret',
      client: '100',
      ...overrides,
    }).getSystemInfo();
  };
  beforeEach(() => mockFetch.mockReset());

  it('gives SID and client as SAP says them, not the configured client, and never the cookie value', async () => {
    const info = await systemInfo(['SAP_SESSIONID_A4H_200=secret-value; path=/']);
    expect(JSON.parse(info)).toMatchObject({ user: 'user', sid: 'A4H', client: '200' });
    expect(info).not.toContain('secret-value');
  });

  it('leaves both out when SAP does not name them, also with a configured cookie', async () => {
    const parsed = JSON.parse(await systemInfo([], { cookies: { SAP_SESSIONID_B4H_100: 'configured' } }));
    expect(parsed).not.toHaveProperty('sid');
    expect(parsed).not.toHaveProperty('client');
  });

  // SAP that sets no such cookie: the system-information resource, read on the same session
  const asked = async (answer: ReturnType<typeof mockResponse>, cookies: string[] = []) => {
    mockFetch.mockImplementation(async (url: string | URL) =>
      String(url).includes('/core/http/systeminformation') ? answer : mockResponse(200, '<service/>', {}, cookies),
    );
    return JSON.parse(
      await new AdtClient({
        baseUrl: 'https://sap.example.test',
        username: 'user',
        password: 'secret',
        client: '100',
      }).getSystemInfo(),
    );
  };
  const askedUrls = () => mockFetch.mock.calls.filter(([url]) => String(url).includes('systeminformation')).length;

  it('asks SAP when there is no such cookie, or two that disagree', async () => {
    const said = () => mockResponse(200, JSON.stringify({ systemID: 'A4H', client: '200', userName: 'X' }));
    expect(await asked(said())).toMatchObject({ user: 'user', sid: 'A4H', client: '200' });
    expect(await asked(said(), ['SAP_SESSIONID_A4H_200=a', 'SAP_SESSIONID_B4H_200=b'])).toMatchObject({ sid: 'A4H' });
  });

  it('does not ask when the cookie says it', async () => {
    await asked(mockResponse(200, '{}'), ['SAP_SESSIONID_A4H_200=a']);
    expect(askedUrls()).toBe(0);
  });

  it.each([
    ['the resource is not there', mockResponse(404, 'not found')],
    ['it is refused', mockResponse(403, 'no authorization')],
    ['the answer is not JSON', mockResponse(200, '<html/>')],
    ['the SID is missing', mockResponse(200, JSON.stringify({ client: '200' }))],
    ['the client is not a client', mockResponse(200, JSON.stringify({ systemID: 'A4H', client: 'DEV' }))],
    ['the SID is a logical system', mockResponse(200, JSON.stringify({ systemID: 'A4HCLNT200', client: '200' }))],
  ])('leaves both out, without failing, when %s', async (_label, answer) => {
    const parsed = await asked(answer);
    expect(askedUrls()).toBe(1);
    expect(parsed).toMatchObject({ user: 'user' });
    expect(parsed).not.toHaveProperty('sid');
    expect(parsed).not.toHaveProperty('client');
  });
});
