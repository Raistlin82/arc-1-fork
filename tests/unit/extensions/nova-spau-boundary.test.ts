import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AdtClient } from '../../../src/adt/client.js';
import { DataResultScope } from '../../../src/adt/data-result-context.js';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { DEFAULT_CONFIG } from '../../../src/extensions/nova-spau/config.js';
import { createNovaSpauTools } from '../../../src/extensions/nova-spau/tools.js';
import { getToolRegistry, handleToolCall } from '../../../src/handlers/dispatch.js';
import { registerPluginTool } from '../../../src/server/plugin-loader.js';
import type { ServerConfig } from '../../../src/server/types.js';

// ADR-0009 / ADR-0013: core ARC-1 never loads or depends on an extension. Only an operator's
// ARC1_PLUGINS entry can activate src/extensions/**.

const SRC = join(__dirname, '../../../src');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith('.ts') ? [full] : [];
  });
}

describe('nova-spau boundary (ADR-0013)', () => {
  it('no core module imports src/extensions', () => {
    const offenders = walk(SRC)
      .filter((f) => !relative(SRC, f).startsWith('extensions'))
      .filter((f) => /from\s+['"][^'"]*extensions\/|import\([^)]*extensions\//.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('extension modules import only the public API, zod and their own files', () => {
    const files = walk(join(SRC, 'extensions/nova-spau'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const specifiers = [...readFileSync(file, 'utf8').matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
      for (const spec of specifiers) {
        const allowed =
          spec === 'zod' || spec === 'node:crypto' || spec.startsWith('./') || spec === '../../public/index.js';
        expect(allowed, `${relative(SRC, file)} imports ${spec}`).toBe(true);
      }
    }
  });

  it('uses no raw HTTP write: only ctx.run and plain reads', () => {
    const code = walk(join(SRC, 'extensions/nova-spau'))
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    expect(code).not.toMatch(/ctx\.http\.(post|put|delete)/);
    // SAP's report is only ever named in a read URL, never passed to ctx.run.
    expect(code).not.toMatch(/programRun\(\s*SAP_AUTO_ADJUST_REPORT/);
  });

  it('registers into the real registry and is scope-gated by the dispatcher', async () => {
    for (const def of createNovaSpauTools(DEFAULT_CONFIG)) registerPluginTool(getToolRegistry(), 'nova-spau', def);
    const client = { http: {}, safety: unrestrictedSafetyConfig() } as unknown as AdtClient;
    const config = { systemType: 'onprem', denyActions: [] } as unknown as ServerConfig;
    const auth = (scopes: string[]) => ({ token: 't', scopes, clientId: 'c', extra: {} }) as never;
    for (const name of ['Custom_NovaSpauWorklist', 'Custom_NovaSpauAutoAdjustCheck']) {
      const res = await handleToolCall(client, config, name, {}, auth(['read', 'data']));
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toMatch(/Insufficient scope: 'write'/);
    }
  });

  it('the modifications tool needs data scope, not write, and refuses without SAP_ALLOW_PLUGIN_DATA_READ', async () => {
    // The registry is process-wide: register only what an earlier test did not.
    for (const def of createNovaSpauTools(DEFAULT_CONFIG)) {
      if (!getToolRegistry().has(def.name)) registerPluginTool(getToolRegistry(), 'nova-spau', def);
    }
    const client = {
      http: {},
      safety: unrestrictedSafetyConfig(),
      createDataResultScope: () => new DataResultScope(1024 * 1024),
    } as unknown as AdtClient;
    const config = { systemType: 'onprem', denyActions: [] } as unknown as ServerConfig;
    const auth = (scopes: string[]) => ({ token: 't', scopes, clientId: 'c', extra: {} }) as never;
    const readOnly = await handleToolCall(client, config, 'Custom_NovaSpauModifications', {}, auth(['read']));
    expect(readOnly.isError).toBe(true);
    expect(readOnly.content[0].text).toMatch(/Insufficient scope: 'data'/);
    const closed = await handleToolCall(client, config, 'Custom_NovaSpauModifications', {}, auth(['data']));
    expect(closed.isError).toBe(true);
    expect(closed.content[0].text).toMatch(/SAP_ALLOW_PLUGIN_DATA_READ/);
  });

  it('can be denied by name with SAP_DENY_ACTIONS (emergency switch)', async () => {
    const client = { http: {}, safety: unrestrictedSafetyConfig() } as unknown as AdtClient;
    const config = {
      systemType: 'onprem',
      denyActions: ['Custom_NovaSpauAutoAdjustCheck'],
    } as unknown as ServerConfig;
    const res = await handleToolCall(client, config, 'Custom_NovaSpauAutoAdjustCheck', {}, {
      token: 't',
      scopes: ['admin'],
      clientId: 'c',
      extra: {},
    } as never);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/SAP_DENY_ACTIONS/);
  });
});
