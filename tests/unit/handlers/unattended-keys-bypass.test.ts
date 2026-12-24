// Attempts to get around the denials of the unattended-* profiles (ADR-0018).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSafetyConfig, deriveUserSafetyFromProfile } from '../../../src/adt/safety.js';
import { API_KEY_PROFILES } from '../../../src/server/config.js';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';
import { AdtClient, mockFetch } from './setup-undici-mock.js';

const { handleToolCall } = await import('../../../src/handlers/dispatch.js');
const { resetCachedFeatures } = await import('../../../src/handlers/feature-cache.js');

const base = {
  ...DEFAULT_CONFIG,
  systemType: 'onprem' as const,
  allowWrites: true,
  allowDataPreview: true,
  allowFreeSQL: true,
  allowTransportWrites: true,
  denyActions: [] as string[],
};
const server = {
  ...defaultSafetyConfig(),
  allowWrites: true,
  allowDataPreview: true,
  allowFreeSQL: true,
  allowTransportWrites: true,
  allowGitWrites: true,
};
const auth = (scopes: string[]) => ({ token: 'k', clientId: 'k', scopes, expiresAt: 9_999_999_999 });
const keyOf = (name: string) => {
  const p = API_KEY_PROFILES[name]!;
  const client = new AdtClient({
    baseUrl: 'https://sap.invalid',
    client: '001',
    safety: deriveUserSafetyFromProfile(server, p.safety),
  });
  vi.spyOn(client, 'runTableQuery').mockRejectedValue(new Error('NO_SAP'));
  return { client, scopes: p.scopes };
};
const DENIED = /denied by server policy \(the profile of this API key\)|Insufficient scope/;
const call = async (profile: string, tool: string, args: Record<string, unknown>, config = base) => {
  const { client, scopes } = keyOf(profile);
  const r = await handleToolCall(client, config, tool, args, auth(scopes));
  return r.content[0]!.text;
};

beforeEach(() => {
  vi.resetAllMocks();
  resetCachedFeatures();
});
afterEach(() => {
  vi.restoreAllMocks();
  resetCachedFeatures();
});

