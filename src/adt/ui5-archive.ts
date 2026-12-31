/**
 * Checks on a ready UI5 app archive before it is sent to SAP (ADR-0019).
 *
 * The archive stays in its temporary file. Its files are unpacked only to count and compare their bytes: nothing is
 * stored, and SAP decides what they contain.
 */

import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setImmediate } from 'node:timers/promises';
import { crc32, createInflateRaw, inflateRawSync } from 'node:zlib';
import type { TempFile } from './temp-file.js';

const MIB = 1024 * 1024;
export const MAX_UI5_ARCHIVE_BYTES = 100 * MIB;
/** An archive inside the call: in base64 with its envelope it still fits the 16 MiB maximum of a request. */
export const MAX_INLINE_ARCHIVE_BYTES = 11 * MIB;
/** Largest file of an app that ARC-1 publishes or reads. */
export const MAX_UI5_FILE_BYTES = 100 * MIB;
const MAX_ARCHIVE_ENTRIES = 50_000;
const MAX_UNPACKED_BYTES = 500 * MIB;
/** Minified text rarely packs better than 20 to 1; a file of zeros reaches 1,000 to 1. */
const MAX_FILE_RATIO = 200;
const RATIO_FREE_BYTES = MIB;
const MAX_DIRECTORY_BYTES = 16 * MIB;
const SMALL_FILE_BYTES = MIB;
const MAX_BLOCK_MS = 20;

/** SAP reads these at the root of the archive to recognise more file types; it does not say whether it keeps them. */
const TYPE_LISTS = new Set(['.ui5repositorytextfiles', '.ui5repositorybinaryfiles']);

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_FILE = 0x04034b50;
const DATA_DESCRIPTOR = 0x08074b50;
const END_OF_DIRECTORY_BYTES = 22;
const DIRECTORY_ENTRY_BYTES = 46;
const LOCAL_FILE_BYTES = 30;

export type Ui5ArchiveErrorCode = 'archive_invalid' | 'archive_hash_mismatch' | 'archive_too_large';

export class Ui5ArchiveError extends Error {
  constructor(
    readonly code: Ui5ArchiveErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'Ui5ArchiveError';
  }
}

/** What a checked archive contains. */
export interface Ui5ArchiveContent {
  /** Paths of the app's files, without folders and control files. */
  files: string[];
  controlFiles: string[];
}

interface Entry {
  name: string;
  rawName: Buffer;
  method: number;
  crc: number;
  packed: number;
  unpacked: number;
  local: number;
}

function invalid(message: string): never {
  throw new Ui5ArchiveError('archive_invalid', message);
}

function tooLarge(message: string): never {
  throw new Ui5ArchiveError('archive_too_large', message);
}

function isSymbolicLink(externalAttributes: number): boolean {
  return ((externalAttributes >>> 16) & 0o170000) === 0o120000;
}

function isUnsafePath(path: string): boolean {
  if (/[\\:]/.test(path) || path.startsWith('/')) return true;
  for (let index = 0; index < path.length; index += 1) if (path.charCodeAt(index) < 0x20) return true;
  return path
    .replace(/\/$/, '')
    .split('/')
    .some((segment) => segment === '' || segment === '.' || segment === '..');
}

