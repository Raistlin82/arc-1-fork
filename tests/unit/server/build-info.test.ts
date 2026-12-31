import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fingerprint, fingerprintOf, SOURCES } from '../../../scripts/ci/build-fingerprint.mjs';
import { readBuildFingerprint } from '../../../src/server/build-info.js';

describe('the fingerprint of the sources of a package', () => {
  it('has a fixed form: Nova WOLF computes it again from a commit', () => {
    const files: [string, string][] = [
      ['src/b.ts', 'b'.repeat(40)],
      ['src/a.ts', 'a'.repeat(40)],
    ];
    // printf 'src/a.ts <40 a>\nsrc/b.ts <40 b>\n' | sha256sum
    expect(fingerprintOf(files)).toBe('614474f795b57967502f2b676e89c5ae776d363d72a71615937be78966fffb22');
  });

  it('is the one git gives for the same files, without building', () => {
    const root = mkdtempSync(join(tmpdir(), 'arc1-fingerprint-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
    try {
      git('init', '-q');
      writeFileSync(join(root, 'package.json'), '{"name":"è"}\n');
      writeFileSync(join(root, 'mta.yaml'), 'ID: x\n');
      writeFileSync(join(root, 'README.md'), 'not a source\n');
      git('add', '.');
      const listed = git('ls-files', '-s', '--', ...SOURCES)
        .trim()
        .split('\n')
        .map((line): [string, string] => {
          const [entry, path] = line.split('\t');
          return [path as string, (entry as string).split(' ')[1] as string];
        });
      expect(listed.map(([path]) => path)).toEqual(['mta.yaml', 'package.json']);
      expect(fingerprint(root)).toBe(fingerprintOf(listed));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('is read only when it is one', () => {
    const root = mkdtempSync(join(tmpdir(), 'arc1-build-'));
    const file = pathToFileURL(join(root, 'build.json'));
    try {
      expect(readBuildFingerprint(file)).toBeUndefined();
      writeFileSync(file, '{"fingerprint":"<script>"}');
      expect(readBuildFingerprint(file)).toBeUndefined();
      writeFileSync(file, JSON.stringify({ fingerprint: 'a'.repeat(64) }));
      expect(readBuildFingerprint(file)).toBe('a'.repeat(64));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
