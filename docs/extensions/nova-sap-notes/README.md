# nova-sap-notes — ABAP service sample (documentation only)

This folder holds the source of the Nova ABAP service that the `nova-sap-notes` extension calls
(ADR-0012). **ARC-1 never installs, generates or deletes it.** Basis installs it manually, in the
local package `$ZNOVA` of the development system only, after the live checks.

- `abap/zcl_nova_sap_notes.clas.abap` — logic: schedules SAP's note-download report, one job per
  note; reads note state and text.
- `abap/zcl_nova_sap_notes.clas.testclasses.abap` — ABAP Unit tests of the request parsers.
- `abap/zcl_nova_sap_notes_http.clas.abap` — HTTP handler for the SICF node (contract version 1).

Installation, settings and the list of live checks: [`docs_page/nova-sap-notes.md`](../../../docs_page/nova-sap-notes.md).
Lines marked `VERIFY LIVE` depend on SAP interfaces not yet verified on a real system.
`tests/unit/extensions/nova-sap-notes-abap.test.ts` keeps the sample parseable by abaplint and
aligned with the extension's contract.
