# ADR 0017 — Import status of released requests from the tp import logs

**Status:** Accepted for the fork, pending live qualification (2026-12-17)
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
3. **Conservative rule.** `imported` only with a main-import step `I` whose return code is below 8;
   `failed` for 8 or higher; `in_progress` for 5000+ or a TPSTAT main import without a code;
   otherwise `no_evidence` with the TPALOG copy end — never "not imported". RC 152 is ignored. Errors
   can only delay a carry-over, never advance it.
4. **TPSTAT attribution.** TPSTAT rows decide only when the server confirms the connected system is
   the target: `ARC1_IDE_SYSTEM_ID` (the configured real SID) equals the target SID, and no TPSTAT row
   belongs to a tp call (TPSTAT `TIMESTAMP` = TPALOG `TPSTAT_KEY`) that TPALOG records for another
   system. Otherwise they are shown, not used. A wrong `ARC1_IDE_SYSTEM_ID` (for example copied from
   another instance) is the residual risk; it is documented as safety-relevant. TPALOG rows are
   filtered by `TARSYSTEM`, so they may answer for another system of the same transport directory.
5. **Client.** A `SID.CLIENT` target needs the step's client — `TARSYSTEM` suffix, else TPALOG
   `TRCLI` or TPSTAT `TARCLI` — to equal it or be `ALL`; a blank client is shown, never decisive. A
   `SID` target counts an import into at least one client. `overallReturnCode` groups one tp call by
   its key, else the steps after the previous main import.
6. **Degradation.** An SAP-side refusal of one table (authorization, missing table) answers from the
   other with `complete: false`, and `no_evidence` then makes no "up to" claim; both refused fails the call.
   ARC-1's own gates are never degraded.
7. **Never writes.** No STMS refresh is triggered; reading TPALOG through data preview does not
   refresh it. Basis is advised to schedule the import-history refresh (Nova retrofit guide).

## Consequences

- Nova can apply P16 without ABAP or RFC (ADR-0009 respected), with a known delay: an import after
  the last STMS refresh stays `no_evidence` unless TPSTAT is attributed or Basis refreshes the history.
- The read-only technical user needs display authorization for TPALOG, TPALOGHDR and TPSTAT.
- The same TPALOG caveat applies to the `nova-retrofit` `alreadyImported` answer.
- In the PO's "after test/production" scenario Nova reads everything (released list, objects, code,
  remote ATC) from the chosen ECC system through its dedicated read-only ARC-1 instance, development
  as fallback; `released_list` reports `origin` to tell imported requests from local ones there.
- Live qualification on the customer's ECC (formats, authorizations, refresh mechanism, accelerated
  step `i`) is open — FEAT-110.
