/**
 * Verification proof (verifica/pin-client-configs-2026-12-17), red on 287b683.
 * With mbt an exact devDependency, the CI job `mta-validate` must not fight it: it still downloads mbt
 * 1.2.51 and `ln -s` it onto node_modules/.bin/mbt, which `npm ci --ignore-scripts` has already created.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..', '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const workflow = readFileSync(join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8');

describe('mta-validate CI job is coherent with the pinned mbt devDependency', () => {
  const pinned: string | undefined = pkg.devDependencies?.mbt;

  it('does not symlink a second mbt onto the bin npm ci already linked', () => {
    expect(pinned).toBeDefined();
    expect(workflow).not.toMatch(/ln -s [^\n]*node_modules\/\.bin\/mbt/);
  });

  it('validates with the same mbt version the btp:* scripts use', () => {
    const versions = [...workflow.matchAll(/v(\d+\.\d+\.\d+) Linux amd64 release asset/g)].map((m) => m[1]);
    for (const v of versions) expect(v).toBe(pinned);
  });
});
