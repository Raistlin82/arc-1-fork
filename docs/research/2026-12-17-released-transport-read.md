# Released transport requests for Double Maintenance — ADT evidence and table fallback

**Date:** 2026-12-17 · **Scope:** `SAPTransport(action="released_list")`, `create requestType="W"` ·
**Decision:** [ADR-0014](../adr/0014-released-transport-read-for-double-maintenance.md) ·
**Live status:** not live-tested in this change — every item marked *to verify live* is open (FEAT-105).

## Question

Without SAP Cloud ALM, Nova must read from the ECC source system (read-only) the released transport
requests with release date/time, owner, category (K/W), target and objects — including the
Customizing table keys — and compute a delta against WOLF's processed list. Does ADT already provide
this, so that no table read is needed?

## Sources

- Live a4h S/4HANA 2023 (SAP_BASIS 758) response of `GET /sap/bc/adt/cts/transportrequests/A4HK906291`
  (Accept `application/vnd.sap.adt.transportorganizer.v1+xml`), committed earlier as
  `tests/fixtures/xml/transport-released-a4h-758.xml`.
- Existing fork code and research: `src/adt/transport.ts` (`listTransports`, `parseTransportList`,
  `createTransportWithTarget`, `supportsExplicitTransportTarget`), `docs/plans/2026-08-03-transport-diff.md`,
  `docs/research/2026-08-03-issue-433-follow-up.md`, `docs_page/tools.md` (`history`: complete history
  needs E070/E071).
- `marcellourbani/abap-adt-api` documentation (Context7): `userTransports`
  (`GET …/transportrequests?user=&targets=`), `transportsByConfig` (`configUri`), and
  `createTransportsConfig` / `setTransportsConfig` (POST/PUT of
  `/sap/bc/adt/cts/transportrequests/searchconfiguration/configurations` with `DateFilter`,
  `FromDate`/`ToDate`, `Released`, `WorkbenchRequests`, `CustomizingRequests`, `User`, If-Match etag).
- SAP documentation search (SAP Docs MCP): no public reference for the ADT CTS resources beyond the
  above; DDIC knowledge of E070/E07T/E070C/E071/E071K.

## Findings

| Need | ADT Transport Organizer | Evidence |
|---|---|---|
| Number, owner, description, status | Yes (`tm:number`, `tm:owner`, `tm:desc`, `tm:status`) | live 758 fixture |
| Category K/W/T | Yes on the request (`tm:type="K"`); tasks carry a text type | live 758 fixture |
| Target | Yes (`tm:target`, `tm:target_desc`) | live 758 fixture |
| Release date/time | Yes, indirectly: `tm:lastchanged_timestamp="20260623112344"` equals `adtcore:changedAt` and, for a released request, the E070 AS4DATE/AS4TIME set at release. A `CORR RELE` comment entry (`A4HK906292 20260623 112341 MARIAN`) records each task release. | live 758 fixture |
| Objects (PGMID/OBJECT/OBJ_NAME) | Yes; after release the request carries the merged object list (`tm:abap_object` directly under `tm:request`, plus `tm:all_objects`) | live 758 fixture |
| Customizing keys (E071K) | **No** — no attribute or link carries table keys | live 758 fixture |
| Source/target client (E070C) | **No** (`tm:source_client` only on 758) | live 758 fixture |
| Server-side date filter | **Only via a stored search configuration** (POST/PUT of `searchconfiguration/configurations`) — a write on the source system, refused by D1 | abap-adt-api docs |
| Server-side row limit | No | existing `list` comment |

Conclusions:

1. ADT is enough for Workbench deltas when the caller passes `ids` or a narrow owner, and its
   `lastchanged_timestamp` gives the release moment. *To verify live:* that the **list** tree
   (`transportorganizertree` Accept) also carries `tm:lastchanged_timestamp`, and that ECC exposes
   the organizer resource at all (NW 7.50 is known to; 7.31/7.40 are not verified).
2. ADT is **not** enough for Customizing (no E071K keys, no clients) or for a date-window delta on a
   large source system (no server-side filter without a write). Hence the fixed, default-off table
   read.

## Table read design

Through `AdtClient.runTableQuery` (TABLE_QUERY route: `checkOperation(Query)` →
`SAP_ALLOW_DATA_PREVIEW`, data-source blocklist, per-call response budget; freestyle endpoint, no
ORDER BY because 7.50/7.51 reject it):

| Table | Columns | Filter | When |
|---|---|---|---|
| E070 | TRKORR, TRFUNCTION, TRSTATUS, TARSYSTEM, AS4USER, AS4DATE, AS4TIME | `TRFUNCTION IN (K,W)`, `TRSTATUS IN (R,N)`, `AS4DATE` window, `AS4USER`; or only `TRKORR IN ids` (chunks of 25) | always; ≤1,999 rows or refused |
| E070C | TRKORR, CLIENT, TARCLIENT | `TRKORR IN` | page (or all headers for a `SYS.CLIENT` target filter) |
| E07T | TRKORR, LANGU, AS4TEXT | `TRKORR IN` | page |
| E071 | TRKORR, AS4POS, PGMID, OBJECT, OBJ_NAME, OBJFUNC | `TRKORR IN` (chunks of 10, ≤1,000 rows) | page; `CORR` comment entries dropped |
| E071K | TRKORR, AS4POS, PGMID, OBJECT, OBJNAME, MASTERTYPE, MASTERNAME, VIEWNAME, OBJFUNC, TABKEY | `TRKORR IN` (chunks of 10, ≤1,000 rows) | page; TABKEY returned verbatim |

Tasks are excluded by `TRFUNCTION IN (K,W)` (tasks are S/R/Q/X). Released requests hold the merged
task objects and keys, so the request number alone is enough. Exclusions, the time-of-day part of
the window and the target are applied client-side, then the set is sorted by release moment and id
and paged. Times stay SAP system time.

Budget finding (unit-tested): 10,000 header rows exceed the default 2 MiB per-call data budget, so
the header cap is 2,000 rows; E071/E071K are read ten requests at a time and capped at 1,000 rows
(~0.6 MiB of E071K XML), so a cut group is reported (`objectsComplete: false`) instead of exceeding
the budget. An `ids` list is read from E070 without the other filters (chunks of 25), so each id is
classified as `notFound`, `notReleased` or `filteredOut`, identically to the ADT source.

## Customizing request creation

`tm:root/newrequest` with `tm:type="W"` and an explicit `tm:target` (same resource that sets
TR_TARGET for Workbench requests; discovery-gated through the `transportorganizer` Accept type on
`/cts/transportrequests`, absent on 7.50/7.51). `CreateCorrectionRequest` cannot set the category.
*To verify live:* that S/4HANA accepts `tm:type="W"`, creates a Customizing task for the owner, and
reads back `tm:type="W"`; the handler fails loudly otherwise.

## Open items (to verify live)

- ECC release of the customer: ADT organizer resource present; list tree carries
  `tm:lastchanged_timestamp`; `requestStatus=RN` and `requestType=KW` honoured.
- Freestyle data preview (TABLE_QUERY) available on that ECC release; E070…E071K readable with the
  technical user's `S_TABU_*` authorizations; date and TABKEY formats in the data-preview XML.
- `tm:type="W"` creation on S/4HANA with a `SYS.CLIENT` target under CTC.
- Whether AS4DATE/AS4TIME of a released request can change after release (e.g. repairs); the
  fixture shows them equal to the release.
