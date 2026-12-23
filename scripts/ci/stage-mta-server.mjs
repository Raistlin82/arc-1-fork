#!/usr/bin/env node
/**
 * Puts the files of the Cloud Foundry app, and only those, in the folder that mta.yaml packs as `arc1-mcp-server`
 * (`build-result`). The list is closed: whatever else lies in the working folder, such as credentials of a deployer or
 * what a CI job writes next to the sources, cannot reach the archive. A new runtime file must be added here.
 * Run by mbt as the build command of the module, after `npm run build`; plain Node, so it is the same on Windows.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Inside mta_archives: already ignored by git, Docker, cf push and the archive itself. */
export const STAGED = 'mta_archives/server';
const FILES = ['LICENSE', 'package.json', 'package-lock.json', 'plugin.json', 'prepare.mjs'];
const LAUNCHER = /^[\w-]+\.(js|sh)$/;

export function stage(root) {
  const target = join(root, STAGED);
  rmSync(target, { recursive: true, force: true });
  if (!existsSync(join(root, 'dist/index.js'))) throw new Error('dist/index.js is missing: run `npm run build` first');
  mkdirSync(join(target, 'bin'), { recursive: true });
  for (const file of FILES) cpSync(join(root, file), join(target, file));
  for (const file of readdirSync(join(root, 'bin'))) {
    if (LAUNCHER.test(file)) cpSync(join(root, 'bin', file), join(target, 'bin', file));
  }
  cpSync(join(root, 'dist'), join(target, 'dist'), { recursive: true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) stage(process.cwd());
