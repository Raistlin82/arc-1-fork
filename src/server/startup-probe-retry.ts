/** Single-target /mcp probes SAP once at startup. With SAP down then, what it learns stays unknown: probe again later. */
import { startupProbeHadOutage } from '../handlers/feature-cache.js';

const FIRST_RETRY_MS = 60_000;
const MAX_RETRY_MS = 30 * 60_000;

/**
 * Call it at each tool call: it starts one background probe while the last one found SAP down, first a minute after it,
 * then twice as rarely each time, up to half an hour. The call never waits. Denials (401, 403) are never repeated:
 * they could lock the startup user.
 */
export function startupProbeRetry(startup: Promise<void>, probe: () => Promise<void>, target?: string): () => void {
  let wait = FIRST_RETRY_MS;
  let next = Number.POSITIVE_INFINITY;
  const ended = () => {
    next = performance.now() + wait;
    wait = Math.min(wait * 2, MAX_RETRY_MS);
  };
  startup.then(ended, ended);
  return () => {
    if (performance.now() < next || !startupProbeHadOutage(target)) return;
    next = Number.POSITIVE_INFINITY; // one at a time
    probe().then(ended, ended);
  };
}
