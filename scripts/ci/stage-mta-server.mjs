#!/usr/bin/env node
/**
 * Puts the files of the Cloud Foundry app, and only those, in `mta-server`, the folder that mta.yaml packs as the module
 * `arc1-mcp-server`. The list is closed: whatever else lies in the working folder, such as credentials of a deployer or
 * what a CI job writes next to the sources, cannot reach the archive. A new runtime file must be added here.
 * Run by mbt (`before-all` of mta.yaml) after `npm run build`; plain Node, so it is the same on Windows.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fingerprint } from './build-fingerprint.mjs';

export const STAGED = 'mta-server';
/** The only file of that folder in the repository; `ignore` in mta.yaml leaves it out of the archive. */
const KEPT = 'README.md';
const FILES = ['LICENSE', 'package.json', 'package-lock.json', 'plugin.json', 'prepare.mjs'];
const LAUNCHER = /^[\w-]+\.(js|sh)$/;

export function stage(root) {
  const target = join(root, STAGED);
  if (!existsSync(join(root, 'dist/index.js'))) throw new Error('dist/index.js is missing: run `npm run build` first');
  mkdirSync(target, { recursive: true });
  for (const old of readdirSync(target)) if (old !== KEPT) rmSync(join(target, old), { recursive: true });
  mkdirSync(join(target, 'bin'));
  for (const file of FILES) cpSync(join(root, file), join(target, file));
  for (const file of readdirSync(join(root, 'bin'))) {
    if (LAUNCHER.test(file)) cpSync(join(root, 'bin', file), join(target, 'bin', file));
  }
  cpSync(join(root, 'dist'), join(target, 'dist'), { recursive: true });
  // which sources this package comes from: /health says it (build-fingerprint.mjs)
  writeFileSync(join(target, 'dist/build.json'), `${JSON.stringify({ fingerprint: fingerprint(root) })}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) stage(process.cwd());
