/**
 * SAPManage check_ui5 / deploy_ui5 / undeploy_ui5 (ADR-0019).
 *
 * Every answer is one JSON object. `changed` is the field callers decide on: "no" only when nothing can
 * have been saved, "yes" only when SAP confirmed, otherwise "unknown". Contract:
 * docs/plans/2026-12-31-ui5-deploy-contract.md.
 */

import { readBspExact } from '../adt/bsp-file.js';
import { BSP_OBJECTS_PATH } from '../adt/bsp-path.js';
import type { AdtClient } from '../adt/client.js';
import { AdtApiError, AdtNetworkError, AdtSafetyError } from '../adt/errors.js';
import type { AdtResponse } from '../adt/http.js';
import { checkOperation, checkPackage, checkUi5Deploy, isTransportInWhitelist, OperationType } from '../adt/safety.js';
import { getTransport, getTransportInfo } from '../adt/transport.js';
import type { TransportRequest } from '../adt/types.js';
import { readUi5Archive, type Ui5Archive, Ui5ArchiveError } from '../adt/ui5-archive.js';
import {
  classifyUi5Refusal,
  deleteUi5App,
  parseSapErrorBody,
  parseSapMessageHeader,
  readUi5AppState,
  UI5_READ_OPTIONS,
  type Ui5AppState,
  type Ui5Message,
  Ui5ServiceError,
  ui5ServiceMessage,
  uploadUi5App,
} from '../adt/ui5-repository.js';
import { logger } from '../server/logger.js';
import type { ServerConfig } from '../server/types.js';
import { errorResult, type ToolResult, textResult, toolJson } from './shared.js';
import type { Ui5DeployAction } from './ui5-deploy-input.js';
import { resolveWriteSystemType } from './write-helpers.js';

const APP_NAME = /^(?=.{1,30}$)(?:\/[A-Z0-9_]{1,8}\/)?[A-Z][A-Z0-9_]*$/;
const PACKAGE_NAME = /^(?=.{1,30}$)(?:\/[A-Z0-9_]+\/)?[A-Z0-9_$]+$/;
const TRANSPORT_REQUEST = /^[A-Z0-9]{3}K[0-9]{6}$/;
const MAX_DESCRIPTION = 60;
const MAX_LOG_CHARS = 256 * 1024;
const MAX_FILES_NOT_IN_LOG = 200;
/** `CondenseMessagesInHttpResponseHeader` keeps six details; with the main message that makes seven. */
const CONDENSED_MESSAGES = 6;

const TEST_OK = '/UI5/UI5_REP_LOAD/004';
const TEST_ERRORS = '/UI5/UI5_REP_LOAD/006';
/** SafeMode protection inside the log of a test run: messages 172–174 of /UI5/APP_API. */
const OTHER_APP_ID = /\/UI5\/APP_API[/ ]17[234]\b/;

type Fields = Record<string, unknown>;

/** A decision taken before the write request: nothing was sent. */
class Refusal extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly fields: Fields = {},
  ) {
    super(message);
  }
}

/** Short reason of a failure: safe to return and to log, unlike the text of SAP or of the network stack. */
function causeOf(error: unknown): string {
  if (error instanceof AdtApiError) return `HTTP ${error.statusCode}`;
  if (error instanceof Ui5ServiceError) return error.code;
  if (error instanceof AdtNetworkError) {
    if (error.isTimeout) return 'timeout';
    return error.isCancelled ? 'cancelled' : (error.lowLevelCause?.code ?? 'connection');
  }
  return error instanceof Error ? error.name : 'unknown';
}

/** A read around the write failed: the answer reports the value as not known, the log says why. */
function notKnown(app: string, step: string, error: unknown): void {
  logger.warn('UI5 deployment: a read failed and its value is reported as not known', {
    app,
    step,
    cause: causeOf(error),
  });
}

interface Request {
  action: Ui5DeployAction;
  app: string;
  mode?: 'create' | 'update';
  package: string;
  description: string;
  transport?: string;
  archive?: Ui5Archive;
}