async function readDirectory(zip: TempFile): Promise<{ entries: Entry[]; start: number }> {
  // The end record is last; only its own comment (at most 64 KiB) may follow it.
  const tailBytes = Math.min(zip.size, 65_557);
  const tail = await zip.read(zip.size - tailBytes, tailBytes);
  let end = -1;
  for (let at = tail.length - END_OF_DIRECTORY_BYTES; at >= 0; at -= 1) {
    if (
      tail.readUInt32LE(at) === END_OF_DIRECTORY &&
      at + END_OF_DIRECTORY_BYTES + tail.readUInt16LE(at + 20) === tail.length
    ) {
      end = at;
      break;
    }
  }
  if (end < 0) invalid('The archive is not a complete ZIP file.');
  if (tail.readUInt16LE(end + 20) !== 0) invalid('The archive has a comment. Remove it.');
  const count = tail.readUInt16LE(end + 10);
  const bytes = tail.readUInt32LE(end + 12);
  const start = tail.readUInt32LE(end + 16);
  if (count === 0xffff || start === 0xffffffff || bytes === 0xffffffff) invalid('ZIP64 archives are not supported.');
  if (tail.readUInt16LE(end + 4) !== 0 || count !== tail.readUInt16LE(end + 8)) {
    invalid('Split archives are not supported.');
  }
  if (count > MAX_ARCHIVE_ENTRIES) tooLarge(`The archive has more than ${MAX_ARCHIVE_ENTRIES} files.`);
  if (start + bytes !== zip.size - tail.length + end) invalid('The archive directory is damaged.');
  if (bytes > MAX_DIRECTORY_BYTES) tooLarge('The archive directory is too large.');

  const directory = await zip.read(start, bytes);
  const entries: Entry[] = [];
  const seen = new Set<string>();
  let at = 0;
  for (let index = 0; index < count; index += 1) {
    if (at + DIRECTORY_ENTRY_BYTES > bytes || directory.readUInt32LE(at) !== DIRECTORY_ENTRY) {
      invalid('The archive directory is damaged.');
    }
    const nameEnd = at + DIRECTORY_ENTRY_BYTES + directory.readUInt16LE(at + 28);
    const next = nameEnd + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32);
    if (next > bytes) invalid('The archive directory is damaged.');
    if (directory.readUInt16LE(at + 8) & 1) invalid('Encrypted archives are not supported.');
    const entry: Entry = {
      name: directory.toString('utf8', at + DIRECTORY_ENTRY_BYTES, nameEnd),
      rawName: directory.subarray(at + DIRECTORY_ENTRY_BYTES, nameEnd),
      method: directory.readUInt16LE(at + 10),
      crc: directory.readUInt32LE(at + 16),
      packed: directory.readUInt32LE(at + 20),
      unpacked: directory.readUInt32LE(at + 24),
      local: directory.readUInt32LE(at + 42),
    };
    if (isUnsafePath(entry.name)) invalid('The archive has an unsafe path. Use relative paths with "/" only.');
    if (isSymbolicLink(directory.readUInt32LE(at + 38))) invalid('The archive has a symbolic link.');
    if (seen.has(entry.name.toLowerCase())) {
      invalid('The archive has the same path twice, or two that differ only in case.');
    }
    if (entry.method !== 0 && entry.method !== 8) invalid('The archive uses a compression other than deflate.');
    seen.add(entry.name.toLowerCase());
    entries.push(entry);
    at = next;
  }
  if (at !== bytes) invalid('The archive directory is damaged.');
  return { entries, start };
}

/** Limits on what the archive says of itself, before a byte is unpacked. */
function checkDeclaredSizes(entries: Entry[], archiveBytes: number): void {
  let packed = 0;
  let unpacked = 0;
  for (const entry of entries) {
    packed += entry.packed;
    unpacked += entry.unpacked;
    if (entry.unpacked > MAX_UI5_FILE_BYTES) {
      tooLarge(`A file of the archive is larger than ${MAX_UI5_FILE_BYTES / MIB} MiB.`);
    }
    if (entry.unpacked > RATIO_FREE_BYTES && entry.unpacked > entry.packed * MAX_FILE_RATIO) {
      tooLarge(`A file of the archive unpacks to more than ${MAX_FILE_RATIO} times its size.`);
    }
  }
  if (unpacked > MAX_UNPACKED_BYTES) tooLarge(`The archive unpacks to more than ${MAX_UNPACKED_BYTES / MIB} MiB.`);
  // Files that share the same packed bytes would multiply them.
  if (packed > archiveBytes) invalid('The files of the archive overlap.');
}

/** Reads a MiB at a time: the files of an archive follow each other, and two disk reads for each would be slow. */
class ReadAhead {
  private window: Buffer = Buffer.alloc(0);
  private at = 0;

  constructor(readonly zip: TempFile) {}

  async read(position: number, length: number): Promise<Buffer> {
    if (position < this.at || position + length > this.at + this.window.length) {
      this.window = await this.zip.read(position, Math.max(length, Math.min(MIB, this.zip.size - position)));
      this.at = position;
    }
    return this.window.subarray(position - this.at, position - this.at + length);
  }
}

interface Measured {
  length: number;
  checksum: number;
}

/** Unpack one file only to compare its real size and checksum with the declared ones, which can lie. */
async function checkContent(source: ReadAhead, entry: Entry, next: number, directoryStart: number): Promise<void> {
  if (entry.local + LOCAL_FILE_BYTES > directoryStart) invalid('The archive has a missing file.');
  const header = await source.read(entry.local, LOCAL_FILE_BYTES);
  if (header.readUInt32LE(0) !== LOCAL_FILE) invalid('The archive has a missing file.');
  const nameBytes = header.readUInt16LE(26);
  const start = entry.local + LOCAL_FILE_BYTES + nameBytes + header.readUInt16LE(28);
  if (start + entry.packed > directoryStart) invalid('The archive has a missing file.');
  // A reader that trusts the local header would take another file, or another content, than the one checked here.
  const name = await source.read(entry.local + LOCAL_FILE_BYTES, nameBytes);
  if (!name.equals(entry.rawName) || header.readUInt16LE(8) !== entry.method || header.readUInt16LE(6) & 1) {
    invalid('The local header of a file does not match the archive directory.');
  }
  await checkEnd(source, entry, start + entry.packed, next, (header.readUInt16LE(6) & 8) !== 0);
  try {
    // Most files are small: a stream for each of 50,000 would take most of the time.
    const small = entry.packed <= SMALL_FILE_BYTES && entry.unpacked <= SMALL_FILE_BYTES;
    const actual = small ? await measureSmall(source, entry, start) : await measureLarge(source.zip, entry, start);
    if (actual.length === entry.unpacked && actual.checksum === entry.crc) return;
  } catch (error) {
    // zlib codes: broken, cut or longer deflate data. Anything else is a fault of the instance, not of the archive.
    if (!/^Z_|^ERR_ZLIB|^ERR_BUFFER_TOO_LARGE/.test(String((error as NodeJS.ErrnoException).code))) throw error;
  }
  invalid('A file of the archive is damaged, or has a false size.');
}

