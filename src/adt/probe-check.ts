/**
 * One authenticated request before the many of a feature probe: with a wrong or expired password those would be as many
 * failed logons, enough to lock the user. The startup probe and SAPManage probe follow the same rule.
 */
import { AdtApiError, AdtNetworkError } from './errors.js';
import type { AdtHttpClient } from './http.js';
import { parseRetryAfter } from './http-retry-after.js';
import { isLogonForm } from './non-adt-answer.js';

const CHECK_PATH = '/sap/bc/adt/discovery';
const CHECK_TIMEOUT_MS = 30_000;
const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;

export interface ProbeCheck {
  result: 'ok' | 'outage' | 'refused';
  /** Client for the probe: after anything but a clean answer it stops at the first refused logon. */
  http: AdtHttpClient;
  /** What to log, with the real reason; absent when there is nothing to say. */
  message?: string;
  /** Outage: SAP or a gateway asked not to come back before (Retry-After). */
  notBeforeMs?: number;
}

const isLogonPage403 = (error: AdtApiError): boolean =>
  error.statusCode === 403 && isLogonForm(error.responseBody ?? '');

/** Only 401, a logon page and a redirect refuse the logon. Any other HTTP 403 is a missing authorization. */
const isRefusedLogon = (error: unknown): error is AdtApiError =>
  error instanceof AdtApiError &&
  (error.statusCode === 401 ||
    isLogonPage403(error) ||
    (error.statusCode >= 300 && error.statusCode < 400 && error.statusCode !== 304));

/** No answer, a server error, or a gateway that asks for fewer requests: SAP said nothing about the user. */
const isOutage = (error: unknown): boolean =>
  error instanceof AdtNetworkError ||
  (error instanceof AdtApiError && (error.statusCode === 429 || error.statusCode >= 500));

function reason(error: unknown): string {
  if (error instanceof AdtApiError) {
    if (error.logonPage) return 'a logon page';
    const status = `HTTP ${error.statusCode}`;
    if (isLogonPage403(error)) return `a logon page, ${status}`;
    return error.statusCode >= 300 && error.statusCode < 400 ? `a redirect, ${status}` : status;
  }
  if (!(error instanceof AdtNetworkError)) return error instanceof Error ? error.name : 'unknown error';
  return error.isTimeout
    ? 'no answer in time'
    : `no answer${error.lowLevelCause?.code ? `, ${error.lowLevelCause.code}` : ''}`;
}

/** The document itself, whole: a gateway can answer 200 with a text of its own, which proves no logon. */
const isDiscoveryDocument = (body: string): boolean =>
  /^(?:[\s\uFEFF]|<\?[\s\S]*?\?>|<!--[\s\S]*?-->)*<(?:[\w.-]+:)?service[\s>]/.test(body) &&
  /<\/(?:[\w.-]+:)?service>\s*$/.test(body);

/** A refusal as every caller knows it: the 403 of a logon page is no missing authorization. */
function asRefusedLogon(error: AdtApiError): AdtApiError {
  if (error.statusCode !== 403) return error;
  const refused = new AdtApiError('SAP answered with a logon page (HTTP 403).', 401, error.path);
  refused.logonPage = true;
  return refused;
}

/** Reads one at a time, and none after a refused logon: the rest get that same error without being sent. */
function stopAtRefusedLogon(http: AdtHttpClient, first?: AdtApiError): AdtHttpClient {
  let refused = first && asRefusedLogon(first);
  let last: Promise<unknown> = Promise.resolve();
  const guarded: AdtHttpClient = Object.create(http);
  guarded.get = (...args) => {
    const send = async () => {
      if (refused) throw refused;
      try {
        return await http.get(...args);
      } catch (error) {
        if (!isRefusedLogon(error)) throw error;
        refused = asRefusedLogon(error);
        throw refused;
      }
    };
    const answer = last.then(send, send);
    last = answer;
    return answer;
  };
  return guarded;
}

/** A client with retryUnauthorized: false sends a 401 once; any other one resets its session and tries again. */
export async function checkBeforeProbe(http: AdtHttpClient): Promise<ProbeCheck> {
  try {
    const { body } = await http.get(
      CHECK_PATH,
      { Accept: 'application/atomsvc+xml' },
      { probe: true, retryTransientErrors: false, deadline: Date.now() + CHECK_TIMEOUT_MS },
    );
    if (isDiscoveryDocument(body)) return { result: 'ok', http };
    const message = `Feature probe goes on carefully: ${CHECK_PATH} answered HTTP 200 without its document.`;
    return { result: 'ok', http: stopAtRefusedLogon(http), message };
  } catch (error) {
    if (isRefusedLogon(error)) {
      const message = `Feature probe skipped: SAP refused the logon of the startup user (${reason(error)}). Check its credentials, then restart ARC-1.`;
      return { result: 'refused', http: stopAtRefusedLogon(http, error), message };
    }
    if (isOutage(error)) {
      const header = error instanceof AdtApiError ? error.retryAfter : undefined;
      const { delayMs: notBeforeMs } = parseRetryAfter(header, 0, MAX_RETRY_AFTER_MS);
      const wait = notBeforeMs > 0 ? `, not before ${Math.ceil(notBeforeMs / 1000)} seconds` : '';
      const message = `Feature probe skipped: SAP is unavailable (${reason(error)}). A later tool call starts it again${wait}.`;
      return { result: 'outage', http, message, notBeforeMs };
    }
    // Without this service, or the authorization for it, the others can still answer.
    const goesOn = { result: 'ok', http: stopAtRefusedLogon(http) } as const;
    if (error instanceof AdtApiError && error.statusCode === 404) return goesOn;
    return { ...goesOn, message: `Feature probe goes on without ${CHECK_PATH} (${reason(error)}).` };
  }
}
