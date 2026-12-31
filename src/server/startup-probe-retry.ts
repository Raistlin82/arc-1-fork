/** Single-target /mcp probes SAP once at startup. What an unavailable SAP did not say then is asked again later. */
import type { AdtClient } from '../adt/client.js';
import { AdtApiError, AdtNetworkError } from '../adt/errors.js';

const FIRST_RETRY_MS = 60_000;
const MAX_RETRY_MS = 30 * 60_000;
const CHECK_TIMEOUT_MS = 30_000;

/**
 * One authenticated request before the many of a probe: with a wrong or expired password those would be as many failed
 * logons, enough to lock the user. Judged on the status: only a server error or no answer at all is an outage, a
 * redirect, a logon page, 401 and 403 are refusals. The client must have retryUnauthorized: false.
 */
export async function checkBeforeProbe(client: AdtClient): Promise<'ok' | 'outage' | 'refused'> {
  try {
    await client.http.get(
      '/sap/bc/adt/discovery',
      { Accept: 'application/atomsvc+xml' },
      { probe: true, retryTransientErrors: false, deadline: Date.now() + CHECK_TIMEOUT_MS },
    );
    return 'ok';
  } catch (error) {
    if (error instanceof AdtNetworkError) return 'outage';
    if (!(error instanceof AdtApiError)) return 'refused';
    if (error.statusCode >= 500) return 'outage';
    return error.statusCode === 404 ? 'ok' : 'refused'; // without that service the others can still answer
  }
}

/**
 * Call it at each tool call: while the last probe says it is worth another, it starts one in the background, first a
 * minute after it, then twice as rarely each time, up to half an hour. The call never waits.
 */
export function startupProbeRetry(startup: Promise<boolean>, probe: () => Promise<boolean>): () => void {
  let wait = FIRST_RETRY_MS;
  let next = Number.POSITIVE_INFINITY;
  const ended = (again: boolean) => {
    if (!again) return;
    next = performance.now() + wait;
    wait = Math.min(wait * 2, MAX_RETRY_MS);
  };
  const failed = () => ended(false);
  startup.then(ended, failed);
  return () => {
    if (performance.now() < next) return;
    next = Number.POSITIVE_INFINITY; // one at a time
    probe().then(ended, failed);
  };
}
