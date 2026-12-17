# Nova object writer (extension)

!!! warning "Fork extension, not yet qualified live"
    `nova-object-writer` belongs to the Nova fork of ARC-1
    ([ADR-0014](https://github.com/Raistlin82/arc-1-fork/blob/main/docs/adr/0014-transaction-and-view-writes-through-an-extension-service.md)).
    Every object kind ships **switched off**, both in the extension and in the ABAP service, until
    its live checks pass ([FEAT-105](roadmap.md#feat-105)). Every SAP interface in the ABAP sample is
    marked `VERIFY LIVE`.

Nova moves customer objects from ECC to S/4HANA by double maintenance without retrofit: each object
is created again in the S/4HANA **development** system and transported from there. ADT has no write
resource for transaction codes or classic DDIC views on the releases Nova targets, so this extension
writes them through a small Nova ABAP service in the local package `$ZNOVA`.

## How it fits together

```
model ──► Custom_NovaTransactionCreate / Custom_NovaViewWrite      (ARC-1, write scope, audited)
            │ kind switch · customer namespace · ctx.gates (packages, transport)
            │ existing-object check (ADT) · service class in $ZNOVA (ADT)
            ▼  POST /sap/bc/znova_obj_writer/{transaction|view}   (SAP_ALLOW_PLUGIN_RAW_WRITES + SAP_ALLOW_WRITES)
       ZCL_NOVA_OBJECT_WRITER_HTTP ($ZNOVA, S/4 development system only)
            │ client role · namespace · package/transport layer · modifiable request · S_DEVELOP
            ▼
       RPY_TRANSACTION_INSERT   |   RS_CORR_INSERT + DDIF_VIEW_PUT + DDIF_VIEW_ACTIVATE
```

| Tool | What it does | What it never does |
|---|---|---|
| `Custom_NovaTransactionCreate` | Creates a customer transaction: report (`TRAN_REPORT`), dialog (`TRAN_DIALOG`), parameter (`TRAN_PARAMETER`, e.g. `SM30` with `VIEWNAME`/`UPDATE`) or variant (`TRAN_VARIANT`) | change or delete an existing transaction; OO transactions |
| `Custom_NovaViewWrite` | Creates or replaces a database (`VIEW_DATABASE`), projection (`VIEW_PROJECTION`) or maintenance view (`VIEW_MAINTENANCE`) definition and activates it | generate the SE54 maintenance dialog; delete a view |

Both answer with the outcome (`created`, `updated`, `refused`, `failed`), the package and request,
the activation state (views) and SAP's messages. A maintenance view answers
`maintenanceDialog: "not_generated"`: generate the dialog in SE54 yourself (see below).

## Which path, and why (evidence)

| Type | ADT write? | Path chosen | Evidence |
|---|---|---|---|
| `TRAN` | No on 7.50, 7.58, 8.16: `/sap/bc/adt/aps/iam/tran` absent from discovery, 404 | extension → `RPY_TRANSACTION_INSERT` (SAP classic API, level B) | [tran.md](https://github.com/Raistlin82/arc-1-fork/blob/main/docs/research/abap-types/types/tran.md#write-path-evidence-2026-12-17) |
| `VIEW` | No: "Table views cannot be maintained using the Dictionary DDL in ADT" (ABAP docs) | extension → `DDIF_VIEW_PUT` (classic API) + `DDIF_VIEW_ACTIVATE` (internal) | [view.md](https://github.com/Raistlin82/arc-1-fork/blob/main/docs/research/abap-types/types/view.md#write-path-evidence-2026-12-17) |
| SE54 dialog | No API | not automated ([FEAT-106](roadmap.md#feat-106)) | — |

If a future release advertises `/sap/bc/adt/aps/iam/tran`, core `SAPWrite` is the better path
([FEAT-62](roadmap.md#feat-62)).

## Enabling it in a Nova ARC-1 instance

Load it only in the Nova ARC-1 instance that writes into the S/4HANA development system.

| Setting | Value | Why |
|---|---|---|
| `ARC1_PLUGINS` | absolute path of `dist/extensions/nova-object-writer/index.js` | Loads the extension. |
| `SAP_ALLOW_PLUGIN_RAW_WRITES` | `true` | Allows the POST to the ICF service. |
| `SAP_ALLOW_WRITES` | `true` | Server write ceiling. |
| `SAP_ALLOWED_PACKAGES` | the target packages, e.g. `ZMIG/**` — **never** `$ZNOVA`, `$*` or `*` | Applied to every object through `ctx.gates`. The extension **refuses** if `$ZNOVA` is allowed. |
| `SAP_ALLOWED_TRANSPORTS` | optional, e.g. `DEVK9*` | Applied to every request through `ctx.gates`. |
| `SAP_DENY_ACTIONS` | at least `SAPWrite,SAPActivate,SAPManage,SAPTransport,SAPGit` | **Required.** `SAP_ALLOW_WRITES=true` would otherwise let the model write ABAP through core. |
| `NOVA_OBJECT_WRITER_KINDS` | empty (default: all off); then only the kinds that passed the live checks, e.g. `TRAN_PARAMETER,VIEW_MAINTENANCE` | Per-kind switch. |
| `NOVA_OBJECT_WRITER_NAMESPACES` | optional, e.g. `/NOVA/` | Customer namespaces besides Z and Y. SAP's are refused. |
| `NOVA_OBJECT_WRITER_SERVICE_PATH` | default `/sap/bc/znova_obj_writer` | ICF node; never an ADT path. |
| `NOVA_OBJECT_WRITER_PACKAGE` | default `$ZNOVA` | Local package of the service; must start with `$`. |
| `NOVA_OBJECT_WRITER_HANDLER_CLASS` | default `ZCL_NOVA_OBJECT_WRITER_HTTP` | Its package is checked before every call. |

An invalid value stops server start. **Emergency switch:** add `Custom_NovaTransactionCreate` and/or
`Custom_NovaViewWrite` to `SAP_DENY_ACTIONS`, or empty `NOVA_OBJECT_WRITER_KINDS`, and restart.
ARC-1's audit records every call with the plugin name, user, arguments and outcome.

## Installing the ABAP service (Basis, S/4HANA development system only)

The source is in
[`docs/extensions/nova-object-writer/abap/`](https://github.com/Raistlin82/arc-1-fork/tree/main/docs/extensions/nova-object-writer/abap).
ARC-1 never installs it.

1. Complete the [live checks](#live-checks-before-first-use) on a disposable test system first.
2. In the **development system only**, use (or create) the local package `$ZNOVA`. Never create it in
   quality or production, never move its objects to a transportable package.
3. Create `ZCL_NOVA_OBJECT_WRITER` and `ZCL_NOVA_OBJECT_WRITER_HTTP` from the sample. Correct every
   `VERIFY LIVE` line for the release; then set `c_verified_<kind>` to `abap_true` only for the kinds
   whose checks passed.
4. Create one SICF node (default `/sap/bc/znova_obj_writer`) with handler `ZCL_NOVA_OBJECT_WRITER_HTTP`,
   logon through the normal (principal-propagation) procedure, no anonymous logon.
5. Give the users of the Nova procedures `S_ICF` on the node, `S_DEVELOP` create/change for `TRAN`
   and `VIEW` in the target packages, and the transport authorizations to add objects to their
   requests (`S_TRANSPRT`). Nothing else.
6. Set the extension settings above (`NOVA_OBJECT_WRITER_KINDS` with the same kinds) and restart.

**After every support package or upgrade** repeat the live checks. **To remove it,** delete the node
and the two classes.

## The maintenance dialog (SE54) is a separate case

A maintenance view becomes maintainable in SM30 only after SE54 generates its function group,
screens and `TVDIR` entry. SAP offers no released or classic API for this generation, and generating
code is outside ADR-0014. After `Custom_NovaViewWrite` reports `activation: "active"`, a developer
generates the dialog in SE54 on the same request (function group in the target package, one- or
two-step, the authorization group of the ECC original). `Custom_NovaTransactionCreate` with kind
`TRAN_PARAMETER`, `parentTransaction: "SM30"` and parameters `VIEWNAME=<view>`, `UPDATE=X` then
creates the customer transaction for it.

## Live checks before first use

All marked **da provare dal vivo**; record the release, the result and the corrected sample.

1. `SE37 RPY_TRANSACTION_INSERT` on the target release: formal parameter names used by the sample,
   the transaction-type codes (`R`, `D`, `P`, `V`), the `PARAM_VALUES` line type, how a report variant
   and a transaction variant are passed, and that the transaction lands on the given request.
2. One transaction per kind created in a test package on a test request; read it back with
   `SAPRead type=TRAN` and SE93; confirm `TADIR` package and the request entry.
3. `SE37 DDIF_VIEW_PUT`: `DD25V`/`DD26V`/`DD27P`/`DD28J`/`DD28V` field names, `VIEWCLASS` values
   (`D`, `P`, `C`), `VIEWGRANT` values, how `DD28V` stores constants and connectors.
4. `RS_CORR_INSERT` with `OBJECT_CLASS = 'DICT'`: puts `R3TR VIEW <name>` on the request.
5. Activation: `DDIF_VIEW_ACTIVATE` (internal) versus the classic API `RS_DD_CHECK_ACTIVATE`; keep
   the one that activates and reports errors reliably; record the return codes.
6. Update of an existing view: definition fully replaced, still on the same request, still active.
7. The ADT VIT metadata URL answers **404** for a missing transaction/view (the extension treats 404
   as "absent" and any other error as a refusal).
8. Refusals: SAP name, `$` package, released request, a task instead of a request, a package without
   transport layer, a user without `S_DEVELOP`, an unknown JSON key, a POST without the headers.
9. `SAP_ALLOWED_PACKAGES` with a subtree rule (`ZMIG/**`) resolves the hierarchy for a child package.
