/**
 * Checks on a ready UI5 app archive before it is sent to SAP (ADR-0019).
 *
 * Reads the ZIP directory only: nothing is unpacked. SAP decides what the files contain; ARC-1 only
 * refuses an archive that is damaged, unsafe or able to change the upload behind the caller's back.
 */

import { createHash } from 'node:crypto';

/** In base64 plus the JSON envelope this still fits the 16 MiB maximum of an MCP request. */
export const MAX_UI5_ARCHIVE_BYTES = 11 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 10_000;
const MIB = 1024 * 1024;
const MAX_UNPACKED_BYTES = 500 * MIB;
const MAX_UNPACKED_FILE_BYTES = 100 * MIB;
/** Minified text rarely packs better than 20 to 1; a file of zeros reaches 1,000 to 1. */
const MAX_FILE_RATIO = 200;
const RATIO_FREE_BYTES = MIB;

/** SAP reads these at the root of the archive to recognise more file types; it does not say whether it keeps them. */
const TYPE_LISTS = new Set(['.ui5repositorytextfiles', '.ui5repositorybinaryfiles']);

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_FILE = 0x04034b50;
const END_OF_DIRECTORY_BYTES = 22;
const DIRECTORY_ENTRY_BYTES = 46;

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

export interface Ui5Archive {
  /** Canonical base64 of the exact bytes whose hash was checked. */
  base64: string;
  /** Paths of the app's files, without folders and control files. */
  files: string[];
  controlFiles: string[];
}

function invalid(message: string): never {
  throw new Ui5ArchiveError('archive_invalid', message);
}

function tooLarge(message: string): never {
  throw new Ui5ArchiveError('archive_too_large', message);
}

/** On what the archive says of itself: SAP unpacks it, ARC-1 does not. */
function checkUnpackedSize(packed: number, unpacked: number): void {
  if (unpacked > MAX_UNPACKED_FILE_BYTES) {
    tooLarge(`A file of the archive is larger than ${MAX_UNPACKED_FILE_BYTES / MIB} MiB.`);
  }
  if (unpacked > RATIO_FREE_BYTES && unpacked > packed * MAX_FILE_RATIO) {
    tooLarge(`A file of the archive unpacks to more than ${MAX_FILE_RATIO} times its size.`);
  }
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

/** File names from the ZIP central directory; throws on anything ARC-1 cannot vouch for. */
export function listArchiveFiles(zip: Buffer): string[] {
  let end = -1;
  // The end record is last; only its own comment (at most 64 KiB) may follow it.
  for (let at = zip.length - END_OF_DIRECTORY_BYTES; at >= 0 && at >= zip.length - 65_557; at -= 1) {
    if (
      zip.readUInt32LE(at) === END_OF_DIRECTORY &&
      at + END_OF_DIRECTORY_BYTES + zip.readUInt16LE(at + 20) === zip.length
    ) {
      end = at;
      break;
    }
  }
  if (end < 0) invalid('The archive is not a complete ZIP file.');
  const count = zip.readUInt16LE(end + 10);
  const size = zip.readUInt32LE(end + 12);
  const start = zip.readUInt32LE(end + 16);
  if (count === 0xffff || start === 0xffffffff || size === 0xffffffff) invalid('ZIP64 archives are not supported.');
  if (zip.readUInt16LE(end + 4) !== 0 || count !== zip.readUInt16LE(end + 8))
    invalid('Split archives are not supported.');
  if (count > MAX_ARCHIVE_ENTRIES) tooLarge(`The archive has more than ${MAX_ARCHIVE_ENTRIES} entries.`);
  if (start + size !== end) invalid('The archive directory is damaged.');

  const seen = new Set<string>();
  const files: string[] = [];
  let unpacked = 0;
  let at = start;
  for (let index = 0; index < count; index += 1) {
    if (at + DIRECTORY_ENTRY_BYTES > end || zip.readUInt32LE(at) !== DIRECTORY_ENTRY) {
      invalid('The archive directory is damaged.');
    }
    const nameLength = zip.readUInt16LE(at + 28);
    const next = at + DIRECTORY_ENTRY_BYTES + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    if (next > end) invalid('The archive directory is damaged.');
    if (zip.readUInt16LE(at + 8) & 1) invalid('Encrypted archives are not supported.');
    const name = zip.toString('utf8', at + DIRECTORY_ENTRY_BYTES, at + DIRECTORY_ENTRY_BYTES + nameLength);
    if (isUnsafePath(name)) invalid('The archive has an unsafe path. Use relative paths with "/" only.');
    const local = zip.readUInt32LE(at + 42);
    if (local + 4 > start || zip.readUInt32LE(local) !== LOCAL_FILE) invalid('The archive has a missing file.');
    if (isSymbolicLink(zip.readUInt32LE(at + 38))) invalid('The archive has a symbolic link.');
    checkUnpackedSize(zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24));
    unpacked += zip.readUInt32LE(at + 24);
    if (seen.has(name.toLowerCase())) invalid('The archive has the same path twice, or two that differ only in case.');
    seen.add(name.toLowerCase());
    if (!name.endsWith('/')) files.push(name);
    at = next;
  }
  if (at !== end) invalid('The archive directory is damaged.');
  if (unpacked > MAX_UNPACKED_BYTES) tooLarge(`The archive unpacks to more than ${MAX_UNPACKED_BYTES / MIB} MiB.`);
  return files;
}

/** Decode and check an archive against the hash the caller approved. */
export function readUi5Archive(base64: string, sha256: string): Ui5Archive {
  // Length first: an oversized argument is refused before it is scanned or decoded.
  if (base64.length > Math.ceil(MAX_UI5_ARCHIVE_BYTES / 3) * 4) {
    throw new Ui5ArchiveError(
      'archive_too_large',
      `The archive is larger than ${MAX_UI5_ARCHIVE_BYTES / 1024 / 1024} MiB. Deliver this app another way.`,
    );
  }
  if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) invalid('"archive" is not base64.');
  const zip = Buffer.from(base64, 'base64');
  if (zip.length > MAX_UI5_ARCHIVE_BYTES) {
    throw new Ui5ArchiveError(
      'archive_too_large',
      `The archive is larger than ${MAX_UI5_ARCHIVE_BYTES / 1024 / 1024} MiB. Deliver this app another way.`,
    );
  }
  if (createHash('sha256').update(zip).digest('hex') !== sha256.toLowerCase()) {
    throw new Ui5ArchiveError('archive_hash_mismatch', 'The archive is not the one described by "archiveSha256".');
  }
  const files = listArchiveFiles(zip);
  if (!files.includes('manifest.json')) {
    invalid(
      'The archive has no manifest.json at its root, so SAP cannot compare the app id. Do not zip the folder itself.',
    );
  }
  // SAP documents this file as a source of upload parameters (package, request, modes).
  if (files.some((file) => file.toLowerCase().endsWith('.ui5repositoryuploadparameters'))) {
    invalid('The archive has a .Ui5RepositoryUploadParameters file, which can change the upload. Remove it.');
  }
  // It makes SAP leave files out silently, and replaces SAP's own list: the caller approved every file.
  if (files.some((file) => file.toLowerCase().endsWith('.ui5repositoryignore'))) {
    invalid('The archive has a .Ui5RepositoryIgnore file, which hides files from the upload. Leave them out instead.');
  }
  const isControl = (file: string) => TYPE_LISTS.has(file.toLowerCase());
  return {
    base64: zip.toString('base64'),
    files: files.filter((file) => !isControl(file)),
    controlFiles: files.filter(isControl),
  };
}
