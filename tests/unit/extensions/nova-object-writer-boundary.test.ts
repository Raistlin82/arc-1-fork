import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AdtClient } from '../../../src/adt/client.js';
import { DataResultScope } from '../../../src/adt/data-result-context.js';
import { AdtApiError } from '../../../src/adt/errors.js';
import { defaultSafetyConfig, type SafetyConfig, unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { DEFAULT_CONFIG, type NovaObjectWriterConfig } from '../../../src/extensions/nova-object-writer/config.js';
import { createNovaObjectWriterTools } from '../../../src/extensions/nova-object-writer/tools.js';
import { getToolRegistry, handleToolCall } from '../../../src/handlers/dispatch.js';
import { registerPluginTool } from '../../../src/server/plugin-loader.js';
import type { ServerConfig } from '../../../src/server/types.js';

// ADR-0009 / ADR-0014: core ARC-1 never loads or depends on an extension. These tests also run the
// extension through the REAL plugin loader, dispatcher and ctx.gates/ctx.http gates.

const SRC = join(__dirname, '../../../src');
const DIR = join(SRC, 'extensions/nova-object-writer');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith('.ts') ? [full] : [];
  });
}

const ON: NovaObjectWriterConfig = { ...DEFAULT_CONFIG, enabledKinds: ['TRAN_REPORT'] };
let registered = false;
function register(): void {
  if (registered) return;
  for (const def of createNovaObjectWriterTools(ON)) registerPluginTool(getToolRegistry(), 'nova-object-writer', def);
  registered = true;
}

const TRAN = {
  kind: 'TRAN_REPORT',
  name: 'ZMY_REPORT',
  description: 'My report',
  package: 'ZMIG',
  transport: 'DEVK900001',
  program: 'ZR_MY_REPORT',
};

function client(safety: SafetyConfig) {
  const post = vi.fn(async () => ({ statusCode: 200, headers: {}, body: '{}' }));
  const resolveObjectPackage = vi.fn(async (url: string) => {
    if (url.includes('/oo/classes/')) return '$ZNOVA';
    throw new AdtApiError('not found', 404, url);
  });
  const c = {
    http: { post },
    safety,
    resolveObjectPackage,
    getPackageHierarchyResolver: () => null,
    createDataResultScope: () => new DataResultScope(1024 * 1024),
  } as unknown as AdtClient;
  return { c, post };
}

const admin = { token: 't', scopes: ['admin'], clientId: 'c', extra: {} } as never;
const serverConfig = (over: Partial<ServerConfig> = {}) =>
  ({ systemType: 'onprem', denyActions: [], allowPluginRawWrites: true, ...over }) as unknown as ServerConfig;

describe('nova-object-writer boundary (ADR-0014)', () => {
  it('no core module imports src/extensions', () => {
    const offenders = walk(SRC)
      .filter((f) => !relative(SRC, f).startsWith('extensions'))
      .filter((f) => /from\s+['"][^'"]*extensions\/|import\([^)]*extensions\//.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('extension modules import only the public API, zod and their own files', () => {
    for (const file of walk(DIR)) {
      const specifiers = [...readFileSync(file, 'utf8').matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
      for (const spec of specifiers) {
        const allowed = spec === 'zod' || spec.startsWith('./') || spec === '../../public/index.js';
        expect(allowed, `${relative(SRC, file)} imports ${spec}`).toBe(true);
      }
    }
  });

  it('executes no ABAP and writes only with one POST to its service', () => {
    const code = walk(DIR)
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    expect(code).not.toMatch(/ctx\.run\b|classRun|programRun/);
    expect(code).not.toMatch(/ctx\.http\.(put|delete)\b/);
    expect(code.match(/ctx\.http\.post\(/g)).toHaveLength(1);
  });

  it('needs the write scope', async () => {
    register();
    const { c } = client(unrestrictedSafetyConfig());
    const res = await handleToolCall(c, serverConfig(), 'Custom_NovaTransactionCreate', TRAN, {
      token: 't',
      scopes: ['read', 'data'],
      clientId: 'c',
      extra: {},
    } as never);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/Insufficient scope: 'write'/);
  });

  it('can be denied by name with SAP_DENY_ACTIONS', async () => {
    register();
    const { c } = client(unrestrictedSafetyConfig());
    const res = await handleToolCall(
      c,
      serverConfig({ denyActions: ['Custom_NovaTransactionCreate'] } as Partial<ServerConfig>),
      'Custom_NovaTransactionCreate',
      TRAN,
      admin,
    );
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/SAP_DENY_ACTIONS/);
  });

  it('applies the real SAP_ALLOWED_PACKAGES through ctx.gates (default $TMP refuses)', async () => {
    register();
    const { c, post } = client({ ...defaultSafetyConfig(), allowWrites: true });
    const res = await handleToolCall(c, serverConfig(), 'Custom_NovaTransactionCreate', TRAN, admin);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/package 'ZMIG' are blocked/);
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses when the real allowlist would also allow the Nova service package', async () => {
    register();
    const { c, post } = client({ ...unrestrictedSafetyConfig(), allowedPackages: ['*'] });
    const res = await handleToolCall(c, serverConfig(), 'Custom_NovaTransactionCreate', TRAN, admin);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/service package stays outside/);
    expect(post).not.toHaveBeenCalled();
  });

  it('applies the real SAP_ALLOWED_TRANSPORTS through ctx.gates', async () => {
    register();
    const { c, post } = client({ ...unrestrictedSafetyConfig(), allowedPackages: ['Z*'], allowedTransports: ['QAS*'] });
    const res = await handleToolCall(c, serverConfig(), 'Custom_NovaTransactionCreate', TRAN, admin);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/transport 'DEVK900001' is blocked/);
    expect(post).not.toHaveBeenCalled();
  });

  it('stops at the core raw-write gate when SAP_ALLOW_PLUGIN_RAW_WRITES or SAP_ALLOW_WRITES is off', async () => {
    register();
    const safety = { ...unrestrictedSafetyConfig(), allowedPackages: ['Z*'] };
    const noRaw = client(safety);
    const r1 = await handleToolCall(
      noRaw.c,
      serverConfig({ allowPluginRawWrites: false } as Partial<ServerConfig>),
      'Custom_NovaTransactionCreate',
      TRAN,
      admin,
    );
    expect(r1.content[0].text).toMatch(/plugin raw writes are disabled/);
    expect(noRaw.post).not.toHaveBeenCalled();

    const noWrites = client({ ...safety, allowWrites: false });
    const r2 = await handleToolCall(noWrites.c, serverConfig(), 'Custom_NovaTransactionCreate', TRAN, admin);
    expect(r2.isError).toBe(true);
    expect(noWrites.post).not.toHaveBeenCalled();
  });
});
