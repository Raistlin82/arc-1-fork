/** Answers to a write (POST, PUT, DELETE) that neither confirm it nor say that SAP rejected it. */
import { AdtNetworkError } from './errors.js';
import type { AdtRequestOptions } from './http-deadline.js';

export type UnconfirmedWriteCode = 'SECOND_SEND_BLOCKED' | 'WRITE_REDIRECTED' | 'WRITE_NOT_CONFIRMED';

/**
 * SAP answered a write with 421, with 304, or with a redirect such as the one to its logon page. A network error, so that
 * every caller treats the outcome as not known. The text gives the status, never the target of the redirect.
 */
export class UnconfirmedWriteError extends AdtNetworkError {
  constructor(
    readonly code: UnconfirmedWriteCode,
    readonly statusCode: number,
  ) {
    const answer = {
      SECOND_SEND_BLOCKED: `HTTP ${statusCode} and ARC-1 did not send the write again`,
      WRITE_REDIRECTED: `a redirect (HTTP ${statusCode}), possibly to its logon page`,
      WRITE_NOT_CONFIRMED: `HTTP ${statusCode}`,
    }[code];
    super(`SAP answered with ${answer}; the write is not confirmed. Read the state back before repeating it`);
  }

  override get lowLevelCause(): { code: string; message: string } {
    return { code: this.code, message: '' };
  }
}

/** Why the answer to a write neither confirms it nor says that SAP rejected it. */
function unconfirmedCode(status: number, options?: AdtRequestOptions): UnconfirmedWriteCode | undefined {
  if (status === 421) return 'SECOND_SEND_BLOCKED';
  if (status === 304) return options?.reportsNotModified ? undefined : 'WRITE_NOT_CONFIRMED';
  // A bounded read by POST reports its own error with the status.
  return status >= 300 && status < 400 && !options?.attemptBudget ? 'WRITE_REDIRECTED' : undefined;
}

export async function refuseUnconfirmedWrite(
  response: Response,
  modifying: boolean,
  options?: AdtRequestOptions,
): Promise<void> {
  const code = modifying ? unconfirmedCode(response.status, options) : undefined;
  if (!code) return;
  await response.body?.cancel();
  throw new UnconfirmedWriteError(code, response.status);
}
