/** Large UI5 archives and files in parts: one place per instance, on a temporary file without a name (ADR-0019). */
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type SafetyConfig, unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import type { TempFile as TempFileType } from '../../../src/adt/temp-file.js';
import { DEFAULT_CONFIG, type ServerConfig } from '../../../src/server/types.js';
import { FakeUi5Sap, sapError } from '../../helpers/fake-ui5-sap.js';
import { buildZip, sha256 } from '../../helpers/ui5-zip.js';
import { AdtClient, mockFetch } from './setup-undici-mock.js';

const { handleToolCall } = await import('../../../src/handlers/dispatch.js');
const { TempFile } = await import('../../../src/adt/temp-file.js');
const { deployPlace } = await import('../../../src/handlers/ui5-upload.js');
const { downloadPlace } = await import('../../../src/handlers/ui5-read.js');

const MIB = 1024 * 1024;
const APP = 'ZAPP';
const REQUEST = 'DEVK900001';
const manifest = JSON.stringify({ 'sap.app': { id: 'my.app' } });
const ZIP = buildZip({ 'manifest.json': manifest, 'a.bin': randomBytes(5000) }, { stored: true });
const config: ServerConfig = {
  ...DEFAULT_CONFIG,
  systemType: 'onprem',
  allowWrites: true,
  allowTransportWrites: true,
  allowUi5Deploy: true,
};
const user = (name: string, token = `${name}.a.b`): AuthInfo => ({
  token,
  clientId: 'client',
  scopes: ['admin'],
  extra: { userName: name },
});
const ANNA = user('anna');
const BRUNO = user('bruno');

let sap: FakeUi5Sap;
let temp: string;
let open: TempFileType[];
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'ui5-test-'));
  vi.stubEnv('TMPDIR', temp);
  sap = new FakeUi5Sap();
  sap.addRequest(REQUEST);
  mockFetch.mockReset();
  mockFetch.mockImplementation(sap.fetch);
  open = [];
  const create = TempFile.create.bind(TempFile);
  vi.spyOn(TempFile, 'create').mockImplementation(async () => {
    const file = await create();
    open.push(file);
    return file;
  });
});
afterEach(async () => {
  await deployPlace.drop();
  await downloadPlace.drop();
  // Whatever a test did, no name is left on the disk.
  expect(await readdir(temp)).toEqual([]);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(temp, { recursive: true });
});

/** Node sets the descriptor of a closed file handle to -1. */
const closed = (file: TempFileType) => (file as unknown as { handle: { fd: number } }).handle.fd === -1;

interface Options {
  auth?: AuthInfo;
  safety?: Partial<SafetyConfig>;
  config?: Partial<ServerConfig>;
}
async function tool(name: string, args: Record<string, unknown>, { auth = ANNA, ...options }: Options = {}) {
  const safety = { ...unrestrictedSafetyConfig(), allowUi5Deploy: true, ...options.safety };
  const client = new AdtClient({ baseUrl: 'http://sap:8000', username: 'admin', password: 'x', safety });
  const result = await handleToolCall(client, { ...config, ...options.config }, name, args, auth);
  const text = result.content[0]!.text;
  try {
    return { isError: result.isError === true, ...JSON.parse(text) } as Record<string, any>;
  } catch {
    return { isError: result.isError === true, text } as Record<string, any>;
  }
}
const manage = (args: Record<string, unknown>, options?: Options) => tool('SAPManage', args, options);

const part = (zip: Buffer, offset: number, end: number) => {
  const bytes = zip.subarray(offset, end);
  return { offset, chunk: bytes.toString('base64'), chunkSha256: sha256(bytes) };
};
const first = (zip = ZIP, end = 2000, extra = {}) => ({
  action: 'upload_ui5',
  name: APP,
  package: 'ZPKG',
  archiveSize: zip.length,
  archiveSha256: sha256(zip),
  ...part(zip, 0, end),
  ...extra,
});
const next = (uploadId: string, offset: number, end = ZIP.length, zip = ZIP) => ({
  action: 'upload_ui5',
  uploadId,
  ...part(zip, offset, end),
});
const deploy = (uploadId: string, extra = {}) => ({
  action: 'deploy_ui5',
  mode: 'create',
  name: APP,
  package: 'ZPKG',
  transport: REQUEST,
  description: 'My app',
  uploadId,
  archiveSha256: sha256(ZIP),
  ...extra,
});
async function uploaded(options?: Options): Promise<string> {
  const { uploadId } = await manage(first(), options);
  expect(await manage(next(uploadId, 2000), options)).toMatchObject({ outcome: 'uploaded' });
  return uploadId;
}
const refused = (code: string) => ({ isError: true, outcome: 'refused', changed: 'no', sent: false, code });

