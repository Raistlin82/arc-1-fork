/**
 * Every tracked file that can start the fork from git must pin a 12-character commit, never the moving
 * tip of the default branch (supply chain). plugin-manifest.test.ts checks the three known client
 * configs; this scan also catches a new one (verification 2026-12-17, S3) in any npm spelling
 * (verification 3, B-S1). Markdown prose may show the unpinned form or the `#<commit>` placeholder; it
 * starts nothing.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { unpinnedForkSpecs } from '../../../scripts/ci/fork-pin-spec.mjs';

const ROOT = join(__dirname, '..', '..', '..');
const R = ['Raistlin82', 'arc-1-fork'].join('/');
const flagged = (spec: string) => unpinnedForkSpecs(`{"args":["-y","${spec}"]}`).length > 0;

describe('fork spec pinned in every tracked file', () => {
  it.each([
    ['unpinned github:', `github:${R}`],
    ['branch name', `github:${R}#main`],
    ['40-character commit', `github:${R}#${'a'.repeat(40)}`],
    ['lower-case owner', `github:${R.toLowerCase()}`],
    ['upper-case owner', `github:${R.toUpperCase()}`],
    ['bare owner/repo shorthand', R],
    ['git+https URL', `git+https://github.com/${R}.git`],
    ['git+ssh URL', `git+ssh://git@github.com/${R}.git#main`],
    ['tarball URL on a branch', `https://github.com/${R}/tarball/main`],
    ['codeload archive on a branch', `https://codeload.github.com/${R}/tar.gz/main`],
    ['tree URL (npm: git spec on that ref)', `https://github.com/${R}/tree/main`],
    ['release asset tarball', `https://github.com/${R}/releases/download/v1.0.0/arc-1.tgz`],
    ['blob raw tarball', `https://github.com/${R}/blob/main/arc-1.tgz?raw=true`],
    ['documentation link outside Markdown', `https://github.com/${R}/blob/main/docs/adr/0017.md`],
  ])('reports %s', (_n, spec) => {
    expect(flagged(spec)).toBe(true);
  });

  it.each([
    ['12-character pin', `github:${R}#4556c9090f3e`],
    ['lower-case owner with pin', `github:${R.toLowerCase()}#4556c9090f3e`],
    ['git+https URL with pin', `git+https://github.com/${R}.git#4556c9090f3e`],
    ['tarball URL with pin', `https://github.com/${R}/tarball/4556c9090f3e`],
    ['zipball URL with pin', `https://github.com/${R}/zipball/4556c9090f3e`],
    ['other repository', `github:${R}-extra`],
  ])('accepts %s', (_n, spec) => {
    expect(flagged(spec)).toBe(false);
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
      for (const hit of unpinnedForkSpecs(text)) offenders.push(`${f}: ${hit}`);
    }
    expect(offenders).toEqual([]);
  });
});
