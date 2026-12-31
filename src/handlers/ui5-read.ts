/** SAPRead format="structured" for deployed UI5 apps: exact file bytes and service state (ADR-0019). */
import { createHash } from 'node:crypto';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { readBspExact } from '../adt/bsp-file.js';
import { resolveBspNameAndPath } from '../adt/bsp-path.js';
import type { AdtClient } from '../adt/client.js';
import { AdtResponseLimitError } from '../adt/errors.js';
import { checkOperation, OperationType } from '../adt/safety.js';
import { TempFile } from '../adt/temp-file.js';
import { MAX_UI5_FILE_BYTES } from '../adt/ui5-archive.js';
import { readUi5AppState, Ui5ServiceError } from '../adt/ui5-repository.js';
import { logger } from '../server/logger.js';
import type { ServerConfig } from '../server/types.js';
import { errorResult, type ToolResult, textResult, toolJson } from './shared.js';
import { causeOf } from './ui5-refusal.js';
import { MAX_PART_BYTES, type Transfer, TransferBusy, TransferPlace, transferOwner } from './ui5-transfer.js';

const SERVICE_STATE = {
  service_inactive: 'inactive',
  path_closed: 'path_closed',
  not_authorized: 'not_authorized',
  service_unclear: 'unknown',
} as const;

const LOST_ANSWER_MS = 2 * 60_000;

interface Download {
  app: string;
  path: string;
  sha256: string;
  contentType: string;
}

const storageFailure = (error: unknown): void =>
  logger.error('UI5 file read: the temporary file failed', { cause: causeOf(error) });

/** Files too large for one answer. Not the place of deployments: a reader must not stop them. */
export const downloadPlace = new TransferPlace<Download>(storageFailure);

const failed = (code: string, message: string, fields = {}): ToolResult =>
  errorResult(toolJson({ kind: 'error', code, message, ...fields }));

async function partAnswer(download: Transfer<Download>, offset: number, length = MAX_PART_BYTES): Promise<ToolResult> {
  const { file, data } = download;
  if (offset >= file.size) return failed('invalid_request', `"offset" must be below ${file.size}.`);
  const bytes = await file.read(offset, Math.min(length, MAX_PART_BYTES, file.size - offset));
  const next = offset + bytes.length;
  if (next === file.size) download.finished = true;
  return textResult(
    toolJson({
      kind: 'file_part',
      ...data,
      size: file.size,
      downloadId: download.id,
      offset,
      length: bytes.length,
      partSha256: createHash('sha256').update(bytes).digest('hex'),
      nextOffset: next < file.size ? next : null,
      expiresInSeconds: downloadPlace.expiresInSeconds(download),
      contentBase64: bytes.toString('base64'),
    }),
  );
}

function readFailure(error: unknown): ToolResult {
  if (error instanceof TransferBusy) {
    return failed('busy', 'Another caller or job is reading a large file. Try again later.', {
      retryAfterSeconds: error.retryAfterSeconds,
    });
  }
  if (error instanceof AdtResponseLimitError) {
    return failed(
      'file_too_large',
      `The file is larger than ${MAX_UI5_FILE_BYTES / 1024 / 1024} MiB. Nothing was returned.`,
    );
  }
  // Codes of the file system (ENOSPC, EIO…): a failure of this server, not of SAP.
  if (/^E[A-Z]+$/.test(causeOf(error)) && (error as NodeJS.ErrnoException).syscall) {
    storageFailure(error);
    return failed('download_failed', 'The server could not use its temporary file.', { cause: causeOf(error) });
  }
  throw error;
}

export async function readBspStructured(
  client: AdtClient,
  name: string,
  args: Record<string, unknown>,
  config: ServerConfig | undefined,
  auth: AuthInfo | undefined,
): Promise<ToolResult> {
  if (!name) return errorResult('BSP with format="structured" requires name.');
  const include = args.include as string | undefined;
  const { appName, path } = resolveBspNameAndPath(name, include);
  const owner = transferOwner(config, auth);
  let leave: (() => void) | undefined;
  try {
    if (args.downloadId) {
      checkOperation(client.safety, OperationType.Read, 'GetBSPExactContent');
      leave = downloadPlace.enter(owner);
      const download = downloadPlace.find(String(args.downloadId), owner);
      if (!download || download.data.app !== appName.toUpperCase() || download.data.path !== (path ?? '')) {
        return failed(
          'download_not_found',
          'This server does not have this file: the time is over, it belongs to another caller or path, or the call ' +
            'reached another instance of the application. Read the file again from the start.',
        );
      }
      return await partAnswer(download, Number(args.offset ?? 0), args.length as number | undefined);
    }
    const result = await readBspExact(client.http, client.safety, appName, path, () => {
      // Before the disk is used, not after: a second caller is told at once.
      leave = downloadPlace.enter(owner);
      // Two jobs can share one credential. After two quiet minutes the id was probably lost with its answer.
      const held = downloadPlace.heldFor(owner);
      if (held && Date.now() - held.usedAt < LOST_ANSWER_MS) throw new TransferBusy('Another file is being read.');
      return TempFile.create();
    });
    if (result.kind === 'folder') return textResult(toolJson(result));
    const { content, ...file } = result;
    if (Buffer.isBuffer(content)) return textResult(toolJson({ ...file, contentBase64: content.toString('base64') }));
    const { app, sha256, contentType } = result;
    return await partAnswer(
      await downloadPlace.hold(owner, content, { app, path: result.path, sha256, contentType }),
      0,
    );
  } catch (error) {
    return readFailure(error);
  } finally {
    leave?.();
  }
}

export async function readUi5DeployState(client: AdtClient, name: string): Promise<ToolResult> {
  if (!name) return errorResult('BSP_DEPLOY requires a name parameter (e.g., name="ZAPP_BOOKING").');
  try {
    const state = await readUi5AppState(client.http, client.safety, name.trim().toUpperCase());
    return textResult(toolJson({ service: 'active', ...state }));
  } catch (error) {
    if (!(error instanceof Ui5ServiceError)) throw error;
    return textResult(
      toolJson({
        service: SERVICE_STATE[error.code],
        app: 'unknown',
        code: error.code,
        status: error.status,
        message: error.message,
      }),
    );
  }
}
