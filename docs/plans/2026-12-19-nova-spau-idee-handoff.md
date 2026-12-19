# Nova SPAU ideas — handoff (FK6, FK7, DOC6)

**Ready for adversarial verification.** Branch `feat/nova-spau-idee`, created from `main` at
`166be5c`. The exact commit to verify is the one that adds this file (it is the head of the branch
when this was pushed); review `git diff 166be5c...feat/nova-spau-idee`.

## Decision recorded

- **PO decision 36 (2026-12-19, about 09:35 Italian time), reported by the coordinator:** option A.
  A new tool `Custom_NovaSpauModifications`:
  - read only, in the `nova-spau` extension;
  - scope `data`, `dataTables=[SMODILOG]`;
  - reads `SMODILOG` through `ctx.data.tableQuery`, so `SAP_ALLOW_PLUGIN_DATA_READ`,
    `SAP_ALLOW_DATA_PREVIEW`, the blocklist and the data limits apply;
  - reads the versions;
  - returns the inventory and the R1–R6 classification per object.

  There is no `ctx.run` and no write. The two existing tools are unchanged; the only change to them
  is the plugin's tool list, which now has three entries.
- The decision is recorded in the ADR-0013 amendment. A new ADR was not needed: AGENTS.md asks for
  one only when a boundary listed in ADR-0013 changes (adjustment runs, decisions, another system
  role, a generic runner), and this tool changes none of them. It is also recorded in
  `docs_page/nova-spau.md` (§ Modification inventory, with the switches the administrator must
  turn on), in security-model R27, in `extensions.md` and in roadmap FEAT-104.

## What was done

**FK6.1 — deterministic classification.** File `src/extensions/nova-spau/modifications.ts`.

| Rule | Classification | When it applies |
|---|---|---|
| R1 | conflict | Checked first. The object has both a modification and a note, or a customer version is followed by a newer SAP version. |
| R2 | reset candidate | Only with proof: the ACTIVE source, read directly, equals the newest stored version authored by `SAP`. |
| R3 | adopt, not verified | The note rows carry no note number. |
| R4 | adopt note | The note number is in `SMODILOG`. |
| R5 | adjust | A modification with an SAP base. |
| R6 | review | Any other case. |

How an object is classified:
- The most cautious part decides the object.
- Parts without version evidence count with the object-level rules.
- These cases never allow a reset: a capped read, an incomplete history, a failed read, or a version
  without a readable number.

**FK6.2 — inventory traps.**
- `SUB_NAME` of a method: the class name is padded to 30 characters. The name is split at position
  30. If the padding has been lost, completely or partly, the split falls back to the blank run and
  the entry is flagged.
- Rows with `OPERATION = 'NOTE'` are separated on the client. There is no SQL filter, because one
  would also drop NULL values. A blank operation counts as a modification.
- `CCIMP` maps to the ADT include `implementations` (local classes). The other suffixes are mapped
  too.
- The delta base is a stored version whose author is exactly `SAP`.
  - The work states `00000` and `99999` are excluded.
  - The active source is read directly and is never taken from the version list. Core already
    documents that the newest entry in that list is not always the active state
    (`src/adt/transport-diff.ts`).

**Already there before this work.**
- In nova-spau: the worklist (category, status, note, transport) and the check run. There was no
  classification and no SMODILOG reading.
- In the skill `sap-erp-clean-core-refactor`: `SMODILOG` is named only as a source in
  `chain.json` / `decision-scenarios.json`.

The skill is unchanged. `check:skill-refs` and `check:clean-core-skills` only validate core tools,
and both are green.

**Sources.** The rules and the code are the fork's own. No text or code from `sapdev-ai`
(GPL-3.0) or the Ciltress skill was read or copied. The work used only the summary in the task.

**DOC6.** In the fork, release-please runs only for `arc-mcp/arc-1`: the `release.yml` job has the
condition `if: github.repository == 'arc-mcp/arc-1'`. Results:
- no release PR is open, and none will ever be opened;
- no release note was written;
- deciding whether to enable fork releases is up to the PO.

## Tests

- `tests/unit/extensions/nova-spau-modifications.test.ts`: 72 tests. They cover every rule, every
  trap and every review finding. Each was red before its fix and green after: the test was written
  first and failed, then it passed. The red runs are listed in the session log.
- `nova-spau.test.ts` and `nova-spau-boundary.test.ts`:
  - the plugin now has three tools, with policies write/write/data;
  - with the real dispatcher, the new tool needs the `data` scope and refuses without
    `SAP_ALLOW_PLUGIN_DATA_READ`.

## FK7 — fork checks (run on `a25562e`, the head before this file; this file adds no code)

| Check | Result |
|---|---|
| `npm ci` | exit 0 |
| `npm run build` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 |
| `check:sizes` | exit 0 |
| `validate:policy` | exit 0 |
| `check:skill-refs` | exit 0 |
| `check:clean-core-skills` | exit 0 |
| `npm test` (full) | 499 files, 13237 tests, all green, exit 0 |

Per extension (`npx vitest run tests/unit/extensions/<name>`):

| Extension | Result |
|---|---|
| nova-spau | 4 files, 191 tests, green |
| nova-sap-notes | 3 files, 64 tests, green |
| nova-retrofit | 1 file, 59 tests, green |
| nova-object-writer | 4 files, 75 tests, green |

There are no reds, so there were no reds to compare with `main`. A first full run of `npm test`
found one red: a test of mine in an intermediate state that relied on test order. It was fixed;
`main` was not involved.

**No test was run on a real SAP system.** None is available, and none is claimed.

## Independent verification (separate read-only agent)

**First pass:**
- **B1 (blocker):** the SAP version was compared with itself, which produced a false reset.
- **M1:** parts without evidence were ignored.
- **M2:** a shared read was classified with the input of the first object.
- **M3:** `historyComplete` was ignored.
- **M4:** a capped read still gave confident classifications.
- There were also minor findings.

All of these are fixed, each with a test that was red first.

**Second pass:** B1 and M1–M4 are confirmed closed, and the docs match the code. One minor finding
remained, a version without a readable number, and it is fixed in `a25562e`.

## Open points

- Live checks, recorded in FEAT-104 and in the live-checks table of the guide:
  - the semantics of the `SMODILOG` fields (`METH` padding, `OPERATION` values, the note number in
    `INT_NAME`);
  - whether `TABLE_QUERY` keeps inner blanks;
  - whether the `SAP` author and the `00000`/`99999` numbers appear in the ADT version lists;
  - whether method changes appear in the `main` list.
- R1 for notes covers only an overlap with a modification. A "note implemented, then SAP changed the
  object" case stays R2 or R4 by design (the classic SPAU reset of an obsolete note).
- `objectType`/`objectName` filter with exact equality; there are no patterns.
- At most 20 sources per call. The rest are flagged and can be narrowed with `objectName`.
