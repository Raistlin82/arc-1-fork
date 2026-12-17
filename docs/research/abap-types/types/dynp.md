# DYNP — Classic screen (dynpro)

## TL;DR
`DYNP` is a LIMU sub-object of a program (`PROG`) or of a function group's main program
(`SAPL<group>`); there is no R3TR `DYNP`. **ADT has no dynpro resource** on any release ARC-1 knows
(7.50, 7.58, 8.16, BTP): no discovery collection, no source, no metadata. ADT (Eclipse) opens a
screen in embedded SAP GUI (SE51). Core ARC-1 therefore reads and writes the program's ABAP and
flow-logic *modules*, never the screen itself (`src/adt/client.ts` notes that dynpros and GUI status
are not reachable; `src/adt/transport-diff.ts` reports them as `notCompared`). The fork reaches them
only through the `nova-object-writer` extension and a Nova ICF service
([ADR-0014](../../../adr/0014-dynpro-and-gui-status-through-a-nova-object-service.md)).

## TADIR / transport ground truth
- **TADIR**: none of its own; the screen belongs to `R3TR PROG <program>` or `R3TR FUGR <group>`.
- **Transport**: `LIMU DYNP <program(40)><screen(4)>` (object name = program padded to 40 + screen
  number), recorded by SE51 through `RS_CORR_INSERT` with object class `DYNP` — **to verify live**.
- **Storage**: `D020S` (header, transparent), `D020T` (screen text), `D021T` (field texts),
  the layout and flow logic in the compressed source `DYNPSOURCE`; therefore `SAPRead TABLE_QUERY`
  sees only header and texts, never elements or flow logic.
- **abap-file-formats**: no `dynp` format (abapGit format only).

## APIs (SAP_BASIS, function group `SIFP`)
Release state from the SAP API Release State repository (MCP `sap_get_object_details`,
system type private cloud, 2026-12-17):

| Function module | Use | Release state |
|---|---|---|
| `RPY_DYNPRO_READ` | header (`RPY_DYHEAD`), containers (`DYCATT_TAB`), elements (`DYFATC_TAB`), flow logic (`SWYDYFLOW`) | classicAPI — Clean Core level **B** |
| `RPY_DYNPRO_READ_NATIVE` | internal field list (`D021S`) and texts (`D021T`) | classicAPI — level B |
| `RPY_DYNPRO_INSERT` | create/overwrite a screen from the same structures | classicAPI — level B |
| `RS_SCREEN_LIST` | screens of a program (`D020S` rows) | not in the dataset (used by abapGit) |
| `RS_SCRP_DELETE` | delete a screen | not used by Nova |

None is remote-enabled for this purpose or released for ABAP Cloud, so the extension's service runs
them locally (ADR-0009: ABAP execution belongs in extensions).

## abapGit (reference serializer)
`zcl_abapgit_objects_program` (abapGit `main`, read 2026-12-17) serializes `DYNPROS` with
`RS_SCREEN_LIST` → `RPY_DYNPRO_READ` (+ `RPY_DYNPRO_READ_NATIVE` for foreign-key flags), skips
generated selection screens (`TYPE` S/W/J), clears field texts that come from the dictionary, stores
the flow logic as a separate `.screen_<nr>.abap` file, and keeps a native part (`NAT_HEADER`,
`NAT_FIELDS`, `NAT_TEXTS`) for layouts with an internal fill flag (splitters). Deserialization calls
`RPY_DYNPRO_INSERT` with `suppress_exist_checks`, forces `SET/GET_PARAM` and `FOREIGNKEY` off with `/`
where the dictionary would switch them on, and deletes screens missing from the repository with
`RS_SCRP_DELETE`. The Nova service follows the same read/insert normalizations, **does not** write
the native part (refused in contract 1) and **never deletes** a screen.

## Nova format
`nova-object/1` keeps abapGit's component names (`HEADER`, `CONTAINERS`, `FIELDS`, `FLOW_LOGIC` and
the DDIC field names inside), emitted by `CALL TRANSFORMATION id` in asJSON with initial components
suppressed; the extension sorts keys and drops initial values so documents of different releases
compare equal. See `src/extensions/nova-object-writer/contract.ts`.

## Verdict
- **ADT**: not available (no resource on 7.50/7.58/8.16/BTP). Evidence: discovery fixtures in
  `tests/fixtures/xml/discovery*.xml` contain no dynpro collection; Eclipse delegates to SAP GUI.
- **Live verification**: pending — see the live checks in `docs_page/nova-object-writer.md`.
