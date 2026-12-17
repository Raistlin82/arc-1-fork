# ADR 0012 — SAP note download through a local extension service

**Status:** Accepted for the fork, pending live qualification (2026-12-16)
**Related:** [ADR-0009](0009-abap-execution-and-rfc-belong-in-extensions.md),
[extension guide](../../docs_page/extensions.md), [operator guide](../../docs_page/nova-sap-notes.md),
roadmap [FEAT-101](../../docs_page/roadmap.md#feat-101)

## Context

Nova's Clean Core, adaptation and upgrade procedures must read SAP notes: the numbers named by
ATC findings, the Simplification Item Catalog and the Simplification Database. SAP offers no API
for note text. Tools that scrape SAP for Me with an S-user and a browser user agent were rejected
by the product owner (SAP website terms of 26 February 2026). Notes downloaded with SNOTE are stored
in the customer's own system, where ARC-1 can already read their metadata (`CWBNT*` tables). The
note text sits in the compressed cluster `CWBNTDATA`, which core ARC-1 cannot decode today.

Downloading a note means running SAP's note-download report. ADR-0009 keeps report execution,
job scheduling and custom ABAP/ICF helpers out of core ARC-1; they belong in explicitly configured
extensions with separate operator ownership.

The product owner decided on 13 December 2026: download notes on the program's **development
system only**, through a small Nova ABAP service in a **local package `$ZNOVA`** that is never
transported, which **schedules** SAP's report `SCWN_NOTE_DOWNLOAD` (download, never implement),
and which an extension of this fork calls.

## Decision

1. **Core stays unchanged.** No built-in tool, handler, schema or fixture gains a note-download,
   report-run or job action. Core never imports the extension (guarded by
   `tests/unit/extensions/nova-sap-notes-boundary.test.ts`). The 12 built-in tools are untouched.
2. **The extension `nova-sap-notes`** (FEAT-61 code plugin, source `src/extensions/nova-sap-notes/`)
   ships in the fork's build output (`dist/`, so also in an npm pack of the fork) but is inert until an operator lists
   `dist/extensions/nova-sap-notes/index.js` in `ARC1_PLUGINS`. It is meant for the Nova ARC-1
   instances that run WOLF's fixed procedures, not for the instances that agents use freely. It
   provides three on-premise tools:
   - `Custom_NovaSapNotesDownload` — `POST <service>/download` with `{"notes":[…]}` only; `write`
     scope, opType `W`.
   - `Custom_NovaSapNotesStatus` — `GET <service>/status?notes=…`: version, title, processing and
     implementation status, validity and correction-object counts (`CWBNTHEAD`, `CWBNTSTXT`,
     `CWBNTCUST`/`CWBPRSTATT`, `CWBNTVALID`, `CWBCIOBJ`) and the download jobs; `data` scope.
   - `Custom_NovaSapNotesText` — `GET <service>/text?note=…`, the text of one downloaded note
     read by the service; `data` scope.
3. **The ABAP service** lives in the development system, in the local package `$ZNOVA`, with its
   HTTP node created once by Basis. Its source is published only as documentation
   (`docs/extensions/nova-sap-notes/abap/`); ARC-1 never creates, installs, generates or deletes it.
   It schedules one background job per note running `SCWN_NOTE_DOWNLOAD`, and nothing else.
   It refuses any other request key, any non-digit note, more than 20 notes, a POST without
   `Content-Type: application/json` and `X-Nova-Request-Id` (CSRF barrier), a caller without SNOTE
   authorization, and any client whose role (`T000-CCCATEGORY`) is not customizing/development. This
   is a client-role check, not a proof of the system's role: installing the service only in the
   development system remains a Basis obligation.
4. **Download only.** Neither the extension nor the service implements, deimplements, resets or
   deletes a note, and neither exposes a generic report, job, class or function-module dispatcher.

## Gates

| Gate | Where | Effect |
|---|---|---|
| `ARC1_PLUGINS` lists the extension | server configuration | without it nothing of this ADR is reachable |
| `SAP_ALLOW_PLUGIN_RAW_WRITES=true` **and** `SAP_ALLOW_WRITES=true` | core `ctx.http.post` | download refused otherwise (default off) |
| `write` scope (download) / `data` scope (status, text) | dispatcher | per-user scope check, audited |
| `SAP_DENY_ACTIONS=Custom_NovaSapNotesDownload` | dispatcher | emergency switch: refuses the download, keeps the reads |
| no ABAP writes in the Nova instance: `SAP_DENY_ACTIONS` on `SAPWrite,SAPActivate,SAPManage,SAPTransport,SAPGit`, `SAP_ALLOWED_PACKAGES` not matching `$ZNOVA` | operator (the extension cannot see server config) | `SAP_ALLOW_WRITES=true` would otherwise let the model rewrite the service classes that schedule the jobs |
| handler class in a `$` package (`NOVA_SAP_NOTES_PACKAGE`, default `$ZNOVA`) | extension, before every call (ADT read) and on every answer (`servicePackage`) | fail-closed: a missing class or a transportable package stops the call before the service is reached; an answer reporting another package is refused |
| ≤ 20 notes (`NOVA_SAP_NOTES_MAX_PER_CALL` may only lower it), digits only | extension and service | refused before any SAP call |
| ICF path only, never `/sap/bc/adt/` | extension config (load time) and core raw-write gate | server start refused for an invalid path |
| SAP authorization of the calling user (PP): `S_ICF` on the node, SNOTE (`S_TCODE` checked by the service), `S_BTCH_JOB` release, ADT read of the handler class | SAP | final backstop; the service's `SELECT`s check no table authorization |
| Development client role | service | refused in other clients |

Every call is a plugin tool call, so ARC-1's audit records it (`tool_call_start`/end with the
plugin name, user, arguments and outcome); the extension also logs the note numbers and outcomes.
WOLF's one-time human confirmation, its revocation and its emergency switch live in WOLF and are
outside this fork.