/** A file ends where the next one begins: only its own data descriptor may stand between them. */
async function checkEnd(source: ReadAhead, entry: Entry, end: number, next: number, described: boolean): Promise<void> {
  const length = next - end;
  if (length === 0 && !described) return;
  if (described && (length === 12 || length === 16)) {
    const bytes = await source.read(end, length);
    const values = bytes.subarray(length - 12);
    if (
      (length === 12 || bytes.readUInt32LE(0) === DATA_DESCRIPTOR) &&
      values.readUInt32LE(0) === entry.crc &&
      values.readUInt32LE(4) === entry.packed &&
      values.readUInt32LE(8) === entry.unpacked
    ) {
      return;
    }
  }
  invalid('The archive has bytes outside the files of its directory.');
}

async function measureSmall(source: ReadAhead, entry: Entry, start: number): Promise<Measured> {
  const packed = await source.read(start, entry.packed);
  const data = entry.method === 8 ? inflateRawSync(packed, { maxOutputLength: entry.unpacked + 1 }) : packed;
  return { length: data.length, checksum: crc32(data) };
}

async function measureLarge(zip: TempFile, entry: Entry, start: number): Promise<Measured> {
  let length = 0;
  let checksum = 0;
  const count = new Writable({
    write(chunk: Buffer, _encoding, done) {
      length += chunk.length;
      checksum = crc32(chunk, checksum);
      // Stop at the first byte too many: the limits were checked against the declared size.
      done(length > entry.unpacked ? new Ui5ArchiveError('archive_invalid', 'A file has a false size.') : null);
    },
  });
  const packed = Readable.from(zip.pieces(start, start + entry.packed), { objectMode: false });
  await (entry.method === 8 ? pipeline(packed, createInflateRaw(), count) : pipeline(packed, count));
  return { length, checksum };
}

/** Content of an archive that ARC-1 can vouch for; throws `Ui5ArchiveError` on anything else. */
export async function inspectUi5Archive(zip: TempFile): Promise<Ui5ArchiveContent> {
  const { entries, start } = await readDirectory(zip);
  checkDeclaredSizes(entries, zip.size);
  const files = entries.filter((entry) => !entry.name.endsWith('/')).map((entry) => entry.name);
  if (!files.includes('manifest.json')) {
    invalid(
      'The archive has no manifest.json at its root, so SAP cannot compare the app id. Do not zip the folder itself.',
    );
  }
  // SAP documents this file as a source of upload parameters (package, request, modes).
  if (files.some((name) => name.toLowerCase().endsWith('.ui5repositoryuploadparameters'))) {
    invalid('The archive has a .Ui5RepositoryUploadParameters file, which can change the upload. Remove it.');
  }
  // It makes SAP leave files out silently, and replaces SAP's own list: the caller approved every file.
  if (files.some((file) => file.toLowerCase().endsWith('.ui5repositoryignore'))) {
    invalid('The archive has a .Ui5RepositoryIgnore file, which hides files from the upload. Leave them out instead.');
  }
  const source = new ReadAhead(zip);
  const inOrder = [...entries].sort((a, b) => a.local - b.local);
  if (inOrder[0]?.local !== 0) invalid('The archive has bytes outside the files of its directory.');
  let turn = performance.now();
  for (const [index, entry] of inOrder.entries()) {
    await checkContent(source, entry, inOrder[index + 1]?.local ?? start, start);
    // Small files are unpacked at once and come from one read: without a pause they would stop every other call.
    if (performance.now() - turn > MAX_BLOCK_MS) {
      await setImmediate();
      turn = performance.now();
    }
  }
  const isControl = (file: string) => TYPE_LISTS.has(file.toLowerCase());
  return { files: files.filter((file) => !isControl(file)), controlFiles: files.filter(isControl) };
}
