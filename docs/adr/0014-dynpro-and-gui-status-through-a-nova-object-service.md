# ADR 0014 — Classic screens and GUI statuses through a Nova object service

**Status:** Proposed for the fork, pending the product owner's answers and live qualification (2026-12-17)
**Related:** [ADR-0009](0009-abap-execution-and-rfc-belong-in-extensions.md),
[ADR-0012](0012-sap-note-download-through-a-local-extension-service.md) (same local-package service model),
[ADR-0013](0013-read-only-spau-support-through-extension-execution.md),
[extension guide](../../docs_page/extensions.md), [operator guide](../../docs_page/nova-object-writer.md),
research [DYNP](../research/abap-types/types/dynp.md) and [CUAD](../research/abap-types/types/cuad.md),
roadmap [FEAT-105](../../docs_page/roadmap.md#feat-105)

## Context

Nova moves customer objects from the ECC to S/4HANA during the conversion (double maintenance
without retrofit, "Phase F"). The product owner decided on 17 December 2026 to start with the
frequent types. Classic screens (`LIMU DYNP`) and GUI statuses (`LIMU CUAD`) are frequent in customer
programs and function groups, and **ADT has no resource for either** on any release (research files
above): core ARC-1 cannot read or write them, and SQL reads see only screen headers and texts
(elements, flow logic and the CUA are compressed in `DYNPSOURCE`/`EUDB`).

SAP's own APIs are the function modules abapGit uses: `RPY_DYNPRO_READ`/`RPY_DYNPRO_INSERT` and
`RS_CUA_INTERNAL_FETCH`/`RS_CUA_INTERNAL_WRITE` (all "classic API", Clean Core level B). They must run
in ABAP on the system itself. ADR-0009 puts custom ABAP/ICF helpers in explicitly configured
extensions, never in core.

## Decision

1. **Core stays unchanged.** No built-in tool, handler, schema, fixture or gate changes. Core never
   imports the extension (guarded by `tests/unit/extensions/nova-object-writer-boundary.test.ts`).
2. **The extension `nova-object-writer`** (FEAT-61 code plugin, `src/extensions/nova-object-writer/`)
   ships in the fork's build output and is inert until an operator lists it in `ARC1_PLUGINS`. One
   ARC-1 instance serves one SAP system, so the extension has a **role**:
   - `source` (default; the ECC): `Custom_NovaObjectRead` and `Custom_NovaObjectMerge` only. The
     write tool is not registered and write configuration is refused at start.
   - `target` (the S/4HANA development system): the same two plus `Custom_NovaObjectWrite`.
   The extension is the shared home for Phase F object types; another type joins it with its own
   switch, its own service operation and an amendment of this ADR.
3. **Stable document format `nova-object/1`.** SAP's DDIC structure and component names, exactly as
   abapGit serializes the same objects (`HEADER`/`CONTAINERS`/`FIELDS`/`FLOW_LOGIC`; `ADM` and the
   eleven CUA tables), with sorted keys and initial values dropped, so different releases compare
   equal. `Custom_NovaObjectMerge` compares two documents or merges three (diff3 per section: header
   per component, tables per row, flow logic per line); conflicts are returned, never resolved.
4. **Two ABAP services in the local package `$ZNOVA`** (documentation samples in
   `docs/extensions/nova-object-writer/abap/`; ARC-1 never installs, generates or deletes them):
   - read pair `ZCL_NOVA_OBJ_READER` + `ZCL_NOVA_OBJ_READ_HTTP`: GET only (`/screens`, `/dynpro`,
     `/cua`); calls only read APIs; checks client role, customer namespace, SAP-original flag and
     `S_DEVELOP` activity 03. This pair alone is what would be installed on the ECC — **subject to
     the product owner's decision** (question below).
   - write pair `ZCL_NOVA_OBJ_WRITER` + `ZCL_NOVA_OBJ_WRITE_HTTP`: S/4HANA development system only;
     POST only (`/dynpro`, `/cua`) with the CSRF barrier of ADR-0012; writes into an **existing**
     customer program/function group in a transportable package, on a mandatory modifiable workbench
     request, after `S_DEVELOP` activity 02; records `LIMU DYNP`/`LIMU CUAD` with `RS_CORR_INSERT`,
     writes inactive, activates only that sub-object and returns a read-back, which the extension
     compares with what it sent. It never creates or deletes programs, screens or statuses, never
     writes generated selection screens, and refuses native layouts (splitters) and an empty CUA.

## Gates

| Gate | Where | Effect |
|---|---|---|
| `ARC1_PLUGINS` lists the extension | server configuration | nothing of this ADR is reachable otherwise |
| role `target` | extension (load time) | the write tool exists only on the S/4HANA instance |
| `SAP_ALLOW_PLUGIN_RAW_WRITES=true` **and** `SAP_ALLOW_WRITES=true` | core `ctx.http.post` | write refused otherwise (default off) |
| `write` scope (write) / `read` scope (read, merge) | dispatcher | per-user check, audited |
| `SAP_DENY_ACTIONS=Custom_NovaObjectWrite` | dispatcher | emergency switch, keeps the reads |
| per-type switch, default **off**: `NOVA_OBJECT_WRITER_READ_TYPES` / `_WRITE_TYPES` in the extension, `c_dynp_write_enabled` / `c_cuad_write_enabled` in the service | extension and service | each type stays off until its live test passed |
| customer namespace (`Z`, `Y`, configured `/NS/`; service: `TRNSPACE` role P + editable) | extension and service | SAP objects refused before any call |
| parent package matches `NOVA_OBJECT_WRITER_ALLOWED_PACKAGES`, never `$`, never `$ZNOVA` | extension (ADT package read) and service (`$` refused) | the extension's stand-in for `SAP_ALLOWED_PACKAGES`, which it cannot read (keep it equal or narrower) |
| transport mandatory, `<SID>K<6 digits>`, modifiable workbench request | extension (format) and service (`E070`) | no write without a request |
| handler classes in a `$` package (`NOVA_OBJECT_WRITER_PACKAGE`, default `$ZNOVA`) | extension (ADT read before every call) and every answer (`servicePackage`) | fail-closed |
| ICF paths only, never `/sap/bc/adt/` | extension config and core raw-write gate | server start refused for an invalid path |
| operator: `$ZNOVA` not in `SAP_ALLOWED_PACKAGES`; on the target instance writes of the Nova classes denied | operator | otherwise the model could rewrite the service (as in ADR-0012/0013) |
| SAP: `S_ICF` on the nodes, `S_DEVELOP` (03 read, 02 write), `S_TRANSPRT` | SAP | final backstop |
| client role customizing/development (`T000-CCCATEGORY = C`) | service | refused in other clients |

Every call is a plugin tool call and is audited by ARC-1 (`tool_call_start`/end with user,
arguments and outcome); the write also logs start and end with object, package, transport, outcome
and read-back verification.

## Why this respects ADR-0009

ABAP runs only in an extension-owned SAP service called by an explicitly configured extension. Core
does not bundle, install or invoke ABAP; the extension adds no privileged primitive (no `ctx.run`,
no RFC, no ADT write, no PUT/DELETE; exactly one `ctx.http.post`, to its own write service).

## Open questions for the product owner

1. **Nova read service on the ECC — yes or no?** It is read-only and lives in a local package that is
   never transported, but it is a Nova object on the customer's source system. Without it there is
   no complete reading of screens and statuses: ADT has none, and SQL sees only headers and texts.
   Alternatives, each with a cost: (a) the customer's own abapGit on the ECC exports the programs
   (abapGit's `DYNPROS`/`CUA` map 1:1 onto `nova-object/1`; Nova would import the files); (b) a
   transport of copies or SAPlink-style export by the customer's Basis; (c) read only on S/4HANA
   after a full transport of the program, and compare there.
2. Is writing a GUI status as a whole (one CUA per program) acceptable, given that a three-way merge
   is computed first and conflicts stop the write?
3. Should the service activate the written sub-object (current design) or leave it inactive for a
   developer?

## Consequences

- Nova can read screens and GUI statuses from both systems, merge them and write the result into
  S/4HANA on a transport; everything else (new programs, deletions, native layouts, selection screens)
  stays manual.
- New Nova-owned SAP artifacts exist in `$ZNOVA` (two on S/4HANA, possibly two on the ECC); Basis
  owns them, re-verifies them after each support package and removes them by deleting the package and
  the HTTP nodes.
- Live behavior is unproven. Open checks (operator guide): `RS_CORR_INSERT` object classes and silent
  mode, `RPY_DYNPRO_INSERT` overwrite and inactive version, `RS_CUA_INTERNAL_WRITE` with the `SE41`
  workaround on S/4HANA, `ADM` correction, activation APIs, asJSON round trip (missing and unknown
  components) between ECC and S/4HANA structures, `TRNSPACE` semantics, and authorizations.

## Alternatives rejected

- **A core `SAPRead`/`SAPWrite` type:** ADT has no resource; it would need ABAP in core (ADR-0009).
- **`ctx.run.classRun`:** cannot pass parameters (FEAT-76); would need a generic runner.
- **Direct SQL on `D02*`/`EUDB`:** incomplete (compressed) and, for writes, bypasses SAP's APIs.
- **Writing the native layout part with direct `D021T` inserts (as abapGit does):** direct table
  writes; refused in contract 1.
