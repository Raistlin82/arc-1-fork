/** SAPManage upload_ui5: the archive of a UI5 app in parts, on a temporary file of this instance (ADR-0019). */
import { createHash, type Hash } from 'node:crypto';
import type { AdtClient } from '../adt/client.js';
import { TempFile } from '../adt/temp-file.js';
import {
  inspectUi5Archive,
  MAX_INLINE_ARCHIVE_BYTES,
  MAX_UI5_ARCHIVE_BYTES,
  type Ui5ArchiveContent,
  Ui5ArchiveError,
} from '../adt/ui5-archive.js';
import { logger } from '../server/logger.js';
import type { ServerConfig } from '../server/types.js';
import {
  appAndPackage,
  causeOf,
  checkAllowedPackage,
  checkSwitches,
  decodeBase64,
  type Fields,
  invalid,
  onlyArgs,
  Refusal,
  sha256Arg,
  textArg,
} from './ui5-refusal.js';
import { MAX_PART_BYTES, type Transfer, TransferBusy, TransferPlace } from './ui5-transfer.js';

interface Upload {
  app: string;
  package: string;
  size: number;
  sha256: string;
  hash: Hash;
  /** Files of the checked archive; absent until the last part. */
  content?: Ui5ArchiveContent;
}

/** An archive ready to be sent. */
export interface Ui5Archive extends Ui5ArchiveContent {
  file: TempFile;
}

const storageFailure = (error: unknown): void =>
  logger.error('UI5 deployment: the temporary file failed', { cause: causeOf(error) });

/** Uploads, checks, deployments and removals share it: one at a time on this instance. */
export const deployPlace = new TransferPlace<Upload>(storageFailure);

/** Errors of the disk become one refusal; the others keep their meaning. */
async function onDisk<R>(work: () => Promise<R>): Promise<R> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Ui5ArchiveError || error instanceof Refusal) throw error;
    storageFailure(error);
    throw new Refusal('upload_failed', 'The server could not use its temporary file. Nothing was sent to SAP.', {
      cause: causeOf(error),
    });
  }
}

function findUpload(id: string, owner: string): Transfer<Upload> {
  const upload = deployPlace.find(id, owner);
  if (upload) return upload;
  throw new Refusal(
    'upload_not_found',
    'This server does not have the upload: it ended, it belongs to another caller, or the call reached another ' +
      'instance of the application. Start again; if it happens at every upload, the application needs one instance only.',
  );
}

function readPart(args: Fields): { offset: number; bytes: Buffer } {
  const { offset } = args;
  if (typeof offset !== 'number') invalid('"offset" is required: 0, then the "received" of the last answer.');
  const expected = sha256Arg(args, 'chunkSha256', 'the decoded part');
  const bad = (message: string): never => {
    throw new Refusal('chunk_invalid', message);
  };
  const text = typeof args.chunk === 'string' ? args.chunk : invalid('"chunk" is required.');
  if (text.length > Math.ceil(MAX_PART_BYTES / 3) * 4) bad(`A part is at most ${MAX_PART_BYTES} bytes.`);
  const bytes = decodeBase64(text) ?? bad('The part is not base64.');
  if (bytes.length === 0) bad('The part is empty.');
  if (createHash('sha256').update(bytes).digest('hex') !== expected) bad('The part is not the one of "chunkSha256".');
  return { offset: offset as number, bytes };
}

function progress(upload: Transfer<Upload>): Fields {
  const { app, size, content } = upload.data;
  return {
    app,
    outcome: content ? 'uploaded' : 'uploading',
    changed: 'no',
    code: 'ok',
    message: content ? 'The archive is complete and checked. Nothing was sent to SAP.' : 'Send the next part.',
    sent: false,
    uploadId: upload.id,
    received: upload.file.size,
    archiveSize: size,
    maxChunkBytes: MAX_PART_BYTES,
    expiresInSeconds: deployPlace.expiresInSeconds(upload),
  };
}

async function addPart(upload: Transfer<Upload>, offset: number, bytes: Buffer): Promise<Fields> {
  const { file, data } = upload;
  // The id too: a first part that goes on with an open upload does not know it.
  const where = { uploadId: upload.id, received: file.size };
  if (offset + bytes.length > data.size) {
    throw new Refusal('chunk_invalid', 'The part goes past "archiveSize".', where);
  }
  if (offset === file.size) {
    await onDisk(() => file.append(bytes));
    data.hash.update(bytes);
  } else if (offset + bytes.length > file.size) {
    throw new Refusal('upload_out_of_order', `Go on from ${file.size}.`, where);
  } else if (!(await onDisk(() => file.read(offset, bytes.length))).equals(bytes)) {
    // The caller repeats a part when it lost the answer; another content there is a mistake.
    throw new Refusal('chunk_invalid', 'Another part was already received at this offset.', where);
  }
  if (file.size === data.size && !data.content) {
    try {
      if (data.hash.copy().digest('hex') !== data.sha256) {
        throw new Ui5ArchiveError('archive_hash_mismatch', 'The archive is not the one of "archiveSha256".');
      }
      data.content = await onDisk(() => inspectUi5Archive(file));
    } catch (error) {
      // A wrong archive stays wrong. After a disk error the caller may repeat the last part.
      if (error instanceof Ui5ArchiveError) await deployPlace.drop();
      throw error;
    }
  }
  return progress(upload);
}