function parseRequest(action: Ui5DeployAction, args: Fields): Request {
  const invalid = (message: string): never => {
    throw new Refusal('invalid_request', message);
  };
  const value = (key: string): string => (typeof args[key] === 'string' ? (args[key] as string).trim() : '');
  const app = value('name').toUpperCase();
  if (!APP_NAME.test(app)) invalid('"name" must be the app (BSP application) name, with its namespace if it has one.');
  const pkg = value('package').toUpperCase();
  if (!PACKAGE_NAME.test(pkg)) invalid('"package" is required and must be a package name.');
  const local = pkg.startsWith('$');
  const transport = value('transport').toUpperCase();
  if (!local && !transport) throw new Refusal('transport_required', `Package ${pkg} needs a transport request.`);
  if (local && transport) {
    throw new Refusal('transport_not_applicable', `Package ${pkg} is local: send no transport request.`);
  }
  if (transport && !TRANSPORT_REQUEST.test(transport)) invalid('"transport" must be a request number like SIDK123456.');

  const allowed = new Set(['action', 'name', 'package', 'transport']);
  if (action !== 'undeploy_ui5')
    for (const key of ['mode', 'archive', 'archiveSha256', 'description']) allowed.add(key);
  const extra = Object.keys(args).filter((key) => args[key] !== undefined && !allowed.has(key));
  if (extra.length > 0) invalid(`${action} does not accept: ${extra.join(', ')}.`);
  const request = { action, app, package: pkg, description: '', ...(transport ? { transport } : {}) };
  if (action === 'undeploy_ui5') return request;

  const mode =
    args.mode === 'create' || args.mode === 'update' ? args.mode : invalid('"mode" must be create or update.');
  const description = value('description');
  if (mode === 'create' && !description) invalid('"description" is required to create an app.');
  if (mode === 'update' && description) invalid('"description" is not accepted with update: SAP keeps its own.');
  // Counted as SAP counts them, and never cut silently.
  if (description.length > MAX_DESCRIPTION) invalid(`"description" is longer than ${MAX_DESCRIPTION} characters.`);
  if (!/^[0-9a-f]{64}$/i.test(value('archiveSha256')))
    invalid('"archiveSha256" must be the SHA-256 of the ZIP in hex.');
  if (typeof args.archive !== 'string') invalid('"archive" is required.');
  return { ...request, mode, description, archive: readUi5Archive(args.archive as string, value('archiveSha256')) };
}

function checkSwitches(client: AdtClient, config: ServerConfig, request: Request): void {
  const { safety } = client;
  if (!config.allowUi5Deploy || safety.allowUi5Deploy !== true || safety.multiTargetWrite) {
    throw new Refusal(
      'ui5_deploy_disabled',
      'UI5 app deployment is off on this server. An administrator enables it with SAP_ALLOW_UI5_DEPLOY=true.',
    );
  }
  const operation = request.action === 'undeploy_ui5' ? OperationType.Delete : OperationType.Update;
  try {
    checkOperation(safety, operation, request.action);
    checkUi5Deploy(safety, request.action);
  } catch (error) {
    if (error instanceof AdtSafetyError) throw new Refusal('writes_disabled', error.message);
    throw error;
  }
  if (request.transport && !isTransportInWhitelist(safety, request.transport)) {
    throw new Refusal('transport_not_allowed', `Transport request ${request.transport} is not in the allowed list.`);
  }
}

async function checkAllowedPackage(client: AdtClient, pkg: string): Promise<void> {
  try {
    await checkPackage(client.safety, pkg, client.getPackageHierarchyResolver());
  } catch (error) {
    if (error instanceof AdtSafetyError) throw new Refusal('package_not_allowed', error.message);
    throw error;
  }
}

/** Request and task numbers that mean "this request". */
function requestIds(request: TransportRequest): Set<string> {
  return new Set([request.id, ...request.tasks.map((task) => task.id)]);
}

