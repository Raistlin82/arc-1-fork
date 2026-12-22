import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { installedRemote, readPin, shadowingRefs } from '../../../scripts/ci/check-fork-pin-ref.mjs';

const ROOT = join(__dirname, '..', '..', '..');

describe('check-fork-pin-ref', () => {
  it('reads the 12-character pin of mcp.json', () => {
    expect(readPin(readFileSync(join(ROOT, 'mcp.json'), 'utf8'))).toMatch(/^[0-9a-f]{12}$/);
  });

  it('refuses an unpinned mcp.json', () => {
    expect(() => readPin('{"mcpServers":{"arc-1":{"args":["-y","github:x/y"]}}}')).toThrow(/12-character/);
  });

  it('looks for refs where the client configs install from', () => {
    const copy = ['grendina-key2', 'nova-arc-1'].join('/');
    expect(installedRemote(readFileSync(join(ROOT, 'mcp.json'), 'utf8'))).toBe(`https://github.com/${copy}.git`);
    expect(() => installedRemote('{"mcpServers":{"arc-1":{"args":["-y","arc-1@latest"]}}}')).toThrow(/GitHub/);
    const workflow = readFileSync(join(ROOT, '.github/workflows/test.yml'), 'utf8');
    expect(workflow).toContain('node scripts/ci/check-fork-pin-ref.mjs --installed');
  });

  it('finds a branch or tag (peeled too) named like the pin, ignores everything else', () => {
    const pin = '4556c9090f3e';
    const listing = [
      `aaaa\trefs/heads/main`,
      `bbbb\trefs/heads/${pin}`,
      `cccc\trefs/tags/${pin.toUpperCase()}`,
      `dddd\trefs/tags/${pin}^{}`,
      `eeee\trefs/tags/${pin}0`,
      `ffff\trefs/pull/1/${pin}`,
    ].join('\n');
    expect(shadowingRefs(listing, pin)).toEqual([
      `refs/heads/${pin}`,
      `refs/tags/${pin.toUpperCase()}`,
      `refs/tags/${pin}^{}`,
    ]);
    expect(shadowingRefs('aaaa\trefs/heads/main\n', pin)).toEqual([]);
  });
});
