/**
 * VERIFICA 5 — 2026-12-18 — chore/pin-client-configs @ 40466c8 (code 0c0fbd0), SEGUITO B-S3.
 * The detector accepts `#<12 hex>` when the next character is not a letter or digit. npm 10
 * (npm-package-arg) reads `#4556c9090f3e-evil`, `#4556c9090f3e_x`, `#4556c9090f3e.x`, `#4556c9090f3e/x`
 * as the committish of that whole name, i.e. a branch or tag, not a commit; GitHub resolves
 * `/tarball/4556c9090f3e-x` the same way. The detector lets these through as "pinned".
 * RED proofs (W*): copy into tests/unit/audit/ of a checkout of 40466c8. Controls (K*) are green.
 */
import { describe, expect, it } from 'vitest';
import { unpinnedForkSpecs } from '../../../scripts/ci/fork-pin-spec.mjs';

const R = ['Raistlin82', 'arc-1-fork'].join('/');
const P = '4556c9090f3e';
const flagged = (spec: string) => unpinnedForkSpecs(`{"args":["-y","${spec}"]}`).length > 0;

describe('VERIFICA 5 — ref names that start with the pin', () => {
  it.each([
    ['ref name pin-dash', `github:${R}#${P}-evil`],
    ['ref name pin-underscore', `github:${R}#${P}_x`],
    ['ref name pin-dot', `github:${R}#${P}.x`],
    ['ref name pin-slash (git+https)', `git+https://github.com/${R}.git#${P}/x`],
    ['tarball of ref pin-dash', `https://github.com/${R}/tarball/${P}-x`],
  ])('W: reports %s', (_n, spec) => {
    expect(flagged(spec)).toBe(true);
  });

  it.each([
    ['pinned github:', `github:${R}#${P}`, false],
    ['pinned with ::path: (npm keeps committish = pin)', `github:${R}#${P}::path:sub`, false],
    ['#semver: range', `github:${R}#semver:^1.0.0`, true],
    ['#branch', `github:${R}#main`, true],
    ['tree on a branch', `https://github.com/${R}/tree/main`, true],
    ['tree on the pin (conservative)', `https://github.com/${R}/tree/${P}`, true],
    ['codeload on a branch', `https://codeload.github.com/${R}/tar.gz/main`, true],
    ['codeload on the pin (conservative)', `https://codeload.github.com/${R}/tar.gz/${P}`, true],
    ['git+ssh upper-case owner', `git+ssh://git@github.com/${R.toUpperCase()}.git#main`, true],
    ['scp-style ssh', `git@github.com:${R}.git`, true],
  ])('K: %s', (_n, spec, expected) => {
    expect(flagged(spec)).toBe(expected);
  });

  it('K: a code comment that explains the forbidden form is reported (by design: name the fork pinned or composed)', () => {
    expect(unpinnedForkSpecs(`// never write github:${R} without a pin\n`).length).toBe(1);
  });
});