async function readRequest(client: AdtClient, id: string): Promise<TransportRequest> {
  let request: TransportRequest | null;
  try {
    request = await getTransport(client.http, client.safety, id, UI5_READ_OPTIONS);
  } catch (error) {
    if (!(error instanceof AdtApiError)) throw error;
    if (error.statusCode === 404) request = null;
    else throw new Refusal('transport_unreadable', `Transport request ${id} could not be read.`);
  }
  if (!request) throw new Refusal('transport_not_found', `SAP does not have transport request ${id}.`);
  if (!['D', 'L'].includes(request.status) || request.type === 'W') {
    throw new Refusal('transport_not_modifiable', `Transport request ${id} is not an open Workbench request.`);
  }
  return request;
}

type Lock = { id?: string; owner?: string; ambiguous?: boolean };

/** Holder of the app in CTS, with the URI SAP's own client uses. `undefined` = SAP gave no usable answer. */
async function readLock(client: AdtClient, app: string, pkg: string): Promise<Lock | undefined> {
  try {
    const uri = `${BSP_OBJECTS_PATH}/${encodeURIComponent(app)}/$create`;
    const info = await getTransportInfo(client.http, client.safety, uri, pkg, 'I', UI5_READ_OPTIONS);
    if (info.lockedTransportAmbiguous) return { ambiguous: true };
    return info.lockedTransport ? { id: info.lockedTransport, owner: info.lockedTransportOwner } : {};
  } catch (error) {
    // Whether this check knows UI5 apps is not proven on every release: no answer is not "no lock".
    notKnown(app, 'transport lock', error);
    return undefined;
  }
}

function checkState(request: Request, state: Ui5AppState): string {
  if (state.app === 'absent') {
    if (request.mode === 'create') return request.description;
    throw new Refusal('app_not_found', `App ${request.app} does not exist on this system.`);
  }
  if (request.mode === 'create') {
    throw new Refusal('app_exists', `App ${request.app} already exists.`, { foundPackage: state.info.package });
  }
  const actual = state.info.package.toUpperCase();
  if (!actual) throw new Refusal('package_unreadable', `SAP did not return the package of ${request.app}.`);
  if (actual !== request.package) {
    throw new Refusal('package_mismatch', `App ${request.app} is in package ${actual}, not ${request.package}.`, {
      foundPackage: actual,
    });
  }
  return state.info.description;
}

type SecondLook = { present: true; package?: string } | { present: false } | undefined;

/**
 * Whether the repository has a BSP application of this name, from ADT and not from the deployment service, whose
 * "not found" can be old or can mean a classic BSP application. `undefined` = neither read answered.
 */
async function lookInRepository(client: AdtClient, app: string): Promise<SecondLook> {
  let answered = false;
  try {
    const hits = await client.searchObject(app, 100, undefined, UI5_READ_OPTIONS);
    const hit = hits.find((entry) => /^WAPA\b/.test(entry.objectType) && entry.objectName.toUpperCase() === app);
    if (hit) return { present: true, package: hit.packageName.toUpperCase() || undefined };
    answered = true;
  } catch (error) {
    notKnown(app, 'repository search', error);
  }
  try {
    await readBspExact(client.http, client.safety, app);
    return { present: true };
  } catch (error) {
    if (error instanceof AdtApiError && error.statusCode === 404) answered = true;
    else notKnown(app, 'file store', error);
  }
  return answered ? { present: false } : undefined;
}

/** A create needs two independent answers that the name is free: one of them can be old. */
async function checkNameIsFree(client: AdtClient, app: string): Promise<void> {
  const found = await lookInRepository(client, app);
  if (found?.present) {
    throw new Refusal(
      'app_exists',
      `A BSP application ${app} already exists, also if the UI5 service does not show it.`,
      {
        foundPackage: found.package ?? null,
      },
    );
  }
  if (!found) {
    throw new Refusal('app_state_unclear', `Only the UI5 service says that ${app} does not exist: ADT did not answer.`);
  }
}

interface Prepared {
  description: string;
  transport?: TransportRequest;
  /** SAP answered whether another request holds the app; absent for `$` packages. */
  lockKnown?: boolean;
}

