import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { check } from '../../../scripts/ci/check-package.mjs';

/** A ZIP as mbt writes it, small and complete enough for the reader of the script. */
function zip(files: Record<string, string | Buffer>, deflate = true) {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content);
    const data = deflate ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(Buffer.byteLength(name), 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(deflate ? 8 : 0, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(Buffer.byteLength(name), 28);
    entry.writeUInt32LE(offset, 42);
    parts.push(local, Buffer.from(name), data);
    directory.push(entry, Buffer.from(name));
    offset += 30 + Buffer.byteLength(name) + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...directory, end]);
}
const SERVER = {
  'bin/': '',
  'bin/arc1.js': 'x',
  'bin/start-cf.sh': 'x',
  'dist/build.json': `{"commit":"${'c'.repeat(40)}"}`,
  'dist/index.js': 'x',
  LICENSE: 'x',
  'package.json': '{}',
  'package-lock.json': '{}',
  'plugin.json': '{}',
  'prepare.mjs': 'x',
};
const OUTER = { 'META-INF/MANIFEST.MF': 'x', 'META-INF/mtad.yaml': 'x', 'xs-security.json': '{}' };
const archive = (server: Record<string, string> = SERVER, outer: Record<string, string> = OUTER, deflate = true) =>
  zip({ ...outer, 'arc1-mcp-server/data.zip': zip(server, deflate) }, deflate);
const MTAR = archive();
const SHA256 = createHash('sha256').update(MTAR).digest('hex');

let root: string;
let lines: string[];
const log = (line: string) => lines.push(line);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'arc1-package-'));
  lines = [];
  mkdirSync(join(root, 'mta_archives'));
  writeFileSync(join(root, 'mta_archives/arc1-mcp_1.2.3.mtar'), MTAR);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('check, the gate before the transport', () => {
  it('says the size and sha256 of a good archive', () => {
    check(root, log);
    expect(lines.join('\n')).toContain(SHA256);
    expect(lines.join('\n')).toContain(`commit ${'c'.repeat(40)}`);
  });

  it('stops without an archive, and on one that does not say its commit', () => {
    rmSync(join(root, 'mta_archives'), { recursive: true, force: true });
    expect(() => check(root, log)).toThrow(/il \.mtar non c’è/);
    const { 'dist/build.json': _, ...unsaid } = SERVER;
    writeFileSync(join(root, 'arc1-mcp.mtar'), archive(unsaid));
    expect(() => check(root, log)).toThrow(/manca dist\/build\.json/);
    writeFileSync(join(root, 'arc1-mcp.mtar'), archive({ ...SERVER, 'dist/build.json': '{}' }));
    expect(() => check(root, log)).toThrow(/non dice da quale commit/);
  });
});

describe('the content of the archive', () => {
  const put = (bytes: Buffer) => writeFileSync(join(root, 'mta_archives/arc1-mcp_1.2.3.mtar'), bytes);

  it('accepts what mbt builds, compressed or not', () => {
    for (const deflate of [true, false]) {
      put(archive(SERVER, OUTER, deflate));
      expect(() => check(root, log)).not.toThrow();
    }
  });

  // build #3 of 23/12/2026: the binary of the job made an archive of 40 MB
  it.each([
    'piper',
    'output.json',
    'telemetry',
    '.mvn/maven.config',
    '.pipeline/x.json',
    'bin/.env',
    'bin/a.key',
    'dist/.env',
    'dist/my.pem',
    'src/a.ts',
    'node_modules/a/index.js',
  ])('stops the build when %s is in it', (name) => {
    put(archive({ ...SERVER, [name]: 'x' }));
    expect(() => check(root, log)).toThrow(`file che non devono esserci: ${name}`);
  });

  it('stops on another module, a missing file, a file that is not an archive and one far too big', () => {
    put(archive(SERVER, { ...OUTER, 'arc1-ui-router/data.zip': 'x' }));
    expect(() => check(root, log)).toThrow(/arc1-ui-router/);
    const { 'dist/index.js': _missing, ...rest } = SERVER;
    put(archive(rest));
    expect(() => check(root, log)).toThrow(/manca dist\/index\.js/);
    put(Buffer.from('not an archive'));
    expect(() => check(root, log)).toThrow(/non è un archivio/);
    put(Buffer.alloc(10 * 1024 * 1024 + 1));
    expect(() => check(root, log)).toThrow(/10485761 byte/);
  });
});
