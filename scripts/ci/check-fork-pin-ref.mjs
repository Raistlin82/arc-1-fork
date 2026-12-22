#!/usr/bin/env node
/**
 * Fails when a branch or tag of the fork is named like the pinned commit of the client configs.
 * npm resolves the text after `#` as a ref name before a commit, so such a ref would override the pin
 * for every new client start without any file change (verification 2026-12-17, I2).
 * Usage: node scripts/ci/check-fork-pin-ref.mjs [remote]   (default: origin)
 *        node scripts/ci/check-fork-pin-ref.mjs --installed
 * --installed looks at the repository mcp.json starts (the company copy): npm resolves the pin there. A copy
 * that cannot be read anonymously gives a warning, not a failure: no client can start from it either.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The 12-character pin of mcp.json (the three configs are kept equal by plugin-manifest.test.ts). */
export function readPin(mcpJsonText) {
  const spec = JSON.parse(mcpJsonText).mcpServers?.['arc-1']?.args?.[1] ?? '';
  const pin = spec.split('#')[1] ?? '';
  if (!/^[0-9a-f]{12}$/.test(pin)) throw new Error(`mcp.json does not pin a 12-character commit: ${spec}`);
  return pin;
}

/** The https address of the repository mcp.json starts. */
export function installedRemote(mcpJsonText) {
  const spec = JSON.parse(mcpJsonText).mcpServers?.['arc-1']?.args?.[1] ?? '';
  const repo = /^github:([\w.-]+\/[\w.-]+)#/.exec(spec)?.[1];
  if (!repo) throw new Error(`mcp.json does not start a GitHub repository: ${spec}`);
  return `https://github.com/${repo}.git`;
}

/** Ref names in `git ls-remote` output equal to the pin (peeled tags included), case-insensitive. */
export function shadowingRefs(lsRemoteOutput, pin) {
  const out = [];
  for (const line of lsRemoteOutput.split('\n')) {
    const ref = line.split('\t')[1]?.trim();
    if (!ref) continue;
    const name = ref.replace(/^refs\/(heads|tags)\//, '').replace(/\^\{\}$/, '');
    if (name !== ref && name.toLowerCase() === pin.toLowerCase()) out.push(ref);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mcpJson = readFileSync('mcp.json', 'utf8');
  const installed = process.argv[2] === '--installed';
  const remote = installed ? installedRemote(mcpJson) : (process.argv[2] ?? 'origin');
  const pin = readPin(mcpJson);
  let listing;
  try {
    listing = execFileSync('git', ['ls-remote', '--heads', '--tags', remote], {
      encoding: 'utf8',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
  } catch (error) {
    if (!installed) throw error;
    console.log(`::warning::check-fork-pin-ref: ${remote} cannot be read; its refs were NOT checked.`);
    process.exit(0);
  }
  const refs = shadowingRefs(listing, pin);
  if (refs.length > 0) {
    console.error(`check-fork-pin-ref: ${refs.join(', ')} is named like the pin ${pin} and would override it.`);
    process.exit(1);
  }
  console.error(`check-fork-pin-ref: OK (no branch or tag named ${pin})`);
}
