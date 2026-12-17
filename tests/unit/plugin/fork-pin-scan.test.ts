/**
 * Every tracked file that can start the fork from git must pin a 12-character commit, never the moving
 * tip of the default branch (supply chain). plugin-manifest.test.ts checks the three known client
 * configs; this scan also catches a new one (verification 2026-12-17, S3). Markdown prose may show the
 * unpinned form or the `#<commit>` placeholder; it starts nothing.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..', '..');
const SPEC = ['github:', 'Raistlin82/arc-1-fork'].join('');
const UNPINNED = new RegExp(`${SPEC.replace(/[/.]/g, '\\$&')}(?!#[0-9a-f]{12}(?![0-9A-Za-z]))`, 'g');

function unpinnedFork(text: string): number {
  return [...text.matchAll(UNPINNED)].length;
}

describe('fork spec pinned in every tracked file', () => {
  it('detects an unpinned, a 40-character and a ref-name spec, accepts a 12-character pin', () => {
    expect(unpinnedFork(`"${SPEC}"`)).toBe(1);
    expect(unpinnedFork(`"${SPEC}#main"`)).toBe(1);
    expect(unpinnedFork(`"${SPEC}#${'a'.repeat(40)}"`)).toBe(1);
    expect(unpinnedFork(`"${SPEC}#4556c9090f3e"`)).toBe(0);
  });

  it('no tracked non-Markdown file starts the fork without a pin', () => {
    const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
      .split('\0')
      .filter((f) => f && !f.endsWith('.md'));
    const offenders: string[] = [];
    for (const f of files) {
      let text: string;
      try {
        text = readFileSync(join(ROOT, f), 'utf8');
      } catch {
        continue; // submodule or deleted-in-worktree entry: nothing to start from
      }
      if (unpinnedFork(text) > 0) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });
});
