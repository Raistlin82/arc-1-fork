/** Answers to a write (POST, PUT, DELETE) that neither confirm it nor say that SAP rejected it. */
import { AdtApiError, AdtNetworkError } from './errors.js';
import type { AdtRequestOptions } from './http-deadline.js';

export type UnconfirmedWriteCode = 'SECOND_SEND_BLOCKED' | 'WRITE_REDIRECTED';

/**
 * SAP answered a write with 421, or with a redirect such as the one to its logon page. A network error, so that
 * every caller treats the outcome as not known. The text gives the status, never the target of the redirect.
 */
export class UnconfirmedWriteError extends AdtNetworkError {
  constructor(
    readonly code: UnconfirmedWriteCode,
    readonly statusCode: number,
  ) {
    const answer =
      code === 'WRITE_REDIRECTED'
        ? `a redirect (HTTP ${statusCode}), possibly to its logon page`
        : `HTTP ${statusCode} and ARC-1 did not send the write again`;
    super(`SAP answered with ${answer}; the write is not confirmed. Read the state back before repeating it`);
  }

  override get lowLevelCause(): { code: string; message: string } {
    return { code: this.code, message: '' };
  }
}

/**
 * A redirect of a write, except of a bounded read by POST, which reports its own error with the status. 304 is not
 * a redirect: server-driven saves report it themselves, with the state of the lock.
 */
export function isRedirectedWrite(response: Response, modifying: boolean, options?: AdtRequestOptions): boolean {
  const redirect = response.status >= 300 && response.status < 400 && response.status !== 304;
  return modifying && !options?.attemptBudget && redirect;
}

/** Throw when the answer to a write neither confirms it nor says that SAP rejected it. */
export async function refuseUnconfirmedWrite(
  response: Response,
  modifying: boolean,
  options?: AdtRequestOptions,
): Promise<void> {
  const redirected = isRedirectedWrite(response, modifying, options);
  if (!redirected && !(modifying && response.status === 421)) return;
  await response.body?.cancel();
  throw new UnconfirmedWriteError(redirected ? 'WRITE_REDIRECTED' : 'SECOND_SEND_BLOCKED', response.status);
}

/**
 * HTTP 200 with a logon page outside ADT paths, whose own check is in AdtHttpClient.handleResponse. OData never
 * answers a write with an HTML document; any other service may, so there only the marks of a logon form count.
 */
export function isLogonAnswer(path: string, response: { statusCode: number; body: string }): boolean {
  if (response.statusCode !== 200 || path.startsWith('/sap/bc/adt/')) return false;
  const start = response.body.trimStart().slice(0, 4096);
  if (!/^<(!doctype html|html)/i.test(start)) return false;
  return path.startsWith('/sap/opu/') || /sap-system-login|sapsystemlogin|logonform|SAMLRequest/i.test(start);
}

export const logonAnswerError = (path: string) =>
  new AdtApiError(
    'SAP answered the write with its logon page (HTTP 200): authentication required, the write was not carried out.',
    401,
    path,
  );