/** Everything that can say no, in one place and before the write. Returns what the write needs. */
async function prepare(
  client: AdtClient,
  config: ServerConfig,
  request: Request,
  isPerUserClient: boolean | undefined,
): Promise<Prepared> {
  checkSwitches(client, config, request);
  if (request.mode === 'create' && !isPerUserClient && resolveWriteSystemType(config, client) === 'btp') {
    throw new Refusal(
      'create_not_supported',
      'On SAP Cloud a technical user can only update an app (SAP_COM_0B28). A business user must create it first.',
    );
  }
  await checkAllowedPackage(client, request.package);
  let transport: TransportRequest | undefined;
  let lockKnown: boolean | undefined;
  if (request.transport) {
    transport = await readRequest(client, request.transport);
    const lock = await readLock(client, request.app, request.package);
    lockKnown = lock !== undefined;
    if (lock?.ambiguous) {
      throw new Refusal('locked_in_other_transport', `SAP names more than one open request for app ${request.app}.`, {
        lockedIn: null,
      });
    }
    if (lock?.id && !requestIds(transport).has(lock.id)) {
      throw new Refusal('locked_in_other_transport', `App ${request.app} is in another open request, ${lock.id}.`, {
        lockedIn: { id: lock.id, owner: lock.owner ?? null },
      });
    }
  }
  if (request.mode === 'create') await checkNameIsFree(client, request.app);
  // Last read before the write: freshest state, and the security token of this very service. For an
  // existing app `checkState` proves that the package checked above is the real one.
  const description = checkState(request, await readUi5AppState(client.http, client.safety, request.app, true));
  return { description, transport, lockKnown };
}

/** What a failed write request proves about SAP. */
function writeFailure(error: unknown): { code: string; changed: 'no' | 'unknown'; message: string } {
  const unknown = 'Read the app back before doing anything else.';
  if (!(error instanceof AdtApiError)) {
    const code = error instanceof AdtNetworkError ? 'no_answer' : 'unexpected_answer';
    return { code, changed: 'unknown', message: `SAP did not confirm the request and may still finish it. ${unknown}` };
  }
  const { statusCode } = error;
  if (statusCode === 412) {
    return {
      code: 'different_app_id',
      changed: 'no',
      message: 'SAP holds an app with another sap.app/id under this name.',
    };
  }
  if (error.csrfRequired) {
    return {
      code: 'csrf_rejected',
      changed: 'no',
      message: 'SAP asked for a new security token and did not process this.',
    };
  }
  const refusal = classifyUi5Refusal(error);
  if (refusal) return { code: refusal, changed: 'no', message: ui5ServiceMessage(refusal) };
  if (statusCode === 403 && isAuthorizationMessage(error)) {
    return {
      code: 'not_authorized',
      changed: 'unknown',
      message: `SAP refused this user during the upload. ${unknown}`,
    };
  }
  if (statusCode === 408 || statusCode === 429 || statusCode >= 500) {
    return {
      code: 'no_answer',
      changed: 'unknown',
      message: `SAP answered ${statusCode} and may still finish. ${unknown}`,
    };
  }
  return { code: 'sap_rejected', changed: 'unknown', message: `SAP refused the request (${statusCode}). ${unknown}` };
}

function isAuthorizationMessage(error: AdtApiError): boolean {
  return /authori[sz]ation|not authori[sz]ed|S_DEVELOP|S_TRANSPRT|Berechtigung/i.test(error.responseBody ?? '');
}

function messageFields(messages: Ui5Message[], config: ServerConfig, complete: boolean): Fields {
  return config.minimalErrors
    ? { messages: messages.map(({ severity, code }) => ({ severity, code, text: '' })), messagesComplete: false }
    : { messages, messagesComplete: complete };
}

/** Words of OData, or the letters of ABAP messages: error, abort, exit. */
const isError = (message: Ui5Message): boolean => /^(?:error|abort|exit|[eax]$)/i.test(message.severity.trim());

