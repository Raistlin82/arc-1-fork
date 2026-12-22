# ADR 0014 — Released-transport read for Double Maintenance and Customizing request creation

**Status:** Accepted for the fork, pending live qualification (2026-12-17)
**Related:** [ADR-0009](0009-abap-execution-and-rfc-belong-in-extensions.md),
[research](../research/2026-12-17-released-transport-read.md), roadmap [FEAT-105](../../docs_page/roadmap.md#feat-105),
[tools reference](../../docs_page/tools.md#saptransport)

## Context

Nova performs Double Maintenance from an ECC source system to S/4HANA. Without SAP Cloud ALM it must
read, from the **source** system and read-only, the released transport requests with their release
date/time, owner, category, target and objects — for Customizing also the table keys (E071K). WOLF
already tracks the change requests it has processed, so the read must support a **delta** (exclude a
list of processed requests, or read only what was released after a date/time) and an explicit
**only** list (for example the requests of the initial run). On the **target** S/4HANA system Nova
must also create Customizing requests.

Product-owner decisions: D1 — a fixed read in the fork of E070/E071/E07T/E071K/E070C behind a server
switch that is off by default and respects the TABLE_DATA route chosen by the administrators; Q18 —
Nova creates the Customizing request through the fork.

Research (see the linked note) shows that the ADT Transport Organizer resource already carries the
release moment (`tm:lastchanged_timestamp`, E070 AS4DATE/AS4TIME) and the object list, but **not**
the E071K keys, and that its only server-side date filter is a stored *search configuration*, which
is a write on the source system.

## Decision

1. **One new read action, `SAPTransport(action="released_list")`**, inside the existing tool (no new
   tool; schema budget respected). Filters: `ids`, `excludeIds`, `releasedFrom`/`releasedTo`
   (inclusive, SAP system time), `user` (owner), `requestType` (K/W), `target`; sorted by release
   time and paged with `offset`/`maxResults` (≤100).
2. **Two sources, chosen explicitly by the caller** so the authorization decision is a function of
   the arguments:
   - `source="adt"` (default): GET-only Transport Organizer reads, `read` scope, no switch. No keys;
     date filters are client-side; undated entries are reported as an incomplete result.
   - `source="tables"`: fixed structured queries of **only** E070, E07T, E070C, E071 and E071K through
     the existing `runTableQuery` (TABLE_QUERY) path. Dispatch synthesizes the policy key
     `SAPTransport.released_list_tables` → `data` scope + `OperationType.Query` (so
     `SAP_ALLOW_DATA_PREVIEW` applies); the data-source blocklist and the per-call data response
     budget apply unchanged. The handler additionally requires the new server switch
     `SAP_ALLOW_TRANSPORT_HISTORY_READ` (default `false`) and refuses when `SAP_DENY_ACTIONS` denies
     `SAPRead.TABLE_QUERY` — the administrators' choice of data route is honoured. A deny of
   `SAPTransport.released_list`, `SAPRead.TABLE_QUERY`, `SAPRead` or `SAP.read` also denies the
   synthesized `released_list_tables` key at dispatch. Request numbers are
     validated against the CTS shape before any SQL is built; values are quoted by the shared builder.
3. **Never write to the system being read.** No search configuration, no lock, no POST other than the
   data-preview query the TABLE_QUERY route already uses.
4. **Customizing request creation** uses `SAPTransport(action="create")` with `requestType="W"`. Since the
   merge of upstream v1.13.0 (2026-12-22) this is upstream's implementation
   ([#1268](https://github.com/arc-mcp/arc-1/pull/1268), verified by upstream on 7.50, 7.58 and 8.16), not
   the fork's own: same `tm:root/newrequest` resource, gates, discovery-gated refusal on 7.50/7.51 and
   refusal of `package`/`transportLayer`. Three differences from the fork's first version: `target` may be
   omitted (SAP then creates a local request), a description over 60 characters is left to SAP instead of
   refused, and a read-back that fails is an error naming the created request instead of a success with a
   warning. Callers that need a target must pass it (Nova does).
5. **Multi-target** routes do not admit `released_list` or the new parameters (deny-by-default
   allowlist unchanged).

## Consequences

- Nova can compute a delta against WOLF's processed list without Cloud ALM and without any ABAP or
  RFC helper (ADR-0009 respected).
- The tables source needs the caller's SAP authorization for data preview of the CTS tables
  (`S_TABU_DIS`/`S_TABU_NAM` for E070…E071K) — SAP still decides.
- One call shares one data-preview response budget: header scans above 1,999 rows are refused and
  page details are bounded; callers narrow the window or lower `maxResults`.
- Live qualification on the customer's ECC release (ADT availability of the organizer resource,
  `tm:lastchanged_timestamp` in the list tree, freestyle availability for TABLE_QUERY, E071K shapes)
  and of `tm:type="W"` creation with a `SYS.CLIENT` target is open — FEAT-105.