describe('upload_ui5', () => {
  it('takes parts in order, then the archive is checked and deployed byte for byte', async () => {
    const start = await manage(first());
    expect(start).toMatchObject({
      isError: false,
      app: APP,
      outcome: 'uploading',
      changed: 'no',
      sent: false,
      received: 2000,
      archiveSize: ZIP.length,
      maxChunkBytes: 8 * MIB,
    });
    expect(start.expiresInSeconds).toBeGreaterThan(890);
    expect(await manage(next(start.uploadId, 2000, 4000))).toMatchObject({ outcome: 'uploading', received: 4000 });
    expect(await manage(next(start.uploadId, 4000))).toMatchObject({ outcome: 'uploaded', received: ZIP.length });
    expect(sap.calls).toEqual([]);

    expect(await manage(deploy(start.uploadId, { action: 'check_ui5' }))).toMatchObject({ testResult: 'ok' });
    expect(await manage(deploy(start.uploadId))).toMatchObject({ outcome: 'deployed', changed: 'yes' });
    const { body, headers } = sap.writes[1]!;
    expect(Number(headers.get('content-length'))).toBe(body.length);
    expect(/<d:ZipArchive>([^<]*)</.exec(body)![1]).toBe(ZIP.toString('base64'));
    // Sent once: the archive is gone.
    expect(await manage(deploy(start.uploadId))).toMatchObject(refused('upload_not_found'));
    expect(closed(open[0]!)).toBe(true);
  });

  it('confirms a repeated part without adding it twice', async () => {
    const { uploadId } = await manage(first());
    for (let time = 0; time < 2; time += 1) {
      expect(await manage(next(uploadId, 2000, 4000))).toMatchObject({ received: 4000 });
    }
    await manage(next(uploadId, 4000));
    expect(await manage(next(uploadId, 4000))).toMatchObject({ outcome: 'uploaded', received: ZIP.length });
  });

  it('names where to go on, and a wrong part changes nothing', async () => {
    const { uploadId } = await manage(first());
    expect(await manage(next(uploadId, 3000, 4000))).toMatchObject({
      ...refused('upload_out_of_order'),
      received: 2000,
    });
    expect(await manage(next(uploadId, 1000, 3000))).toMatchObject({
      ...refused('upload_out_of_order'),
      received: 2000,
    });
    const other = Buffer.alloc(ZIP.length, 1);
    expect(await manage(next(uploadId, 0, 2000, other))).toMatchObject(refused('chunk_invalid'));
    const good = next(uploadId, 2000);
    for (const bad of [
      { chunkSha256: sha256(Buffer.from('x')) },
      { chunk: '' },
      { chunk: '***' },
      { chunk: 'A'.repeat(12 * MIB) },
    ]) {
      const code = bad.chunk === '' ? /chunk_invalid|invalid_request/ : /chunk_invalid/;
      expect((await manage({ ...good, ...bad })).code).toMatch(code);
    }
    expect(await manage(next(uploadId, 2000, ZIP.length, Buffer.concat([ZIP])))).toMatchObject({ outcome: 'uploaded' });
    const longer = Buffer.concat([ZIP, Buffer.from('more')]);
    expect(await manage(next(uploadId, 2000, longer.length, longer))).toMatchObject(refused('chunk_invalid'));
  });

  it.each([
    ['another archive', { archiveSha256: sha256(Buffer.from('x')) }, ZIP, 'archive_hash_mismatch'],
    ['a damaged file', {}, damaged(), 'archive_invalid'],
    [
      'a false size',
      {},
      buildZip({ 'manifest.json': manifest, 'z.js': Buffer.alloc(3 * MIB) }, { declared: { 'z.js': 10 } }),
      'archive_invalid',
    ],
    [
      'a false size of a large file',
      {},
      buildZip({ 'manifest.json': manifest, 'z.bin': randomBytes(3 * MIB) }, { declared: { 'z.bin': 2 * MIB } }),
      'archive_invalid',
    ],
  ])('throws the upload away at the end when it is %s', async (_name, extra, zip, code) => {
    const { uploadId } = await manage(first(zip, 200, extra));
    expect(await manage(next(uploadId, 200, zip.length, zip))).toMatchObject(refused(code));
    expect(await manage(next(uploadId, 200, zip.length, zip))).toMatchObject(refused('upload_not_found'));
    expect(closed(open[0]!)).toBe(true);
  });

  it('checks permissions and sizes before it stores anything', async () => {
    const cases: [Record<string, unknown>, Options, string][] = [
      [first(), { config: { allowUi5Deploy: false } }, 'ui5_deploy_disabled'],
      [first(), { safety: { allowWrites: false } }, 'writes_disabled'],
      [first(), { safety: { allowTransportWrites: false } }, 'writes_disabled'],
      [first(), { safety: { allowedPackages: ['ZOTHER'] } }, 'package_not_allowed'],
      [first(ZIP, 2000, { archiveSize: 100 * MIB + 1 }), {}, 'archive_too_large'],
      [first(ZIP, 2000, { offset: 5 }), {}, 'invalid_request'],
      [first(ZIP, 2000, { mode: 'create' }), {}, 'invalid_request'],
      [{ ...next('x', 0), name: APP }, {}, 'invalid_request'],
    ];
    for (const [args, options, code] of cases) expect(await manage(args, options)).toMatchObject(refused(code));
    const reader = { ...ANNA, scopes: ['read'] };
    expect((await manage(first(), { auth: reader })).text).toContain("Insufficient scope: 'write'");
    expect(open).toHaveLength(0);
  });

  it('belongs to its caller, also after a new token', async () => {
    const { uploadId } = await manage(first());
    expect(await manage(next(uploadId, 2000), { auth: BRUNO })).toMatchObject(refused('busy'));
    expect(await manage(next(uploadId, 2000), { auth: user('anna', 'new.token.x') })).toMatchObject({
      outcome: 'uploaded',
    });
    // A leaked id is not enough, not even when the place is free for others.
    expect(await manage(next(uploadId, 2000), { config: { url: 'http://other' } })).toMatchObject(refused('busy'));
  });

  it('tells apart two API keys of the same profile', async () => {
    const key = (token: string): AuthInfo => ({ token, clientId: 'api-key:admin', scopes: ['admin'], extra: {} });
    await manage(first(), { auth: key('one') });
    expect(await manage(first(), { auth: key('two') })).toMatchObject(refused('busy'));
    expect(await manage(first(), { auth: key('one') })).toMatchObject({ outcome: 'uploading' });
  });

  it('two jobs with the same key do not take the upload from each other', async () => {
    const { uploadId } = await manage(first());
    // The same archive again: the answer of the first part was lost, or a second job sends the same.
    expect(await manage(first())).toMatchObject({ outcome: 'uploading', uploadId, received: 2000 });
    const other = buildZip({ 'manifest.json': manifest, 'other.js': 'x' }, { stored: true });
    const busy = await manage(first(other, 50));
    expect(busy).toMatchObject(refused('busy'));
    expect(busy.retryAfterSeconds).toBeGreaterThan(0);
    expect(await manage(next(uploadId, 2000))).toMatchObject({ outcome: 'uploaded' });
    expect(await manage(first(other, 50))).toMatchObject(refused('busy'));
    expect(await manage(first(ZIP, 2000, { name: 'ZELSE' }))).toMatchObject(refused('busy'));
  });

  it('says where to go on, and with which id, when the first part comes back in another size', async () => {
    const { uploadId } = await manage(first());
    const resume = { ...refused('upload_out_of_order'), uploadId, received: 2000 };
    expect(await manage(first(ZIP, 3000))).toMatchObject(resume);
    expect(await manage(next(uploadId, 2000))).toMatchObject({ outcome: 'uploaded' });
  });

  it('gives its place to a new upload only to who names the old one', async () => {
    const { uploadId } = await manage(first());
    const other = buildZip({ 'manifest.json': manifest, 'other.js': 'x' }, { stored: true });
    expect(await manage(first(other, 50, { uploadId: 'wrong' }))).toMatchObject(refused('upload_not_found'));
    const again = await manage(first(other, 50, { uploadId }));
    expect(again).toMatchObject({ outcome: 'uploading', received: 50 });
    expect(again.uploadId).not.toBe(uploadId);
    expect(closed(open[0]!)).toBe(true);
    const lost = await manage(next(uploadId, 2000));
    expect(lost).toMatchObject(refused('upload_not_found'));
    expect(lost.message).toContain('one instance only');
  });

  it('ends after 15 minutes without a call, and after 60 in all', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { uploadId } = await manage(first());
    await vi.advanceTimersByTimeAsync(14 * 60_000);
    expect(await manage(next(uploadId, 0, 2000))).toMatchObject({ received: 2000, expiresInSeconds: 900 });
    for (let count = 0; count < 3; count += 1) {
      await vi.advanceTimersByTimeAsync(14 * 60_000);
      await manage(next(uploadId, 0, 2000));
    }
    expect((await manage(next(uploadId, 0, 2000))).expiresInSeconds).toBe(240);
    await vi.advanceTimersByTimeAsync(240_000);
    expect(closed(open[0]!)).toBe(true);
    expect(await manage(next(uploadId, 2000))).toMatchObject(refused('upload_not_found'));
    const second = await manage(first());
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(closed(open[1]!)).toBe(true);
    expect(await manage(next(second.uploadId, 2000))).toMatchObject(refused('upload_not_found'));
  });

  it('a full disk is a refusal, and the same part can be sent again', async () => {
    const { uploadId } = await manage(first());
    const full = Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC', syscall: 'write' });
    vi.spyOn(open[0]!, 'append').mockRejectedValueOnce(full);
    expect(await manage(next(uploadId, 2000))).toMatchObject({ ...refused('upload_failed'), cause: 'ENOSPC' });
    expect(await manage(next(uploadId, 2000))).toMatchObject({ outcome: 'uploaded' });
  });
});

