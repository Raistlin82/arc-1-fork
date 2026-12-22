/**
 * Finds places in a text that would start the fork, or its company copy (from which the client configs and Nova install ARC-1),
 * without a pinned commit (supply chain).
 * npm starts the fork from many spellings: `github:<owner>/<repo>`, the bare `<owner>/<repo>` shorthand,
 * `git+https://` / `git+ssh://` URLs, tarball URLs; GitHub owner names are case-insensitive. So every
 * occurrence of the owner/repo pair, in any case and after any prefix, must be followed by one of:
 * - `#<12 hex>` (optionally after `.git`) — the pinned form npm 10 accepts;
 * - `/tarball/<12 hex>` or `/zipball/<12 hex>` — a pinned tarball.
 * Documentation links are not accepted either: npm reads `…/tree/<ref>` as a git spec on that ref and
 * `…/releases/download/…`, `…/blob/…?raw=true` as mutable tarballs (verification 4, B-S2). Non-Markdown
 * files therefore name the fork only in pinned form; Markdown prose is not scanned.
 * Anything else (no `#`, a branch or tag name, a 40-character commit) is reported.
 *
 * Two exact phrases of the mirror workflow start nothing and are accepted, in any file, only written so:
 * - the comparison `github.repository == '<fork>'`;
 * - `copy=git@github.com:<company copy>.git` alone on its line (or alone between quotes): where the mirror
 *   pushes to. The bare address is still reported: npm installs from that spelling too.
 */
const FORK = ['Raistlin82', 'arc-1-fork'].join('/');
const COMPANY_COPY = ['grendina-key2', 'nova-arc-1'].join('/');
// The pin must end the spec: a quote, whitespace, `::`, a list/object/argument delimiter or the end of the
// text. `#<pin>-x`, `_x`, `.x`, `/x` would be a branch or tag name that only starts with the pin, which npm
// resolves as a ref, not as the commit (verification 5, B-S3).
const PIN = "[0-9a-f]{12}(?=[\"'`\\s,;)\\]}]|::|$)";
const ALLOWED_SUFFIX = new RegExp(`^(?:(?:\\.git)?#${PIN}|/(?:tarball|zipball)/${PIN})`);
const REPOSITORIES = [FORK, COMPANY_COPY].map((repo) => repo.replace(/[/.-]/g, '\\$&')).join('|');
const OCCURRENCE = new RegExp(`(?<![A-Za-z0-9_.-])(?:${REPOSITORIES})(?![A-Za-z0-9_-])`, 'gi');

/** The two accepted phrases: the repository in its exact spelling, with what stands right before and after it. */
const NOT_A_START = [
  { repo: FORK, before: /(?<![\w.$-])github\.repository == '$/, after: /^'/ },
  { repo: COMPANY_COPY, before: /(?:^|\n)[ \t]*copy=git@github\.com:$/, after: /^\.git(?:\r?\n|$)/ },
  { repo: COMPANY_COPY, before: /'copy=git@github\.com:$/, after: /^\.git'/ },
];

/** Unpinned occurrences of the fork or of its company copy in `text`, each as a short excerpt. */
export function unpinnedForkSpecs(text) {
  const found = [];
  for (const m of text.matchAll(OCCURRENCE)) {
    const end = m.index + m[0].length;
    const before = text.slice(Math.max(0, m.index - 200), m.index);
    const after = text.slice(end, end + 80);
    if (NOT_A_START.some((p) => p.repo === m[0] && p.before.test(before) && p.after.test(after))) continue;
    if (!ALLOWED_SUFFIX.test(after)) {
      found.push(text.slice(Math.max(0, m.index - 30), end + 20).replace(/\s+/g, ' '));
    }
  }
  return found;
}
