# DYNP — Classic screen (dynpro)

## TL;DR
`DYNP` is a LIMU sub-object of a program (`PROG`) or of a function group's main program
(`SAPL<group>`); there is no R3TR `DYNP`. **ADT has no dynpro resource** on any release ARC-1 knows
(7.50, 7.58, 8.16, BTP): no discovery collection, no source, no metadata. ADT (Eclipse) opens a
screen in embedded SAP GUI (SE51). Core ARC-1 therefore reads and writes the program's ABAP and
flow-logic *modules*, never the screen itself (`src/adt/client.ts` notes that dynpros and GUI status
are not reachable; `src/adt/transport-diff.ts` reports them as `notCompared`).

**Decision of the product owner (2026-12-17):** Nova copies screens unchanged with a transport of
copies + TMS import (they travel inside `R3TR PROG` / `R3TR FUGR`). A Nova write path for screens is
built **only if** the live readiness-ATC test below finds findings located in screens. A complete,
unit-tested design (extension `nova-object-writer`, read/write ICF services, `nova-object/1` format,
three-way merge) was written and then parked: it is in commit `6e8723a` on branch
`feat/nova-fase-f-dynpro-cua` and can be revived from there.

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

## Stable text format (for a later comparison)
If screens ever need comparing, the stable form is abapGit's: the components `HEADER`,
`CONTAINERS`, `FIELDS`, `FLOW_LOGIC` with SAP's DDIC field names inside, serialized by
`CALL TRANSFORMATION id` with `initial_components = 'suppress'` (asJSON or asXML), keys sorted and
initial values dropped so that ECC and S/4HANA structures with extra initial components compare
equal; then one line per header component, per element row and per flow-logic line, which a plain
diff3 can merge. The parked commit `6e8723a` implements and tests exactly this (`nova-object/1`).

## Live test that decides on a screen write path
1. Pick 10–20 customer programs and function groups of the ECC that have screens, including ones
   with dictionary fields affected by simplifications (e.g. material number `MATNR`, amount fields).
2. Run the S/4HANA readiness ATC on them with the check variant of the target release
   (`S4HANA_READINESS_<release>`; from an S/4HANA or central check system against the ECC, e.g.
   `SAPDiagnose action=atc_remote` or `atc` with that variant), and export the findings.
3. For each finding record object type and location (`PROG`/`FUGR` include and line vs. screen
   `DYNP`). Also activate the copied programs on S/4HANA after the transport of copies and note any
   screen generation errors (SE51) or field-length warnings.
4. Decision: findings only in ABAP source → screens stay a plain copy, no Nova write path. Findings or
   generation errors located in screens → revive the parked `DYNP` write (commit `6e8723a`), with its
   own live checks, and amend the plan.

## Verdict
- **ADT**: not available (no resource on 7.50/7.58/8.16/BTP). Evidence: discovery fixtures in
  `tests/fixtures/xml/discovery*.xml` contain no dynpro collection; Eclipse delegates to SAP GUI.
- **Live verification**: pending — the readiness-ATC test above decides whether any write is needed.
