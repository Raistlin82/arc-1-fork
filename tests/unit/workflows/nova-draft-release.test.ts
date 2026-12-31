import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { check, isGenerated, prepare, TOKEN_VARIABLE, upload } from '../../../scripts/ci/nova-draft-release.mjs';

const TOKEN = ['github', 'pat', 'notARealToken'].join('_');
const HEAD = 'a'.repeat(40);
const BUILT = 'b'.repeat(40);
const NAME = `nova-arc1-1.2.3-${BUILT.slice(0, 12)}`;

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
const blob = (text: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0${text}`)
    .digest('hex');
const SOURCES: Record<string, string> = { 'package.json': '{"version":"1.2.3"}', 'src/è.ts': 'export const è = 1;\n' };

type Release = {
  id: number;
  tag_name: string;
  name: string;
  draft: boolean;
  assets: { name: string; state: string }[];
};
type Options = {
  releases?: Release[];
  tag?: boolean;
  fail?: string;
  digest?: string;
  draft?: boolean;
  head?: Record<string, string>;
  sameTree?: boolean;
  concurrent?: boolean;
  everInMain?: string[];
};

let root: string;
let lines: string[];
const log = (line: string) => lines.push(line);

/** A GitHub that knows two commits of main: the job was built from the second, main has moved on since. */
function fakeGitHub({
  releases = [],
  tag = false,
  fail,
  digest,
  draft = true,
  head,
  sameTree,
  concurrent,
  everInMain = [],
}: Options = {}) {
  let created = false;
  const calls: { method: string; url: string; body?: unknown; authorization?: string; redirect?: string }[] = [];
  const answer = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });
  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    const authorization = new Headers(init.headers).get('authorization') ?? undefined;
    calls.push({ method, url, body: init.body, authorization, redirect: init.redirect });
    if (fail && url.includes(fail)) return answer(500, { message: `echo ${TOKEN}` });
    const asked = new URL(url).searchParams.get('path');
    if (asked !== null)
      return answer(
        200,
        [...Object.keys(SOURCES).map((path) => path.split('/')[0]), ...everInMain].includes(asked)
          ? [{ sha: HEAD }]
          : [],
      );
    if (url.includes('/commits?')) {
      return answer(
        200,
        [HEAD, BUILT].map((sha) => ({ sha, commit: { tree: { sha: `t${sameTree ? BUILT : sha}` } } })),
      );
    }
    if (url.includes('/git/trees/')) {
      const atHead = head ?? { ...SOURCES, 'src/new.ts': 'x' };
      const files = url.includes(HEAD) ? atHead : { ...SOURCES, '.gitignore': 'dist/\n' };
      const tree = Object.entries(files).map(([path, text]) => ({ path, type: 'blob', sha: blob(text) }));
      return answer(200, { truncated: false, tree: [{ path: 'src', type: 'tree', sha: 'x' }, ...tree] });
    }
    if (url.includes('/git/ref/tags/')) return tag ? answer(200, {}) : answer(404, {});
    if (url.includes('/assets?')) {
      const size = Buffer.byteLength(init.body as Buffer);
      return answer(201, { size, digest: digest ?? null, state: 'uploaded' });
    }
    if (method === 'POST' && url.endsWith('/releases')) {
      created = true;
      return answer(201, { id: 7, draft });
    }
    if (url.includes('/releases?')) {
      const own = { id: 7, tag_name: NAME, name: NAME, draft: true, assets: [] };
      return answer(200, [
        ...releases,
        ...(created ? [own] : []),
        ...(created && concurrent ? [{ ...own, id: 8 }] : []),
      ]);
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  return { calls, fetchImpl, writes: () => calls.filter((call) => call.method !== 'GET') };
}

const run = (github: ReturnType<typeof fakeGitHub>, token: string | undefined = TOKEN) =>
  upload(root, { env: token === undefined ? {} : { [TOKEN_VARIABLE]: token }, fetchImpl: github.fetchImpl, log });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'arc1-draft-'));
  lines = [];
  mkdirSync(join(root, 'src'));
  for (const [path, text] of Object.entries(SOURCES)) writeFileSync(join(root, path), text);
  mkdirSync(join(root, 'mta_archives'));
  writeFileSync(join(root, 'mta_archives/arc1-mcp_1.2.3.mtar'), MTAR);
});
afterEach(() => {
  // no message ever holds the token
  expect(lines.join('\n')).not.toContain(TOKEN);
  rmSync(root, { recursive: true, force: true });
});

describe('prepare', () => {
  it('hands the archive to the later stages and says its size and sha256', () => {
    prepare(root, log);
    expect(readFileSync(join(root, 'cloudcitransfer/arc1-mcp_1.2.3.mtar'))).toEqual(MTAR);
    expect(lines.join('\n')).toContain(`${MTAR.length} byte, sha256 ${SHA256}`);
  });

  it('finds the archive in the root too, and only warns when it sees none', () => {
    rmSync(join(root, 'mta_archives'), { recursive: true });
    prepare(root, log);
    expect(lines.join('\n')).toContain('ATTENZIONE');
    writeFileSync(join(root, 'arc1-mcp.mtar'), MTAR);
    prepare(root, log);
    expect(readdirSync(join(root, 'cloudcitransfer'))).toEqual(['arc1-mcp.mtar']);
  });
});

describe('check, the gate before the transport', () => {
  it('says the size and sha256 of a good archive and copies nothing', () => {
    check(root, log);
    expect(lines.join('\n')).toContain(SHA256);
    expect(lines.join('\n')).toContain(`commit ${'c'.repeat(40)}`);
    expect(existsSync(join(root, 'cloudcitransfer'))).toBe(false);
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
      expect(() => prepare(root, log)).not.toThrow();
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
  ])('stops the build when %s is in it, and hands nothing on', (name) => {
    put(archive({ ...SERVER, [name]: 'x' }));
    expect(() => prepare(root, log)).toThrow(`file che non devono esserci: ${name}`);
    expect(existsSync(join(root, 'cloudcitransfer'))).toBe(false);
  });

  it('stops on another module, a missing file, a file that is not an archive and one far too big', () => {
    put(archive(SERVER, { ...OUTER, 'arc1-ui-router/data.zip': 'x' }));
    expect(() => prepare(root, log)).toThrow(/arc1-ui-router/);
    const { 'dist/index.js': _missing, ...rest } = SERVER;
    put(archive(rest));
    expect(() => prepare(root, log)).toThrow(/manca dist\/index\.js/);
    put(Buffer.from('not an archive'));
    expect(() => prepare(root, log)).toThrow(/non è un archivio/);
    put(Buffer.alloc(10 * 1024 * 1024 + 1));
    expect(() => prepare(root, log)).toThrow(/10485761 byte/);
  });

  it('is checked again before the draft', async () => {
    put(archive({ ...SERVER, piper: 'x' }));
    const github = fakeGitHub();
    await expect(run(github)).rejects.toThrow(/piper/);
    expect(github.calls).toEqual([]);
  });
});

describe('upload', () => {
  it.each([undefined, '', ' ', 'da-creare'])(
    'without a token (%j) calls nothing, says so and stays green',
    async (token) => {
      const github = fakeGitHub();
      const env = token === undefined ? {} : { [TOKEN_VARIABLE]: token };
      expect(await upload(root, { env, fetchImpl: github.fetchImpl, log })).toEqual({ created: false });
      expect(github.calls).toEqual([]);
      expect(lines.join('\n')).toContain('BOZZA NON CREATA');
    },
  );

  it('refuses a token that is not fine-grained, without calling GitHub', async () => {
    const github = fakeGitHub();
    await expect(run(github, 'ghp-classic')).rejects.toThrow(/grana fine/);
    expect(github.calls).toEqual([]);
  });

  it('creates a draft at the commit the sources belong to, with the archive and its sha256', async () => {
    prepare(root, log);
    const github = fakeGitHub({ digest: `sha256:${SHA256}` }) as ReturnType<typeof fakeGitHub>;
    // the digest of the fake is for the archive only: the second asset is not compared
    expect(await run(github)).toEqual({ created: true, name: NAME, commit: BUILT, sha256: SHA256, size: MTAR.length });
    const [release, archive, checksum, ...others] = github.writes();
    expect(others).toEqual([]);
    const body = JSON.parse(String(release.body));
    expect(body).toMatchObject({ tag_name: NAME, target_commitish: BUILT, draft: true, prerelease: false });
    for (const text of [BUILT, SHA256, `${MTAR.length} byte`]) expect(body.body).toContain(text);
    expect(archive.url).toMatch(
      new RegExp(`^https://uploads\\.github\\.com/.*/releases/7/assets\\?name=${NAME}\\.mtar$`),
    );
    expect(archive.body).toEqual(MTAR);
    expect(checksum.body).toBe(`${SHA256}  ${NAME}.mtar\n`);
    const repository = ['grendina-key2', 'nova-arc-1'].join('/');
    for (const call of github.calls) {
      expect(call.url).toMatch(new RegExp(`^https://(api|uploads)\\.github\\.com/repos/${repository}/`));
      expect(call).toMatchObject({ redirect: 'error', authorization: `Bearer ${TOKEN}` });
    }
    expect(github.calls.map((call) => call.method)).not.toContain('PATCH');
  });

  it('creates nothing when the sources are not those of a commit of main', async () => {
    writeFileSync(join(root, 'src/è.ts'), 'changed');
    const github = fakeGitHub();
    await expect(run(github)).rejects.toThrow(/ultimi 10 commit/);
    expect(github.writes()).toEqual([]);
  });

  it('PP-1: does not take the newer commit of main that only deletes a file the job still has', async () => {
    const { 'src/è.ts': _deleted, ...rest } = SOURCES;
    const github = fakeGitHub({ head: rest });
    const result = await run(github).catch((error: Error) => ({ error: error.message }));
    expect(result).not.toMatchObject({ commit: HEAD });
    expect(result).toMatchObject({ created: true, commit: BUILT });
  });

  it('refuses a file no commit has, and names it; what the build writes does not count', async () => {
    for (const path of [
      'node_modules/x',
      'btp/approuter/node_modules/x',
      'dist',
      '.pipeline',
      '.arc1_mta_build_tmp',
      'mta-server/bin',
    ]) {
      mkdirSync(join(root, path), { recursive: true });
      writeFileSync(join(root, path, 'made.js'), 'x');
    }
    expect(await run(fakeGitHub())).toMatchObject({ created: true, commit: BUILT });
    writeFileSync(join(root, 'src/left-over.ts'), 'x');
    const github = fakeGitHub();
    await expect(run(github)).rejects.toThrow(/1 file diversi: src\/left-over\.ts/);
    expect(github.writes()).toEqual([]);
  });

  it('does not count the files the SAP job writes in the root, by their exact name and only there', async () => {
    mkdirSync(join(root, '.mvn'));
    for (const path of ['.mvn/maven.config', 'output.json', 'piper', 'telemetry']) writeFileSync(join(root, path), 'x');
    expect(await run(fakeGitHub())).toMatchObject({ created: true, commit: BUILT });
    for (const path of ['src/piper', 'src/output.json', 'piper2', 'output.json.ts', 'telemetry.ts', '.mvnrc']) {
      expect(isGenerated(path), path).toBe(false);
    }
  });

  // build #4 of 23/12/2026: url-log.json, and sbom-gen seen in its log
  it('goes on past what the job writes in the root under a name main never had, and names it', async () => {
    mkdirSync(join(root, 'sbom-gen'));
    for (const path of ['url-log.json', 'sbom-gen/bom-mta.xml', 'never-seen.bin']) writeFileSync(join(root, path), 'x');
    expect(await run(fakeGitHub())).toMatchObject({ created: true, commit: BUILT });
    expect(lines.join('\n')).toMatch(/mai stati in main: (?=.*url-log\.json)(?=.*sbom-gen)(?=.*never-seen\.bin)/);
  });

  it('PP-1 in the root: a file that main once had tells the commits apart, or stops the draft', async () => {
    writeFileSync(join(root, 'old.json'), 'x');
    const github = fakeGitHub({ everInMain: ['old.json'] });
    await expect(run(github)).rejects.toThrow(/1 file diversi: old\.json/);
    expect(github.writes()).toEqual([]);
  });

  it.each(['.npmrc', 'npm-shrinkwrap.json', 'binding.gyp', 'tsconfig.extra.json', 'x.mtaext', 'src/extra.ts'])(
    'still refuses %s, which could change the archive',
    async (path) => {
      writeFileSync(join(root, path), 'x');
      const github = fakeGitHub();
      await expect(run(github)).rejects.toThrow(`1 file diversi: ${path}`);
      expect(github.writes()).toEqual([]);
    },
  );

  it('counts no file of the repository as generated', () => {
    const tracked = execFileSync('git', ['ls-files', '-z'], {
      cwd: join(import.meta.dirname, '../../..'),
      encoding: 'utf8',
    });
    expect(tracked.split('\0').filter(isGenerated)).toEqual([]);
  });

  it('takes the newest of the commits with the same tree, and none when different trees cannot be told apart', async () => {
    expect(await run(fakeGitHub({ sameTree: true }))).toMatchObject({ created: true, commit: HEAD });
    const github = fakeGitHub({ head: { ...SOURCES, '.gitignore': 'other\n' } });
    await expect(run(github)).rejects.toThrow(/uguali a quelli di più commit \(aaaaaaaaaaaa, bbbbbbbbbbbb\)/);
    expect(github.writes()).toEqual([]);
  });

  it('says clearly that there are two drafts with the same name, before and after creating its own', async () => {
    const draft = { id: 3, tag_name: NAME, name: NAME, draft: true, assets: [] };
    const before = fakeGitHub({ releases: [draft, { ...draft, id: 4 }] });
    await expect(run(before)).rejects.toThrow(/ci sono 2 release o bozze.*non pubblicarne nessuna/);
    expect(before.writes()).toEqual([]);
    const during = fakeGitHub({ concurrent: true });
    await expect(run(during)).rejects.toThrow(/ci sono 2 release o bozze.*non pubblicarne nessuna/);
    expect(during.writes()).toHaveLength(1);
  });

  it('says what the Release stage sees even without a token, and warns when it sees node_modules', async () => {
    const say = async () => {
      lines = [];
      await upload(root, { env: {}, log });
      return lines.join('\n');
    };
    const clean = await say();
    expect(clean).toMatch(/vede il pacchetto arc1-mcp_1\.2\.3\.mtar: \d+ byte/);
    expect(clean).toMatch(/Vede package\.json[\s\S]*Vede i sorgenti: 2 file[\s\S]*Non vede node_modules/);
    // SAP hands the later stages the result of the build: expected
    mkdirSync(join(root, 'dist'));
    expect(await say()).not.toContain('ATTENZIONE');
    mkdirSync(join(root, 'node_modules'));
    expect(await say()).toMatch(/ATTENZIONE: vede node_modules/);
    for (const path of ['mta_archives', 'src', 'package.json']) rmSync(join(root, path), { recursive: true });
    expect(await say()).toMatch(/non vede il \.mtar[\s\S]*non vede package\.json[\s\S]*non vede i sorgenti/);
  });

  it.each([true, false])('never touches a release that exists (draft: %s)', async (draft) => {
    const assets = [`${NAME}.mtar`, `${NAME}.mtar.sha256`].map((name) => ({ name, state: 'uploaded' }));
    const github = fakeGitHub({ releases: [{ id: 3, tag_name: NAME, name: NAME, draft, assets }] });
    expect(await run(github)).toEqual({ created: false, name: NAME });
    expect(github.writes()).toEqual([]);
    expect(lines.join('\n')).toContain(draft ? 'bozza' : 'pubblicata');
  });

  it('stops on an incomplete draft and on a tag without a release', async () => {
    const incomplete = fakeGitHub({ releases: [{ id: 3, tag_name: NAME, name: NAME, draft: true, assets: [] }] });
    await expect(run(incomplete)).rejects.toThrow(/incompleta/);
    const tagged = fakeGitHub({ tag: true });
    await expect(run(tagged)).rejects.toThrow(/tag .* esiste già/);
    expect([...incomplete.writes(), ...tagged.writes()]).toEqual([]);
  });

  it('says that the draft is incomplete when the archive does not arrive whole', async () => {
    await expect(run(fakeGitHub({ digest: `sha256:${'0'.repeat(64)}` }))).rejects.toThrow(/diverso.*non pubblicarla/s);
    await expect(run(fakeGitHub({ fail: '/assets?' }))).rejects.toThrow(/500.*rimasta incompleta/s);
  });

  it('stops when GitHub answers a release that is not a draft', async () => {
    const github = fakeGitHub({ draft: false });
    await expect(run(github)).rejects.toThrow(/non ha creato una bozza/);
    expect(github.writes()).toHaveLength(1);
  });

  it('never repeats the token or the answer of GitHub in an error', async () => {
    const refused = await run(fakeGitHub({ fail: '/commits?' })).catch((error: Error) => error.message);
    expect(refused).toMatch(/^GitHub ha risposto 500 a GET /);
    expect(refused).not.toContain(TOKEN);
    const offline = await upload(root, {
      env: { [TOKEN_VARIABLE]: TOKEN },
      fetchImpl: async () => {
        throw new TypeError(`bad header ${TOKEN}`);
      },
      log,
    }).catch((error: Error) => error.message);
    expect(offline).toMatch(/non risponde/);
    expect(offline).not.toContain(TOKEN);
  });

  it('runs as the command of the job: green without a token, red with an unknown action', () => {
    const script = join(import.meta.dirname, '../../../scripts/ci/nova-draft-release.mjs');
    const env = { ...process.env, [TOKEN_VARIABLE]: '' };
    const command = (action: string) =>
      spawnSync(process.execPath, [script, action], { cwd: root, env, encoding: 'utf8' });
    expect(command('prepare').status).toBe(0);
    expect(command('upload')).toMatchObject({ status: 0, stderr: expect.stringContaining('BOZZA NON CREATA') });
    expect(command('publish').status).toBe(1);
  });
});
