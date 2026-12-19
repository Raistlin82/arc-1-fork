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

---

## Second round — after the adversarial verification of `e67f7c3` (verdict: NOT READY)

The report is in branch `verifica/nova-spau-idee-2026-12-19`, commit `1bf9352c`. It found three false "reset" cases (I1–I3) and two follow-ups (S1, S2). Its test file `tests/unit/extensions/verifica-nova-spau-idee.test.ts` is now in this branch. Before the fixes it had 4 red tests (I1 ×2, I2, I3).

| Item | Action | Proof |
|---|---|---|
| **I1** — a customer version without a readable number was ignored by R1 | Fixed. For R1 every entry counts unless it is a known work state, also one without a readable number. | 2 verification tests: red before, green after; plus a pure-rule test. |
| **I2** — note-only object, customer version before the newest SAP version (between two SAP versions, or before the only one), active = SAP | **PO decision (19/12, «Reset, come SPAU»):** it stays `reset_candidate`, as SPAU does with an obsolete note. The verification test was adapted to check the decided behaviour and is marked as a PO decision. Also written in `docs_page/nova-spau.md` (R2 row) and in the ADR-0013 amendment. | Verification test (adapted), plus a pure-rule test. |
| **I3** — modification, customer version after the newest SAP version, active = SAP | Fixed: R6 «ask a person». The check covers both modifications and notes. The PO decision covers only a customer version *before the newest* SAP version of a note-only object. | Verification test: red before, green after; plus pure-rule tests. |
| **S1** — dates sorted as text when one cannot be parsed | Recorded as a follow-up in FEAT-104. | Test: an unparseable date never gives a reset. |
| **S2** — a customer user named `SAP` | Recorded as a follow-up and as a live check in FEAT-104, and added to the live-checks table of the guide. | — |

**Short internal verification (separate read-only agent).**
- I1 and I3 are closed for every ordering, and the fix opens no new path to a false reset. I2 applies only to note-only objects.
- Three minor findings remained. I closed all of them, in the cautious direction:
  - a note-only object with a customer version *after* the newest SAP version → R6;
  - a customer inactive draft (`99999`) → R6, for modifications and for notes;
  - tests for equal timestamps, an SAP entry without a number after the base, and an unparseable date.
- The first two each had a test that was red before the fix and green after. The other three cases were already handled.

Checks on the final commit of this round:
- `build`, `typecheck`, `lint`, `check:sizes`, `validate:policy`, `check:skill-refs`, `check:clean-core-skills`: all exit 0.
- `npm test`: 500 files, 13265 tests, all green (run on `c57499c`).
- `tests/unit/extensions/`: 417 green.

## Third round — documentation follow-ups after verification 2 (`612ee313`: ready for main)

- **S3:** the ADR-0013 amendment, the guide's R2 row and this file now say that the PO decision I2 applies to a customer version *before the newest SAP version*: between two SAP versions, or before the only one. Two code comments in `modifications.ts` were reworded the same way. Nothing else changed in the code.
- **S4:** FEAT-104 now separates the two cases for a date that cannot be read:
  - for modifications, the tested cases err toward conflict;
  - for a note-only object, a customer version with such a date can be ordered before the newest SAP version and then gives R2. This has to be checked live.

## Sixth round — FK6/FK7 check on `main` (`de16d14`), branch `feat/nova-spau-idee-sesto`

**Ready for adversarial verification.** No code changed: this section is the only diff
(`git diff de16d14...feat/nova-spau-idee-sesto`).

- **FK6:** already on `main` (the first three rounds above). `origin/feat/nova-spau-idee` equals
  `de16d14`, so it held no work outside `main`. Nothing was added.
- **FK7:** run again on `de16d14`, in this order:

| Check | Result |
|---|---|
| `npm ci` | exit 0 |
| `npm run build` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 |
| `check:sizes`, `validate:policy` | exit 0 |
| `check:skill-refs`, `check:clean-core-skills` | exit 0 |
| `npm test` (full) | 500 files, 13265 tests, all green, exit 0 |

All tests are unit tests with simulated SAP responses. **No test was run on a real SAP system.**

**Open point for the PO (via the coordinator):** the skill `sap-erp-clean-core-refactor` does not
name `Custom_NovaSpauModifications`. That was the earlier round's choice (`check:skill-refs` covers
only core tools). Whether to add it is still to decide.

### Sixth round, second step — skill reference (PO decision, 2026-12-19 ~18:55 UTC)

**Ready for adversarial verification.** Exact commit: the one that adds this section (head of
`feat/nova-spau-idee-sesto`). Review `git diff de16d14...feat/nova-spau-idee-sesto`.

- **PO decision, reported by the coordinator:** the skill `sap-erp-clean-core-refactor` names
  `Custom_NovaSpauModifications` where it works on SPAU, and says it is used only when the
  `nova-spau` extension is loaded. This closes the open point above.
- Commit `4265bef` (docs only, no code):
  - `SKILL.md`: a new SPAU point in the upgrade mode;
  - `WORKFLOW.md`: in the release-upgrade sequence, before SUM and after SUM (while SPAU is still open);
  - `PATTERNS.md` §16: the source of the `business_modification` driver.
  Each mention says that a person still decides in SPAU/SE95/SNOTE, and what to do without the extension.
- No new test: the change is skill text only. The guards are `check:skill-refs` and
  `check:clean-core-skills` (a test on the wording would be a test on the text).

FK7 run again on `4265bef`:

| Check | Result |
|---|---|
| `npm ci`, `npm run build`, `npm run typecheck`, `npm run lint` | exit 0 |
| `check:sizes`, `validate:policy` | exit 0 |
| `check:skill-refs` (13 tools, 30 skills, 535 calls), `check:clean-core-skills` | exit 0 |
| `npm test` (full) | 500 files, 13265 tests, all green, exit 0 |

Unit tests with simulated SAP responses only; **no real SAP system**.

Open points: none from this round. The FEAT-104 live checks remain as recorded above.
