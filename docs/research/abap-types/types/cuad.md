# CUAD — GUI status, titles, menus and function codes (CUA)

## TL;DR
`CUAD` is the LIMU sub-object that holds the whole user interface (Menu Painter, SE41) of one
program: GUI statuses, function codes, menu bars and menus, application toolbars, function-key
settings and GUI titles. There is no R3TR `CUAD`; it belongs to `R3TR PROG` or `R3TR FUGR`. **ADT has
no CUA resource**; Eclipse opens SE41 in SAP GUI. Core ARC-1 cannot read or write it.

**Decision of the product owner (2026-12-17):** GUI statuses are copied unchanged with a transport of
copies + TMS import (they travel inside `R3TR PROG` / `R3TR FUGR`); Nova builds no read or write path
for them. The parked design (commit `6e8723a`, branch `feat/nova-fase-f-dynpro-cua`) shows how it
would be done if that ever changes.

## TADIR / transport ground truth
- **Transport**: `LIMU CUAD <program>`; texts travel with it.
- **Storage**: the CUA definitions live in the compressed cluster `EUDB` (not readable with
  `SAPRead TABLE_QUERY`); texts in `RSMPTEXTS`.
- One CUA per program: writing replaces the program's **whole** CUA (every status and title).

## APIs (SAP_BASIS, function group `SMPI`)
| Function module | Use | Release state (MCP `sap_get_object_details`, private cloud, 2026-12-17) |
|---|---|---|
| `RS_CUA_INTERNAL_FETCH` | read `ADM` (`RSMPE_ADM`) and tables `STA` (`RSMPE_STAT`), `FUN` (`RSMPE_FUNT`), `MEN` (`RSMPE_MEN`), `MTX` (`RSMPE_MNLT`), `ACT` (`RSMPE_ACT`), `BUT` (`RSMPE_BUT`), `PFK` (`RSMPE_PFK`), `SET` (`RSMPE_STAF`), `DOC` (`RSMPE_ATRT`), `TIT` (`RSMPE_TITT`), `BIV` (`RSMPE_BUTS`) in one language and state (A/I) | classicAPI — level **B** |
| `RS_CUA_INTERNAL_WRITE` | write the same structures with a transport key (`TRKEY`, sub type `CUAD`) and state | classicAPI — level B |

## abapGit (reference serializer)
`zcl_abapgit_objects_program=>serialize_cua` calls `RS_CUA_INTERNAL_FETCH` (state active) and writes
the `CUA` XML node with exactly these components; `deserialize_cua` skips an empty CUA, builds the
`TRKEY` from TADIR, corrects `ADM` (`auto_correct_cua_adm`), sets `sy-tcode = 'SE41'` as a workaround
for the checks of SAP note 2159455, writes state inactive with `RS_CUA_INTERNAL_WRITE` and activates
`CUAD` afterwards. A writer must refuse an empty CUA instead of skipping it (an empty write would delete
every status).

## Stable text format (if ever needed)
`ADM` one line per component, the eleven tables one row per line, rows sorted canonically (each row
holds its own key and position fields, so order carries no meaning). Implemented in the parked commit
`6e8723a`.

## Verdict
- **ADT**: not available.
- **Live verification**: not needed while statuses are copied with transports of copies.
