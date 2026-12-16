# nova-spau — ABAP samples (documentation only)

This folder holds the source of the two customer objects that the `nova-spau` extension runs
(ADR-0013). **ARC-1 never installs, generates or deletes them.** Basis installs them manually, in the
local package `$ZNOVA` of the development system only, after the live checks.

- `abap/zcl_nova_spau_worklist.clas.abap` — console class (`IF_OO_ADT_CLASSRUN`) that prints the SPAU
  worklist, read only. The reader is a refusing placeholder until it is implemented and verified.
- `abap/zcl_nova_spau_worklist.clas.testclasses.abap` — ABAP Unit tests of the record format.
- `abap/znova_spau_auto_adj_check.prog.abap` — wrapper report that submits `RSUPG_AUTO_ADJ_SPAU` in
  check mode only. It refuses while the check parameter is the placeholder `VERIFY_ME`.

Installation, settings and the list of live checks: [`docs_page/nova-spau.md`](../../../docs_page/nova-spau.md).
Lines marked `VERIFY LIVE` depend on SAP interfaces not yet verified on a real system.
`tests/unit/extensions/nova-spau-abap.test.ts` keeps the samples parseable by abaplint and aligned
with the extension's contract. The wrapper must be installed **verbatim** (only `c_check_parameter`
changes): the extension compares its active code with the fingerprint of this sample
(`CANONICAL_CHECK_REPORT_FINGERPRINT` in `src/extensions/nova-spau/tools.ts`, updated in the same
change as the sample). The class is screened instead, because `collect( )` is written on the system.
