# nova-object-writer — ABAP service sample

Documentation sample for [ADR-0014](../../adr/0014-transaction-and-view-writes-through-an-extension-service.md).
ARC-1 never installs, generates or deletes these classes. Installation, the live checks and the
maintenance-dialog procedure are in the [operator guide](../../../docs_page/nova-object-writer.md).

| File | Object | Role |
|---|---|---|
| `abap/zcl_nova_object_writer_http.clas.abap` | `ZCL_NOVA_OBJECT_WRITER_HTTP` | ICF handler: `POST /transaction`, `POST /view`; CSRF headers; closed key set; JSON in/out (contract v1) |
| `abap/zcl_nova_object_writer.clas.abap` | `ZCL_NOVA_OBJECT_WRITER` | Checks (client role, `$ZNOVA`, kind switch, namespace, package, request, `S_DEVELOP`) and the calls to `RPY_TRANSACTION_INSERT`, `RS_CORR_INSERT`, `DDIF_VIEW_PUT`, `DDIF_VIEW_ACTIVATE` |

Every kind switch (`c_verified_*`) ships `abap_false`. Every line marked `VERIFY LIVE` must be
checked on the target release before the matching switch is turned on. `tests/unit/extensions/nova-object-writer-abap.test.ts`
keeps the sample parseable at 7.50, aligned with the contract, all switches off, and limited to
those four function modules.
