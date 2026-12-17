# ADR 0014 — Transaction and DDIC-view writes through an extension service

**Status:** Accepted for the fork, pending live qualification (2026-12-17)
**Related:** [ADR-0009](0009-abap-execution-and-rfc-belong-in-extensions.md),
[ADR-0012](0012-sap-note-download-through-a-local-extension-service.md) (same local-service model),
[ADR-0013](0013-read-only-spau-support-through-extension-execution.md),
[extension guide](../../docs_page/extensions.md), [operator guide](../../docs_page/nova-object-writer.md),
evidence [TRAN](../research/abap-types/types/tran.md#write-path-evidence-2026-12-17) and
[VIEW](../research/abap-types/types/view.md#write-path-evidence-2026-12-17),
roadmap [FEAT-105](../../docs_page/roadmap.md#feat-105), [FEAT-106](../../docs_page/roadmap.md#feat-106),
[FEAT-62](../../docs_page/roadmap.md#feat-62)

## Context

Nova moves customer objects from ECC to S/4HANA by double maintenance without retrofit: the object is
created again in the S/4HANA development system and transported from there. The product owner decided
on 17 December 2026 to start with the frequent types; this ADR covers transaction codes (`TRAN`) and
classic DDIC views (`VIEW`, with the SE54 maintenance dialog as a separate case).

ADT offers no write resource for either type on the releases Nova targets:

- **TRAN.** ADT has a server-driven `TRAN/T` object at `/sap/bc/adt/aps/iam/tran` (used by sapcli),
  but it is absent from discovery and answers 404 on the tested 7.50, 7.58 and 8.16 systems
  ([2026-04-28 research](../research/2026-04-28-adt-transaction-source-write.md),
  [TTYP plan](../plans/completed/2026-06-25-ttyp-read-write.md)). The VIT URL
  `/sap/bc/adt/vit/wb/object_type/trant/…` is a read-only metadata view.
- **VIEW.** SAP's ABAP keyword documentation states: "Table views cannot be maintained using the
  Dictionary DDL in the ABAP development tools for Eclipse" (ABENDDIC_TABLE_VIEWS, latest). The
  Software Heroes ADT feature matrix lists editors for structures, data elements, domains, tables and
  lock objects, none for table views. `/sap/bc/adt/ddic/views` has no URI mapping on 7.50 (recorded
  probe) and the VIT `viewdv` URL is metadata only.

SAP's API release data (SAP/abap-atc-cr-cv-s4hc, private cloud and on-premise) lists as **classic
APIs** (clean-core level B): `RPY_TRANSACTION_INSERT` and `RPY_TRANSACTION_DELETE` (FUGR
`STRAN_DT_API`), `DDIF_VIEW_PUT`/`DDIF_VIEW_GET` (FUGR `SDIF`), `RS_CORR_INSERT` and
`TR_TADIR_INTERFACE`. There is no `RPY_TRANSACTION_UPDATE`. `DDIF_VIEW_ACTIVATE` exists in `SDIF`
but is **not** in that list (internal); the classic list has `RS_DD_CHECK_ACTIVATE`. No released or
classic API generates an SE54 maintenance dialog (only `VIEW_MAINTENANCE_CALL`, which runs one).

ADR-0009 keeps function-module calls, RFC and custom ABAP helpers out of core; they belong in
explicitly configured extensions. ADR-0012 set the model: a customer ICF service in the local
package `$ZNOVA` of the development system, called by an in-tree extension.

## Decision

1. **Core gains no TRAN/VIEW write.** `SAPWrite` is unchanged. FEAT-62 stays the core path for TRAN
   once a release advertises `/sap/bc/adt/aps/iam/tran`; core never imports the extension.
2. **One narrow, generic core addition: `ctx.gates`** (`src/server/safe-http-client.ts`,
   `src/public/types.ts`). An extension that writes through its own non-ADT service gets two checks
   against the per-request server ceiling: `checkObjectPackage(pkg)` (the same `checkPackage` core
   uses for ADT writes, including subtree resolution, fail-closed) and `checkTransportRequest(tr)`
   (`SAP_ALLOWED_TRANSPORTS`). They grant nothing and expose no configuration. Without them an
   extension cannot honor `SAP_ALLOWED_PACKAGES`, because the ICF path carries no package.
3. **The extension `nova-object-writer`** (`src/extensions/nova-object-writer/`) is inert until
   listed in `ARC1_PLUGINS` and has two on-premise `write` tools, no other entry point:
   - `Custom_NovaTransactionCreate` — create only; kinds report, dialog, parameter, variant.
     OO transactions are out of v1 (no verified classic API).
   - `Custom_NovaViewWrite` — create or replace a database, projection or maintenance view
     definition and activate it. The maintenance dialog is never generated (FEAT-106).
4. **Every kind is switched off twice** until its live qualification passes (FEAT-105): in the
   extension (`NOVA_OBJECT_WRITER_KINDS`, empty by default) and in the ABAP service (`c_verified_*`
   constants, all `abap_false` in the sample).
5. **The ABAP service** (`ZCL_NOVA_OBJECT_WRITER_HTTP` + `ZCL_NOVA_OBJECT_WRITER`) lives only in the
   S/4HANA development system, in `$ZNOVA`, published as documentation
   (`docs/extensions/nova-object-writer/abap/`). It calls only `RPY_TRANSACTION_INSERT`,
   `RS_CORR_INSERT`, `DDIF_VIEW_PUT` and `DDIF_VIEW_ACTIVATE`, never deletes, never generates code,
   never runs a transaction or report and has no dispatcher. `DDIF_VIEW_ACTIVATE` is internal; the
   live qualification decides between it and `RS_DD_CHECK_ACTIVATE`.

## Gates (in the order they run)

| Gate | Where | Effect |
|---|---|---|
| `ARC1_PLUGINS` lists the extension | server config | nothing reachable otherwise |
| `write` scope; `SAP_DENY_ACTIONS` by tool name | dispatcher | refused and audited before the handler |
| kind enabled in `NOVA_OBJECT_WRITER_KINDS` | extension | refused before any SAP call |
| object name and package in the customer namespace (Z, Y, configured `/NS/`), package not `$` | extension, again in the service (`TRNSPACE` for `/NS/`) | SAP objects and local packages refused |
| `ctx.gates` present | extension | an older host refuses all writes |
| `SAP_ALLOWED_TRANSPORTS` allows the request | `ctx.gates` | refused otherwise |
| `SAP_ALLOWED_PACKAGES` does **not** allow `$ZNOVA` | `ctx.gates` | refused if core could rewrite the service |
| `SAP_ALLOWED_PACKAGES` allows the object's package | `ctx.gates` (core `checkPackage`) | refused otherwise |
| existing object: create refuses, update needs the same REAL package | extension (ADT VIT metadata, 404 = absent, other errors refuse) and service (`TADIR`) | no overwrite, no package move |
| service handler class in `$ZNOVA` | extension (ADT) and every answer (`servicePackage`) | refused otherwise |
| `SAP_ALLOW_PLUGIN_RAW_WRITES` + `SAP_ALLOW_WRITES` | core `ctx.http.post` | default off |
| development client; package has a transport layer; request is a modifiable workbench request (`E070` `K`/`D`); `S_DEVELOP` for the object, package and activity | service | SAP-side backstop under the caller's identity |
| POST needs `Content-Type: application/json` and `X-Nova-Request-Id`; unknown JSON keys refused | service | CSRF barrier, closed request shape |
| answer names the same object, kind, package and transport | extension | otherwise reported as an error |

Every call is audited by the dispatcher (`tool_call_start`/`tool_call_end` with plugin name, user,
arguments and outcome); the extension also logs type, kind, name, package, transport and outcome.

**Instance obligations** (as ADR-0012/0013): `SAP_ALLOW_WRITES=true` also opens core writes, so the
Nova instance denies `SAPWrite,SAPActivate,SAPManage,SAPTransport,SAPGit` and keeps `$ZNOVA` out of
`SAP_ALLOWED_PACKAGES`. The second rule is now **checked** by the extension (gate above); the first
stays an operator obligation.

## Consequences

- Nova can create transactions and classic views in the S/4HANA development system on a transport,
  with the same package and transport ceiling as core ADT writes, once each kind is qualified live.
- `ctx.gates` is available to every extension; it only narrows.
- A view created through `RS_CORR_INSERT` whose `DDIF_VIEW_PUT` then fails leaves a TADIR/request
  entry without a definition; the answer reports `failed` and Basis cleans up. View update replaces
  the whole definition (fields not listed are dropped).
- Generated maintenance dialogs (function group, screens, `TVDIR`) must still be generated in SE54 by
  a person after the view is active (FEAT-106).
- Live behavior is unproven: every SAP interface in the ABAP sample is marked `VERIFY LIVE`.

## Alternatives rejected

- **Core `SAPWrite type=TRAN` on `/aps/iam/tran`:** absent on every tested release; stays FEAT-62.
- **ADT VIT URL as a write target:** read-only metadata view; no evidence of PUT support.
- **`ctx.run.classRun` with a console class:** cannot pass the definition (no parameters, FEAT-76).
- **Generating the SE54 dialog in the service:** no released or classic API; generation of screens
  and function groups is code generation and needs its own ADR.
- **An extension-own package allowlist:** would duplicate `SAP_ALLOWED_PACKAGES` and drift from it.

Changing these boundaries (deletion, dialog generation, OO transactions, other object types, a
generic dispatcher) requires a new ADR and security review.
