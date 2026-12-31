/**
 * SAPRead type=CHANGED_AT: when an object was last changed, from the adtcore attributes of its ADT
 * object document (one GET, no source). Read-only.
 */
import { documentOf } from './expected-document.js';
import type { AdtHttpClient } from './http.js';
import type { AdtRequestOptions } from './http-deadline.js';
import { canonicalAdtObjectUri } from './path-safety.js';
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

/**
 * The latest of two adtcore timestamps (ISO 8601); the text one when a date does not parse, the other when one is empty.
 */
function latest(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return b > a ? b : a;
  return tb > ta ? b : a;
}

/**
 * The adtcore change attributes of an ADT object document, whatever its root element. A class lists its parts
 * (class:include: main, definitions, implementations, macros, testclasses) with their own changedAt: the latest of the
 * root and of its parts is given, so that a change of a local part alone moves the date; a part that is inactive makes
 * the version "inactive".
 */
export function parseObjectChangeInfo(xml: string): ObjectChangeInfo {
  const parsed = parseXml(xml);
  const rootKey = Object.keys(parsed).find(
    (key) => !key.startsWith('?') && parsed[key] && typeof parsed[key] === 'object',
  );
  const root = (rootKey ? parsed[rootKey] : {}) as Record<string, unknown>;
  const str = (attr: string): string => (root[attr] == null ? '' : String(root[attr]));
  const includes = root.include == null ? [] : Array.isArray(root.include) ? root.include : [root.include];
  let changedAt = str('@_changedAt');
  let version = str('@_version');
  for (const include of includes) {
    if (!include || typeof include !== 'object') continue;
    const part = include as Record<string, unknown>;
    if (part['@_changedAt'] != null) changedAt = latest(changedAt, String(part['@_changedAt']));
    // a part saved and not activated: the class is not given as active (its date may be the one of the save)
    if (String(part['@_version'] ?? '') === 'inactive') version = 'inactive';
  }
  return {
    name: str('@_name'),
    type: str('@_type'),
    changedAt,
    changedBy: str('@_changedBy'),
    version,
    ...(root['@_abapLanguageVersion'] == null ? {} : { abapLanguageVersion: str('@_abapLanguageVersion') }),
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
  const canonicalUrl = canonicalAdtObjectUri(objectUrl);
  if (!canonicalUrl || canonicalUrl.includes('?')) {
    throw new Error('CHANGED_AT needs a host-relative ADT object URL under /sap/bc/adt/.');
  }
  const resp = await http.get(canonicalUrl, undefined, request);
  return parseObjectChangeInfo(documentOf(resp.body, 'ADT object document'));
}
