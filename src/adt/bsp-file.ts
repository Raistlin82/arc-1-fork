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
import type { AdtHttpClient } from './http.js';
import { checkOperation, OperationType, type SafetyConfig } from './safety.js';
import type { BspFileNode } from './types.js';
import { parseBspFolderListing } from './xml-parser.js';

export const MAX_BSP_FILE_BYTES = 16 * 1024 * 1024;

export type BspExactContent =
  | { kind: 'folder'; app: string; path: string; entries: BspFileNode[] }
  | {
      kind: 'file';
      app: string;
      path: string;
      size: number;
      sha256: string;
      contentType: string;
      contentBase64: string;
    };

/** Markers of SAP logon pages. `sap-ui-bootstrap` is not one: every UI5 index.html has it. */
const LOGON_PAGE = /sap-system-login|sapsystemlogin|name=["']sap-password["']|id=["']logonform["']/i;

export async function readBspExact(
  http: AdtHttpClient,
  safety: SafetyConfig,
  appName: string,
  path?: string,
): Promise<BspExactContent> {
  checkOperation(safety, OperationType.Read, 'GetBSPExactContent');
  const app = appName.toUpperCase();
  const resp = await http.get(
    bspContentPath(app, path),
    { Accept: '*/*' },
    {
      binaryBody: true,
      // Also selects the byte-preserving route through the Connectivity proxy.
      responseBudget: new DataResponseBudget(MAX_BSP_FILE_BYTES, 'bsp-file'),
      // Not a path on purpose: the transport takes any HTML document under /sap/bc/adt for a logon page,
      // and an app's own index.html is one. The logon check for this read is the one below.
      auditPath: 'ui5-bsp-file',
    },
  );
  const contentType = resp.headers['content-type'] ?? '';
  const bytes = Buffer.from(resp.body, 'latin1');
  if (contentType.toLowerCase().startsWith('application/atom+xml')) {
    return { kind: 'folder', app, path: path ?? '', entries: parseBspFolderListing(bytes.toString('utf8'), app) };
  }
  if (contentType.toLowerCase().startsWith('text/html') && LOGON_PAGE.test(resp.body)) {
    throw new AdtError('SAP answered with a logon page instead of the file. Nothing was read.');
  }
  return {
    kind: 'file',
    app,
    path: path ?? '',
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    contentType,
    contentBase64: bytes.toString('base64'),
  };
}
