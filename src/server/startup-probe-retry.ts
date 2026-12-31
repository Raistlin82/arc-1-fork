/** Single-target /mcp probes SAP once at startup. What an unavailable SAP did not say then is asked again later. */

const FIRST_RETRY_MS = 60_000;
const MAX_RETRY_MS = 30 * 60_000;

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
