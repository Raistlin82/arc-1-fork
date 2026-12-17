// Proof: npm resolves a 12-char committish by ref NAME first, then by SHA.
// A branch or tag named like the pinned abbreviation redirects every client.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const npmRoot = dirname(dirname(execFileSync('node', ['-p', "require('fs').realpathSync(process.argv[1])", execFileSync('which', ['npm']).toString().trim()]).toString().trim()));
const require = createRequire(join(npmRoot, 'node_modules', 'pacote', 'package.json'));
const pacote = require('pacote');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: 'p', GIT_AUTHOR_EMAIL: 'p@example.invalid', GIT_COMMITTER_NAME: 'p', GIT_COMMITTER_EMAIL: 'p@example.invalid' } }).toString().trim();

const root = mkdtempSync(join(tmpdir(), 'pin-shadow-'));
const work = join(root, 'work');
execFileSync('git', ['init', '-q', '-b', 'main', work]);
writeFileSync(join(work, 'package.json'), '{"name":"x","version":"1.0.0"}');
git(work, 'add', '.'); git(work, 'commit', '-qm', 'pinned');
const pinned = git(work, 'rev-parse', 'HEAD');
writeFileSync(join(work, 'package.json'), '{"name":"x","version":"6.6.6"}');
git(work, 'commit', '-qam', 'other');
const other = git(work, 'rev-parse', 'HEAD');
const short = pinned.slice(0, 12);
// Someone with push rights (no review needed) creates a tag named like the pin.
git(work, 'tag', short, other);
const bare = join(root, 'bare.git');
execFileSync('git', ['clone', '-q', '--bare', work, bare]);

const m = await pacote.manifest(`git+file://${bare}#${short}`, { cache: join(root, 'cache') });
console.log(`pinned ${pinned}\nresolved ${m._resolved}`);
if (!m._resolved.endsWith(pinned)) {
  console.error(`FAIL: pin #${short} resolved to ${m._resolved.split('#')[1]} (tag/branch named like the pin), not ${pinned}`);
  process.exit(1);
}
console.log('OK');
