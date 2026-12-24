import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveUserSafetyFromProfile, unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { API_KEY_PROFILES } from '../../../src/server/config.js';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';
import { mockResponse } from '../../helpers/mock-fetch.js';

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }));
vi.mock('undici', async (importOriginal) => ({
  ...(await importOriginal<typeof import('undici')>()),
  fetch: mockFetch,
}));
const { AdtClient } = await import('../../../src/adt/client.js');
const { handleToolCall } = await import('../../../src/handlers/dispatch.js');

// One instance with every capability on, shared by people and by the two keys (ADR-0018).
const server = { ...unrestrictedSafetyConfig(), allowedPackages: ['Z*'] };
const config = { ...DEFAULT_CONFIG, ...server };

const callAs = (profile: string | null, tool: string, args: Record<string, unknown>, scopes?: string[]) => {
  const safety = profile ? deriveUserSafetyFromProfile(server, API_KEY_PROFILES[profile].safety) : server;
  const client = new AdtClient({ baseUrl: 'https://sap.example.test', username: 'user', password: 'secret', safety });
  const auth = {
    token: 'test',
    clientId: profile ? `api-key:${profile}` : 'person',
    scopes: scopes ?? API_KEY_PROFILES[profile as string].scopes,
  };
  return handleToolCall(client, config, tool, args, auth);
};
const said = (result: { content: Array<{ text?: string }> }) => result.content.map((c) => c.text ?? '').join('\n');

describe('unattended keys on an instance shared with people', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(mockResponse(200, '<service/>'));
  });

  it.each([
    ['SAPTransport', { action: 'release', id: 'A4HK900001' }],
    ['SAPTransport', { action: 'release_recursive', id: 'A4HK900001' }],
    ['SAPTransport', { action: 'reassign', id: 'A4HK900001', owner: 'OTHER' }],
    ['SAPManage', { action: 'flp_create_catalog', catalogId: 'ZCAT', title: 'Z' }],
  ])('the writer never does %s %o, and SAP is not called', async (tool, args) => {
    const result = await callAs('unattended-writer', tool, args);
    expect(result.isError).toBe(true);
    expect(said(result)).toContain('denied by server policy');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([
    ['SAPQuery', { sql: 'SELECT mandt FROM t000' }],
    ['SAPDiagnose', { action: 'authorization_trace' }],
  ])('the reader never does %s', async (tool, args) => {
    const result = await callAs('unattended-reader', tool, args);
    expect(result.isError).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('the denials of a key do not reach the other callers', async () => {
    const result = await callAs('developer-packages', 'SAPTransport', {
      action: 'reassign',
      id: 'A4HK900001',
      owner: 'X',
    });
    expect(said(result)).not.toContain('denied by server policy');
  });

  it.each([
    ['SAPWrite', { action: 'update', type: 'PROG', name: 'ZTEST', source: 'REPORT ztest.' }],
    ['SAPActivate', { type: 'PROG', name: 'ZTEST' }],
    ['SAPTransport', { action: 'create', description: 'x' }],
    ['SAPTransport', { action: 'delete', id: 'A4HK900001' }],
    ['SAPManage', { action: 'create_package', name: 'ZPKG', description: 'x' }],
    ['SAPRead', { type: 'TABLE_CONTENTS', name: 'T000' }],
    ['SAPQuery', { sql: 'SELECT mandt FROM t000' }],
  ])('a read-only person cannot call %s although the instance allows it', async (tool, args) => {
    const result = await callAs(null, tool, args, ['read']);
    expect(result.isError).toBe(true);
    expect(said(result)).toContain('Insufficient scope');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('neither profile widens the server: no git, no free SQL, only the packages the server allows', () => {
    const writer = deriveUserSafetyFromProfile(server, API_KEY_PROFILES['unattended-writer'].safety);
    expect(writer).toMatchObject({
      allowWrites: true,
      allowGitWrites: false,
      allowFreeSQL: false,
      allowedPackages: ['Z*'],
    });
    const closed = { ...server, allowWrites: false, allowDataPreview: false };
    expect(deriveUserSafetyFromProfile(closed, API_KEY_PROFILES['unattended-writer'].safety).allowWrites).toBe(false);
    expect(deriveUserSafetyFromProfile(closed, API_KEY_PROFILES['unattended-reader'].safety).allowDataPreview).toBe(
      false,
    );
  });
});