export async function uploadPart(
  client: AdtClient,
  config: ServerConfig,
  args: Fields,
  owner: string,
): Promise<Fields> {
  checkSwitches(client, config, 'upload_ui5');
  const id = textArg(args, 'uploadId');
  if (id && args.archiveSize === undefined) {
    onlyArgs('upload_ui5', args, ['uploadId', 'offset', 'chunk', 'chunkSha256']);
    const { offset, bytes } = readPart(args);
    return deployPlace.run(owner, async () => addPart(findUpload(id, owner), offset, bytes));
  }
  onlyArgs('upload_ui5', args, [
    ...['name', 'package', 'archiveSize', 'archiveSha256', 'uploadId'],
    ...['offset', 'chunk', 'chunkSha256'],
  ]);
  const target = appAndPackage(args);
  const sha256 = sha256Arg(args, 'archiveSha256', 'the whole ZIP');
  const size = typeof args.archiveSize === 'number' ? args.archiveSize : invalid('"archiveSize" is required.');
  if (size > MAX_UI5_ARCHIVE_BYTES) throw tooLarge(MAX_UI5_ARCHIVE_BYTES);
  const { offset, bytes } = readPart(args);
  if (offset !== 0) invalid('The first part has "offset" 0; the next ones need "uploadId".');
  return deployPlace.run(owner, async () => {
    await checkAllowedPackage(client, target.package);
    // Two jobs can share one API key: only the same archive goes on, and only the id of the old upload replaces it.
    const held = id ? undefined : deployPlace.heldFor(owner);
    if (held) {
      const { data } = held;
      const same = data.sha256 === sha256 && data.app === target.app && data.package === target.package;
      if (!same || data.size !== size) throw new TransferBusy('This caller already has another upload open.');
      return addPart(findUpload(held.id, owner), offset, bytes);
    }
    if (id) findUpload(id, owner);
    const file = await onDisk(() => TempFile.create());
    const upload = await deployPlace.hold(owner, file, { ...target, size, sha256, hash: createHash('sha256') });
    try {
      return await addPart(upload, offset, bytes);
    } catch (error) {
      // Its id was never told to the caller.
      await deployPlace.drop();
      throw error;
    }
  });
}

function tooLarge(limit: number): Ui5ArchiveError {
  return new Ui5ArchiveError('archive_too_large', `The archive is larger than ${limit / 1024 / 1024} MiB.`);
}

/** The archive of a check or a deployment, from an upload or from the call itself. Runs inside `deployPlace`. */
export async function openArchive(
  args: Fields,
  target: { app: string; package: string },
  owner: string,
): Promise<Ui5Archive & { inline: boolean }> {
  const sha256 = sha256Arg(args, 'archiveSha256', 'the ZIP');
  const mismatch = () => new Ui5ArchiveError('archive_hash_mismatch', 'The archive is not the one of "archiveSha256".');
  const id = textArg(args, 'uploadId');
  if (id) {
    const { file, data } = findUpload(id, owner);
    if (!data.content) {
      throw new Refusal('upload_incomplete', 'The upload is not complete.', { received: file.size });
    }
    if (data.app !== target.app || data.package !== target.package) {
      invalid('The archive was uploaded for another "name" or "package".');
    }
    if (data.sha256 !== sha256) throw mismatch();
    return { file, ...data.content, inline: false };
  }
  const text = args.archive as string;
  if (text.length > Math.ceil(MAX_INLINE_ARCHIVE_BYTES / 3) * 4) throw tooLarge(MAX_INLINE_ARCHIVE_BYTES);
  const bytes = decodeBase64(text);
  if (!bytes) throw new Ui5ArchiveError('archive_invalid', 'The archive is not base64.');
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw mismatch();
  const file = await onDisk(() => TempFile.create());
  try {
    await onDisk(() => file.append(bytes));
    return { file, ...(await onDisk(() => inspectUi5Archive(file))), inline: true };
  } catch (error) {
    await closeInline(file);
    throw error;
  }
}

export async function closeInline(file: TempFile): Promise<void> {
  try {
    await file.close();
  } catch (error) {
    storageFailure(error);
  }
}
