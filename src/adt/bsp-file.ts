/**
 * Exact bytes of one file of a deployed UI5 app, from the same ADT file store path as the text read.
 *
 * `BspPathContent` decodes text and alters binaries. Here nothing is decoded: the caller gets the bytes
 * SAP sent, with their hash. Never read the BSP pages instead: SAP stores text there altered.
 */

import { createHash } from 'node:crypto';
import { bspContentPath } from './bsp-path.js';
import { DataResponseBudget } from './data-result-context.js';
import { AdtError } from './errors.js';
import { documentOf, MissingDocumentError } from './expected-document.js';
import type { AdtHttpClient } from './http.js';
import { checkOperation, OperationType, type SafetyConfig } from './safety.js';
import { TempFile } from './temp-file.js';
import type { BspFileNode } from './types.js';
import { MAX_UI5_FILE_BYTES } from './ui5-archive.js';
import { parseBspFolderListing } from './xml-parser.js';

/** Up to here a file is returned at once and stays in memory; a larger one goes through a temporary file. */
export const MAX_WHOLE_FILE_BYTES = 16 * 1024 * 1024;

export type BspExactContent =
  | { kind: 'folder'; app: string; path: string; entries: BspFileNode[] }
  | {
      kind: 'file';
      app: string;
      path: string;
      size: number;
      sha256: string;
      contentType: string;
      /** The whole content, or the temporary file of a large one: whoever receives it closes it. */
      content: Buffer | TempFile;
    };

/**
 * Markers of logon pages: SAP's own, SAML forms and identity providers. `sap-ui-bootstrap` is not one: every
 * UI5 index.html has it.
 */
const LOGON_PAGE =
  /sap-system-login|sapsystemlogin|name=["']sap-password["']|id=["']logonform["']|logon error message|name=["']SAML(?:Request|Response)["']|action=["'][^"']*\/saml2?\/|name=["']j_(?:username|password)["']/i;

/** Why an HTML answer cannot be taken for the requested file; `undefined` when it can. */
function notTheFile(path: string, html: string): string | undefined {
  if (!/\.html?$/i.test(path)) return 'a web page instead of the file';
  if (html.trim() === '') return 'an empty page, which can also be a failed logon';
  return LOGON_PAGE.test(html) ? 'a logon page instead of the file' : undefined;
}

/** Keeps a small body in memory and moves a large one to disk as it arrives. */
class BodyCollector {
  private chunks: Uint8Array[] = [];
  private buffered = 0;
  private readonly hash = createHash('sha256');
  file?: TempFile;
  size = 0;
  /** Why the content could not be stored: the transport would report it as a network error. */
  failure?: unknown;

  constructor(private readonly openLarge: () => Promise<TempFile>) {}

  readonly add = async (bytes: Uint8Array): Promise<void> => {
    try {
      await this.store(bytes);
    } catch (error) {
      this.failure = error;
      throw error;
    }
  };

  private async store(bytes: Uint8Array): Promise<void> {
    this.hash.update(bytes);
    this.size += bytes.length;
    this.chunks.push(bytes);
    this.buffered += bytes.length;
    if (!this.file && this.size > MAX_WHOLE_FILE_BYTES) this.file = await this.openLarge();
    // One write per MiB instead of one per network chunk.
    if (this.file && this.buffered >= 1024 * 1024) await this.flush();
  }

  private async flush(): Promise<void> {
    await this.file?.append(Buffer.concat(this.chunks));
    this.chunks = [];
    this.buffered = 0;
  }

  async finish(): Promise<{ sha256: string; content: Buffer | TempFile }> {
    const sha256 = this.hash.digest('hex');
    if (!this.file) return { sha256, content: Buffer.concat(this.chunks) };
    await this.flush();
    return { sha256, content: this.file };
  }
}

export async function readBspExact(
  http: AdtHttpClient,
  safety: SafetyConfig,
  appName: string,
  path?: string,
  openLarge: () => Promise<TempFile> = () => TempFile.create(),
): Promise<BspExactContent> {
  checkOperation(safety, OperationType.Read, 'GetBSPExactContent');
  const app = appName.toUpperCase();
  const body = new BodyCollector(openLarge);
  try {
    const resp = await http.get(
      bspContentPath(app, path),
      { Accept: '*/*' },
      {
        bodySink: body.add,
        // Also selects the byte-preserving route through the Connectivity proxy.
        responseBudget: new DataResponseBudget(MAX_UI5_FILE_BYTES, 'bsp-file'),
        fetchTimeoutMs: 5 * 60_000,
        // Not a path on purpose: the transport takes any HTML document under /sap/bc/adt for a logon page,
        // and an app's own index.html is one. The logon check for this read is the one below.
        auditPath: 'ui5-bsp-file',
      },
    );
    const contentType = resp.headers['content-type'] ?? '';
    const { sha256, content } = await body.finish();
    const folder = contentType.toLowerCase().startsWith('application/atom+xml');
    if (folder && !Buffer.isBuffer(content)) throw new AdtError('The folder listing of SAP is too large to be read.');
    if (folder && Buffer.isBuffer(content)) {
      return {
        kind: 'folder',
        app,
        path: path ?? '',
        entries: parseBspFolderListing(documentOf(content.toString('utf8'), 'folder listing', 'feed'), app),
      };
    }
    // The app itself is a folder: anything else is not its content, whatever its type.
    if (!path) throw new MissingDocumentError('folder listing', undefined);
    if (contentType.toLowerCase().startsWith('text/html')) {
      // A logon page is small: only the start of a file that had to go to disk is looked at.
      const start = Buffer.isBuffer(content) ? content : await content.read(0, 64 * 1024);
      const problem = notTheFile(path ?? '', start.toString('latin1'));
      if (problem) throw new AdtError(`SAP answered with ${problem}. Nothing was read.`);
    }
    return { kind: 'file', app, path: path ?? '', size: body.size, sha256, contentType, content };
  } catch (error) {
    await body.file?.close();
    throw body.failure ?? error;
  }
}
