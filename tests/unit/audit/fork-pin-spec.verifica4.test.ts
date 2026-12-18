/**
 * VERIFICA 4 — 2026-12-17 — chore/pin-client-configs @ 5661aeb (code 62a251f), SEGUITO B-S2.
 * The shared detector (scripts/ci/fork-pin-spec.mjs) accepts `/tree/`, `/releases/` and `/blob/` as
 * documentation links. npm (npm-package-arg + hosted-git-info, npm 10) reads
 *   https://github.com/<o>/<r>/tree/<ref>  as a hosted git spec with committish <ref> (a branch tip), and
 *   …/releases/download/<tag>/x.tgz, …/blob/<ref>/x.tgz?raw=true  as remote tarballs (mutable).
 * All three start the fork unpinned, and the detector lets them through.
 * RED proofs: copy into tests/unit/audit/ of a checkout of 5661aeb.
 */
import { describe, expect, it } from 'vitest';
import { unpinnedForkSpecs } from '../../../scripts/ci/fork-pin-spec.mjs';

const R = ['Raistlin82', 'arc-1-fork'].join('/');
const flagged = (spec: string) => unpinnedForkSpecs(`{"args":["-y","${spec}"]}`).length > 0;

describe('VERIFICA 4 — detector false negatives (npm-valid unpinned specs)', () => {
  it.each([
    ['tree URL on a branch (hosted git, committish main)', `https://github.com/${R}/tree/main`],
    ['tree URL with a pin hash (npm still uses the tree ref)', `https://github.com/${R}/tree/main#4556c9090f3e`],
    ['release asset tarball', `https://github.com/${R}/releases/download/v1.0.0/arc-1.tgz`],
    ['blob raw tarball', `https://github.com/${R}/blob/main/arc-1.tgz?raw=true`],
  ])('W: reports %s', (_n, spec) => {
    expect(flagged(spec)).toBe(true);
  });

  // Controls (green): conservative false positives only, never a missed pin.
  it.each([
    ['upper-case hex pin (npm accepts it)', `github:${R}#4556C9090F3E`],
    ['scp-style ssh without pin', `git@github.com:${R}.git`],
  ])('K: reports %s (conservative)', (_n, spec) => {
    expect(flagged(spec)).toBe(true);
  });
});
