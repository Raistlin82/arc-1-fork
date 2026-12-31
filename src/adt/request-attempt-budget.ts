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

/**
 * Let one send through. Fetch sends a request again by itself on 421 (Misdirected Request), below every retry
 * switch of the client: a write (POST, PUT, DELETE) stops there, and `misdirected` gives SAP's first answer.
 */
function singleSend(base: Dispatcher): {
  dispatcher: Dispatcher;
  misdirected: (error: unknown) => Response | undefined;
} {
  const blocked = new Error('Second send of a write blocked.');
  let sent = false;
  let first: Response | undefined;
  const dispatcher = base.compose((dispatch) => (options, handler) => {
    if (sent) throw blocked;
    sent = true;
    // Plain, writable members: the proxy agents of undici replace onResponseStart on the handler they get.
    const watched: Dispatcher.DispatchHandler = Object.create(handler);
    watched.onResponseStart = function (...args) {
      const [, status, headers] = args;
      if (status === 421) {
        first = new Response(null, { status });
        for (const [key, value] of Object.entries(headers))
          for (const item of [value ?? []].flat()) first.headers.append(key, item);
      }
      return handler.onResponseStart?.apply(this, args);
    };
    return dispatch(options, watched);
  });
  const misdirected = (error: unknown) =>
    error instanceof TypeError && error.cause === blocked ? (first ?? new Response(null, { status: 421 })) : undefined;
  return { dispatcher, misdirected };
}

/** Count below Fetch's internal 421 replay; preserve the existing dispatcher/TLS configuration. */
export async function fetchWithAttemptBudget(
  url: string,
  init: RequestInit,
  budget: RequestAttemptBudget | undefined,
  modifying: boolean,
) {
  let dispatcher = init.dispatcher;
  if (budget) {
    dispatcher = (dispatcher ?? getGlobalDispatcher()).compose((dispatch) => (options, handler) => {
      budget.consume();
      return dispatch(options, handler);
    });
  }
  // Outermost, so that a blocked second send is not charged to the budget.
  const single = modifying ? singleSend(dispatcher ?? getGlobalDispatcher()) : undefined;
  dispatcher = single?.dispatcher ?? dispatcher;
  try {
    return await fetch(url, dispatcher ? { ...init, dispatcher } : init);
  } catch (error) {
    const misdirected = single?.misdirected(error);
    if (misdirected) return misdirected;
    // Fetch wraps dispatcher errors. Keep exhaustion typed and non-retryable for partial-result policy.
    if (error instanceof TypeError && error.cause instanceof AdtRequestBudgetError) throw error.cause;
    throw error;
  }
}
