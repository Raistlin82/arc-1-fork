import { readFileSync } from 'node:fs';

/**
 * The fingerprint of the sources of this package (scripts/ci/stage-mta-server.mjs writes it next to the compiled code of an
 * MTA archive). Undefined for a build that does not come from an MTA archive, or for a file that does not hold one.
 */
export function readBuildFingerprint(file: URL = new URL('../build.json', import.meta.url)): string | undefined {
  try {
    const { fingerprint } = JSON.parse(readFileSync(file, 'utf8')) as { fingerprint?: unknown };
    return typeof fingerprint === 'string' && /^[0-9a-f]{64}$/.test(fingerprint) ? fingerprint : undefined;
  } catch {
    return undefined;
  }
}