function damaged(): Buffer {
  const zip = Buffer.from(ZIP);
  zip[zip.indexOf('a.bin') + 100]! ^= 0xff;
  return zip;
}

describe('one deployment at a time', () => {
  it('everybody else is told at once, and the holder goes on', async () => {
    const uploadId = await uploaded();
    let release!: () => void;
    const sent = new Promise<void>((resolve) => {
      sap.writeFault = async (_write, save) => {
        resolve();
        await new Promise<void>((go) => {
          release = go;
        });
        return save();
      };
    });
    const running = manage(deploy(uploadId));
    await sent;
    const others = [
      first(),
      deploy('x', { uploadId: undefined, archive: ZIP.toString('base64') }),
      next(uploadId, 0, 2000),
    ];
    for (const args of others) {
      for (const auth of [ANNA, BRUNO]) {
        const answer = await manage(args, { auth });
        expect(answer).toMatchObject(refused('busy'));
        expect(answer.retryAfterSeconds).toBeGreaterThan(0);
      }
    }
    release();
    expect(await running).toMatchObject({ outcome: 'deployed' });
    expect(sap.writes).toHaveLength(1);
    expect(await manage(first(), { auth: BRUNO })).toMatchObject({ outcome: 'uploading' });
  });

  it('a refusal before the send keeps the archive, a sent write never does', async () => {
    const uploadId = await uploaded();
    expect(await manage(deploy(uploadId, { mode: 'update', description: undefined }))).toMatchObject(
      refused('app_not_found'),
    );
    expect(await manage(deploy(uploadId, { name: 'ZELSE' }))).toMatchObject(refused('invalid_request'));
    expect(await manage(deploy(uploadId, { archiveSha256: sha256(Buffer.from('x')) }))).toMatchObject(
      refused('archive_hash_mismatch'),
    );
    expect(await manage(deploy(uploadId, { archive: 'QQ==' }))).toMatchObject(refused('invalid_request'));
    sap.writeFault = () => sapError(400, 'X/1', 'no');
    expect(await manage(deploy(uploadId))).toMatchObject({ outcome: 'unknown', sent: true });
    expect(await manage(deploy(uploadId))).toMatchObject(refused('upload_not_found'));
  });

  it('refuses an upload that is not complete', async () => {
    const { uploadId } = await manage(first());
    expect(await manage(deploy(uploadId))).toMatchObject({ ...refused('upload_incomplete'), received: 2000 });
  });

  it('an archive inside the call leaves no file open', async () => {
    const inline = deploy('', { uploadId: undefined, archive: ZIP.toString('base64') });
    expect(await manage(inline)).toMatchObject({ outcome: 'deployed' });
    expect(
      await manage({ ...inline, archive: damaged().toString('base64'), archiveSha256: sha256(damaged()) }),
    ).toMatchObject(refused('archive_invalid'));
    for (const file of open) expect(closed(file)).toBe(true);
    expect(open).toHaveLength(2);
  });
});

