/**
 * SAPRead type=CHANGED_AT: when an object was last changed, from the adtcore attributes of its ADT
 * object document (one GET, no source). Read-only.
 */
import type { AdtHttpClient } from './http.js';
import type { AdtRequestOptions } from './http-deadline.js';
import { checkOperation, OperationType, type SafetyConfig } from './safety.js';
import type { ObjectChangeInfo } from './types.js';
import { parseXml } from './xml-parser.js';

/** The types CHANGED_AT reads; FUNC is not covered (its URL needs the function group). */
export const CHANGED_AT_TYPES: ReadonlySet<string> = new Set([
  'CLAS',
  'INTF',
  'PROG',
  'INCL',
  'FUGR',
  'DDLS',
  'DCLS',
  'DDLX',
  'BDEF',
  'SRVD',
  'TABL',
  'DTEL',
  'DOMA',
]);

/** The adtcore change attributes of an ADT object document, whatever its root element. */
export function parseObjectChangeInfo(xml: string): ObjectChangeInfo {
  const parsed = parseXml(xml);
  const rootKey = Object.keys(parsed).find(
    (key) => !key.startsWith('?') && parsed[key] && typeof parsed[key] === 'object',
  );
  const root = (rootKey ? parsed[rootKey] : {}) as Record<string, unknown>;
  const str = (attr: string): string => (root[attr] == null ? '' : String(root[attr]));
  return {
    name: str('@_name'),
    type: str('@_type'),
    changedAt: str('@_changedAt'),
    changedBy: str('@_changedBy'),
    version: str('@_version'),
  };
}

/** Read the change attributes of the object at `objectUrl` (host-relative, under /sap/bc/adt/). */
export async function readObjectChangeInfo(
  http: AdtHttpClient,
  safety: SafetyConfig,
  objectUrl: string,
  request?: AdtRequestOptions,
): Promise<ObjectChangeInfo> {
  checkOperation(safety, OperationType.Read, 'GetObjectChangeInfo');
  if (!objectUrl.startsWith('/sap/bc/adt/') || objectUrl.includes('..') || /[?#]/.test(objectUrl)) {
    throw new Error('CHANGED_AT needs a host-relative ADT object URL under /sap/bc/adt/.');
  }
  const resp = await http.get(objectUrl, undefined, request);
  return parseObjectChangeInfo(resp.body);
}
