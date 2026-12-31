import { readFileSync } from 'node:fs';

/**
 * The commit this package was built from (scripts/ci/stage-mta-server.mjs writes it next to the compiled code of an MTA
 * archive). Undefined when the build could not say it, and for a build that does not come from an MTA archive.
 */
export function readBuildCommit(file: URL = new URL('../build.json', import.meta.url)): string | undefined {
  try {
    const { commit } = JSON.parse(readFileSync(file, 'utf8')) as { commit?: unknown };
    return typeof commit === 'string' && /^[0-9a-f]{40}$/.test(commit) ? commit : undefined;
  } catch {
    return undefined;
  }
}
