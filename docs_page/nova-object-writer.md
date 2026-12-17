# Nova screens and GUI statuses (extension)

The `nova-object-writer` extension lets Nova bring **classic screens (dynpros)** and **GUI statuses**
(status, title, function codes, menus) of customer programs and function groups from the ECC to the
S/4HANA development system: read them on both systems, compare or merge them three-way, and write
the result into S/4HANA on a transport request. ADT has no resource for either object, so the
extension talks to a small Nova ABAP service. The decision and its limits are recorded in
[ADR-0014](https://github.com/Raistlin82/arc-1-fork/blob/main/docs/adr/0014-dynpro-and-gui-status-through-a-nova-object-service.md);
the general extension rules are in [Extensions](extensions.md).

!!! warning "Not yet verified on a SAP system"
    The extension and its ABAP samples are covered by unit tests and an abaplint parse only. Every
    type is **switched off** in the extension and in the write service until Basis completed the
    [live checks](#live-checks-before-first-use). Whether the read service may be installed on the
    ECC is an open decision of the product owner. Roadmap: [FEAT-105](roadmap.md#feat-105).

## How it fits together

```
ECC ARC-1 (role source)                          S/4HANA dev ARC-1 (role target)
  Custom_NovaObjectRead ──GET──► ZCL_NOVA_OBJ_READ_HTTP     Custom_NovaObjectRead ──GET──► ZCL_NOVA_OBJ_READ_HTTP
                                 ($ZNOVA, read only)          Custom_NovaObjectWrite ─POST─► ZCL_NOVA_OBJ_WRITE_HTTP
                                                                                              ($ZNOVA, S/4 only)
                     Nova: Custom_NovaObjectMerge(base, source, target) → merged document or conflicts
```

| Tool | Role | Scope | What it does |
|---|---|---|---|
| `Custom_NovaObjectRead` | source, target | `read` | `type` `DYNP` or `CUAD`, `program` or `functionGroup`, `screen` (DYNP). DYNP without `screen` lists the screens. Returns a `nova-object/1` document. |
| `Custom_NovaObjectMerge` | source, target | `read` | `source`, `target` (+ `base`): compare, or three-way merge. No SAP call. Conflicts are returned, never resolved. |
| `Custom_NovaObjectWrite` | target only | `write` | `program` or `functionGroup`, `transport` (mandatory), `document`. Writes into an **existing** customer program or function group, activates that screen/status, reads it back and reports `verified`. |

## The document format `nova-object/1`

```json
{ "format": "nova-object/1", "type": "DYNP", "program": "ZSD_ORDERS", "screen": "0100",
  "data": { "HEADER": { "PROGRAM": "ZSD_ORDERS", "SCREEN": "0100", "LANGUAGE": "E", "DESCRIPT": "Orders", "LINES": 20 },
            "CONTAINERS": [ … ], "FIELDS": [ { "NAME": "OK_CODE", "TYPE": "OKCD", "LENGTH": 20 } ],
            "FLOW_LOGIC": [ "PROCESS BEFORE OUTPUT.", "  MODULE status_0100." ] } }
{ "format": "nova-object/1", "type": "CUAD", "program": "ZSD_ORDERS",
  "data": { "ADM": { … }, "STA": [ … ], "FUN": [ … ], "MEN": [ … ], "MTX": [ … ], "ACT": [ … ],
            "BUT": [ … ], "PFK": [ … ], "SET": [ … ], "DOC": [ … ], "TIT": [ … ], "BIV": [ … ] } }
```

Names are SAP's DDIC names, the same as in abapGit's `DYNPROS` and `CUA` XML (`RPY_DYHEAD`,
`DYCATT`, `DYFATC`, `RSMPE_*`), so an abapGit export maps one to one. Keys are sorted and initial
values dropped, so a document read on ECC and one read on S/4HANA compare equal when nothing changed.
The merge works per section: header/`ADM` per component, `FIELDS`/`CONTAINERS` per row in their
order, the GUI-status tables per row (sorted), the flow logic per line. A CUA is written **as a
whole**: always merge against the current S/4HANA version first.

Out of scope in contract 1: new programs or function groups, deleting screens or statuses,
generated selection screens (they come from the ABAP source), native layouts with splitters
(refused on read and write), and objects outside the customer namespace.

## Enabling it

ECC instance (read only):

```bash
ARC1_PLUGINS=/home/vcap/app/dist/extensions/nova-object-writer/index.js
NOVA_OBJECT_WRITER_ROLE=source
NOVA_OBJECT_WRITER_READ_TYPES=DYNP,CUAD      # only after the live read checks
```

S/4HANA development instance:

```bash
ARC1_PLUGINS=/home/vcap/app/dist/extensions/nova-object-writer/index.js
NOVA_OBJECT_WRITER_ROLE=target
NOVA_OBJECT_WRITER_READ_TYPES=DYNP,CUAD
NOVA_OBJECT_WRITER_WRITE_TYPES=DYNP          # one type at a time, after its live write check
NOVA_OBJECT_WRITER_ALLOWED_PACKAGES=ZSD*,ZMM_MAIN   # equal to or narrower than SAP_ALLOWED_PACKAGES
SAP_ALLOW_WRITES=true
SAP_ALLOW_PLUGIN_RAW_WRITES=true
SAP_ALLOWED_PACKAGES=ZSD*,ZMM_MAIN           # never $ZNOVA
```

| Setting | Default | Meaning |
|---|---|---|
| `NOVA_OBJECT_WRITER_ROLE` | `source` | `source` = ECC (no write tool), `target` = S/4HANA development system |
| `NOVA_OBJECT_WRITER_READ_TYPES` / `_WRITE_TYPES` | empty (all off) | types switched on; write types refused with role `source` |
| `NOVA_OBJECT_WRITER_ALLOWED_PACKAGES` | empty | packages (exact or `PREFIX*`, customer, never `$`) of the parent program/function group; required when write types are on |
| `NOVA_OBJECT_WRITER_NAMESPACES` | `Z,Y` | customer prefixes accepted (`Z`, `Y`, `/NAMESPACE/`) |
| `NOVA_OBJECT_WRITER_PACKAGE` | `$ZNOVA` | local package of the service classes |
| `NOVA_OBJECT_WRITER_READ_PATH` / `_WRITE_PATH` | `/sap/bc/znova_obj_read` / `/sap/bc/znova_obj_write` | ICF paths (never `/sap/bc/adt/`) |
| `NOVA_OBJECT_WRITER_READ_HANDLER` / `_WRITE_HANDLER` | `ZCL_NOVA_OBJ_READ_HTTP` / `ZCL_NOVA_OBJ_WRITE_HTTP` | handler classes checked before every call |

Any invalid value stops the server at start. Emergency switch: `SAP_DENY_ACTIONS=Custom_NovaObjectWrite`
(the reads stay). The extension cannot read `SAP_ALLOWED_PACKAGES`; keep `$ZNOVA` out of it and deny
writes of the Nova classes on the target instance, otherwise the model could change the service.

**Before every call** the extension checks through ADT that the handler class is in the local
package, and checks that every answer names that package. **Before a write** it also checks the
customer namespace, the transport format, and that the parent program or function group exists in a
transportable package allowed by `NOVA_OBJECT_WRITER_ALLOWED_PACKAGES`. The service checks again:
client role, namespace, SAP original, `S_DEVELOP` (02), a modifiable workbench request, and its own
per-type switch.

## Installing the ABAP objects (Basis)

Sources: [`docs/extensions/nova-object-writer/abap/`](https://github.com/Raistlin82/arc-1-fork/tree/main/docs/extensions/nova-object-writer/abap).

1. Create the local package `$ZNOVA` (if not present). Never put the classes in a transportable
   package.
2. **Read pair** (S/4HANA, and the ECC only if the product owner agrees): `ZCL_NOVA_OBJ_READER`,
   `ZCL_NOVA_OBJ_READ_HTTP`; SICF node (e.g. `/sap/bc/znova_obj_read`) with that handler.
3. **Write pair** (S/4HANA development system only): `ZCL_NOVA_OBJ_WRITER`,
   `ZCL_NOVA_OBJ_WRITE_HTTP`; its own SICF node (e.g. `/sap/bc/znova_obj_write`).
4. Restrict the nodes with `S_ICF` to the Nova users. Users need `S_DEVELOP` (03 on the ECC; 02 on
   S/4HANA for the target packages) and `S_TRANSPRT` for their requests.
5. After the live checks, set `c_dynp_write_enabled` / `c_cuad_write_enabled` to `abap_true`
   **one type at a time**, and switch the type on in the extension.

Removal: delete the SICF nodes and the package `$ZNOVA` content.

## Live checks before first use

Mark each check on a disposable test system per release (ECC 7.40/7.50, S/4HANA target release):

Read (both systems):

1. `RS_SCREEN_LIST`, `RPY_DYNPRO_READ`, `RPY_DYNPRO_READ_NATIVE`, `RS_CUA_INTERNAL_FETCH` exist with the
   parameters used; `RPY_DYNPRO_READ` returns the active version.
2. asJSON output of `CALL TRANSFORMATION id` with `initial_components = 'suppress'` matches the
   extension's parser (component names, `FLOW_LOGIC` rows with `LINE`, numbers vs. strings).
3. A screen read on ECC and the same unchanged screen on S/4HANA give `identical: true` in
   `Custom_NovaObjectMerge`; list any component that differs only by release.
4. `TRNSPACE` role `P` + `EDITFLAG` identify the customer's own namespaces.
5. A screen with a splitter is refused; selection screens are not listed.

Write (S/4HANA development system):

6. asJSON input: a document without initial components is accepted; an unknown component is
   refused (or accepted with data loss — record which).
7. `RS_CORR_INSERT` with object class `DYNP` (object = program padded to 40 + screen) and `CUAD`
   records `LIMU DYNP` / `LIMU CUAD` on the given request without a dialog, and locks the object.
8. `RPY_DYNPRO_INSERT` with `suppress_exist_checks` overwrites an existing screen; check active vs.
   inactive version and that `RS_WORKING_OBJECTS_ACTIVATE` activates exactly that screen.
9. `RS_CUA_INTERNAL_WRITE` with `sy-tcode = 'SE41'` (SAP note 2159455 workaround) works on the
   release; check whether `ADM` needs abapGit's `auto_correct_cua_adm`; activation of `CUAD`.
10. The read-back gives `verified: true`; the screen and status work in SAP GUI (SE51/SE41 and run).
11. A user without `S_DEVELOP` 02 is refused; a released request, a task, or a customizing request
    is refused; a program in `$TMP` is refused.

Record the results in FEAT-105 and fix the samples and the contract in the same change.
