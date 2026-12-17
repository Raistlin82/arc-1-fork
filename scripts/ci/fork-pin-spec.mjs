/**
 * Finds places in a text that would start the fork without a pinned commit (supply chain).
 * npm starts the fork from many spellings: `github:<owner>/<repo>`, the bare `<owner>/<repo>` shorthand,
 * `git+https://` / `git+ssh://` URLs, tarball URLs; GitHub owner names are case-insensitive. So every
 * occurrence of the owner/repo pair, in any case and after any prefix, must be followed by one of:
 * - `#<12 hex>` (optionally after `.git`) — the pinned form npm 10 accepts;
 * - `/tarball|zipball|archive/<12 hex>` — a pinned tarball;
 * - a documentation path (`/blob/`, `/tree/`, `/issues`, …) — a link, which starts nothing.
 * Anything else (no `#`, a branch or tag name, a 40-character commit) is reported.
 */
const OWNER_REPO = ['raistlin82', 'arc-1-fork'].join('/');
const PIN = '[0-9a-f]{12}(?![0-9A-Za-z])';
const ALLOWED_SUFFIX = new RegExp(
  `^(?:(?:\\.git)?#${PIN}|/(?:tarball|zipball|archive)/${PIN}|/(?:blob|tree|issues|pulls?|wiki|releases|actions|commits?|compare|discussions|security)(?:[/?#]|$))`,
);
const OCCURRENCE = new RegExp(`(?<![A-Za-z0-9_.-])${OWNER_REPO.replace(/[/.-]/g, '\\$&')}(?![A-Za-z0-9_-])`, 'gi');

/** Unpinned occurrences of the fork in `text`, each as a short excerpt. */
export function unpinnedForkSpecs(text) {
  const found = [];
  for (const m of text.matchAll(OCCURRENCE)) {
    const end = m.index + m[0].length;
    if (!ALLOWED_SUFFIX.test(text.slice(end, end + 80))) {
      found.push(text.slice(Math.max(0, m.index - 30), end + 20).replace(/\s+/g, ' '));
    }
  }
  return found;
}