**Package allowlist.** `SAP_ALLOWED_PACKAGES` governs ADT object writes. A note download writes
SNOTE data (`CWBNT*`), not repository objects, and the ICF path carries no package, so core's
allowlist cannot apply (as documented for all raw ICF writes). The extension's equivalent guard is
the `$`-package check above: it only talks to a service whose code cannot leave the development
system on a transport. The extension adds no object write. What it cannot prove is that the
configured ICF path really routes to that class: the node→handler binding is created and owned by
Basis, and the `servicePackage` echo is the service's own statement, not an independent proof.

**Data-preview flag.** Core's runtime gates for a plugin `GET` are the read ceiling and scope; the
`SAP_ALLOW_DATA_PREVIEW` flag is not enforced on plugin GETs (FEAT-61 v1 limit). The read tools
therefore declare `data` scope, and an operator who wants them off denies them by name. Over stdio
no scopes apply, so a stdio instance with the extension loaded exposes the reads to its local user.
`availableOn: 'onprem'` only removes the tools from the listing on systems known to be cloud; it is
not a call-time gate.

## Why this respects ADR-0009

- Report execution and job scheduling happen in an **extension-owned SAP service**, called only by
  an explicitly configured extension. ADR-0009 names exactly this place for them.
- Core does not bundle, install, generate or invoke ABAP. The ABAP source is documentation for
  Basis; installation is a manual, owned, one-time act in the development system.
- The extension uses the existing gated surfaces (`ctx.http`, `ctx.client`); it adds no new
  privileged primitive, no RFC, no `ctx.run` use and no read-POST exception (FEAT-77 is unchanged).
- No core feature depends on the extension; without it, note metadata stays readable through the
  existing `SAPRead TABLE_QUERY` gates and the text stays unavailable.

## Consequences

- WOLF can download missing notes and read their text in the development system.
- A second, Nova-owned SAP artifact exists (the `$ZNOVA` service). Basis owns it, re-verifies it
  after every support package and removes it by deleting the package and the HTTP node.
- Live behavior is unproven. The open points (selection screen of `SCWN_NOTE_DOWNLOAD`, interface
  of the note-text reader, digitally signed note download, SAP connections, authorizations) are
  listed in the operator guide and FEAT-101 and must be verified on a test system before use.
- The duplicate-job check and `JOB_OPEN` are not atomic. The service re-checks after `JOB_OPEN`
  (also counting another call's unreleased job opened in the last 10 minutes) and deletes its own job
  if one exists, so two racing calls never both schedule; both may back off and the caller retries.
  This rests on two unverified assumptions listed in the live checks: `JOB_OPEN` commits its `TBTCO`
  row (visible to other sessions), and `SDLDATE`/`SDLTIME` hold the scheduling time. Residual: an
  unreleased job left by a dump, timeout or failed delete between `JOB_OPEN` and `JOB_CLOSE` blocks
  that note for up to 10 minutes and stays in SM37 until Basis removes it.

## Alternatives rejected

- **A core `SAPManage`/`SAPQuery` action:** violates ADR-0009 (report execution in core).
- **`ctx.run.programRun`:** cannot pass selection parameters; would need a generic report runner.
- **Scraping SAP for Me:** rejected by the product owner (terms of use).
- **A transportable package:** the service would spread to quality and production systems.

Changing these boundaries (another system role, implementation of notes, a generic dispatcher)
requires a new ADR and security review.
