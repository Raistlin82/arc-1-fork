import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import type { AdtRequestOptions } from './http-deadline.js';

/** A body of known length that is produced while it is sent, for requests that are never repeated. */
export interface StreamedBody {
  length: number;
  open(): AsyncIterable<Uint8Array>;
}

/** The body of one send. A streamed one declares its length: not every proxy in between takes a chunked request. */
export function wirePayload(
  method: string,
  body: string | Buffer | undefined,
  headers: Record<string, string>,
  options?: AdtRequestOptions,
): { body?: string | Buffer | Readable; duplex?: 'half' } {
  const stream = options?.streamedBody;
  // The CSRF bootstrap of the same request shares these options and has no body.
  if (!stream || method === 'GET' || method === 'HEAD') return { body };
  if (!options.noReplay) throw new Error('A streamed body cannot be sent twice: it needs noReplay.');
  headers['Content-Length'] = String(stream.length);
  return { body: Readable.from(stream.open(), { objectMode: false }), duplex: 'half' };
}

const GZIP_DATA_PREVIEW_PATHS = new Set(['/sap/bc/adt/datapreview/freestyle', '/sap/bc/adt/datapreview/ddic']);

export function prepareDataPreviewWireBody(
  enabled: boolean,
  method: string,
  path: string,
  body: string | undefined,
  headers: Record<string, string>,
): string | Buffer | undefined {
  const collectionPath = path.split(/[?#]/, 1)[0] ?? '';
  if (!enabled || method !== 'POST' || !body || !GZIP_DATA_PREVIEW_PATHS.has(collectionPath)) return body;

  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === 'content-encoding') delete headers[key];
  }
  headers['Content-Encoding'] = 'gzip';
  return gzipSync(body);
}
