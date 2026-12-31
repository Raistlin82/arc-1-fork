/**
 * OData client for SAP ABAP Repository Service (UI5 app deployment).
 *
 * Queries deployed BSP/UI5 apps via `/sap/opu/odata/UI5/ABAP_REPOSITORY_SRV`.
 * This is the same OData V2 service used by SAP Business Application Studio
 * and @sap-ux/deploy-tooling for UI5 app deployment.
 */

import { AdtApiError, classifySapDomainError } from './errors.js';
import type { AdtHttpClient, AdtResponse } from './http.js';
import type { AdtRequestOptions } from './http-deadline.js';
import type { StreamedBody } from './http-wire-body.js';
import { checkOperation, checkUi5Deploy, OperationType, type SafetyConfig } from './safety.js';
import type { TempFile } from './temp-file.js';
import type { BspDeployInfo } from './types.js';
import { escapeXmlAttr } from './xml-parser.js';

/** Base path for the ABAP Repository OData Service */
export const SERVICE_PATH = '/sap/opu/odata/UI5/ABAP_REPOSITORY_SRV';

/**
 * Get metadata for a deployed BSP/UI5 app.
 *
 * @returns App info, or undefined if the app does not exist (404).
 */
export async function getAppInfo(
  http: AdtHttpClient,
  safety: SafetyConfig,
  appName: string,
): Promise<BspDeployInfo | undefined> {
  checkOperation(safety, OperationType.Read, 'GetBSPDeployInfo');

  const path = `${SERVICE_PATH}/Repositories('${encodeURIComponent(appName)}')?$format=json`;
  let resp: AdtResponse;
  try {
    resp = await http.get(path, {
      Accept: 'application/json',
    });
  } catch (err) {
    if (err instanceof AdtApiError && err.statusCode === 404) {
      return undefined;
    }
    throw err;
  }

  const data = JSON.parse(resp.body);
  const d = data.d;
  if (!d) throw new Error('Unexpected OData response: missing "d" property');
  return {
    name: d.Name ?? '',
    package: d.Package ?? '',
    description: d.Description ?? '',
    info: d.Info ?? '',
  };
}

// ─── Service and app state ──────────────────────────────────────────

export type Ui5ServiceCode = 'service_inactive' | 'path_closed' | 'not_authorized' | 'service_unclear';

/** Read before or around a write; short, so that the write keeps most of the caller's time. */
export const UI5_READ_OPTIONS: AdtRequestOptions = { fetchTimeoutMs: 60_000 };

/** The repository service did not give an answer about the app. A 404 is one of these, unless it is the app's own. */
export class Ui5ServiceError extends Error {
  constructor(
    readonly code: Ui5ServiceCode,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'Ui5ServiceError';
  }
}

/** `absentMayBeStale`: SAP did not say that its 404 is fresh, so it may repeat an older one, also on a first read. */
export type Ui5AppState = { app: 'present'; info: BspDeployInfo } | { app: 'absent'; absentMayBeStale: boolean };

export interface Ui5Message {
  severity: string;
  code: string;
  text: string;
}

