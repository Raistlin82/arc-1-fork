# Nova retrofit import (extension)

The `nova-retrofit` extension lets Nova's Double Maintenance procedures retrofit an **already
released** ECC change request into the **S/4HANA development system** the way SAP's Retrofit does:
import the request, then record its objects in a request of the S/4HANA system so they follow the
project's route. It handles customer objects only and never writes to the ECC source. The decision
and its limits are in
[ADR-0015](https://github.com/Raistlin82/arc-1-fork/blob/main/docs/adr/0015-retrofit-import-through-a-local-extension-service.md);
the general extension rules are in [Extensions](extensions.md).

!!! warning "Not yet verified on a SAP system"
    The extension and its ABAP service are covered by unit tests and an abaplint parse only. The
    import stays off (`NOVA_RETROFIT_LIVE_QUALIFIED=false`, `c_live_qualified = abap_false`) until the
    [live checks](#live-checks-before-first-use) pass. Roadmap: [FEAT-106](roadmap.md#feat-106).

## How it fits together

```
ECC (source, read-only)              shared transport directory           S/4HANA development system
SAPTransport released_list ──► request released ──► cofile + data file ──► ICF node ──► ZCL_NOVA_RETROFIT_HTTP ($ZNOVA)
(another ARC-1 instance)                                                   │  preview: TMS_MGR_READ_TRANSPORT_REQUEST
                                                                           │  import : TMS_MGR_FORWARD_TR_REQUEST
                                                                           │           TMS_MGR_IMPORT_TR_REQUEST
                                                                           │           TR_READ_GLOBAL_INFO_OF_REQUEST
                                                                           └─ record : TR_INSERT_REQUEST_WITH_TASKS
                                                                                       TR_APPEND_TO_COMM_OBJS_KEYS
```

| Tool | Request | Scope | What it does |
|---|---|---|---|
| `Custom_NovaRetrofitPreview` | `GET <service>/preview?request=…` | `read` | Reads header, objects and key count of the request from the transport directory, without importing, and says whether it is importable. |
| `Custom_NovaRetrofitImport` | `GET …/preview`, then `POST <service>/import` | `write` | Re-checks the preview, adds the request to the buffer, imports it into the current client, returns the tp return code and the import steps, and records the objects and keys in the target request. |

**What is importable.** Requests numbered `<source SID>K…`, of type K, W or T, found in the transport
directory, with at least one object and at most 5,000. Every object must be a customer object (`Z…`,
`Y…`, a producer namespace of the system, or one listed in `NOVA_RETROFIT_CUSTOMER_NAMESPACES`;
function-group programs and includes `SAPLZ…`/`LZ…` and module pools `SAPMZ…` count as customer
objects); table contents (`TABU`, `TDAT`, `VDAT`, `CDAT`) are accepted only in a Customizing (W)
request, and **never** for sensitive tables (users `USR*`/`UST*`/`USH*`/`USL*`, roles `AGR_*`/`PRGN*`,
`RFC*` destinations, `TMS*`, `E07*`, `SSF*`/`STRUST*`, `T000`, `TPALOG`, `TVARVC`) — the service also checks
the table names in the E071K keys against this list (the extension sees only the key count). SAP notes
and correction instructions (`NOTE`, `CINS`), SAP objects and sensitive tables make the whole request
**not importable**: a person retrofits it. The extension applies this rule itself as well and its verdict wins over the
service's. A request already imported is refused unless the caller passes `importAgain` after a
person decided so.

**Conflicts are not detected here.** Send only requests whose objects were not changed in S/4HANA
since the systems split; Nova must compare first. The service enforces the namespace and SAP-note
rules, not object conflicts.

**Target request.** Pass `targetRequest` (an existing modifiable K or T request of the S/4HANA system;
for K the caller needs a modifiable task in it), or `targetRequestType` `K` (new Workbench request with
a task for the caller) or `T` (new transport of copies, needs `targetSystem`) plus `targetText` (at
most 60 characters). The service checks the target **before** the import (the import cannot be
undone); if recording fails afterwards it rolls back the partial recording and a request it had just
created, and answers `imported_not_registered`.

**Unconditional modes** (`options`, all `false` by default; each must be chosen on purpose):

| Option | tp mode | When it is needed |
|---|---|---|
| `ignoreComponentVersion` | U16 / ignore invalid component version | Almost always for an ECC request into S/4HANA: the software component vectors differ, and tp otherwise stops the import. |
| `overwriteOriginals` | U2 / overwrite originals | The object's original system is the S/4HANA system (e.g. created there after the split). Normally not needed when S/4HANA was converted from ECC. |
| `overwriteRepairs` | U1 / overwrite objects in unconfirmed repairs | An object is in an open repair in S/4HANA — usually a conflict; prefer a person. |
| `ignoreTransportType` | U8 / ignore non-permitted transport type | The request's type is not permitted for this system (e.g. a local request). |
| `ignoreTableType` | U6 / ignore non-permitted table class | Table contents of a table class this system does not accept from a transport. |
| `importAgain` | U0 / import again | Only after a person decided to repeat an import. |

The answer reports `outcome` (`imported`, `refused`, `import_failed`, `imported_not_registered`), the
tp `returnCode` (0/4 success, 8 errors, 12+ aborted), the import `steps` with their return codes,
`messages`, the `targetRequest` and the counts of recorded objects and keys. On
`imported_not_registered` the objects are in the system but not in a request: record them in SE09.

## Enabling it in a Nova ARC-1 instance

Load it only in a dedicated Nova ARC-1 instance bound to the **S/4HANA development system**, never in
an instance bound to the ECC source and never in instances that agents use freely.

| Setting | Value | Why |
|---|---|---|
| `ARC1_PLUGINS` | `/home/vcap/app/dist/extensions/nova-retrofit/index.js` (buildpack) or the absolute path of `dist/extensions/nova-retrofit/index.js` | Loads the extension. |
| `SAP_ALLOW_WRITES` | `true` | Server write ceiling; the import is a mutation. |
| `SAP_ALLOW_PLUGIN_RAW_WRITES` | `true` | Allows the plugin `POST` to the ICF path. |
| `SAP_ALLOW_TRANSPORT_WRITES` | `true` | The import records objects in a request or creates one: the same transport ceiling as `SAPTransport create`, checked through `ctx.gates` before any SAP call. |
| `SAP_ALLOWED_TRANSPORTS` | optional, e.g. `S4DK9*` | Applied to an existing `targetRequest` through `ctx.gates`. A new request (`targetRequestType`) has no number yet and is not matched. |
| `SAP_DENY_ACTIONS` | at least `SAPWrite,SAPActivate,SAPManage,SAPTransport,SAPGit` | **Required.** Otherwise `SAP_ALLOW_WRITES=true` would let the model rewrite the Nova service. |
| `SAP_ALLOWED_PACKAGES` | must not match `$ZNOVA` (keep `$TMP`, never `$*` or `*`) | Second barrier against ABAP writes into the Nova package; the import refuses when it matches. It is **not** applied to each imported object: an import brings the request's customer objects into their own packages as they are. |
| `NOVA_RETROFIT_SOURCE_SYSTEM` | **required**, e.g. `ECC` | SID of the ECC source; only `<SID>K…` requests are accepted. Must equal the ABAP constant `c_source_system`. |
| `NOVA_RETROFIT_CUSTOMER_NAMESPACES` | e.g. `/ACME/,/ACME2/` (default empty) | Customer namespaces besides Z/Y. |
| `NOVA_RETROFIT_LIVE_QUALIFIED` | `false` (default) | The import tool refuses every call until this is `true`. Set it only after the live checks. |
| `NOVA_RETROFIT_SERVICE_PATH` | default `/sap/bc/znova_retrofit` | ICF path; never under `/sap/bc/adt/`. |
| `NOVA_RETROFIT_PACKAGE` | default `$ZNOVA` | Local package that must own the handler class. |
| `NOVA_RETROFIT_HANDLER_CLASS` | default `ZCL_NOVA_RETROFIT_HTTP` | Class whose package is checked. |

An invalid or missing value stops server start. **Emergency switch:** add `Custom_NovaRetrofitImport`
to `SAP_DENY_ACTIONS` (keeps the preview), or remove the path from `ARC1_PLUGINS`; both need a restart.
ARC-1's audit records every call with user, request and outcome; the extension sends ARC-1's request
id in `X-Nova-Request-Id` (the sample does not log it yet). The extension refuses an `imported` answer
whose return code or steps exceed 4 or that names no target request.

**Limits.** The import runs synchronously inside one HTTP request: a long import can exceed the HTTP
timeout, and the caller then sees an error while tp continues — check STMS before retrying. Two
concurrent calls for the same request can both pass the `alreadyImported` check; WOLF must send each
request once. The `sourceSystem` in the preview is the request number's prefix, not a value read from
the cofile.

## Basis prerequisites (S/4HANA development system)

1. **Transport directory and domain.** The ECC request's cofile (`cofiles/K<number>.<SID>`) and data
   file (`data/R<number>.<SID>`) must be readable by the S/4HANA system: a shared transport directory
   in one TMS domain, or a domain link with the files copied/forwarded. The ECC request must be
   **released**. Check in STMS that the S/4HANA system can see the request (e.g. STMS → import queue →
   *Extras → Other requests → Add*).
2. **No import into quality or production.** The service runs only in a client with role C
   (`T000-CCCATEGORY`) and never on the source system; install it only in the development system.
3. **Install the service** from [`docs/extensions/nova-retrofit/abap/`](https://github.com/Raistlin82/arc-1-fork/tree/main/docs/extensions/nova-retrofit/abap)
   in the local package `$ZNOVA` (no transport layer): `ZCL_NOVA_RETROFIT` (with its test class include)
   and `ZCL_NOVA_RETROFIT_HTTP`. Replace every `VERIFY LIVE` point with the verified value, set
   `c_source_system`, run the ABAP Unit tests and ATC. Keep `c_live_qualified = abap_false` until the
   live checks pass.
4. **HTTP node** in SICF, e.g. `/sap/bc/znova_retrofit`, handler `ZCL_NOVA_RETROFIT_HTTP`, normal SAP
   logon (no stored user), `S_ICF` on the node.
5. **Authorizations of the calling users** (the per-user SAP identities of WOLF's retrofit procedure),
   kept minimal: `S_ICF` for the node; `S_CTS_ADMI` with `CTS_ADMFCT` `IMPS` (single-request import;
   the service checks it) and `TABL` (add to buffer), to be confirmed in the live checks; `S_TRANSPRT`
   with `TTYPE` `DTRA` (Workbench) or `TRAN` (transport of copies) and `ACTVT` `01`/`02` to create the
   target request and record objects; `S_DATASET` as TMS requires for reading the transport directory;
   ADT read of the handler class (`S_ADT_RES`, `S_DEVELOP` display for `CLAS` in `$ZNOVA`) for the
   package check. No `S_DEVELOP` change authorization is needed: tp imports with its own identity.
6. Set the extension settings and restart the Nova ARC-1 instance.

## When a change request is carried over (import status on ECC)

Nova lets the project choose when an ECC change request is carried over to S/4HANA: when it is
released in development, after its import into the ECC test system, or after its import into ECC
production (the default). The last two need to know whether, and when, the request was imported. The
core action `SAPTransport(action="import_status", ids=[…], target="QAS.100")` answers that read-only,
run against the **read-only ARC-1 instance of that ECC system** (test or production); it is not part
of this extension and needs no ABAP. See [tools reference](tools.md#saptransport) and
[ADR-0017](https://github.com/Raistlin82/arc-1-fork/blob/main/docs/adr/0017-import-status-from-tp-import-logs.md).
Nova passes `SID.CLIENT` (for example `QAS.100`) for the client its carry-over rule waits for. A bare
`SID` decides on the newest main import over all clients of that system, so a later failed import
into another client answers `failed`.

- `imported` — the main-import step `I` ran on that system with return code below 8.
- `failed` — the main import ended with return code 8 or higher: do not carry it over.
- `in_progress` — return code 5000+ (central CTS) or a main import without a return code yet.
- `no_evidence` — no main import found **up to `tpalogCachedUntil`**. This is not "not imported":
  ask again later.
- `incomplete` — SAP returned only part of the rows for that request (row cap), so nothing is
  decided: `importedAt`, `returnCode` and `evidence` are empty. Do not carry it over; ask again with
  this id alone, and if it is still cut, ask Basis to check the import history in STMS.

Treat any status not listed here as "not yet": carry a request over only on `imported`.

Instance settings: `SAP_ALLOW_TRANSPORT_HISTORY_READ=true`, `SAP_ALLOW_DATA_PREVIEW=true`, the `data`
scope for Nova's key, and `ARC1_IDE_SYSTEM_ID` set to the ECC system's SID so the import monitor
(TPSTAT) counts as evidence for imports not yet in the STMS history.

**Basis prerequisite (recommended): refresh the STMS import history automatically.** The import
history table TPALOG is a copy of the transport logs (ALOG) that SAP refreshes only when someone opens
or refreshes the import history in STMS. Until then a new import shows as `no_evidence`, which only
delays the carry-over. Basis should schedule the refresh on the ECC test and production systems (the
exact mechanism — a periodic job or the TMS alert/refresh option available on the release — is
confirmed in the live checks below), and grant the read-only technical user display authorization
for `TPALOG`, `TPALOGHDR` and `TPSTAT` (`S_TABU_DIS` for their authorization group, or `S_TABU_NAM`).

The same caveat applies to this extension's `alreadyImported` answer, which also reads TPALOG.

**Reading everything from the chosen ECC system.** In the "after test" and "after production"
scenarios Nova reads the released list, the objects, the code and the remote ATC from the chosen ECC
system, with the development system as fallback. That needs, per system, **a dedicated read-only ARC-1
instance with ADT** (`SAP_ALLOW_WRITES=false`; in production ADT is used read-only through that
instance only), plus the settings above. On an arrival system:

- `SAPTransport(action="released_list", source="tables")` lists the imported requests (their E070,
  E071, E071K arrive with the import) **and** the system's own local requests: keep the requests whose
  `origin` is the ECC development SID.
- Do not filter by `target` there: an imported request keeps the target recorded at release.
- A listed request is not proof of a successful import: confirm with `import_status` on the same
  instance (`target` = that system's SID).
- Whether `releasedAt` is the development release time and which status SAP stores for imported
  requests are checked live below; until then prefer `ids` (from WOLF) over a date window there.

## Live checks before first use

None of these points has been verified on a SAP system. Record the result per release.

| Check | Why |
|---|---|
| `TMS_MGR_READ_TRANSPORT_REQUEST` exists with `IV_REQUEST`, `IV_TARGET_SYSTEM`, `IV_READ_OBJS_KEYS`, `ET_REQUEST_INFOS` of type `TRWBO_REQUESTS` (header `H`, `OBJECTS`, `KEYS`), and reads a foreign request from the transport directory without importing | Preview and the namespace check depend on it. |
| `TMS_MGR_FORWARD_TR_REQUEST` parameters (`IV_REQUEST`, `IV_TARGET`, `IV_IMPORT_AGAIN`, `IV_MONITOR`, `EV_TP_RET_CODE`, `ES_EXCEPTION` of type `STMSCALERT`) | Add to buffer. |
| `TMS_MGR_IMPORT_TR_REQUEST` parameters (`IV_SYSTEM`, `IV_REQUEST`, `IV_CLIENT`, `IV_IGNORE_ORIGINALITY`, `IV_IGNORE_REPAIRS`, `IV_IGNORE_TRANSTYPE`, `IV_IGNORE_TABLETYPE`, `IV_IGNORE_CVERS`, `IV_IMPORT_AGAIN`, `IV_MONITOR`) and their mapping to the tp unconditional modes; synchronous behaviour and duration within the ICF timeout | The import and its options. |
| `TR_READ_GLOBAL_INFO_OF_REQUEST` / `CTSLG_COFILE` fields `SYSTEMS-SYSTEMID`, `STEPS-STEPID`, `STEPS-RC` | Steps in the answer. |
| `TPALOG` fields `TRKORR`, `TARSYSTEM` mark an import into this system (TPALOG is refreshed only from STMS, see above) | `alreadyImported`. |
| `TR_INSERT_REQUEST_WITH_TASKS` for K (with task for the caller) and T (with `IV_TARGET`), and `TR_APPEND_TO_COMM_OBJS_KEYS` appending E071/E071K of a foreign request to a task (K) or a T request | Recording the objects in the target request. |
| `TRNSPACE-ROLE = 'P'` identifies the customer's producer namespaces | Namespace rule. |
| Minimal authorizations listed above (`S_CTS_ADMI` `IMPS`/`TABL`, `S_TRANSPRT`, `S_DATASET`) | Least privilege. |
| An ECC → S/4HANA import needs `ignoreComponentVersion`, and which other options were needed | Option guidance above. |
| `/UI2/CL_JSON` camel-case mapping of the request body and answer | Wire contract. |
| Duration of a typical import against the ICF/ARC-1 HTTP timeout; behaviour of two concurrent imports of the same request | Synchronous design limits. |
| Sensitive-table list covers the customer's security-relevant tables; E071K `OBJNAME`/`MASTERNAME` carry the table names checked | Table-content rule. |
| On S/4HANA Cloud Private Edition, who may run TMS imports and create HTTP nodes (SAP ECS) | Ownership. |
| On the ECC test and production systems: `import_status` against the STMS import history for 3–5 requests (one imported after the last history refresh, one with return code 8); TPALOG/TPSTAT field formats; `S_TABU_*` for TPALOG, TPALOGHDR, TPSTAT; the automatic history refresh Basis can schedule | Carry-over rule P16 ([FEAT-110](roadmap.md#feat-110)). |
| On the same systems: `released_list source=tables` — imported requests present in E070/E071/E071K with which `TRSTATUS`, `AS4DATE`/`AS4TIME` (development release time or import time), `TARSYSTEM`; local requests told apart by `origin`; ADT read-only through the dedicated production instance | Reading everything from the chosen system. |

**To remove it,** delete the HTTP node and the package `$ZNOVA`; imported objects and target
requests stay.
