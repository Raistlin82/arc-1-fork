/**
 * Finds places in a text that would start the fork without a pinned commit (supply chain).
 * npm starts the fork from many spellings: `github:<owner>/<repo>`, the bare `<owner>/<repo>` shorthand,
 * `git+https://` / `git+ssh://` URLs, tarball URLs; GitHub owner names are case-insensitive. So every
 * occurrence of the owner/repo pair, in any case and after any prefix, must be followed by one of:
 * - `#<12 hex>` (optionally after `.git`) — the pinned form npm 10 accepts;
 * - `/tarball/<12 hex>` or `/zipball/<12 hex>` — a pinned tarball.
 * Documentation links are not accepted either: npm reads `…/tree/<ref>` as a git spec on that ref and
 * `…/releases/download/…`, `…/blob/…?raw=true` as mutable tarballs (verification 4, B-S2). Non-Markdown
 * files therefore name the fork only in pinned form; Markdown prose is not scanned.
 * Anything else (no `#`, a branch or tag name, a 40-character commit) is reported.
 */
const OWNER_REPO = ['raistlin82', 'arc-1-fork'].join('/');
// The pin must end the spec: a quote, whitespace, `::`, a list/object/argument delimiter or the end of the
// text. `#<pin>-x`, `_x`, `.x`, `/x` would be a branch or tag name that only starts with the pin, which npm
// resolves as a ref, not as the commit (verification 5, B-S3).
const PIN = "[0-9a-f]{12}(?=[\"'`\\s,;)\\]}]|::|$)";
const ALLOWED_SUFFIX = new RegExp(`^(?:(?:\\.git)?#${PIN}|/(?:tarball|zipball)/${PIN})`);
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