interface SapErrorBody {
  code: string;
  messages: Ui5Message[];
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Gateway error in JSON or Atom XML. `errordetails` sits directly in `innererror` on SAP_UI 7.54. */
export function parseSapErrorBody(raw: string): SapErrorBody | undefined {
  const parsed = record(parseJson(raw));
  const error = parsed.error ? record(parsed.error) : parsed;
  if (typeof error.code === 'string') {
    const main = text(record(error.message).value) || text(error.message);
    const inner = error.innererror;
    const details = Array.isArray(inner) ? inner : record(inner).errordetails;
    const messages = (Array.isArray(details) ? details : []).map((entry) => {
      const detail = record(entry);
      return { severity: text(detail.severity), code: text(detail.code), text: text(detail.message) };
    });
    if (!messages.some((message) => message.code === error.code)) {
      messages.unshift({ severity: 'error', code: error.code, text: main });
    }
    return { code: error.code, messages };
  }
  const code = /<(?:\w+:)?code>([^<]*)<\/(?:\w+:)?code>/.exec(raw)?.[1];
  if (!code || !/<(?:\w+:)?error[\s>]/.test(raw)) return undefined;
  return { code, messages: [{ severity: 'error', code, text: AdtApiError.extractCleanMessage(raw) }] };
}

/**
 * `sap-message` response header: one JSON message with details, or several joined by HTTP with commas.
 * `undefined` means that there is a header and it cannot be read: it may be an error.
 */
export function parseSapMessageHeader(header: string | undefined): Ui5Message[] | undefined {
  if (!header) return [];
  const list = parseJson(`[${header}]`);
  if (!Array.isArray(list) || list.some((entry) => typeof record(entry).message !== 'string')) return undefined;
  return list
    .map(record)
    .flatMap((main) => [main, ...(Array.isArray(main.details) ? main.details.map(record) : [])])
    .map((entry) => ({ severity: text(entry.severity), code: text(entry.code), text: text(entry.message) }));
}

/**
 * Which layer in front of the repository service refused, when the answer proves it: the request was not processed.
 * `undefined` means that the answer came from inside the service or proves nothing.
 */
export function classifyUi5Refusal(error: AdtApiError): Ui5ServiceCode | undefined {
  const body = error.responseBody ?? '';
  const plain = body.trim().toLowerCase();
  // "Access denied to system …" is verified in this repository, "… to resource …" is quoted by SAP KBAs.
  if (/^access denied to (?:system|resource) /.test(plain) && plain.includes('cloud connector')) return 'path_closed';
  if (error.statusCode === 401 && !error.logonPage) return 'not_authorized';
  const sap = parseSapErrorBody(body);
  // One message of the repository is enough to know that the service was reached.
  if (sap?.messages.some((message) => message.code.startsWith('/UI5/'))) return undefined;
  const category = classifySapDomainError(error.statusCode, body, SERVICE_PATH)?.category;
  if (category === 'gateway-service-not-found' || category === 'icf-service-inactive') return 'service_inactive';
  if (sap?.code.startsWith('/IWFND/MED/')) return 'service_inactive';
  // /IWFND/ is the Gateway hub, in front of the service. /IWBEP/ and every other class run inside it.
  if (error.statusCode === 403 && sap?.code.startsWith('/IWFND/')) return 'not_authorized';
  return undefined;
}

const SERVICE_MESSAGES: Record<Ui5ServiceCode, string> = {
  service_inactive:
    'SAP does not offer /UI5/ABAP_REPOSITORY_SRV. Ask Basis to activate it in /IWFND/MAINT_SERVICE and SICF.',
  path_closed: `The Cloud Connector does not expose ${SERVICE_PATH} with its sub-paths.`,
  not_authorized: 'SAP refused this user for /UI5/ABAP_REPOSITORY_SRV. Check S_SERVICE and S_DEVELOP (WAPA, SMIM).',
  service_unclear: 'The answer does not show whether /UI5/ABAP_REPOSITORY_SRV is active and whether the app exists.',
};

export function ui5ServiceMessage(code: Ui5ServiceCode): string {
  return SERVICE_MESSAGES[code];
}

function serviceError(error: unknown): unknown {
  if (!(error instanceof AdtApiError)) return error;
  // A read changes nothing, so here a plain 403 may simply be named after its usual reason.
  const code = classifyUi5Refusal(error) ?? (error.statusCode === 403 ? 'not_authorized' : 'service_unclear');
  return new Ui5ServiceError(code, error.statusCode, SERVICE_MESSAGES[code]);
}

/** OData payload `d`, or a refusal: a logon or proxy page with status 200 proves nothing. */
function odata(resp: AdtResponse): Record<string, unknown> {
  const d = record(parseJson(resp.body)).d;
  if (!d || typeof d !== 'object') {
    throw new Ui5ServiceError('service_unclear', resp.statusCode, SERVICE_MESSAGES.service_unclear);
  }
  return d as Record<string, unknown>;
}

function repositoryPath(appName: string): string {
  return `${SERVICE_PATH}/Repositories('${encodeURIComponent(appName)}')`;
}

/**
 * State of one app. The service document is read first, so that "absent" is said only by a service that
 * answers. The same read fetches the CSRF token of this service; `beforeWrite` makes sure there is one.
 */
export async function readUi5AppState(
  http: AdtHttpClient,
  safety: SafetyConfig,
  appName: string,
  beforeWrite = false,
): Promise<Ui5AppState> {
  checkOperation(safety, OperationType.Read, 'GetUI5AppState');
  let token = false;
  try {
    const service = await http.get(
      `${SERVICE_PATH}/?$format=json`,
      { Accept: 'application/json', 'X-CSRF-Token': 'Fetch' },
      UI5_READ_OPTIONS,
    );
    odata(service);
    token = !!service.headers['x-csrf-token'];
  } catch (error) {
    throw serviceError(error);
  }
  let state: Ui5AppState;
  try {
    const d = odata(
      await http.get(`${repositoryPath(appName)}?$format=json`, { Accept: 'application/json' }, UI5_READ_OPTIONS),
    );
    const info = { name: text(d.Name), package: text(d.Package), description: text(d.Description), info: text(d.Info) };
    if (info.name.toUpperCase() !== appName.toUpperCase()) {
      throw new Ui5ServiceError('service_unclear', 200, 'SAP answered for another app name.');
    }
    state = { app: 'present', info };
  } catch (error) {
    const own404 =
      error instanceof AdtApiError &&
      error.statusCode === 404 &&
      classifyUi5Refusal(error) === undefined &&
      parseSapErrorBody(error.responseBody ?? '') !== undefined;
    if (!own404) throw serviceError(error);
    state = { app: 'absent', absentMayBeStale: error.notFoundMayBeReplayed === true };
  }
  // Without a token the transport would fetch one inside the write, where a failure looks like a lost write.
  if (beforeWrite && !token) await http.fetchCsrfToken(UI5_READ_OPTIONS);
  return state;
}

// ─── Writes ─────────────────────────────────────────────────────────

/** One send: a repeated upload could finish after the caller has already read the app back. */
export const UI5_WRITE_OPTIONS: AdtRequestOptions = {
  noReplay: true,
  retryTransientErrors: false,
  fetchTimeoutMs: 7 * 60_000,
  // Keeps the archive out of the HTTP debug log.
  auditPath: `${SERVICE_PATH}/Repositories`,
};

export interface Ui5Upload {
  mode: 'create' | 'update';
  name: string;
  package: string;
  description: string;
  /** The checked archive. */
  archive: TempFile;
  transport?: string;
  testMode: boolean;
}

function writeQuery(transport: string | undefined, extra: Record<string, string> = {}): string {
  return new URLSearchParams({
    CodePage: "'UTF8'",
    // Six messages at most: more can exceed the 8 kB response header limit of the Cloud Connector.
    CondenseMessagesInHttpResponseHeader: 'X',
    format: 'json',
    ...(transport ? { TransportRequest: transport } : {}),
    ...extra,
  }).toString();
}

/** A multiple of three, so that the base64 of the pieces joins into the base64 of the whole. */
const PIECE_BYTES = 3 * 64 * 1024;

/** SAP takes the archive as base64 inside an Atom entry: it is read and encoded while it is sent. */
function uploadEntry(upload: Ui5Upload): StreamedBody {
  const name = escapeXmlAttr(upload.name);
  const before =
    '<entry xmlns="http://www.w3.org/2005/Atom"' +
    ' xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"' +
    ` xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices" xml:base="${SERVICE_PATH}">` +
    `<id>${SERVICE_PATH}/Repositories('${name}')</id><title type="text">Repositories('${name}')</title>` +
    `<updated>${new Date().toISOString()}</updated>` +
    '<category term="/UI5/ABAP_REPOSITORY_SRV.Repository"' +
    ' scheme="http://schemas.microsoft.com/ado/2007/08/dataservices/scheme"/>' +
    `<link href="Repositories('${name}')" rel="edit" title="Repository"/>` +
    `<content type="application/xml"><m:properties><d:Name>${name}</d:Name>` +
    `<d:Package>${escapeXmlAttr(upload.package)}</d:Package>` +
    `<d:Description>${escapeXmlAttr(upload.description)}</d:Description>` +
    '<d:ZipArchive>';
  const after = '</d:ZipArchive><d:Info/></m:properties></content></entry>';
  const { archive } = upload;
  return {
    length: Buffer.byteLength(before) + Math.ceil(archive.size / 3) * 4 + Buffer.byteLength(after),
    async *open() {
      yield Buffer.from(before);
      for await (const piece of archive.pieces(0, archive.size, PIECE_BYTES)) {
        yield Buffer.from(piece.toString('base64'), 'latin1');
      }
      yield Buffer.from(after);
    },
  };
}

/** Upload or, with `testMode`, check an archive. The caller has verified app state and package. */
export async function uploadUi5App(http: AdtHttpClient, safety: SafetyConfig, upload: Ui5Upload): Promise<AdtResponse> {
  const create = upload.mode === 'create';
  checkOperation(safety, create ? OperationType.Create : OperationType.Update, 'DeployUI5App');
  checkUi5Deploy(safety, 'DeployUI5App', upload.transport);
  // SAP's default is off; without it an upload replaces an app that has another sap.app/id.
  const query = writeQuery(upload.transport, {
    SafeMode: 'true',
    ...(upload.testMode ? { TestMode: 'true' } : {}),
  });
  // Header names and values as SAP's own deployment client sends them.
  const headers = { Accept: 'application/json', type: 'entry', charset: 'UTF8' };
  const options = { ...UI5_WRITE_OPTIONS, streamedBody: uploadEntry(upload) };
  return create
    ? http.post(`${SERVICE_PATH}/Repositories?${query}`, '', 'application/atom+xml', headers, options)
    : http.put(`${repositoryPath(upload.name)}?${query}`, '', 'application/atom+xml', headers, options);
}

export async function deleteUi5App(
  http: AdtHttpClient,
  safety: SafetyConfig,
  appName: string,
  transport: string | undefined,
): Promise<AdtResponse> {
  checkOperation(safety, OperationType.Delete, 'UndeployUI5App');
  checkUi5Deploy(safety, 'UndeployUI5App', transport);
  return http.delete(
    `${repositoryPath(appName)}?${writeQuery(transport)}`,
    { Accept: 'application/json' },
    UI5_WRITE_OPTIONS,
  );
}

const ATOM_ENTRY =
  /^(?:[\s\uFEFF]|<\?[\s\S]*?\?>|<!--[\s\S]*?-->)*<(?:[\w.-]+:)?entry\s[^>]*["']http:\/\/www\.w3\.org\/2005\/Atom["']/;

/**
 * The 2xx of a write was written by the repository service. A proxy or dispatcher can answer 200 or 202 with a text of
 * its own, and the app of an update can be read back whether or not anything was written.
 */
export function isUi5ServiceAnswer(response: AdtResponse): boolean {
  const { statusCode, headers, body } = response;
  if (statusCode < 200 || statusCode > 299) return false;
  if (headers['sap-message'] || (statusCode === 204 && body === '')) return true;
  const json = record(parseJson(body));
  const entity = json.d;
  return (!!entity && typeof entity === 'object') || parseSapErrorBody(body) !== undefined || ATOM_ENTRY.test(body);
}