/** SAP writes the log of a test run as one detail message: CDATA text with `<br />` line ends. */
function logLines(messages: Ui5Message[]): string {
  return messages
    .map((message) => message.text)
    .filter((entry) => entry.includes('<![CDATA['))
    .map((entry) =>
      entry
        .replace(/^\s*<!\[CDATA\[/, '')
        .replace(/\]\]>\s*$/, '')
        .replace(/<br\s*\/?>/gi, '\n'),
    )
    .join('\n');
}

const FILE_LINE = /^\W*(?:creat|updat|upload|replac|overwrit)\w*\b(.*)$/i;
const NEGATIVE = /\b(?:not|no|skip\w*|ignor\w*|fail\w*|error\w*|reject\w*)\b/i;

/**
 * Files that the log says it handles: one per line, the whole path at its end. SAP writes the log in the logon
 * language and its wording is not documented, so a line that is not understood vouches for nothing.
 */
function filesInLog(log: string, files: Set<string>): Set<string> {
  const found = new Set<string>();
  for (const line of log.split(/\r?\n/)) {
    // Paths in SAP are at most 255 characters; a longer line is not a line of the log.
    const words = line.length <= 1024 && FILE_LINE.exec(line)?.[1]?.replace(/["'\s]+$/, '');
    if (!words) continue;
    // Longest first: "a b.js" is one file, not "b.js".
    for (const start of words.matchAll(/(?<=^|[\s"'])[^\s"']/g)) {
      const path = words.slice(start.index);
      if (!files.has(path)) continue;
      if (!NEGATIVE.test(words.slice(0, start.index))) found.add(path);
      break;
    }
  }
  return found;
}

function checkOutcome(request: Request, config: ServerConfig, raw: string, header: Ui5Message[]): Fields | undefined {
  const messages = [...(parseSapErrorBody(raw)?.messages ?? []), ...header];
  const codes = new Set(messages.map((message) => message.code));
  // Errors win: SAP can send both when a warning run is followed by a failed check.
  const testResult = codes.has(TEST_ERRORS) ? 'errors' : codes.has(TEST_OK) ? 'ok' : undefined;
  if (!testResult) return undefined;
  const log = logLines(messages);
  const files = request.archive?.files ?? [];
  const inLog = filesInLog(log, new Set(files));
  const notInLog = files.filter((file) => !inLog.has(file));
  const otherId = messages.some((message) => OTHER_APP_ID.test(message.code) || OTHER_APP_ID.test(message.text));
  return {
    outcome: 'checked',
    changed: 'no',
    code: testResult === 'errors' && otherId ? 'different_app_id' : 'ok',
    message:
      testResult === 'ok'
        ? 'SAP found no error in the test run. This does not guarantee the upload.'
        : 'SAP found errors in the test run. Nothing was saved.',
    testResult,
    archiveFiles: files.length,
    controlFiles: request.archive?.controlFiles ?? [],
    filesComplete: files.length > 0 && notInLog.length === 0,
    filesNotInLogCount: notInLog.length,
    filesNotInLog: notInLog.slice(0, MAX_FILES_NOT_IN_LOG),
    ...(config.minimalErrors
      ? { log: '', logTruncated: true }
      : { log: log.slice(0, MAX_LOG_CHARS), logTruncated: log.length > MAX_LOG_CHARS }),
    ...messageFields(
      messages.filter((message) => !message.text.includes('<![CDATA[')),
      config,
      false,
    ),
  };
}

/** Package and request as SAP has them after the write; `null` whenever that was not read. */
async function readBack(
  client: AdtClient,
  request: Request,
  transport?: TransportRequest,
): Promise<Fields | 'not visible'> {
  let actual: string | null = null;
  try {
    const state = await readUi5AppState(client.http, client.safety, request.app);
    if (state.app === 'present') {
      if (state.info.package) actual = state.info.package.toUpperCase();
    } else {
      const found = await lookInRepository(client, request.app);
      if (!found?.present) return 'not visible';
      actual = found.package ?? null;
    }
  } catch (error) {
    // The write is confirmed; a failed read only leaves the package unknown.
    notKnown(request.app, 'package after the write', error);
  }
  return {
    package: { requested: request.package, actual, changed: actual === null ? null : actual !== request.package },
    transport: transport
      ? await readActualTransport(client, request, transport)
      : { requested: null, actual: null, source: 'not_applicable' },
  };
}

function listsApp(request: TransportRequest | null, app: string): boolean {
  const objects = [...(request?.requestObjects ?? []), ...(request?.tasks.flatMap((task) => task.objects) ?? [])];
  return objects.some((object) => object.type === 'WAPA' && object.name.trim().toUpperCase() === app);
}

async function readActualTransport(client: AdtClient, request: Request, before: TransportRequest): Promise<Fields> {
  const requested = before.id;
  // The lock first: a request can still list the app although a BAdI recorded this change elsewhere.
  const lock = await readLock(client, request.app, request.package);
  if (lock?.id) {
    const actual = requestIds(before).has(lock.id) ? requested : lock.id;
    return { requested, actual, source: 'transport_check' };
  }
  // An entry that was there before this change, or a second holder, does not say where this change went.
  if (lock?.ambiguous || listsApp(before, request.app)) return { requested, actual: null, source: 'not_known' };
  try {
    if (listsApp(await getTransport(client.http, client.safety, requested, UI5_READ_OPTIONS), request.app)) {
      return { requested, actual: requested, source: 'request_contents' };
    }
  } catch (error) {
    // Not known is an answer; never replace it with the requested number.
    notKnown(request.app, 'request contents after the write', error);
  }
  return { requested, actual: null, source: 'not_known' };
}

async function confirmed(
  client: AdtClient,
  config: ServerConfig,
  request: Request,
  response: AdtResponse,
  transport?: TransportRequest,
): Promise<Fields> {
  const header = response.headers['sap-message'];
  const messages = parseSapMessageHeader(header);
  if (!messages) {
    return {
      outcome: 'unknown',
      changed: 'unknown',
      code: 'unexpected_answer',
      message: 'SAP accepted the request with a message that cannot be read. Read the app back before anything else.',
      ...messageFields([{ severity: '', code: '', text: header ?? '' }], config, false),
    };
  }
  messages.push(...(parseSapErrorBody(response.body)?.messages ?? []));
  const shown = messageFields(messages, config, messages.length <= CONDENSED_MESSAGES);
  if (messages.some(isError)) {
    return {
      outcome: 'unknown',
      changed: 'unknown',
      code: 'sap_reported_errors',
      message: 'SAP accepted the request but reported errors. Read the app back before doing anything else.',
      ...shown,
    };
  }
  if (request.action === 'undeploy_ui5') {
    let gone: boolean | undefined;
    try {
      gone = (await readUi5AppState(client.http, client.safety, request.app)).app === 'absent';
    } catch (error) {
      // Confirmed by SAP, not seen by ARC-1.
      notKnown(request.app, 'app after the removal', error);
    }
    return gone === false
      ? {
          outcome: 'unknown',
          changed: 'unknown',
          code: 'still_present',
          message: 'SAP accepted the removal, but the app is still readable.',
          ...shown,
        }
      : {
          outcome: 'removed',
          changed: 'yes',
          code: 'ok',
          message: `App ${request.app} was removed.`,
          verified: gone === true,
          ...shown,
        };
  }
  const after = await readBack(client, request, transport);
  if (after === 'not visible') {
    return {
      outcome: 'unknown',
      changed: 'unknown',
      code: 'not_visible',
      message: 'SAP confirmed the upload, but the app is not there. Read the app back before doing anything else.',
      ...shown,
    };
  }
  return {
    outcome: 'deployed',
    changed: 'yes',
    code: 'ok',
    message: 'SAP confirmed the upload. Compare the files: SAP skips a file whose type it does not recognise.',
    ...shown,
    ...after,
  };
}

async function send(client: AdtClient, request: Request, description: string): Promise<AdtResponse> {
  if (!request.mode || !request.archive) {
    return deleteUi5App(client.http, client.safety, request.app, request.transport);
  }
  return uploadUi5App(client.http, client.safety, {
    mode: request.mode,
    name: request.app,
    package: request.package,
    description,
    archiveBase64: request.archive.base64,
    transport: request.transport,
    testMode: request.action === 'check_ui5',
  });
}

function unknownAnswer(request: Request, status: number): Fields {
  return {
    outcome: 'unknown',
    changed: 'unknown',
    code: request.action === 'check_ui5' ? 'check_unclear' : 'unexpected_answer',
    message: 'The answer does not show what SAP did. Read the app back before doing anything else.',
    httpStatus: status,
  };
}

async function write(client: AdtClient, config: ServerConfig, request: Request, prepared: Prepared): Promise<Fields> {
  const checking = request.action === 'check_ui5';
  let response: AdtResponse;
  try {
    response = await send(client, request, prepared.description);
  } catch (error) {
    const raw = error instanceof AdtApiError ? (error.responseBody ?? '') : '';
    const status = error instanceof AdtApiError ? { httpStatus: error.statusCode } : {};
    // SAP ends a test run with 403, also when it went well: its own message tells it from a refusal.
    const checked = checking && error instanceof AdtApiError ? checkOutcome(request, config, raw, []) : undefined;
    if (checked) return { ...checked, ...status };
    const failure = writeFailure(error);
    // Whoever reads the log must find the write whose result nobody confirmed.
    if (failure.changed === 'unknown') {
      logger.error('UI5 deployment: SAP did not confirm a write', { app: request.app, cause: causeOf(error) });
    }
    const code = checking && failure.code === 'sap_rejected' ? 'check_unclear' : failure.code;
    return {
      outcome: failure.changed === 'no' ? 'refused' : 'unknown',
      ...failure,
      code,
      cause: causeOf(error),
      ...status,
      ...messageFields(parseSapErrorBody(raw)?.messages ?? [], config, true),
    };
  }
  const { statusCode } = response;
  if (checking) {
    const checked = checkOutcome(
      request,
      config,
      response.body,
      parseSapMessageHeader(response.headers['sap-message']) ?? [],
    );
    return checked ? { ...checked, httpStatus: statusCode } : unknownAnswer(request, statusCode);
  }
  // A logon or proxy page with status 200 is not a confirmation.
  const html = (response.headers['content-type'] ?? '').toLowerCase().includes('text/html');
  if (statusCode < 200 || statusCode > 299 || html) return unknownAnswer(request, statusCode);
  return { ...(await confirmed(client, config, request, response, prepared.transport)), httpStatus: statusCode };
}

export async function handleUi5Deploy(
  client: AdtClient,
  config: ServerConfig,
  action: Ui5DeployAction,
  args: Fields,
  isPerUserClient?: boolean,
): Promise<ToolResult> {
  const base: Fields = { action, app: String(args.name ?? ''), ...(args.mode ? { mode: args.mode } : {}) };
  const refuse = (code: string, message: string, fields: Fields = {}): ToolResult =>
    errorResult(toolJson({ ...base, outcome: 'refused', changed: 'no', code, message, sent: false, ...fields }));
  let request: Request;
  let prepared: Prepared;
  try {
    request = parseRequest(action, args);
    base.app = request.app;
    prepared = await prepare(client, config, request, isPerUserClient);
  } catch (error) {
    if (error instanceof Refusal) return refuse(error.code, error.message, error.fields);
    if (error instanceof Ui5ArchiveError) return refuse(error.code, error.message);
    if (error instanceof Ui5ServiceError) return refuse(error.code, error.message, { httpStatus: error.status });
    if (error instanceof AdtApiError || error instanceof AdtNetworkError) {
      const status = error instanceof AdtApiError ? { httpStatus: error.statusCode } : {};
      return refuse('sap_unreachable', 'SAP could not be read before the write. Nothing was sent.', {
        ...status,
        cause: causeOf(error),
      });
    }
    throw error;
  }
  const lock = prepared.lockKnown === undefined ? {} : { lockKnown: prepared.lockKnown };
  const result: Fields = { ...base, sent: true, ...lock, ...(await write(client, config, request, prepared)) };
  const done = ['deployed', 'removed', 'checked'].includes(String(result.outcome));
  return done ? textResult(toolJson(result)) : errorResult(toolJson(result));
}
