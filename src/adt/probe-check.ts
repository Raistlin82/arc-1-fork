/**
 * One authenticated request before the many of a feature probe: with a wrong or expired password those would be as many
 * failed logons, enough to lock the user.
 */
import { AdtApiError, AdtNetworkError } from './errors.js';
import type { AdtHttpClient } from './http.js';

const CHECK_TIMEOUT_MS = 30_000;

export interface ProbeCheck {
  result: 'ok' | 'outage' | 'refused';
  error?: unknown;
}

/**
 * Judged on the status: only a server error or no answer at all is an outage; a redirect, a logon page, 401 and 403 are
 * refusals. A client with retryUnauthorized: false sends a 401 once; any other one resets its session and tries again.
 */
export async function checkBeforeProbe(http: AdtHttpClient): Promise<ProbeCheck> {
  try {
    await http.get(
      '/sap/bc/adt/discovery',
      { Accept: 'application/atomsvc+xml' },
      { probe: true, retryTransientErrors: false, deadline: Date.now() + CHECK_TIMEOUT_MS },
    );
    return { result: 'ok' };
  } catch (error) {
    const status = error instanceof AdtApiError ? error.statusCode : undefined;
    if (error instanceof AdtNetworkError || (status !== undefined && status >= 500)) return { result: 'outage', error };
    // Without that service the others can still answer.
    return { result: status === 404 ? 'ok' : 'refused', error };
  }
}
