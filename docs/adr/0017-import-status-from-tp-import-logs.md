# ADR 0017 — Import status of released requests from the tp import logs

**Status:** Accepted for the fork, pending live qualification (2026-12-17; amended the same day after
the independent verification, see "PO decisions of 2026-12-17")
**Related:** [ADR-0014](0014-released-transport-read-for-double-maintenance.md),
[ADR-0009](0009-abap-execution-and-rfc-belong-in-extensions.md),
[research](../research/2026-12-17-transport-import-status.md), roadmap
[FEAT-110](../../docs_page/roadmap.md#feat-110), [tools reference](../../docs_page/tools.md#saptransport)

## Context

Nova PO decision P16: a released ECC change request is carried over to S/4HANA at release, after its
import into the ECC test system, or after its import into ECC production (default). Nova must know,
read-only and without ABAP, RFC or function modules, whether and when a request was imported into an
ECC system and with which return code.

Research: SAP records each tp step in the ALOG files of the transport directory. The database tables
reachable through the TABLE_QUERY route are TPALOG (a TMS copy of ALOG, refreshed only when the STMS
import history is opened or refreshed — TPALOGHDR records the window copied) and TPSTAT (the import
monitor, written by tp in the database of the system it imports into, without a system column on
every release). Neither alone is complete; the authoritative ALOG is reachable only through ABAP/RFC.

## Decision

1. **One new read action, `SAPTransport(action="import_status")`**, in the existing tool. Inputs:
   `ids` (1–100 CTS request numbers, validated before any SQL) and `target` (`SID` or `SID.CLIENT`,
   validated). A separate action, not a `released_list` option, because it reads other tables, on
   another system (the import target, not the source), and answers a different question per id.
2. **Fixed allowlist** `TPALOG`, `TPALOGHDR`, `TPSTAT`, read with fixed columns through
   `runTableQuery`. Policy key `SAPTransport.import_status` = `data` scope + `OperationType.Query`
   (so `SAP_ALLOW_DATA_PREVIEW` applies); `SAP_BLOCKED_DATA_SOURCES` and the per-call data budget
   apply unchanged; the handler requires `SAP_ALLOW_TRANSPORT_HISTORY_READ` and refuses when
   `SAPRead.TABLE_QUERY` is denied; a deny of `SAPTransport.import_status`, `SAPTransport`,
   `SAPRead.TABLE_QUERY`, `SAPRead` or `SAP.read` denies it at dispatch. Not admitted on multi-target
   routes (deny-by-default allowlist unchanged).
3. **Conservative rule.** `imported` only with a main-import step `I` whose return code is below 8
   (so `0005` and `0007` count, like `0000`–`0006`); `failed` for 8 or higher; `in_progress` for
   5000+ or a main import (TPALOG or TPSTAT) without a readable return code; `incomplete` when the
   rows read for the request were cut at the row cap (see 6); otherwise `no_evidence` with the TPALOG
   copy end — never "not imported". RC 152 is ignored. Errors can only delay a carry-over, never
   advance it.
4. **TPSTAT attribution.** TPSTAT rows decide only when the server confirms the connected system is
   the target: `ARC1_IDE_SYSTEM_ID` (the configured real SID) equals the target SID, and no TPSTAT row
   belongs to a tp call (TPSTAT `TIMESTAMP` = TPALOG `TPSTAT_KEY`) that TPALOG records for another
   system. Otherwise they are shown, not used. A wrong `ARC1_IDE_SYSTEM_ID` (for example copied from
   another instance) is the residual risk; it is documented as safety-relevant. TPALOG is filtered
   by `TARSYSTEM` in SQL (`LIKE '<SID>%'`, exact match client-side), so the rows of other systems of
   the same transport domain neither answer for the target nor count against the row cap. Because
   that read no longer returns other systems, the cross-check is a separate bounded query:
   `TPSTAT_KEY IN (<TPSTAT keys>) AND TARSYSTEM NOT LIKE '<SID>%'` — any row naming another SID
   withdraws attribution; an SAP refusal of that query, or a cut answer without such a row, withdraws
   it too (the check could not be completed; second verification, N2). The query asks for 11 rows and
   only an answer of more than 10 counts as cut, so a complete answer of exactly 10 keeps a correct
   attribution (third verification, A-S1).
   **TPSTAT `TARSYSTEM` is not read.** The research lists it only "on newer releases" and its
   presence per release is not live-qualified; asking for a column that is absent makes SAP refuse
   the whole TPSTAT query, which would lose the evidence on exactly the older ECC systems Nova reads,
   and retrying without it would hide real refusals. The configured SID plus the TPALOG cross-check
   cover attribution; reading the column where it exists is part of FEAT-110.
5. **Client.** A `SID.CLIENT` target needs the step's client — `TARSYSTEM` suffix, else TPALOG
   `TRCLI` or TPSTAT `TARCLI` — to equal it or be `ALL`; a blank client is shown, never decisive. For a
   `SID` target the **newest main import over all clients decides** (PO decision 2026-12-17): a
   clean import into client 100 followed by a failed one into client 200 answers `failed`. This is
   the prudent rule — it can only delay a carry-over. A caller that knows the client (Nova, for the
   client its carry-over rule waits for) passes `SID.CLIENT`; that form is supported and tested.
   `overallReturnCode` groups one tp call by its key, else the steps after the previous main import.
6. **Degradation.** An SAP-side refusal of one table (authorization, missing table — only an
   `AdtApiError`) answers from the other with `complete: false`, and `no_evidence` then makes no "up
   to" claim; both refused fails the call. ARC-1's own gates (safety ceiling, blocklist, data budget)
   are never degraded. Rows are read for ten requests at a time, at most 1,000 rows per table and
   group, without ORDER BY (7.50/7.51 refuse it), so SAP drops arbitrary rows when a group is cut. A
   request whose TPALOG rows (or attributed TPSTAT rows) were cut is **`incomplete`**: not decided,
   `importedAt`/`returnCode`/`evidence` null, `stepsComplete: false`, the newest main import seen named
   only in `outcome` (PO decision 2026-12-17).
7. **Never writes.** No STMS refresh is triggered; reading TPALOG through data preview does not
   refresh it. Basis is advised to schedule the import-history refresh (Nova retrofit guide).

## PO decisions of 2026-12-17 (after the independent verification)

The verification report (`docs/audit/2026-12-17-verifica-transport-imports.md` on the verification
branch) found two contract gaps; the PO decided:

1. **A cut read never decides.** With an incomplete TPALOG/TPSTAT read the answer is neither
   `imported` nor `failed` but the explicit status `incomplete` (point 6); TPALOG is filtered by
   `TARSYSTEM` in SQL so the cap is reached far less often (point 4).
2. **The code's rule for a `SID` target stands** (newest main import over all clients decides), as the
   prudent one; this ADR and `docs_page/tools.md` previously said "at least one client" and were
   corrected (point 5). Callers that know the client pass `SID.CLIENT`.
3. **One full profile.** The single "full" test profile (`FULL` in
   `tests/unit/handlers/handler-test-config.ts`, source of every `*-full-*` and hyperfocused fixture in
   `tests/fixtures/tool-definitions/`) turns on every gate, `allowTransportHistoryRead` included, so the
   full snapshots show `import_status`. No parallel full variant exists or is added: a new gate flag
   joins `FULL`. `tests/unit/handlers/full-profile.test.ts` enforces it.

## Consequences

- Nova can apply P16 without ABAP or RFC (ADR-0009 respected), with a known delay: an import after
  the last STMS refresh stays `no_evidence` unless TPSTAT is attributed or Basis refreshes the history.
- The read-only technical user needs display authorization for TPALOG, TPALOGHDR and TPSTAT.
- The same TPALOG caveat applies to the `nova-retrofit` `alreadyImported` answer.
- In the PO's "after test/production" scenario Nova reads everything (released list, objects, code,
  remote ATC) from the chosen ECC system through its dedicated read-only ARC-1 instance, development
  as fallback; `released_list` reports `origin` — the prefix of the request number, by convention the
  SID of the system that created it (not guaranteed after a system copy or rename) — to tell imported
  requests from local ones there.
- Live qualification on the customer's ECC (formats, authorizations, refresh mechanism, accelerated
  step `i`) is open — FEAT-110.
