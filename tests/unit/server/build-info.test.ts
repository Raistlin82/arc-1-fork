import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { builtCommit } from '../../../scripts/ci/stage-mta-server.mjs';
import { readBuildCommit } from '../../../src/server/build-info.js';

const SAP = 'a'.repeat(40);
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'arc1-build-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the commit of an MTA package', () => {
  it('comes from SAP CI/CD in a copy without .git, and is never guessed', () => {
    expect(builtCommit(root, { SAPCID_GIT_HEAD: SAP })).toBe(SAP);
    expect(builtCommit(root, {})).toBeUndefined();
    expect(builtCommit(root, { SAPCID_GIT_HEAD: 'main' })).toBeUndefined();
  });

  it('comes from git in a checkout, and is not said of files that are not those of the commit', () => {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
        encoding: 'utf8',
      }).trim();
    git('init', '-q');
    expect(builtCommit(root, { SAPCID_GIT_HEAD: SAP })).toBeUndefined();
    writeFileSync(join(root, 'a.ts'), 'one');
    git('add', '.');
    git('commit', '-qm', 'one');
    expect(builtCommit(root, { SAPCID_GIT_HEAD: SAP })).toBe(git('rev-parse', 'HEAD'));
    // what mbt writes next to the sources while it builds
    writeFileSync(join(root, 'Makefile_20261231.mta'), '');
    expect(builtCommit(root, {})).toBe(git('rev-parse', 'HEAD'));
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src/new.ts'), '');
    expect(builtCommit(root, {})).toBeUndefined();
    rmSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'a.ts'), 'two');
    expect(builtCommit(root, {})).toBeUndefined();
  });

  it('is read only when it is one', () => {
    const file = pathToFileURL(join(root, 'build.json'));
    expect(readBuildCommit(file)).toBeUndefined();
    for (const text of ['{}', '{"commit":"<script>"}', 'x']) {
      writeFileSync(file, text);
      expect(readBuildCommit(file)).toBeUndefined();
    }
    writeFileSync(file, JSON.stringify({ commit: SAP }));
    expect(readBuildCommit(file)).toBe(SAP);
  });
});
