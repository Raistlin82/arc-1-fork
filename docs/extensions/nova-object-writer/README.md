# nova-object-writer — ABAP service sample

Documentation sample for [ADR-0014](../../adr/0014-ddic-view-read-merge-write-through-an-extension-service.md).
ARC-1 never installs, generates or deletes these classes. Installation, the live checks and the
maintenance-dialog procedure are in the [operator guide](../../../docs_page/nova-object-writer.md).

| File | Object | Role |
|---|---|---|
| `abap/zcl_nova_object_writer_http.clas.abap` | `ZCL_NOVA_OBJECT_WRITER_HTTP` | ICF handler: `GET /view?name=`, `POST /view`; CSRF headers on POST; exact key whitelist; JSON in/out (contract v1) |
| `abap/zcl_nova_object_writer.clas.abap` | `ZCL_NOVA_OBJECT_WRITER` | Checks (client role, both classes in `$ZNOVA`, kind switch, namespace, basis tables, package, request and task owner, `S_DEVELOP`) and the calls to `DDIF_VIEW_GET`, `RS_CORR_INSERT`, `DDIF_VIEW_PUT`, `DDIF_VIEW_ACTIVATE` |

Every write switch (`c_verified_*`) and `c_allow_sap_base_tables` ship `abap_false`. Every line
marked `VERIFY LIVE` must be checked on the target release before the matching switch is turned on.
`tests/unit/extensions/nova-object-writer-abap.test.ts` keeps the sample parseable at 7.50, aligned
with the contract, all switches off, and limited to those four function modules.