describe('unattended-writer: what it must never do', () => {
  const blocked: Array<[string, Record<string, unknown>]> = [
    ['SAPTransport', { action: 'release', id: 'DEVK900001' }],
    ['SAPTransport', { action: 'release_recursive', id: 'DEVK900001' }],
    ['SAPTransport', { action: 'reassign', id: 'DEVK900001', owner: 'OTHER' }],
    ['SAPManage', { action: 'flp_create_tile', catalogId: 'X' }],
    ['SAPManage', { action: 'flp_add_tile_to_group', groupId: 'X' }],
    ['SAPManage', { action: 'flp_delete_catalog', catalogId: 'X' }],
    // system-wide or destructive actions a product has no use for
    ['SAPManage', { action: 'delete_package', name: 'ZP' }],
    ['SAPLint', { action: 'set_formatter_settings', indentation: true }],
    ['SAPDiagnose', { action: 'trace_start' }],
    ['SAPDiagnose', { action: 'trace_cancel', id: '1' }],
    ['SAPDiagnose', { action: 'set_sql_trace_state', enabled: true }],
    ['SAP', { action: 'manage', params: { action: 'delete_package', name: 'ZP' } }],
    // hyperfocused, one tool only
    ['SAP', { action: 'transport', params: { action: 'release', id: 'DEVK900001' } }],
    ['SAP', { action: 'transport', params: { action: 'reassign', id: 'DEVK900001', owner: 'OTHER' } }],
    ['SAP', { action: 'manage', params: { action: 'flp_create_catalog', catalogId: 'X' } }],
    // free SQL, data, git
    ['SAPQuery', { action: 'sql', sql: 'SELECT * FROM MARA' }],
    ['SAP', { action: 'query', params: { action: 'sql', sql: 'SELECT * FROM MARA' } }],
    ['SAPRead', { type: 'TABLE_CONTENTS', name: 'MARA' }],
    ['SAPGit', { action: 'push' }],
  ];
  for (const [tool, args] of blocked) {
    it(`${tool} ${JSON.stringify(args)} is stopped`, async () => {
      const text = await call('unattended-writer', tool, args);
      expect(text).toMatch(DENIED);
    });
  }
  // a name the action list does not know, whatever its case or spaces, is refused by the schema before SAP is called
  it.each<[string, Record<string, unknown>]>([
    ['SAPTransport', { action: 'RELEASE', id: 'DEVK900001' }],
    ['SAPTransport', { action: 'Release', id: 'DEVK900001' }],
    ['SAPTransport', { action: ' release', id: 'DEVK900001' }],
    ['SAP', { action: 'TRANSPORT', params: { action: 'release', id: 'DEVK900001' } }],
  ])('%s %o does not get past the schema', async (tool, args) => {
    expect(await call('unattended-writer', tool, args)).toMatch(/^(Invalid arguments for|Unknown action)/);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it('the profile has no git, data or SQL', () => {
    const p = API_KEY_PROFILES['unattended-writer']!;
    expect(p.scopes.sort()).toEqual(['read', 'transports', 'write']);
    expect(p.safety.allowFreeSQL).toBe(false);
    expect(p.safety.allowDataPreview).toBe(false);
    expect(p.safety.allowGitWrites).toBe(false);
  });
});

describe('unattended-writer: what it may do passes the gate', () => {
  const allowed: Array<[string, Record<string, unknown>]> = [
    ['SAPTransport', { action: 'create', description: 'x' }],
    ['SAPTransport', { action: 'delete', id: 'DEVK900001' }],
    ['SAPActivate', { action: 'activate', type: 'PROG', name: 'ZX' }],
    ['SAPManage', { action: 'create_package', name: 'ZP', description: 'x' }],
    ['SAPManage', { action: 'set_api_state', type: 'CLAS', name: 'ZX', state: 'RELEASED' }],
  ];
  for (const [tool, args] of allowed) {
    it(`${tool} ${String(args.action)} is not denied by the profile`, async () => {
      const text = await call('unattended-writer', tool, args);
      expect(text).not.toMatch(/denied by server policy|Insufficient scope/);
    });
  }
});

describe('unattended-reader', () => {
  const blocked: Array<[string, Record<string, unknown>]> = [
    ['SAPWrite', { action: 'update', type: 'PROG', name: 'ZX', source: 'REPORT zx.' }],
    ['SAPActivate', { action: 'activate', type: 'PROG', name: 'ZX' }],
    ['SAPTransport', { action: 'create', description: 'x' }],
    ['SAPQuery', { action: 'sql', sql: 'SELECT * FROM MARA' }],
    ['SAPQuery', { action: 'long_text', longText: { mode: 'read', keys: [] } }],
    ['SAPQuery', { action: 'application_log' }],
    ['SAPQuery', {}],
    ['SAP', { action: 'query', params: { action: 'long_text', longText: { mode: 'read', keys: [] } } }],
    ['SAP', { action: 'write', params: { action: 'update', type: 'PROG', name: 'ZX', source: 'x' } }],
    ['SAPDiagnose', { action: 'odata_perf' }],
    ['SAPDiagnose', { action: 'authorization_trace' }],
    ['SAP', { action: 'diagnose', params: { action: 'authorization_trace' } }],
    ['SAPDiagnose', { action: 'apply_quickfix' }],
  ];
  for (const [tool, args] of blocked) {
    it(`${tool} ${JSON.stringify(args)} is stopped`, async () => {
      const text = await call('unattended-reader', tool, args);
      expect(text).toMatch(DENIED);
    });
  }
  it('reads the tables it names', async () => {
    const text = await call('unattended-reader', 'SAPRead', { type: 'TABLE_CONTENTS', name: 'MARA' });
    expect(text).not.toMatch(/denied by server policy|Insufficient scope/);
  });
});

describe('multi-target: the denials of the profile stay in the client', () => {
  it('joins the denials of the target and of the profile', () => {
    const targetSafety = { ...server, denyActions: ['SAPGit'] };
    const eff = deriveUserSafetyFromProfile(targetSafety, API_KEY_PROFILES['unattended-writer']!.safety);
    expect(eff.denyActions).toEqual(
      expect.arrayContaining(['SAPGit', 'SAPTransport.release', 'SAPTransport.reassign']),
    );
  });
});
