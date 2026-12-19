# ADR 0013 — Read-only SPAU support through extension class and report execution

**Status:** Accepted for the fork, pending live qualification (2026-12-16; amended 2026-12-19: modification inventory)
**Related:** [ADR-0009](0009-abap-execution-and-rfc-belong-in-extensions.md),
[ADR-0012](0012-sap-note-download-through-a-local-extension-service.md) (sibling extension `nova-sap-notes`, same local-package model),
[extension guide](../../docs_page/extensions.md), [operator guide](../../docs_page/nova-spau.md),
[SPAU research](../research/2026-05-08-spau-programmatic-access.md), roadmap [FEAT-104](../../docs_page/roadmap.md#feat-104)

## Context

Nova's release-upgrade procedures need to see the SPAU worklist and the proposals of SAP's automatic
adjustment report `RSUPG_AUTO_ADJ_SPAU` (obsolete notes, objects that could return to standard). SAP
offers no remote API for SPAU: no ADT resource, no OData service, no remote-enabled function module
(research of 2026-05-08, live on S/4HANA 2023). Same-system ABAP can use the package interface
`SPAU_PUBLIC`, whose classes and function modules are not released APIs.

The product owner decided on 12 and 16 December 2026 (Nova backlog item 4.12): SPDD, SPAU, SPAU_ENH,
the reset in SE95, the SNOTE undo and every modification decision stay with a person. Nova helps
**read only** or in **check mode**: it reads the SPAU worklist through an ARC-1 extension, and runs
`RSUPG_AUTO_ADJ_SPAU` only in check mode, only after verifying that the report exists on the
release (also on ECC).

ADR-0009 keeps class and report execution out of core ARC-1; extensions may use the gated
`ctx.run.classRun` / `ctx.run.programRun`. `ctx.run.programRun` wraps ADT's `programrun` resource,
which **cannot pass selection parameters or variants** (also noted in ADR-0012).

## Decision

1. **Core stays unchanged.** No built-in tool, handler, schema, fixture or gate changes. Core never
   imports the extension (guarded by `tests/unit/extensions/nova-spau-boundary.test.ts`).
2. **The extension `nova-spau`** (FEAT-61 code plugin, `src/extensions/nova-spau/`) ships in the
   fork's build output and is inert until an operator lists `dist/extensions/nova-spau/index.js` in
   `ARC1_PLUGINS`. It has two on-premise tools and no other entry point:
   - `Custom_NovaSpauWorklist` — `ctx.run.classRun` of the customer console class
     `ZCL_NOVA_SPAU_WORKLIST`, which prints the worklist (object, type, category, adjustment status,
     note, transport, last change).
   - `Custom_NovaSpauAutoAdjustCheck` — no arguments. It first reads the ADT metadata of
     `RSUPG_AUTO_ADJ_SPAU`: a 404 answers `not_available` and runs nothing; any other failure
     refuses. Then it runs, with `ctx.run.programRun`, the customer wrapper report
     `ZNOVA_SPAU_AUTO_ADJ_CHECK`, which SUBMITs `RSUPG_AUTO_ADJ_SPAU` with **one** selection row, the
     check-mode parameter = `'X'`, `AND RETURN EXPORTING LIST TO MEMORY`, and prints the list.
3. **SAP's report is never run directly.** With `programRun` its own defaults would apply, which may
   adjust. The check-mode value is fixed in the wrapper's source, not in a request.
4. **The wrapper is compared, not screened.** Its active code (comments, blank lines, indentation
   and keyword case aside) must have the fingerprint of the published sample, with only the report
   name, the local package and the check parameter filled in; the first two must equal the
   configuration, the third must equal `NOVA_SPAU_CHECK_PARAMETER`, which the operator sets only
   after Basis verified it. A changed value, statement, comment-hidden copy or dynamic access is
   refused before anything runs.
5. **Unverified SAP interfaces refuse.** The wrapper ships with the check-mode parameter name set to
   the placeholder `VERIFY_ME`; the extension refuses before running while the active source holds
   it or the setting is unset, and the wrapper itself submits nothing. Before submitting, the wrapper checks that the report
   exists and is executable (`TRDIR`) and that the verified name is a parameter of its selection
   screen (SUBMIT silently ignores unknown names) and not a radio button (one SUBMIT row does not
   deselect the other buttons of its group). The worklist reader ships as a refusing
   placeholder (`c_collector_verified = abap_false`) because the `SPAU_PUBLIC` method signatures are
   not verified.
6. **The ABAP objects are customer code in the local package `$ZNOVA`** of the development system,
   published only as documentation (`docs/extensions/nova-spau/abap/`). ARC-1 never creates,
   installs, generates or deletes them.

## Gates

| Gate | Where | Effect |
|---|---|---|
| `ARC1_PLUGINS` lists the extension | server configuration | without it nothing of this ADR is reachable |
| `SAP_ALLOW_PLUGIN_EXECUTE=true` **and** `SAP_ALLOW_WRITES=true` | core `ctx.run` | both tools refused otherwise (default off) |
| `write` scope on both tools | dispatcher + core `ctx.run` | executing ABAP needs `write` in core, although the objects only read; audited |
| `SAP_DENY_ACTIONS=Custom_NovaSpauAutoAdjustCheck` (and/or `Custom_NovaSpauWorklist`) | dispatcher | emergency switch by name |
| object in the configured `$` package (`NOVA_SPAU_PACKAGE`, default `$ZNOVA`) | extension, before every run (ADT read) and on every output (`servicePackage`) | fail-closed: a missing object or a transportable package stops the call before any execution |
| customer names only (`Z*`, `Y*`, `/NS/`) for the class and the wrapper | extension config (load time) | an SAP-delivered object can never be configured as the target |
| canonical fingerprint of the active wrapper + `NOVA_SPAU_CHECK_PARAMETER` | extension, before every run | any code other than the published sample with the three filled-in values is refused; unset setting or placeholder refuses |
| screen of the active class (main, local definitions/implementations, macros) | extension, before every run | refuses SUBMIT, PERFORM, INCLUDE, COMMIT, database changes (incl. dynamic/short forms), EML, AMDP, kernel calls, jobs, RFC, dynamic calls/access, SPAU processor/decision/activation APIs, note implementation and transport APIs |
| source unchanged after the run | extension | the result is refused if the active source changed while it ran |
| no ABAP writes in the Nova instance: `SAP_DENY_ACTIONS` on `SAPWrite,SAPActivate,SAPManage,SAPTransport,SAPGit`, `SAP_ALLOWED_PACKAGES` not matching `$ZNOVA` | operator (the extension cannot see server config) | `SAP_ALLOW_WRITES=true` would otherwise let the model rewrite the class and run it |
| `RSUPG_AUTO_ADJ_SPAU` exists on the release | extension (ADT) and wrapper (`TRDIR`) | otherwise `not_available`, nothing run |
| check mode confirmed in the output | extension | an `ok` output without `checkMode: true` is refused |
| SAP authorization of the calling user (PP) | SAP | final backstop: ADT execute, `S_DEVELOP`, SPAU display authorizations |

The class screen is a tripwire against an object edited after installation, not a proof: ABAP can
hide intent (for example in a called Z class or function module, which is not read). The local package, SAP authorizations and Basis
ownership remain the real boundary. Every call is audited by ARC-1 as a plugin tool call.

## Why this respects ADR-0009

- Execution happens only through the existing gated `ctx.run` surface of an explicitly configured
  extension; no new privileged primitive, no RFC, no raw ADT write, no generic runner.
- Core does not bundle, install, generate or invoke ABAP; the samples are documentation for Basis.
- No core feature depends on the extension.

## Consequences

- WOLF can show a person the SPAU worklist and the check-mode proposals of `RSUPG_AUTO_ADJ_SPAU`;
  the person decides and acts in SPAU, SPAU_ENH, SE95 and SNOTE.
- Two more Nova-owned customer objects exist in `$ZNOVA`; Basis owns them and re-verifies them after
  every support package or upgrade.
- Live behavior is unproven. The open points (check-mode parameter name and semantics per release,
  list output, `SPAU_PUBLIC` reader, availability of ADT classrun/programrun on ECC, authorizations)
  are listed in the operator guide and FEAT-104 and must be verified on a test system before use.

## Amendment 2026-12-19 — modification inventory and deterministic classification

Decision 36 of the product owner (option A, 2026-12-19) adds a third tool to the same extension,
`Custom_NovaSpauModifications`. It does not change the boundaries above: it executes no ABAP, has no
`ctx.run`, and writes nothing.

- **Data.** It reads `SMODILOG` through `ctx.data.tableQuery` (core `TABLE_QUERY`, ADR-0016 plugin
  data reads: `SAP_ALLOW_PLUGIN_DATA_READ`, `SAP_ALLOW_DATA_PREVIEW`, the tool's `data` scope, its
  declared table list `[SMODILOG]`, `SAP_BLOCKED_DATA_SOURCES` and the data-result limits all apply)
  and the object's versions through ADT (`getRevisions`, `getRevisionSource`). No new SAP object is
  installed.
- **Inventory.** The composite `SUB_NAME` is split at 30 characters (owner padded, then the
  component); `OPERATION = 'NOTE'` rows are separated client-side and kept, never filtered in SQL; the
  class include `CCIMP` maps to the ADT include `implementations` (local classes); the customer delta
  is reconstructable only against a version whose author is exactly `SAP`.
- **Classification (R1–R6, first match wins).** R1 conflict first; R2 reset candidate only with the
  proof that the active source (read directly) equals the newest stored SAP-authored version, and never
  with a capped inventory, an incomplete history or a failed read (a customer version newer than that
  SAP version, or a customer inactive draft, gives R6 instead; for R1 every customer version counts, also
  one without a readable number); R3 a note whose rows carry no
  note number is "adopt, not verified"; R4 a note with its number is "adopt"; R5 a modification with an SAP base is
  "adjust"; R6 everything else is "review". An object takes its most cautious part. The result is
  evidence for the agent and the person; it never replaces their reasoning or decision.
- **PO decision 2026-12-19 («reset, as SPAU»).** A note-only object whose active source equals the
  newest SAP version stays a reset candidate even when a customer version lies before the newest SAP
  version (between two SAP versions, or before the only one), as SPAU treats an obsolete note. The adversarial verification flagged it as a risk (I2);
  the product owner accepted it. It applies only to note-only objects and only to a customer version
  before the newest SAP version; a customer version after the newest SAP version stays R6.
- **Origin.** The two ideas come from the 2026-12-17 MCP evaluation; the fork wrote its own rules
  and code and reused no text or code of the sources (one is GPL-3.0).

Live behavior is unproven (field semantics of `SMODILOG`, the note number in `INT_NAME`, the author
`SAP` and the work-state numbers in ADT version lists); FEAT-104 tracks it.

## Alternatives rejected

- **`programRun` of `RSUPG_AUTO_ADJ_SPAU` directly:** no parameters, so its defaults would apply.
- **A tool parameter for the check flag:** a request could then ask for an adjustment run.
- **A pattern screen of the wrapper** (the first draft): the independent review found comment-hidden
  copies and dynamic access that passed it; a fixed, fingerprinted text is simpler and stronger.
- **A variant of SAP's report:** `programRun` cannot select one, and a variant can be changed in SAP
  without any trace in the wrapper's source.
- **An ICF service like ADR-0012:** a second HTTP surface is not needed for a fixed, argument-free
  read; `ctx.run` keeps the stricter execution gates.
- **Any SPAU write (decision, reset, adjustment, activation):** excluded by the product owner.

Changing these boundaries (adjustment runs, SPAU decisions, another system role, a generic runner)
requires a new ADR and security review.
