import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AdtClient } from '../../../src/adt/client.js';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { DEFAULT_CONFIG } from '../../../src/extensions/nova-sap-notes/config.js';
import { createNovaSapNotesTools } from '../../../src/extensions/nova-sap-notes/tools.js';
import { getToolRegistry, handleToolCall } from '../../../src/handlers/dispatch.js';
import { registerPluginTool } from '../../../src/server/plugin-loader.js';
import type { ServerConfig } from '../../../src/server/types.js';

// ADR-0009 / ADR-0012: core ARC-1 never loads or depends on an extension. Only an operator's
// ARC1_PLUGINS entry can activate src/extensions/**.

const SRC = join(__dirname, '../../../src');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith('.ts') ? [full] : [];
  });
}

describe('nova-sap-notes boundary (ADR-0012)', () => {
  it('no core module imports src/extensions', () => {
    const offenders = walk(SRC)
      .filter((f) => !relative(SRC, f).startsWith('extensions'))
      .filter(
        (f) =>
          /from\s+['"][^'"]*extensions\//.test(readFileSync(f, 'utf8')) ||
          /import\([^)]*extensions\//.test(readFileSync(f, 'utf8')),
      );
    expect(offenders).toEqual([]);
  });

  it('extension modules import only the public API, zod and their own files', () => {
    const files = walk(join(SRC, 'extensions/nova-sap-notes'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const specifiers = [...readFileSync(file, 'utf8').matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
      for (const spec of specifiers) {
        const allowed = spec === 'zod' || spec.startsWith('./') || spec === '../../public/index.js';
        expect(allowed, `${relative(SRC, file)} imports ${spec}`).toBe(true);
      }
    }
  });

  it('executes no ABAP and writes only with a POST to its service', () => {
    const code = walk(join(SRC, 'extensions/nova-sap-notes'))
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    expect(code).not.toMatch(/ctx\.run\b|classRun|programRun/);
    expect(code).not.toMatch(/ctx\.http\.(put|delete)\b/);
    expect(code.match(/ctx\.http\.post\(/g)).toHaveLength(1);
  });

  it('registers into the real registry and is scope-gated by the dispatcher', async () => {
    for (const def of createNovaSapNotesTools(DEFAULT_CONFIG))
      registerPluginTool(getToolRegistry(), 'nova-sap-notes', def);
    const client = { http: {}, safety: unrestrictedSafetyConfig() } as unknown as AdtClient;
    const config = { systemType: 'onprem', denyActions: [] } as unknown as ServerConfig;
    const auth = (scopes: string[]) => ({ token: 't', scopes, clientId: 'c', extra: {} }) as never;

    const read = await handleToolCall(client, config, 'Custom_NovaSapNotesDownload', { notes: ['1'] }, auth(['read']));
    expect(read.isError).toBe(true);
    expect(read.content[0].text).toMatch(/Insufficient scope: 'write'/);

    const status = await handleToolCall(client, config, 'Custom_NovaSapNotesStatus', { notes: ['1'] }, auth(['read']));
    expect(status.content[0].text).toMatch(/Insufficient scope: 'data'/);
  });

  it('can be denied by name with SAP_DENY_ACTIONS', async () => {
    const client = { http: {}, safety: unrestrictedSafetyConfig() } as unknown as AdtClient;
    const config = {
      systemType: 'onprem',
      denyActions: ['Custom_NovaSapNotesDownload'],
    } as unknown as ServerConfig;
    const res = await handleToolCall(client, config, 'Custom_NovaSapNotesDownload', { notes: ['1'] }, {
      token: 't',
      scopes: ['admin'],
      clientId: 'c',
      extra: {},
    } as never);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/SAP_DENY_ACTIONS/);
  });
});
