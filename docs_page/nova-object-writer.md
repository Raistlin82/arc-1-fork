# Nova object writer: DDIC views (extension)

!!! warning "Fork extension, not yet qualified live"
    `nova-object-writer` belongs to the Nova fork of ARC-1
    ([ADR-0016](https://github.com/Raistlin82/arc-1-fork/blob/main/docs/adr/0016-ddic-view-read-merge-write-through-an-extension-service.md)).
    Every write kind ships **switched off**, both in the extension and in the ABAP service, until its
    live checks pass ([FEAT-107](roadmap.md#feat-107)). Every SAP interface in the ABAP sample is
    marked `VERIFY LIVE`.

Nova keeps customer objects in ECC and S/4HANA by double maintenance without retrofit. Identical
copies (transactions, for example) travel by transport of copies. Classic DDIC views also need
**adjustment**: the S/4HANA readiness ATC can report findings on a view over simplified tables, while
the ECC original keeps changing. This extension reads a view completely on ECC (from the DDIC tables, no ABAP)
and on S/4HANA (through a small Nova service), merges the changes three-way and writes the result
on S/4HANA, on a transport. ADT has no structured read and no
write for classic views on any release Nova targets, so it uses a small Nova ABAP service in `$ZNOVA`.

## How it fits together

```
ECC (source, no ABAP)                       S/4HANA development system ($ZNOVA service)
Custom_NovaViewReadDdic ──► ctx.data         Custom_NovaViewRead ──► DDIF_VIEW_GET (current)
  DD25L/DD25T/DD26S/DD27S/DD28J/DD28S/TADIR             │
  (incoming; base at copy time) ─────────┐               │
                                       ▼                    ▼
                         Custom_NovaViewMerge (local, no SAP call)
                                     │ merged definition + conflicts
                                     ▼
                         Custom_NovaViewWrite (S/4HANA, write scope)
                           kind switch · namespace · ctx.gates · real package · fingerprint
                                     ▼  POST /view
                         RS_CORR_INSERT + DDIF_VIEW_PUT + DDIF_VIEW_ACTIVATE
```

!!! note "Reading views on ECC"
    No ABAP is installed on ECC (product owner, 17 December 2026). Core `SAPRead type=VIEW` reads only
    the ADT VIT metadata (name, package, description), so `Custom_NovaViewReadDdic` reads the view from
    the DDIC tables through core's table query and returns the **same** canonical format and
    fingerprint as the service read.

| Tool | Scope | What it does |
|---|---|---|
| `Custom_NovaViewRead` | `read` | Full definition of one database, projection or maintenance view in the canonical format, with package, activation state and fingerprint. Only where the Nova service is installed (S/4HANA development system). |
| `Custom_NovaViewReadDdic` | `data` | Same result as `Custom_NovaViewRead`, read from the DDIC tables `DD25L`, `DD25T`, `DD26S`, `DD27S`, `DD28J`, `DD28S`, `TADIR` (fixed allowlist, explicit columns, equality on the view name) without any ABAP. For ECC. Off by default. What it cannot map (negations, foreign-key joins of maintenance views, help views) is listed in `problems`. |
| `Custom_NovaViewMerge` | `read` | Three-way merge of `base` (ECC at copy time), `current` (S/4HANA now) and `incoming` (ECC now); returns the merged definition, its fingerprint, the conflicts and consistency problems. No SAP call. |
| `Custom_NovaViewWrite` | `write` | `create` with a full definition, or `update` with only the sections to replace and the `expectedFingerprint` from `Custom_NovaViewRead`; records the view on the request, writes and activates it. Never generates the SE54 dialog, never deletes. |

**Canonical format.** `kind` (`VIEW_DATABASE`, `VIEW_PROJECTION`, `VIEW_MAINTENANCE`), `description`,
`maintenanceStatus` (`read_only` default, `read_change`, `read_change_restricted`), `deliveryClass`
(maintenance views), `baseTables` (primary first), `fields` (`name`, `table`, `field`, `key`,
optional `dataElement`, `maintenanceFlag` R/S/H), `joins` (`leftTable`, `leftField`, `rightTable`,
`rightField`), `selections` (`table`, `field`, `operator`, `value`, `connector` to the next
condition). Names are upper case; the fingerprint is SHA-256 of this JSON.

**Merge rules.** Fields merge by view-field name and joins by their four parts. Base tables and
selection conditions merge as whole ordered sections, because their order carries meaning (the
primary table; each condition's AND/OR connector to the next one). A change on one side wins; the
same change on both sides is taken once; different changes, or a change on one side and a removal
on the other, are conflicts (the entry keeps `current` until a person decides). The inputs and the
merged view are checked for consistency (key fields first, tables used, joins present, no
duplicates); `clean: true` only when there is no conflict and no problem.

**Update without lost changes (best effort).** `update` re-reads the newest S/4HANA version and
refuses when an inactive version exists or the fingerprint differs from `expectedFingerprint`: read
again, merge again. The service re-checks a version token (DD25L date and time) just before it
writes. A change saved in SE11 in the short moment between that re-check and the write is not
detected (no DDIC lock is taken; to verify live).

**Reading odd views.** A read never refuses a stored definition a write would reject (no key field,
empty text, blank constants): it returns it with `problems`.

## Typical flow (readiness finding on ZV_ORDERS)

1. ECC instance: `Custom_NovaViewReadDdic name=ZV_ORDERS` → `incoming` (and, at copy time, `base`;
   Nova stores it with the copy).
2. S/4HANA instance: `Custom_NovaViewRead name=ZV_ORDERS` → `current` and its fingerprint.
3. `Custom_NovaViewMerge base current incoming` → merged definition; resolve every conflict.
4. S/4HANA instance: `Custom_NovaViewWrite operation=update … expectedFingerprint=<2> changes=<the
   changed sections>` on the Nova request.

## What the DDIC-table read maps

| Canonical field | DDIC table (columns) |
|---|---|
| kind, maintenance status, delivery class | `DD25L` (`VIEWCLASS` D/P/C, `VIEWGRANT`, `CUSTOMAUTH`) |
| description | `DD25T` (`DDTEXT` in the requested language, default `E`) |
| package | `TADIR` (`DEVCLASS`) |
| basis tables in order | `DD26S` (`TABNAME`, `TABPOS`) |
| fields | `DD27S` (`VIEWFIELD`, `TABNAME`, `FIELDNAME`, `KEYFLAG`, `ROLLNAMEVI`, `RDONLY`, ordered by `OBJPOS`) |
| joins | `DD28J` (`LTAB`, `LFIELD`, `RTAB`, `RFIELD`) |
| selection conditions | `DD28S` (`TABNAME`, `FIELDNAME`, `OPERATOR`, `CONSTANTS`, `AND_OR`, ordered by `POSITION`) |

Active rows only (`AS4LOCAL = 'A'`). **Fail-closed:** a pending inactive version, a negated condition,
an operator or view class outside the contract, foreign-key joins of a maintenance view, or 400 rows
in one table give `mappingProblems` and **no definition or fingerprint**. Pass `language` = the logon
language of the S/4HANA service user (the service reads the text in that language); there is no
fallback to another language. Constants are unquoted like the service (`'O''BRIEN'` → `O'BRIEN`).
Column names and stored formats are **to verify live on ECC**.

## Why this path (evidence)

| Need | ADT? | Path | Evidence |
|---|---|---|---|
| full read | No: VIT `viewdv` URL returns metadata only; `/ddic/views` has no URI mapping on 7.50 | S/4HANA: service → `DDIF_VIEW_GET` (classic API); ECC: DDIC tables through core `TABLE_QUERY` | [view.md](https://github.com/Raistlin82/arc-1-fork/blob/main/docs/research/abap-types/types/view.md#write-path-evidence-2026-12-17) |
| write | No: "Table views cannot be maintained using the Dictionary DDL in ADT" | `RS_CORR_INSERT` + `DDIF_VIEW_PUT` (classic) + `DDIF_VIEW_ACTIVATE` (internal) | same |
| SE54 dialog | No API | manual ([FEAT-108](roadmap.md#feat-108)) | — |
| transactions | No (`/aps/iam/tran` absent) | transport of copies, outside this extension | [tran.md](https://github.com/Raistlin82/arc-1-fork/blob/main/docs/research/abap-types/types/tran.md#write-path-evidence-2026-12-17) |

## Enabling it

**ECC instance (read only, no ABAP).**

| Setting | Value | Why |
|---|---|---|
| `ARC1_PLUGINS` | absolute path of `dist/extensions/nova-object-writer/index.js` | Loads the extension. |
| `NOVA_OBJECT_WRITER_DDIC_READ` | `true` | Turns on `Custom_NovaViewReadDdic` (default off). |
| `SAP_ALLOW_PLUGIN_DATA_READ` | `true` | Core opt-in for `ctx.data` table reads (default off). |
| `SAP_ALLOW_DATA_PREVIEW` | `true` | Core data-preview gate that `TABLE_QUERY` needs. |
| `SAP_BLOCKED_DATA_SOURCES` | optional | Applies; never list the DD tables above. |
| `SAP_ALLOW_WRITES` | `false` | No writes on ECC. |
| scopes | `data` for the Nova users | The tool declares `data` and may read only the tables it declares (`dataTables`, enforced by ARC-1). `SAP_DENY_ACTIONS=SAPRead.TABLE_QUERY` (or `SAP.read`) also stops this tool. No deny entry stops only the built-in table queries: a user with `data` scope can also run `SAPRead` `TABLE_QUERY` on any table not listed in `SAP_BLOCKED_DATA_SOURCES`. Give `data` only to the Nova users, deny `SAPRead.TABLE_CONTENTS` if the free preview is not wanted, and list sensitive tables (e.g. `USR02`, `PA*`-style HR tables by exact name) in `SAP_BLOCKED_DATA_SOURCES`. |

Every other tool of the extension needs the service and answers with a refusal on ECC.

**S/4HANA instance (writes).**

| Setting | Value | Why |
|---|---|---|
| `ARC1_PLUGINS` | absolute path of `dist/extensions/nova-object-writer/index.js` | Loads the extension. |
| `SAP_ALLOW_PLUGIN_RAW_WRITES` | `true` | Allows the POST to the ICF service. |
| `SAP_ALLOW_WRITES` | `true` | Server write ceiling. |
| `SAP_ALLOWED_PACKAGES` | the target packages, e.g. `ZMIG/**` — **never** `$ZNOVA`, `$*` or `*` | Applied to every view through `ctx.gates`. The extension **refuses** if `$ZNOVA` is allowed or cannot be decided. |
| `SAP_ALLOWED_TRANSPORTS` | optional, e.g. `DEVK9*` | Applied to every request through `ctx.gates`. |
| `SAP_DENY_ACTIONS` | at least `SAPWrite,SAPActivate,SAPManage,SAPTransport,SAPGit` | **Required.** `SAP_ALLOW_WRITES=true` would otherwise let the model write ABAP through core. |
| `NOVA_OBJECT_WRITER_KINDS` | empty (default: all off); then only the qualified kinds, e.g. `VIEW_DATABASE,VIEW_MAINTENANCE` | Per-kind switch. |
| `NOVA_OBJECT_WRITER_BASE_TABLES` | `customer` (default) or `any` | `any` allows views over SAP tables; also set `c_allow_sap_base_tables` in the service. See the risk below. |
| `NOVA_OBJECT_WRITER_NAMESPACES` | optional, e.g. `/NOVA/` | Customer namespaces besides Z and Y. SAP's are refused. |
| `NOVA_OBJECT_WRITER_SERVICE_PATH` | default `/sap/bc/znova_obj_writer` | ICF node; never an ADT path. |
| `NOVA_OBJECT_WRITER_PACKAGE` | default `$ZNOVA` | Local package of the service; must start with `$`. |
| `NOVA_OBJECT_WRITER_HANDLER_CLASS` / `NOVA_OBJECT_WRITER_LOGIC_CLASS` | defaults `ZCL_NOVA_OBJECT_WRITER_HTTP` / `ZCL_NOVA_OBJECT_WRITER` | Both packages are checked before every call. |

An invalid value stops server start. **Emergency switch:** add `Custom_NovaViewWrite` to
`SAP_DENY_ACTIONS` (or empty `NOVA_OBJECT_WRITER_KINDS`) and restart. ARC-1's audit records every call
with the plugin name, user, arguments and outcome.

**Risk of `any`.** A view over an SAP table (e.g. `USR02`, HR tables) can expose its rows outside the
table's authorization group. Give the new view the authorization group of its most sensitive basis
table (SE11 → table maintenance) before releasing the request, and review such views like any other
security-relevant change.

## Installing the ABAP service (Basis, development systems only)

The source is in
[`docs/extensions/nova-object-writer/abap/`](https://github.com/Raistlin82/arc-1-fork/tree/main/docs/extensions/nova-object-writer/abap).
ARC-1 never installs it.

1. Complete the [live checks](#live-checks-before-first-use) on a disposable test system first.
2. In the **S/4HANA development system only** (never on ECC without a product-owner decision) use
   the local package `$ZNOVA`. Never in quality or production; never move the classes to a
   transportable package.
3. Create `ZCL_NOVA_OBJECT_WRITER` and `ZCL_NOVA_OBJECT_WRITER_HTTP` from the sample. Correct every
   `VERIFY LIVE` line for the release. Set `c_verified_<kind>` to `abap_true` only for the kinds
   whose checks passed.
4. Create one SICF node (default `/sap/bc/znova_obj_writer`) with handler `ZCL_NOVA_OBJECT_WRITER_HTTP`,
   normal (principal-propagation) logon, no anonymous logon.
5. Authorizations of the Nova users: `S_ICF` on the node; `S_DEVELOP` display (`03`) for `VIEW`; also
   create/change (`01`/`02`) for `VIEW` in the target packages and the transport
   authorizations to add objects to their own requests (`S_TRANSPRT`). Nothing else.
6. Set the extension settings and restart.

**After every support package or upgrade** repeat the live checks. **To remove it,** delete the node
and the two classes.

## The maintenance dialog (SE54) is a separate case

A maintenance view becomes maintainable in SM30 only after SE54 generates its function group,
screens and `TVDIR` entry. There is no released or classic API for this, and generating code is
outside ADR-0016. After `Custom_NovaViewWrite` reports `activation: "active"` (and
`maintenanceDialog: "not_generated"`), a developer generates or regenerates the dialog in SE54 on the
same request, with the function group, screen numbers and authorization group of the ECC original.

## Live checks before first use

All marked **da provare dal vivo**; record the release, the result and the corrected sample.

1. `SE37 DDIF_VIEW_GET` on S/4HANA: parameters, `GOTSTATE` values, `DD27P-ROLLNAMEVI` and
   `RDONLY`, `DD28V-CONSTANTS`/`AND_OR`; for maintenance views whether the joins come from `DD28J`
   or from the foreign-key columns of `DD26V`.
2. Read one view of each kind; compare with SE11; read twice and compare fingerprints.
3. `SE37 DDIF_VIEW_PUT`: structure fields, `VIEWCLASS` values (`D`, `P`, `C`), `VIEWGRANT` values.
4. `RS_CORR_INSERT` with `OBJECT_CLASS = 'DICT'`: puts `R3TR VIEW <name>` on the request and task.
5. Activation: internal `DDIF_VIEW_ACTIVATE` versus classic `RS_DD_CHECK_ACTIVATE`; keep the one
   that activates and reports errors reliably; record the return codes.
6. Create, then update one section; confirm the other sections are unchanged, the view stays on the
   request and active; confirm a concurrent SE11 change makes the update refuse (fingerprint).
7. The ADT VIT metadata URL answers **404** for a missing view (the extension treats 404 as absent and
   any other error as a refusal).
8. Refusals: SAP name, SAP basis table with `customer`, `$` package, released request, another
   user's request without own task, package without transport layer, user without `S_DEVELOP`,
   unknown JSON key, POST without the headers, non-development client.
9. `SAP_ALLOWED_PACKAGES` with a subtree rule (`ZMIG/**`) resolves the hierarchy for a child package.
10. ECC: `Custom_NovaViewReadDdic` on one view of each kind; the fingerprint equals the one of the same
    definition read by the service on S/4HANA after a transport of copies; language keys in `DD25T`
    (1 or 2 characters through data preview); `CONSTANTS` quoting; maintenance-view joins (`DD28J`
    or foreign keys in `DD26S`); `TABLE_QUERY` (freestyle data preview) available on the ECC release.
