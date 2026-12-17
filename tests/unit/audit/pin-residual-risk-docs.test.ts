/**
 * VERIFICA 3 — 2026-12-17 — chore/pin-client-configs @ 0b3da4f (code d93c806).
 * The PO accepted a residual risk and asked that it be written plainly in docs/security-model.md (MCP04)
 * and docs/publishing-guide.md, without implying it is prevented:
 *   (a) anyone who can write to the fork can change the pin on `main` with a direct push, without review
 *       — and the prepared `protect-main` ruleset would not change that (no required pull request);
 *   (b) the CI ref check runs only on pull requests to main and manual dispatch (no schedule, no push,
 *       no tag event): a ref named like the pin stays unnoticed until the next such run, and a pin
 *       changed on `main` is not checked by it at all.
 * Report: docs/audit/2026-12-17-verifica-fork-3.md (B, IMPORTANTE B-I1).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..', '..');
const security = readFileSync(join(ROOT, 'docs', 'security-model.md'), 'utf8');
const mcp04 = security.split('\n').find((l) => l.startsWith('| MCP04')) ?? '';
const guide = readFileSync(join(ROOT, 'docs', 'publishing-guide.md'), 'utf8');
const residual = guide.slice(
  guide.indexOf('**Residual risk'),
  guide.indexOf('### Submit to the Community Marketplace'),
);
const workflow = readFileSync(join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8');

const PIN_ON_MAIN_WITHOUT_REVIEW = /(push|change)[^.]{0,120}main[^.]{0,120}without (any )?(review|a pull request)/i;
const CHECK_ONLY_ON_PR = /(only|just)[^.]{0,80}(pull request|workflow_dispatch|Run workflow|manual)/i;

describe('fork pin residual risk is written plainly', () => {
  it('fact: the ref check runs only on pull_request and workflow_dispatch', () => {
    const on = workflow.slice(workflow.indexOf('on:'), workflow.indexOf('permissions:'));
    expect(on).toMatch(/pull_request:/);
    expect(on).toMatch(/workflow_dispatch:/);
    expect(on).not.toMatch(/\bpush:|schedule:|create:/);
    expect(workflow).toContain('node scripts/ci/check-fork-pin-ref.mjs origin');
  });

  it.each([
    ['security-model MCP04', () => mcp04],
    ['publishing-guide residual risk', () => residual],
  ])('%s says a pin change on main needs no review', (_n, text) => {
    expect(text()).toMatch(PIN_ON_MAIN_WITHOUT_REVIEW);
  });

  it.each([
    ['security-model MCP04', () => mcp04],
    ['publishing-guide residual risk', () => residual],
  ])('%s says when the CI ref check runs (only PRs / manual)', (_n, text) => {
    expect(text()).toMatch(CHECK_ONLY_ON_PR);
  });
});
