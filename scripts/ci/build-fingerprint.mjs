/**
 * The fingerprint of the sources a package was built from. A job of SAP Continuous Integration and Delivery works on a copy
 * without .git, so a package cannot name its commit; it carries this value instead (dist/build.json, said by /health). Whoever
 * has the repository gets the same value from a commit, without building it:
 *   git ls-tree -r <commit> -- <SOURCES>  →  one line `<path> <blob sha1>\n` per file, sorted by path, sha256 of the text.
 * Nova WOLF does that to know which commit is installed (tools/nova-install/lib/arc1-build.mjs there): change both together.
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** What decides the content and the configuration of the package. */
export const SOURCES = [
  'bin',
  'mta.yaml',
  'package-lock.json',
  'package.json',
  'plugin.json',
  'prepare.mjs',
  'src',
  'tsconfig.json',
  'xs-security.json',
];

/** `files`: [path, git blob sha1] in any order. */
export function fingerprintOf(files) {
  const lines = files.map(([path, sha]) => `${path} ${sha}\n`).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256').update(lines.join('')).digest('hex');
}

export function fingerprint(root) {
  const files = [];
  const visit = (path) => {
    if (lstatSync(join(root, path)).isDirectory()) {
      for (const name of readdirSync(join(root, path))) visit(`${path}/${name}`);
      return;
    }
    const bytes = readFileSync(join(root, path));
    files.push([path, createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')]);
  };
  for (const path of SOURCES) if (existsSync(join(root, path))) visit(path);
  return fingerprintOf(files);
}
