# nova-retrofit — ABAP samples (documentation only)

This folder holds the source of the Nova retrofit ICF service that the `nova-retrofit` extension calls
(ADR-0015). **ARC-1 never installs, generates or deletes it.** Basis installs it manually, in the
local package `$ZNOVA` of the S/4HANA development system only, after the live checks.

- `abap/zcl_nova_retrofit.clas.abap` — logic: preview from the transport directory, namespace rule,
  add to buffer, import, import steps, recording in a target request.
- `abap/zcl_nova_retrofit.clas.testclasses.abap` — ABAP Unit tests of the namespace rule and the
  request-number check.
- `abap/zcl_nova_retrofit_http.clas.abap` — HTTP handler (`GET /preview`, `POST /import`).

The service refuses while `c_source_system` is `VERIFY` and refuses every import while
`c_live_qualified` is `abap_false`. Lines marked `VERIFY LIVE` depend on SAP interfaces not yet
verified on a real system. Installation, settings, Basis prerequisites and live checks:
[`docs_page/nova-retrofit.md`](../../../docs_page/nova-retrofit.md).
`tests/unit/extensions/nova-retrofit.test.ts` keeps the samples parseable by abaplint and aligned
with the extension's contract.