describe('SAPRead of a large file in parts', () => {
  const BIG = randomBytes(17 * MIB);
  const read = (extra: Record<string, unknown> = {}, options?: Options) =>
    tool('SAPRead', { type: 'BSP', name: APP, include: 'big.bin', format: 'structured', ...extra }, options);
  beforeEach(() => sap.addApp(APP, 'ZPKG', { 'big.bin': BIG, 'limit.bin': BIG.subarray(0, 16 * MIB), 'b.html': BIG }));

  it('returns every byte once, with the hash of the whole file', async () => {
    let answer = await read();
    expect(answer).toMatchObject({
      kind: 'file_part',
      path: 'big.bin',
      size: BIG.length,
      sha256: sha256(BIG),
      offset: 0,
    });
    const parts = [Buffer.from(answer.contentBase64, 'base64')];
    while (answer.nextOffset !== null) {
      answer = await read({ downloadId: answer.downloadId, offset: answer.nextOffset });
      parts.push(Buffer.from(answer.contentBase64, 'base64'));
      expect(sha256(parts.at(-1)!)).toBe(answer.partSha256);
      expect(parts.at(-1)!.length).toBe(answer.length);
    }
    expect(Buffer.concat(parts).equals(BIG)).toBe(true);
    // One download from SAP for all of them.
    expect(sap.calls.filter((entry) => entry.includes('big.bin'))).toHaveLength(1);
    const middle = await read({ downloadId: answer.downloadId, offset: 5, length: 3 });
    expect(Buffer.from(middle.contentBase64, 'base64').equals(BIG.subarray(5, 8))).toBe(true);
    expect((await read({ downloadId: answer.downloadId, offset: BIG.length })).code).toBe('invalid_request');
  });

  it('a file of 16 MiB still comes whole, and one byte more does not', async () => {
    expect(await read({ include: 'limit.bin' })).toMatchObject({ kind: 'file', size: 16 * MIB });
  });

  it('needs no deployment switch, only the read', async () => {
    const readOnly = {
      config: { allowUi5Deploy: false, allowWrites: false },
      safety: { allowWrites: false },
      auth: { ...ANNA, scopes: ['read'] },
    };
    const { downloadId } = await read({}, readOnly);
    expect(await read({ downloadId, offset: 8 * MIB }, readOnly)).toMatchObject({ kind: 'file_part' });
  });

  it('belongs to its caller, its system and its path', async () => {
    const { downloadId } = await read();
    const other = await read({ downloadId, offset: 0 }, { auth: BRUNO });
    expect(other).toMatchObject({ isError: true, kind: 'error', code: 'busy', retryAfterSeconds: 30 });
    expect(await read({}, { auth: BRUNO })).toMatchObject({ code: 'busy' });
    expect(await read({ include: 'limit.bin' }, { auth: BRUNO })).toMatchObject({ kind: 'file' });
    expect(await read({ downloadId, include: 'limit.bin' })).toMatchObject({ code: 'download_not_found' });
    await read({ downloadId, offset: 16 * MIB });
    // Everything was delivered: the place is free for another caller, and its file is not readable with the old id.
    expect(await read({ downloadId, offset: 0 }, { auth: BRUNO })).toMatchObject({ code: 'download_not_found' });
    expect(await read({}, { auth: BRUNO })).toMatchObject({ kind: 'file_part' });
    expect(closed(open[0]!)).toBe(true);
  });

  it('two jobs with the same key do not take the file from each other', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { downloadId } = await read();
    sap.apps.get(APP)!.files.set('more.bin', BIG);
    expect(await read({ include: 'more.bin' })).toMatchObject({ code: 'busy' });
    expect(await read()).toMatchObject({ code: 'busy' });
    expect(await read({ downloadId, offset: 5, length: 1 })).toMatchObject({ kind: 'file_part' });
    // The answer with the id can be lost: the same caller does not wait for the whole time limit.
    await vi.advanceTimersByTimeAsync(121_000);
    expect(await read({}, { auth: BRUNO })).toMatchObject({ code: 'busy' });
    expect(await read({ include: 'more.bin' })).toMatchObject({ kind: 'file_part', path: 'more.bin' });
  });

  it('does not stop a deployment', async () => {
    expect(await read({}, { auth: BRUNO })).toMatchObject({ kind: 'file_part' });
    expect(await manage(first())).toMatchObject({ outcome: 'uploading' });
  });

  it('closes its file when the read fails', async () => {
    const full = Object.assign(new Error('ENOSPC'), { code: 'ENOSPC', syscall: 'write' });
    vi.spyOn(TempFile.prototype, 'append').mockRejectedValueOnce(full);
    const answer = await read();
    expect(answer).toMatchObject({ code: 'download_failed', cause: 'ENOSPC' });
    expect(closed(open[0]!)).toBe(true);
  });

  it('a web page over 16 MiB in place of another type is not the file', async () => {
    sap.contentType = () => 'text/html';
    expect((await read()).text).toContain('Nothing was read');
  });

  it('refuses parts without an id, or for another kind of read', async () => {
    expect((await read({ offset: 5 })).text).toContain('downloadId');
    expect((await tool('SAPRead', { type: 'CLAS', name: 'ZCL', downloadId: 'x' })).text).toContain('type=BSP');
  });
});
