# Nova SPAU support (extension)

The `nova-spau` extension lets Nova's upgrade procedures **read** the SPAU worklist and run SAP's
automatic adjustment report `RSUPG_AUTO_ADJ_SPAU` in **check mode only**. It never adjusts, resets,
activates or decides anything: SPDD, SPAU, SPAU_ENH, the reset in SE95, the SNOTE undo and every
modification decision stay with a person. The decision and its limits are recorded in
[ADR-0013](https://github.com/Raistlin82/arc-1-fork/blob/main/docs/adr/0013-read-only-spau-support-through-extension-execution.md);
the general extension rules are in [Extensions](extensions.md).

!!! warning "Not yet verified on a SAP system"
    The extension and its ABAP samples are covered by unit tests only. Both ABAP objects ship with
    placeholders that refuse to read or run anything until Basis has completed the
    [live checks](#live-checks-before-first-use) on a test system. Roadmap: [FEAT-104](roadmap.md#feat-104).

## How it fits together

```
WOLF procedure ──► Nova ARC-1 (ARC1_PLUGINS=…/nova-spau)
                     │
                     ├─ Custom_NovaSpauWorklist ──► ctx.run.classRun ──► ZCL_NOVA_SPAU_WORKLIST ($ZNOVA)
                     │                                                   └─ reads SPAU (SPAU_PUBLIC), prints records
                     │
                     └─ Custom_NovaSpauAutoAdjustCheck
                          1. ADT read: does RSUPG_AUTO_ADJ_SPAU exist?  no → "not_available", nothing run
                          2. ctx.run.programRun ──► ZNOVA_SPAU_AUTO_ADJ_CHECK ($ZNOVA)
                                                    └─ SUBMIT RSUPG_AUTO_ADJ_SPAU WITH <check parameter> = 'X'
                                                       AND RETURN EXPORTING LIST TO MEMORY, prints the list
```

| Tool | Arguments | Scope | What it does |
|---|---|---|---|
| `Custom_NovaSpauWorklist` | `limit` (≤ 1000), `offset`, `objectType` | `write` | Worklist items with counts by category and status. Read only. |
| `Custom_NovaSpauAutoAdjustCheck` | none | `write` | The list of `RSUPG_AUTO_ADJ_SPAU` in check mode, `not_available` when the report does not exist on the release, or `no_list` when it ran but no list was captured (not evidence of an empty result). |
| `Custom_NovaSpauModifications` | `objectType`, `objectName`, `maxRows` (≤ 5000), `compareVersions` | `data` | Inventory of `SMODILOG` (manual modifications and note corrections) with a deterministic classification per object. Read only, no ABAP execution. See [Modification inventory](#modification-inventory-and-classification). |

`ARC-1` requires the `write` scope for any `ctx.run` execution, even though both objects only read.
The modifications tool runs nothing and needs only `data`. All three tools are on-premise only: they are not listed when ARC-1 knows it is connected to SAP BTP ABAP
Environment or S/4HANA Cloud Public Edition.

**Why a wrapper report.** `ctx.run.programRun` cannot pass selection parameters or a variant, so
running `RSUPG_AUTO_ADJ_SPAU` directly would use its own defaults, which may adjust. The wrapper fixes
the check-mode value in its source and passes only that one selection row. The check tool takes no
arguments at all.

**Before every run** the extension:

1. reads the package of the Nova object through ADT and refuses unless it is the configured local
   `$` package;
2. reads the object's **active** source (what ADT executes; for the class also its local
   definitions, implementations and macros):
    - the **wrapper report** must be the canonical sample: its code, with comments, blank lines,
      indentation and keyword case set aside, must have the published fingerprint, with only three
      values filled in — the report name, the local package (both equal to the configuration) and the
      check parameter, which must equal `NOVA_SPAU_CHECK_PARAMETER`. While that setting is unset or
      the source still holds the placeholder `VERIFY_ME`, the tool refuses and runs nothing;
    - the **worklist class** is screened, because `collect( )` is written on the system: it is
      refused when its code (comments and literals set aside) contains SUBMIT, PERFORM, INCLUDE,
      COMMIT, database changes (also dynamic or short forms), EML, AMDP, kernel calls, background
      jobs, RFC destinations, dynamic calls or access, SPAU processor, decision or activation APIs,
      note implementation or transport APIs.

After the run the extension reads the source again and refuses the result if it changed meanwhile.
The output must carry `"service":"nova-spau","contractVersion":1`, the configured `servicePackage`,
a header and an end record with the right record count; the check output must confirm
`"checkMode":true` and report the configured check parameter. Anything else is refused, and only the
documented fields reach the model. List lines are untrusted SAP text, at most 500 lines of 1,000
characters.

The class screen is a tripwire, not a proof that the code is harmless: code the class calls (another
Z class, a function module) is not read. The local package, SAP authorizations and Basis ownership
are the boundary, and **the Nova instance must not be able to write ABAP** (next section).

## Modification inventory and classification

`Custom_NovaSpauModifications` (decision 36 of the product owner, 2026-12-19; ADR-0013 amendment)
reads data ARC-1 already reaches and installs nothing in SAP:

1. `SMODILOG` through the core plugin data reader (the same path as `SAPQuery` `TABLE_QUERY`):
   columns `OBJ_TYPE`, `OBJ_NAME`, `SUB_TYPE`, `SUB_NAME`, `INT_TYPE`, `INT_NAME`, `OPERATION`,
   `MOD_USER`, `MOD_DATE`, optionally filtered by exact `objectType` / `objectName`;
2. for each changed source (at most 20 per call), its ADT version list and, when a stored version
   authored by `SAP` exists, the source of that version and the **active** source, read directly
   (never taken from the version list: its newest entry can be a released snapshot newer than the
   active timestamp, and the work states `00000` active and `99999` inactive draft are not stored
   versions).

| Trap | How the tool handles it |
|---|---|
| `SUB_NAME` of a method (`SUB_TYPE = METH`) is the class name padded with blanks to 30 characters, then the method | Split at character 30 before any trim; if the blanks were collapsed in transit (fully or partly) the split uses the blank run and the entry says `subNamePaddingLost`. Other `SUB_NAME`s stay whole. |
| `OPERATION <> 'NOTE'` in SQL | Not used: the database drops rows whose `OPERATION` is NULL, and the note rows are needed. Notes are split off client-side and counted (`noteCorrections`); a blank operation counts as a modification. |
| `includes/implementations` | Is the class-pool include `CCIMP` (local class implementations), not the global methods. `CCDEF` → `definitions`, `CCMAC` → `macros`, `CCAU` → `testclasses`, `CU/CO/CI/CP` and method includes `CMnnn` → `main`. |
| Author `SAP` | The customer delta is reconstructable only against a version whose author is exactly `SAP` (not `DDIC`, not `SAPUSER`). Without one the object goes to review. |

**Rules, first match wins** (`rule` in the output):

| Rule | Classification | When |
|---|---|---|
| R1 | `conflict` | The object has both a manual modification and a note correction, or (modifications) a customer version is followed by a newer SAP version. Checked before everything else. |
| R2 | `reset_candidate` | Only with proof: the active source equals the newest stored SAP-authored version (line endings and trailing blanks aside; both sha256 are compared). Never with a capped inventory, an incomplete version history or a failed read. A customer version newer than that SAP version, or a customer inactive draft (`99999`), makes it R6 instead (modifications and notes). For a **note-only** object it stays R2 when the customer version lies **before the newest SAP version** (between two SAP versions, or before the only one): decision of the product owner (2026-12-19, «reset, as SPAU»), the way SPAU treats an obsolete note. |
| R3 | `adopt_unverified` | A note correction whose `SMODILOG` rows carry no note number (`INT_NAME`): the note is not identified. |
| R4 | `adopt_note` | A note correction with its note number in `SMODILOG`. |
| R5 | `adjust` | A manual modification with an SAP-authored base: the delta can be rebuilt. |
| R6 | `review` | A manual modification without that evidence (no SAP base, version read failed, no version list for the object type), or an object whose active source equals SAP although a customer version is newer than the SAP version or a customer inactive draft exists (uncertain: ask a person). |

An object with several changed sources takes the most cautious result (`conflict` > `review` >
`adjust` > `adopt_unverified` > `adopt_note` > `reset_candidate`); parts without version evidence
(no version list for the type, beyond the 20-source cap, `compareVersions: false`) count with the
object-level rules and are reported as `unevaluatedParts`, so they never allow a reset. Evidence for
a source shared by two objects is read once and classified per object. A failed read is reported
(`error`) and classified without versions. For R1 every customer version counts, also one whose
version number cannot be read; only a known work state (`00000`/`99999`) is left out. When the row cap is reached the read is an arbitrary
subset (no ordering), so every object is marked `incomplete` and none is a reset candidate. The agent reasons on top of this result and a person decides in SPAU, SE95 and
SNOTE: the classification is evidence, not a decision.

**Switches the administrator must set** for this tool (independent of the two execution tools):

| Setting | Value |
|---|---|
| `ARC1_PLUGINS` | the built `nova-spau/index.js` (as above) |
| `SAP_ALLOW_PLUGIN_DATA_READ` | `true` |
| `SAP_ALLOW_DATA_PREVIEW` | `true` |
| Scope of the caller | `data` (API key profile or XSUAA role with data) |
| `SAP_BLOCKED_DATA_SOURCES` | must not list `SMODILOG` |
| `SAP_DENY_ACTIONS` | must not deny `SAPRead.TABLE_QUERY`; add `Custom_NovaSpauModifications` to switch the tool off |

It needs neither `SAP_ALLOW_PLUGIN_EXECUTE` nor `SAP_ALLOW_WRITES`: an instance that only wants the
inventory can keep both off, and then the two execution tools refuse. The SAP user also needs display
authorization for `SMODILOG` through ADT data preview and for the version lists.

## Enabling it in a Nova ARC-1 instance

Load it only in the Nova ARC-1 instances that run WOLF's procedures, not in instances that agents
use freely.

| Setting | Value | Why |
|---|---|---|
| `ARC1_PLUGINS` | `/home/vcap/app/dist/extensions/nova-spau/index.js` (buildpack) or the absolute path of `dist/extensions/nova-spau/index.js` | Loads the extension; without it nothing here is reachable. |
| `SAP_ALLOW_PLUGIN_EXECUTE` | `true` | Allows `ctx.run.classRun` / `ctx.run.programRun`. |
| `SAP_ALLOW_WRITES` | `true` | Core treats ABAP execution as a mutation vector. |
| `NOVA_SPAU_PACKAGE` | default `$ZNOVA` | Local package that must own both objects; must start with `$`. Change it together with the ABAP constants `c_local_package`. |
| `NOVA_SPAU_WORKLIST_CLASS` | default `ZCL_NOVA_SPAU_WORKLIST` | Customer class (`Z`, `Y` or `/NS/`). Change it together with `c_this_class`. |
| `NOVA_SPAU_CHECK_REPORT` | default `ZNOVA_SPAU_AUTO_ADJ_CHECK` | Customer report (`Z`, `Y` or `/NS/`). Change it together with the `REPORT` statement and `c_this_report`. |
| `NOVA_SPAU_CHECK_PARAMETER` | unset (check tool refuses) | The check-mode parameter of `RSUPG_AUTO_ADJ_SPAU` that Basis verified on this release; must equal `c_check_parameter` in the wrapper. |
| `SAP_DENY_ACTIONS` | at least `SAPWrite,SAPActivate,SAPManage,SAPTransport,SAPGit` | **Required.** `SAP_ALLOW_WRITES=true` would otherwise let the model rewrite the Nova class and then run it. |
| `SAP_ALLOWED_PACKAGES` | must not match `$ZNOVA` (keep the default `$TMP`, never `$*` or `*`) | Second barrier against ABAP writes into the Nova package. |

An invalid value stops server start. `SAP_ALLOW_PLUGIN_EXECUTE` also opens `ctx.run` for every other
loaded extension with a `write`-scoped tool: load only the extensions you need in this instance. The
extension cannot see the server configuration, so it cannot check the two write barriers itself:
they are an operator obligation of this instance.

**Emergency switch.** Adding `Custom_NovaSpauAutoAdjustCheck` to `SAP_DENY_ACTIONS` (next to the required core tools) refuses the check run;
add `Custom_NovaSpauWorklist` to refuse the worklist too. Removing the path from `ARC1_PLUGINS`
unloads everything. Both need a restart (on CF, `cf restart` after `cf set-env`, or the next deploy).
Over stdio no scopes apply. ARC-1's audit records every call with the plugin name, user and outcome.

## Installing the ABAP objects (Basis, once per development system)

The source is in
[`docs/extensions/nova-spau/abap/`](https://github.com/Raistlin82/arc-1-fork/tree/main/docs/extensions/nova-spau/abap).
ARC-1 never installs it.

1. Complete the [live checks](#live-checks-before-first-use) on a test system first.
2. In the **development system only**, use (or create) the local package `$ZNOVA` (no transport
   layer, software component `LOCAL`). Never create it in quality or production systems, and never
   move its objects to a transportable package.
3. Create the wrapper report `ZNOVA_SPAU_AUTO_ADJ_CHECK` from the sample, **verbatim** (the
   pretty printer is fine). Replace `VERIFY_ME` in `c_check_parameter` with the verified check-mode
   (test run) parameter of `RSUPG_AUTO_ADJ_SPAU` on this release, and set the same name in
   `NOVA_SPAU_CHECK_PARAMETER`. Any other code change makes the extension refuse the wrapper.
4. Create the class `ZCL_NOVA_SPAU_WORKLIST` (with its test class include). Implement `collect( )`
   with the verified `SPAU_PUBLIC` reader, read only, and only then set `c_collector_verified` to
   `abap_true`. Keep the forbidden statements out of the code (see above); the class screen ignores
   comments and literals (except for forbidden SAP names such as function modules).
5. Activate, run the ABAP Unit tests, and run ATC with the system's default variant.
6. Give the users who call it (the per-user SAP identities of WOLF's procedures): ADT execution of
   classes and reports (`S_ADT_RES`, `S_DEVELOP` display/execute for `CLAS` and `PROG` in `$ZNOVA`),
   ADT read of `RSUPG_AUTO_ADJ_SPAU`'s metadata, and the SPAU **display** authorizations the reader
   and the check run need — never the authorizations to adjust or reset.
7. Set the extension settings above and restart the Nova ARC-1 instance.

**After every support package or upgrade** re-run the ABAP Unit tests and repeat the live checks for
the check parameter and the reader. **To remove it,** delete the two objects (or the package
`$ZNOVA` if nothing else uses it).

## What SAP documentation confirms (read 2026-12-16)

Checked with the SAP Docs MCP server (SAP Help Portal, ABAP keyword documentation, SAP Community,
and SAP's API release-state repository `SAP/abap-atc-cr-cv-s4hc`) on 16 December 2026:

| Question | Result | Source |
|---|---|---|
| Does SAP document `RSUPG_AUTO_ADJ_SPAU`, its check-mode parameter or its availability per release? | **No.** No SAP Help, keyword-documentation or SAP Community hit. | `search` "RSUPG_AUTO_ADJ_SPAU …" (product `SAP_S4HANA_ON-PREMISE`); `sap_community_search` "RSUPG_AUTO_ADJ_SPAU" (0 posts) |
| Is `RSUPG_AUTO_ADJ_SPAU` or `CL_SPAU_OBJECT_COLLECTOR` a released or classic API? | **Not listed** (`found: false`, private cloud); `sap_search_objects` "SPAU" returns 0 objects for on-premise and private cloud at level D. Treat both as unreleased internals. | `sap_get_object_details` PROG `RSUPG_AUTO_ADJ_SPAU`, CLAS `CL_SPAU_OBJECT_COLLECTOR` |
| What SPAU itself does with obsolete notes | SPAU's *Prepare Notes* dialog can download the latest note versions and **reset** obsolete notes (both checkboxes selected by default): the kind of change Nova must never trigger. | SAP Help, S/4HANA 1709, "Execution from the Toolbar or Menu", loio `ca2c2c5f00e04eb88dea74b047de8bbb` |

The only evidence of the `SPAU_PUBLIC` classes is the fork's live search on S/4HANA 2023
(`docs/research/2026-05-08-spau-programmatic-access.md`). Nothing above replaces the live checks, and
every unconfirmed point stays a refusing placeholder.

## Live checks before first use

None of these points has been verified on a SAP system. Record the result for each release (and for
the ECC release of the customer).

| Check | Why |
|---|---|
| `RSUPG_AUTO_ADJ_SPAU` exists (`TRDIR`, `SUBC = 1`) on the customer's release, incl. ECC | The plan names the report; its availability per release is unknown. |
| Name of its check-mode (test run) parameter, and that it is a `PARAMETER` (`kind P`) | The sample holds the placeholder `VERIFY_ME` (the product note names `p_check`, unverified). |
| With only that parameter = `'X'`, the report changes nothing (no SPAU status, no reset, no transport, no note change), also for the other parameters' defaults | The check-only boundary rests on SAP's semantics of that parameter. |
| Whether the report needs a dialog or a background context, and what `SUBMIT … AND RETURN` from an ADT `programrun` does | ADT runs it without a GUI. |
| Output: classic list (captured by `LIST_FROM_MEMORY` / `LIST_TO_ASCI`) or ALV / application log | Without a classic list the wrapper reports "no classic list captured". |
| `RS_REPORTSELECTIONS_INFO` and the fields `NAME`/`KIND` of `RSEL_INFO` | Used to prove the parameter exists before SUBMIT. |
| Whether the check parameter is a checkbox or a radio button (radio buttons also report `kind P`; setting one through SUBMIT has group semantics), and the name of `RSEL_INFO`'s radio-button flag | The wrapper refuses a radio button (`radio` flag of `RSEL_INFO`; if the field is named differently the wrapper does not activate). A radio-button group would need a different selection row: a reviewed fork change of the canonical wrapper. |
| `SPAU_PUBLIC` reader: classes and methods (`CL_SPAU_OBJECT_COLLECTOR`, `IF_SPAU_OBJECT_COLLECTOR`, `IF_SPAU_OBJECT_SET_DETAILS` or others), read-only use, field mapping to the record | The class ships with a refusing placeholder. |
| ADT `oo/classrun` and `programs/programrun` available (and `IF_OO_ADT_CLASSRUN` on ECC/7.50) | The extension's only execution paths. |
| Console output format of `out->write( )` and list output of `programrun`: one record per line, no wrapping | The record parser needs whole lines. |
| `cl_abap_format=>e_json_string` available | JSON escaping of the records. |
| Least-privilege authorizations for display-only SPAU use | The SAP-side backstop. |
| Program attributes of the wrapper: executable report, no logical database (an LDB program would run unscreened) | The fingerprint covers the source only; an attribute check through ADT metadata is a follow-up (FEAT-104). |
| On S/4HANA Cloud Private Edition, who may create the objects in `$ZNOVA` (SAP ECS) | Ownership. |
| `SMODILOG` fields: `SUB_NAME` padded to 30 for methods, the values of `OPERATION`, the note number in `INT_NAME` of `NOTE` rows; `TABLE_QUERY` keeps inner blanks | The inventory's split and note link rest on them. |
| ADT version lists name SAP's delivered versions with author `SAP`, and no customer user is called `SAP` (the tool trusts the user name); work states carry the numbers `00000`/`99999` (in the atom id or the content URI); method changes appear in the class `main` version list | R2 (reset) and R5 (adjust) rest on them. |
