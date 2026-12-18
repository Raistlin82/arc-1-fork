/**
 * VERIFICA 3 — 2026-12-17 — SEGUITO B-S1. The S3 guard (tests/unit/plugin/fork-pin-scan.test.ts @ c18b9ab)
 * matched only the exact spelling `github:<owner>/<repo>` of the fork. npm also starts the fork from these
 * spellings (GitHub owner names are case-insensitive), which the guard lets through unpinned.
 * The probe now imports the guard's shared detector (scripts/ci/fork-pin-spec.mjs) instead of a regex copy.
 */
import { describe, expect, it } from 'vitest';
// Fix (B-S1): the guard now uses the shared detector, so the probe imports it instead of a regex copy.
import { unpinnedForkSpecs } from '../../../scripts/ci/fork-pin-spec.mjs';

const flagged = (t: string) => unpinnedForkSpecs(t).length > 0;
const R = ['Raistlin82', 'arc-1-fork'].join('/');

describe('S3 guard catches every npm spelling of the unpinned fork', () => {
  it.each([
    ['lower-case owner', `github:${R.toLowerCase()}`],
    ['git+https URL', `git+https://github.com/${R}.git`],
    ['bare owner/repo shorthand', R],
    ['tarball URL', `https://github.com/${R}/tarball/main`],
  ])('%s', (_n, spec) => {
    expect(flagged(`{"args":["-y","${spec}"]}`)).toBe(true);
  });
});
