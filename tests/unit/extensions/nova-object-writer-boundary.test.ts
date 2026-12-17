import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AdtClient } from '../../../src/adt/client.js';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { DEFAULT_CONFIG } from '../../../src/extensions/nova-object-writer/config.js';
import { createNovaObjectWriterTools } from '../../../src/extensions/nova-object-writer/tools.js';
import { getToolRegistry, handleToolCall } from '../../../src/handlers/dispatch.js';
import { registerPluginTool } from '../../../src/server/plugin-loader.js';
import type { ServerConfig } from '../../../src/server/types.js';

// ADR-0009 / ADR-0014: core ARC-1 never loads or depends on an extension; the extension uses only the
// public API, executes no ABAP, never writes through ADT and posts only to its own write service.

const SRC = join(__dirname, '../../../src');
const EXT = join(SRC, 'extensions/nova-object-writer');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith('.ts') ? [full] : [];
  });
}

describe('nova-object-writer boundary (ADR-0014)', () => {
  it('no core module imports src/extensions', () => {
    const offenders = walk(SRC)
      .filter((f) => !relative(SRC, f).startsWith('extensions'))
      .filter((f) => /(?:from\s+['"]|import\()[^'"]*extensions\//.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('extension modules import only the public API, zod and their own files', () => {
    const files = walk(EXT);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const specifiers = [...readFileSync(file, 'utf8').matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
      for (const spec of specifiers) {
        const allowed = spec === 'zod' || spec.startsWith('./') || spec === '../../public/index.js';
        expect(allowed, `${relative(SRC, file)} imports ${spec}`).toBe(true);
      }
    }
  });

  it('executes no ABAP, never PUTs/DELETEs and has exactly one POST (the write service)', () => {
    const code = walk(EXT)
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n')
      .split('\n')
      .filter((line) => !/^\s*\/\//.test(line))
      .join('\n');
    expect(code).not.toMatch(/ctx\.run\b|classRun|programRun/);
    expect(code).not.toMatch(/ctx\.http\.(put|delete)\b/);
    expect(code.match(/ctx\.http\.post\(/g)).toHaveLength(1);
    expect(code).toMatch(/ctx\.http\.post\(\s*`\$\{config\.writeServicePath\}/);
  });

  it('a source instance never registers the write tool', () => {
    expect(createNovaObjectWriterTools(DEFAULT_CONFIG).map((t) => t.name)).not.toContain('Custom_NovaObjectWrite');
    expect(
      createNovaObjectWriterTools({ ...DEFAULT_CONFIG, writeTypes: ['DYNP'], allowedPackages: ['Z*'] }).map(
        (t) => t.name,
      ),
    ).not.toContain('Custom_NovaObjectWrite');
  });

  it('registers into the real registry and is scope-gated and deny-able by the dispatcher', async () => {
    for (const def of createNovaObjectWriterTools({ ...DEFAULT_CONFIG, role: 'target' }))
      registerPluginTool(getToolRegistry(), 'nova-object-writer', def);
    const client = { http: {}, safety: unrestrictedSafetyConfig() } as unknown as AdtClient;
    const auth = (scopes: string[]) => ({ token: 't', scopes, clientId: 'c', extra: {} }) as never;
    const config = { systemType: 'onprem', denyActions: [] } as unknown as ServerConfig;
    const args = { program: 'ZP', transport: 'S4DK900001', document: {} };

    const read = await handleToolCall(client, config, 'Custom_NovaObjectWrite', args, auth(['read']));
    expect(read.isError).toBe(true);
    expect(read.content[0].text).toMatch(/Insufficient scope: 'write'/);

    const denied = await handleToolCall(
      client,
      { ...config, denyActions: ['Custom_NovaObjectWrite'] } as unknown as ServerConfig,
      'Custom_NovaObjectWrite',
      args,
      auth(['admin']),
    );
    expect(denied.isError).toBe(true);
    expect(denied.content[0].text).toMatch(/SAP_DENY_ACTIONS/);
  });
});
