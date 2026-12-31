import { type Dispatcher, fetch, getGlobalDispatcher, type RequestInit } from 'undici';
import { AdtNetworkError } from './errors.js';
import type { AdtRequestOptions } from './http-deadline.js';

/** Typed, non-retryable exhaustion; never carries SAP response data. */
export class AdtRequestBudgetError extends AdtNetworkError {
  constructor(readonly limit: number) {
    super(`SAP HTTP attempt limit (${limit}) reached. Narrow the requested analysis.`);
    this.name = 'AdtRequestBudgetError';
  }
}

/** Analysis admission/work allowance, not a failure to reach SAP. */
export class AdtAnalysisDeadlineError extends AdtNetworkError {
  constructor() {
    super('The live analysis time limit was reached. Narrow the analysis or wait for other analyses to finish.');
    this.name = 'AdtAnalysisDeadlineError';
  }
}

/** A time boundary may yield partial evidence; cancellation, auth and send exhaustion may not masquerade as it. */
export function isDeadlineFailure(error: unknown, options: AdtRequestOptions): boolean {
  return (
    error instanceof AdtNetworkError &&
    !(error instanceof AdtRequestBudgetError) &&
    options.deadline !== undefined &&
    Date.now() >= options.deadline &&
    !options.signal?.aborted &&
    !options.attemptBudget?.authorizationFailureObserved
  );
}

/** Request-local allowance, charged immediately before each direct/proxy SAP send. */
export class RequestAttemptBudget {
  used = 0;
  /** Unresolved auth evidence; only a validated native expansion may clear it after retry recovery. */
  authorizationFailureObserved = false;
  constructor(readonly limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Request limit must be a positive integer.');
  }
  consume(): void {
    if (this.used >= this.limit) throw new AdtRequestBudgetError(this.limit);
    this.used++;
  }
}

/** Error code of a write that fetch wanted to send twice; SAP has the first one, so its outcome is not known. */
export const SECOND_SEND_BLOCKED = 'SECOND_SEND_BLOCKED';

const secondSendBlocked = () =>
  Object.assign(new Error('SAP answered 421 or a redirect and the write was not sent a second time.'), {
    code: SECOND_SEND_BLOCKED,
  });

/** Connectivity never repeats a 421 by itself: a write gets the same error as on the direct route, not a refusal. */
export async function refuseMisdirectedWrite(response: Response, modifying: boolean): Promise<Response> {
  if (!modifying || response.status !== 421) return response;
  await response.body?.cancel();
  throw new TypeError('fetch failed', { cause: secondSendBlocked() });
}

/**
 * The dispatcher option of one fetch. Fetch sends a request again by itself on 421 (Misdirected Request) and on a
 * redirect that keeps the method, below every retry switch of the client: a write (POST, PUT, DELETE) gets a
 * dispatcher that lets one write through. The GET that follows a 301/302/303 of a POST still goes.
 */
export function sendDispatcher(base: Dispatcher | undefined, modifying: boolean): { dispatcher?: Dispatcher } {
  if (!modifying) return base ? { dispatcher: base } : {};
  let sent = false;
  const dispatcher = (base ?? getGlobalDispatcher()).compose((dispatch) => (options, handler) => {
    if (sent && options.method !== 'GET') throw secondSendBlocked();
    sent = true;
    return dispatch(options, handler);
  });
  return { dispatcher };
}

/** Count below Fetch's internal 421 replay; preserve the existing dispatcher/TLS configuration. */
export async function fetchWithAttemptBudget(url: string, init: RequestInit, budget?: RequestAttemptBudget) {
  if (!budget) return fetch(url, init);
  const dispatcher = (init.dispatcher ?? getGlobalDispatcher()).compose((dispatch) => (options, handler) => {
    budget.consume();
    return dispatch(options, handler);
  });
  try {
    return await fetch(url, { ...init, dispatcher });
  } catch (error) {
    // Fetch wraps dispatcher errors. Keep exhaustion typed and non-retryable for partial-result policy.
    if (error instanceof TypeError && error.cause instanceof AdtRequestBudgetError) throw error.cause;
    throw error;
  }
}
