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
});
