#!/usr/bin/env node
/**
 * Puts the files of the Cloud Foundry app, and only those, in `mta-server`, the folder that mta.yaml packs as the module
 * `arc1-mcp-server`. The list is closed: whatever else lies in the working folder, such as credentials of a deployer or
 * what a CI job writes next to the sources, cannot reach the archive. A new runtime file must be added here.
 * Run by mbt (`before-all` of mta.yaml) after `npm run build`; plain Node, so it is the same on Windows.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const STAGED = 'mta-server';
/** The only file of that folder in the repository; `ignore` in mta.yaml leaves it out of the archive. */
const KEPT = 'README.md';
const FILES = ['LICENSE', 'package.json', 'package-lock.json', 'plugin.json', 'prepare.mjs'];
const LAUNCHER = /^[\w-]+\.(js|sh)$/;

/**
 * The commit a package is built from, for /health: two commits can have the same version. From git when `root` is a checkout,
 * and only without changes; else from SAP Continuous Integration and Delivery, which builds a copy without .git and names the
 * commit in SAPCID_GIT_HEAD (SAP Help, «Environment Variables»). Undefined when nobody can say it: never a guess.
 */
export function builtCommit(root, env = process.env) {
  let commit = env.SAPCID_GIT_HEAD;
  if (existsSync(join(root, '.git'))) {
    const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
    try {
      // mbt leaves files of its own in the root while it runs this: of the new ones only those that are packed count
      const changed = git('status', '--porcelain', '--untracked-files=no') + git('ls-files', '-o', '--exclude-standard', '--', 'src', 'bin', 'public');
      commit = changed === '' ? git('rev-parse', 'HEAD') : undefined;
    } catch {
      commit = undefined;
    }
  }
  return /^[0-9a-f]{40}$/.test(commit ?? '') ? commit : undefined;
}

export function stage(root, env = process.env) {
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
  writeFileSync(join(target, 'dist/build.json'), `${JSON.stringify({ commit: builtCommit(root, env) })}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) stage(process.cwd());
