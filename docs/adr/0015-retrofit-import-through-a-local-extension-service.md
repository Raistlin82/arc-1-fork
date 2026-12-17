# ADR 0015 — Retrofit of released ECC requests into S/4HANA through a local extension service

**Status:** Accepted for the fork, pending live qualification (2026-12-17)
**Related:** [ADR-0009](0009-abap-execution-and-rfc-belong-in-extensions.md),
[ADR-0012](0012-sap-note-download-through-a-local-extension-service.md) (same local-package model),
[ADR-0014](0014-released-transport-read-for-double-maintenance.md) (read of the source),
[operator guide](../../docs_page/nova-retrofit.md), roadmap [FEAT-106](../../docs_page/roadmap.md#feat-106)

## Context

Nova performs Double Maintenance ECC → S/4HANA without SAP Cloud ALM. For objects that can be taken
over unchanged, the product owner decided on 17 December 2026 to follow SAP's Retrofit (Solution
Manager / Focused Build, from which Cloud ALM's retrofit derives): SAP documents that, for objects
without conflicts, "the system imports the transport … directly into the retrofit development system
and copies the objects to the target transport request", and that SAP notes and objects with special
content are retrofitted manually ([Retrofit Categories](https://help.sap.com/docs/SAP_Solution_Manager/8b923a2175be4939816f0981b73856c7/c0bc9ef6cb054db5abfa1be6aa361fa1.html),
[Retrofit Automation](https://help.sap.com/docs/Focused_Build_Focused_Insights/53cb8e90c8504f31bb44d4f0029b4b98/534e48deac2044f5ad257d3fad1223d1.html)).
The ECC change request is already released, so its cofile and data file are in the transport
directory shared with (or linked to) the S/4HANA development system. The ECC source stays read-only:
no transport of copies and no write of any kind is made there (an earlier idea to create copies on
ECC was withdrawn).

ADT has no import API. TMS import, buffer and request-recording are function modules that core ARC-1
must not call (ADR-0009: no RFC or ABAP helpers in core).

## Decision

1. **Core stays unchanged.** A fork extension `nova-retrofit` (FEAT-61 code plugin,
   `src/extensions/nova-retrofit/`) is inert until an operator lists
   `dist/extensions/nova-retrofit/index.js` in `ARC1_PLUGINS` of the Nova ARC-1 instance bound to the
   **S/4HANA development system**. Core never imports it.
2. **A customer ICF service** (documentation sample in `docs/extensions/nova-retrofit/abap/`, installed
   by Basis in the local package `$ZNOVA` of the S/4HANA development system only) does the SAP work:
   - `GET /preview?request=` reads header, objects and keys of the request from the transport
     directory (`TMS_MGR_READ_TRANSPORT_REQUEST`), without importing, and classifies every object.
   - `POST /import` re-runs the preview, adds the request to this system's buffer
     (`TMS_MGR_FORWARD_TR_REQUEST`), imports it into the current client
     (`TMS_MGR_IMPORT_TR_REQUEST`), reads the return code and the import steps
     (`TR_READ_GLOBAL_INFO_OF_REQUEST`), then records the objects and keys in a target request of this
     system — an existing modifiable K or T request, or a new one (`TR_INSERT_REQUEST_WITH_TASKS`) —
     with `TR_APPEND_TO_COMM_OBJS_KEYS`, so they follow the project's route.
   The target request is validated before the import; a failed recording is rolled back.
   Every function module is marked VERIFY LIVE; the sample refuses while `c_source_system` is
   unset or `c_live_qualified` is false, on the source system itself, outside a client with role C,
   and without `S_CTS_ADMI` `IMPS`.
3. **Customer objects only.** Both the service and the extension classify every E071 entry with the
   same rule: SAP notes and correction instructions (`NOTE`, `CINS`) and anything outside the
   customer namespace (Z, Y — including `SAPLZ…`/`LZ…`/`SAPMZ…` programs — the system's producer
   namespaces / `NOVA_RETROFIT_CUSTOMER_NAMESPACES`) are refused; table contents (`TABU`, `TDAT`,
   `VDAT`, `CDAT`) are accepted in a Customizing request only and never for sensitive tables (users,
   roles, RFC destinations, transport and client control, security stores; the service also checks
   the E071K table names). One refused object refuses the whole request (no partial retrofit); a person handles it.
   The extension's own verdict overrules the service's.
4. **Only requests of the configured source.** The request number must start with
   `<NOVA_RETROFIT_SOURCE_SYSTEM>K`, the service's answer must report that source, and the target
   request must belong to this system.
5. **Unconditional modes are explicit and off by default**: overwrite originals, overwrite objects in
   unconfirmed repairs, ignore non-permitted transport type, ignore non-permitted table class, ignore
   invalid component version, import again. The caller passes each one; the guide explains when each
   is needed for a request of another system (component version differs ECC → S/4HANA).
6. **Gates** (as for ADR-0012/0013): `SAP_ALLOW_PLUGIN_RAW_WRITES` + `SAP_ALLOW_WRITES` + `write`
   scope for the import, plus the transport ceiling through `ctx.gates` (ADR-0016) before any SAP
   call: `SAP_ALLOW_TRANSPORT_WRITES` (the import records objects in a request or creates one, as
   `SAPTransport create` does), `SAP_ALLOWED_TRANSPORTS` on an existing target request, and a refusal
   when `SAP_ALLOWED_PACKAGES` allows `$ZNOVA`; no `ctx.gates` means refused. **Explicit exception:**
   `SAP_ALLOWED_PACKAGES` is not applied to each imported object, because the import brings the
   request's customer objects into their own packages as they are (the preview does not read their
   target packages). `read` scope for the preview, `$`-package check of the handler class before
   every call and in every answer, the import refused until `NOVA_RETROFIT_LIVE_QUALIFIED=true`, the
   tool deniable by name, every call audited. The instance must deny the core write tools and keep
   `$ZNOVA` out of `SAP_ALLOWED_PACKAGES` (operator obligation, as in R26/R27).

## Consequences

- Nova can retrofit conflict-free customer changes without Cloud ALM, with SAP's own import and
  request-recording mechanisms and without writing to the ECC source.
- The import runs with the caller's SAP identity and its `S_CTS_ADMI`/`S_TRANSPRT` authorizations;
  SAP still decides. The service runs synchronously inside one HTTP request: a long import may hit the
  ICF timeout (live check).
- Conflict detection (object changed in both systems) is **not** part of this service: Nova must
  compare first (e.g. versions or `SAPTransport released_list` plus a target-side read) and send only
  conflict-free requests; the service only enforces the namespace and SAP-note rules.
- Every SAP interface used is unverified on a real system: FEAT-106 tracks the live qualification.
