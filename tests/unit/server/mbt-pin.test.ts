/**
 * The `btp:*` scripts run `npx mbt …`: npx must find the Cloud MTA Build Tool in node_modules at an exact version of the
 * lockfile, never download whatever the registry serves that day (supply chain).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..', '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));

describe('npx mbt is pinned', () => {
  it('declares mbt as a dependency with an exact version', () => {
    const range: string | undefined = pkg.devDependencies?.mbt ?? pkg.dependencies?.mbt;
    expect(range).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('has the same version in the lockfile', () => {
    const range: string = pkg.devDependencies?.mbt ?? pkg.dependencies?.mbt;
    expect(range).toBeDefined();
    expect(lock.packages?.['node_modules/mbt']?.version).toBe(range);
  });

  it('only the btp scripts use npx mbt', () => {
    const using = Object.entries(pkg.scripts as Record<string, string>).filter(([, cmd]) => /\bnpx mbt\b/.test(cmd));
    expect(using.length).toBeGreaterThan(0);
    for (const [name] of using) expect(name.startsWith('btp:')).toBe(true);
  });
});

describe('the mta-validate CI job uses the pinned mbt', () => {
  const workflow = readFileSync(join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8');
  const job = workflow.slice(workflow.indexOf('  mta-validate:'), workflow.indexOf('\n  gate:'));

  it('downloads no second mbt and links nothing onto the npm bin', () => {
    expect(job).toContain('npm ci --ignore-scripts');
    expect(job).not.toMatch(/cloud-mta-build-tool\/releases|ln -s/);
  });

  it('checks that npx resolves exactly the version of package.json', () => {
    expect(job).toContain('npx --no-install mbt --version');
    expect(job).toContain("require('./package.json').devDependencies.mbt");
  });
});
