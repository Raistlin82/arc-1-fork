# ADR 0016 — DDIC-view read, merge and write through an extension service

**Status:** Accepted for the fork, pending live qualification (2026-12-17)
**Related:** [ADR-0009](0009-abap-execution-and-rfc-belong-in-extensions.md),
[ADR-0012](0012-sap-note-download-through-a-local-extension-service.md) (same local-service model),
[ADR-0013](0013-read-only-spau-support-through-extension-execution.md),
[extension guide](../../docs_page/extensions.md), [operator guide](../../docs_page/nova-object-writer.md),
evidence [VIEW](../research/abap-types/types/view.md#write-path-evidence-2026-12-17) and
[TRAN](../research/abap-types/types/tran.md#write-path-evidence-2026-12-17),
roadmap [FEAT-107](../../docs_page/roadmap.md#feat-107), [FEAT-108](../../docs_page/roadmap.md#feat-108),
[FEAT-62](../../docs_page/roadmap.md#feat-62)

## Context

Nova moves customer objects from ECC to S/4HANA by double maintenance without retrofit. Objects
that only need an identical copy (transactions among them) travel by transport of copies and a TMS
import, outside this ADR (product owner, 17 December 2026). Classic DDIC views are different: the
S/4HANA readiness ATC can report findings on a view over simplified tables, so the S/4HANA copy is
adjusted while the ECC original may keep changing. Nova therefore needs the full view definition from
both systems, a three-way merge (base = ECC version at copy time, current = S/4HANA now, incoming =
ECC now) and a write on S/4HANA, also of single sections.

ADT offers no write resource and no structured read for classic views on any release Nova targets.
SAP's ABAP keyword documentation states that "table views cannot be maintained using the Dictionary
DDL in the ABAP development tools for Eclipse" (ABENDDIC_TABLE_VIEWS). `/sap/bc/adt/ddic/views` has
no URI mapping on 7.50, and the VIT URL `/sap/bc/adt/vit/wb/object_type/viewdv/…` returns metadata
only (name, package, description). Core `SAPRead type=VIEW` uses it and has no fields, joins or
conditions.

SAP's API release data (SAP/abap-atc-cr-cv-s4hc, private cloud and on-premise) lists as **classic
APIs** (clean-core level B): `DDIF_VIEW_GET`, `DDIF_VIEW_PUT` (FUGR `SDIF`), `RS_CORR_INSERT`,
`TR_TADIR_INTERFACE` and `RS_DD_CHECK_ACTIVATE`. `DDIF_VIEW_ACTIVATE` exists in `SDIF` but is **not**
listed (internal). No released or classic API generates an SE54 maintenance dialog.

ADR-0009 keeps function-module calls and custom ABAP helpers out of core; they belong in explicitly
configured extensions. ADR-0012 set the model: a customer ICF service in the local package `$ZNOVA`
of a development system, called by an in-tree extension.

## Decision

1. **Core gains no view write and no transaction write.** `SAPWrite` is unchanged. Transactions are
   copied by transport (FEAT-62 stays the core path if a release ever advertises
   `/sap/bc/adt/aps/iam/tran`). Core never imports the extension.
2. **Two narrow, generic core additions. First: `ctx.gates`** (`createPluginGates` in
   `src/server/safe-http-client.ts`, types in `src/public/types.ts`). An extension that writes through
   its own non-ADT service gets checks against the per-request server ceiling:
   `checkObjectPackage(pkg)` and `isObjectPackageAllowed(pkg)` (core's `SAP_ALLOWED_PACKAGES`
   decision including subtree resolution; an undecidable case throws, never answers "no") and
   `checkTransportRequest(tr)` (`SAP_ALLOWED_TRANSPORTS`), and `checkTransportWrite()`
   (`SAP_ALLOW_WRITES` + `SAP_ALLOW_TRANSPORT_WRITES`, used by `nova-retrofit`). They grant nothing; refusals carry a
   generic message without the allowlists. Plugins are not loaded in multi-target mode; the gates
   refuse there instead of approximating its rules.
   **Second core addition: `ctx.data.tableQuery`** (`createPluginDataReader`), table reads for
   extension tools that declare `data` scope, behind a new default-off opt-in
   `SAP_ALLOW_PLUGIN_DATA_READ`. It is core's `runTableQuery` (SAPQuery `TABLE_QUERY`), so
   `SAP_ALLOW_DATA_PREVIEW`, `SAP_BLOCKED_DATA_SOURCES`, the data-result limits and a
   `SAP_DENY_ACTIONS` entry on `SAPRead.TABLE_QUERY` (or `SAP.read`, from the server or the
   per-request deny list) apply unchanged; explicit columns are required and there is no free SQL.
   Each tool declares its tables (`dataTables` in the tool definition); core refuses any other table,
   and no declaration means no table. The audit records the tool, not the tables.
3. **The extension `nova-object-writer`** (`src/extensions/nova-object-writer/`) is inert until listed
   in `ARC1_PLUGINS` and has three tools:
   - `Custom_NovaViewRead` (`read`) — `GET <service>/view?name=`; the service reads the active
     definition with `DDIF_VIEW_GET` and returns it in the **canonical format** (kind, description,
     maintenance status, delivery class, ordered base tables, fields with key/data element/maintenance
     flag, joins, selection conditions). The extension adds a **fingerprint** (SHA-256 of the
     canonical JSON). Runs where the service is installed: the S/4HANA development system.
   - `Custom_NovaViewReadDdic` (`data`) — for ECC, where no ABAP is installed (product owner,
     17 December 2026, option b; core `SAPRead type=VIEW` returns metadata only). Reads the view from
     a **fixed allowlist** of DDIC tables (`DD25L`, `DD25T`, `DD26S`, `DD27S`, `DD28J`, `DD28S`,
     `TADIR`), explicit columns, equality on the one view name, through `ctx.data` (below), and maps
     it to the **same** canonical format and fingerprint, so the merge is identical for ECC and
     S/4HANA. Off by default (`NOVA_OBJECT_WRITER_DDIC_READ`). It **fails closed**: when it cannot map
     the view faithfully (negation, unsupported operator or view class, foreign-key joins of
     maintenance views, truncation, a pending inactive version) it returns `mappingProblems` and no
     definition or fingerprint, because a partial definition would read as "ECC removed it" in the
     merge. Quotes and the description language are mapped exactly as the service does (the caller
     passes the service user's logon language); either read gives no fingerprint for a view whose
     newest version is inactive.
   - `Custom_NovaViewMerge` (`read`, no SAP call) — three-way merge: scalars by value, fields by
     view-field name, joins by tuple; base tables and selection conditions as whole ordered sections
     (their order carries the primary table and the AND/OR logic). One-sided changes win, equal
     changes merge, different changes or change-versus-removal are **conflicts** listed explicitly
     (the entry keeps `current`); the inputs and the merged definition are checked for consistency.
   - `Custom_NovaViewWrite` (`write`) — `create` with a full definition, or `update` with only the
     sections to replace plus the `expectedFingerprint` of the definition the change is based on.
     The extension re-reads the newest version through the service and refuses when an inactive
     version exists, when the fingerprint differs, or when the service returns no version token; it
     then sends the full canonical definition and the token. The service re-checks the token (DD25L
     date/time) right before `RS_CORR_INSERT` + `DDIF_VIEW_PUT` + activation, and refuses a change of
     view class. This **narrows but does not close** the window for a concurrent SE11/ADT change
     between the re-check and the put (no DDIC enqueue is taken; to verify live whether
     `RS_CORR_INSERT`'s global lock covers it).
4. **Every write kind is switched off twice** until its live qualification passes (FEAT-107): in the
   extension (`NOVA_OBJECT_WRITER_KINDS`, empty by default) and in the ABAP service (`c_verified_*`,
   all `abap_false`). Reads are not switched.
5. **Basis tables:** by default a written view may use customer tables only
   (`NOVA_OBJECT_WRITER_BASE_TABLES=customer`, ABAP `c_allow_sap_base_tables = abap_false`). Views
   over SAP tables — the usual readiness case — need both settings opened deliberately, because a view
   can expose a table's rows outside the table's authorization group (`S_TABU_DIS`/`S_TABU_NAM`).
6. **The ABAP service** (`ZCL_NOVA_OBJECT_WRITER_HTTP` + `ZCL_NOVA_OBJECT_WRITER`) lives only in the
   S/4HANA development system, in `$ZNOVA`, published as documentation (`docs/extensions/nova-object-writer/abap/`).
   It calls only `DDIF_VIEW_GET`, `RS_CORR_INSERT`, `DDIF_VIEW_PUT` and `DDIF_VIEW_ACTIVATE`, never
   deletes, never generates code and has no dispatcher. The live qualification decides between the
   internal `DDIF_VIEW_ACTIVATE` and the classic `RS_DD_CHECK_ACTIVATE`.

## Gates of a write (in the order they run)

| Gate | Where | Effect |
|---|---|---|
| `ARC1_PLUGINS` lists the extension | server config | nothing reachable otherwise |
| `write` scope; `SAP_DENY_ACTIONS` by tool name | dispatcher | refused and audited before the handler |
| strict schema; canonical definition consistent | extension | unknown keys, quotes in values, inconsistent views refused |
| kind enabled in `NOVA_OBJECT_WRITER_KINDS` | extension | create: before any SAP call; update: right after the read that gives the kind |
| view, package and (by default) basis tables in the customer namespace; package not `$` | extension, again in the service (`TRNSPACE` for `/NS/`) | SAP objects and local packages refused |
| `ctx.gates` present | extension | an older host refuses all writes |
| `SAP_ALLOWED_TRANSPORTS` allows the request | `ctx.gates` | refused otherwise |
| `SAP_ALLOWED_PACKAGES` explicitly does **not** allow `$ZNOVA` | `ctx.gates.isObjectPackageAllowed` | refused if core could rewrite the service, or if undecidable |
| `SAP_ALLOWED_PACKAGES` allows the object's package | `ctx.gates.checkObjectPackage` | refused otherwise |
| existing object: create refuses; update needs the same REAL package | extension (ADT VIT metadata, 404 = absent, other errors refuse) and service (`TADIR`) | no overwrite, no package move |
| both service classes in `$ZNOVA` | extension (ADT) and service (`TADIR`); every answer's `servicePackage` | refused otherwise |
| update: newest version active, same fingerprint, same package, version token present | extension (read through the service); token and view class re-checked by the service before the put | lost update refused, best effort (see above) |
| `SAP_ALLOW_PLUGIN_RAW_WRITES` + `SAP_ALLOW_WRITES` | core `ctx.http.post` | default off |
| development client; package has a transport layer; request is a modifiable workbench request of the caller (or holds a modifiable task of the caller); `S_DEVELOP` | service | SAP-side backstop under the caller's identity |
| POST needs `Content-Type: application/json` and `X-Nova-Request-Id`; unknown JSON keys refused | service | CSRF barrier, closed request shape |
| answer names the same view, kind, package and request | extension | otherwise an error; `refused`, `failed` or failed activation return `isError` |

`SAP_ALLOWED_PACKAGES`, `SAP_ALLOWED_TRANSPORTS`, the kind switch of the extension and the
fingerprint exist only in ARC-1: a caller that reaches the ICF node directly (with `S_ICF` and
`S_DEVELOP`) bypasses them and is limited by the service's own checks (client role, namespace, basis
tables, transportable package, own request, view class, version token, `c_verified_*`).

Every call is audited by the dispatcher (`tool_call_start`/`tool_call_end` with plugin name, user,
arguments and outcome); writes are also logged with name, kind, package, request and outcome.

**Instance obligations** (as ADR-0012/0013): `SAP_ALLOW_WRITES=true` also opens core writes, so the
Nova instance denies `SAPWrite,SAPActivate,SAPManage,SAPTransport,SAPGit`. Keeping `$ZNOVA` out of
`SAP_ALLOWED_PACKAGES` is now **checked** by the extension.

## Consequences

- Nova reads a classic view completely on S/4HANA (ECC: open decision), merges the ECC changes into an adjusted
  S/4HANA copy and writes it on a transport, under the same package and transport ceiling as core
  ADT writes, once each kind is qualified live.
- `ctx.gates` is available to every extension; it only narrows. `ctx.data` lets a loaded extension's
  `data` tool read the tables it declares once the admin opts in: load only the extensions an instance
  needs. A `data`-scoped user can still run `SAPRead TABLE_QUERY` on any non-blocked table; no deny entry
  separates the two routes yet (roadmap FEAT-109).
- An update replaces whole sections; a concurrent change makes it refuse (the caller re-reads and
  re-merges), except in the short window described above.
- A view recorded by `RS_CORR_INSERT` whose `DDIF_VIEW_PUT` then fails leaves a request entry without
  a definition; the answer reports `failed` and the developer cleans up.
- Generated maintenance dialogs must still be generated in SE54 by a person (FEAT-108).
- Live behavior is unproven: every SAP interface in the ABAP sample is marked `VERIFY LIVE`, and so is
  the VIT 404 that the extension uses as "absent".

## Alternatives rejected

- **Core `SAPRead`/`SAPWrite` on the VIT URL:** metadata only; no evidence of write support.
- **Reading the DD tables on S/4HANA too:** possible with the same tool, but where the service is
  installed one classic API call (`DDIF_VIEW_GET`) is simpler and maps maintenance-view joins.
- **A read-only Nova service on ECC:** rejected by the product owner (no ABAP on ECC).
- **`ctx.run.classRun` with a console class:** cannot pass a definition (no parameters, FEAT-76).
- **Generating the SE54 dialog in the service:** no released or classic API; code generation needs its
  own ADR.
- **An extension-own package allowlist:** would duplicate `SAP_ALLOWED_PACKAGES` and drift from it.
- **Transaction writes through `RPY_TRANSACTION_INSERT`:** dropped by the product owner in favor of
  transport of copies; the research stays in the TRAN evidence.

Changing these boundaries (deletion, dialog generation, other object types, a generic dispatcher)
requires a new ADR and security review.
