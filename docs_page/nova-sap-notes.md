# Nova SAP-note download (extension)

The `nova-sap-notes` extension lets Nova's fixed procedures download SAP notes into the program's
**development system** with SNOTE, follow the download, and read the downloaded notes. It never
implements, deimplements or deletes a note. The decision and its limits are recorded in
[ADR-0012](https://github.com/Raistlin82/arc-1-fork/blob/main/docs/adr/0012-sap-note-download-through-a-local-extension-service.md);
the general extension rules are in [Extensions](extensions.md).

!!! warning "Not yet verified on a SAP system"
    The extension and its ABAP service are covered by unit tests only. Run the
    [live checks](#live-checks-before-first-use) on a test system before installing anything in a
    customer's development system. Roadmap: [FEAT-101](roadmap.md#feat-101).

## How it fits together

```
WOLF procedure ──► Nova ARC-1 (ARC1_PLUGINS=…/nova-sap-notes) ──► ICF node ──► ZCL_NOVA_SAP_NOTES_HTTP ($ZNOVA)
                                                                               │
                                                                               └─► one background job per note:
                                                                                   SUBMIT SCWN_NOTE_DOWNLOAD
```

| Tool | Request | Scope | What it does |
|---|---|---|---|
| `Custom_NovaSapNotesDownload` | `POST <service>/download` `{"notes":[…]}` | `write` | Schedules one download job per note (1–20 notes, digits only). |
| `Custom_NovaSapNotesStatus` | `GET <service>/status?notes=…` | `data` | Downloaded version, title, processing and implementation status (`CWBNTHEAD`, `CWBNTSTXT`, `CWBNTCUST`, `CWBPRSTATT`), counts from `CWBNTVALID` and `CWBCIOBJ`, and the download jobs. |
| `Custom_NovaSapNotesText` | `GET <service>/text?note=…` | `data` | The text of one downloaded note, cut at 100,000 characters. |

All three tools are on-premise only: they are not listed when ARC-1 knows it is connected to SAP BTP
ABAP Environment or S/4HANA Cloud Public Edition, where SNOTE does not apply.

Before every call the extension reads the package of the service's handler class through ADT and
refuses the call unless it is the configured local `$` package. A missing class, a transportable
package or an unreadable answer stops the call before the service is reached. Every answer must
carry `"service":"nova-sap-notes","contractVersion":1` and a `servicePackage` equal to the configured
package; anything else is refused, and only the documented fields reach the model. The extension
cannot prove that the ICF path routes to that class: Basis owns that binding.

## Enabling it in a Nova ARC-1 instance

Load it only in the Nova ARC-1 instances that run WOLF's procedures, not in instances that agents
use freely.

| Setting | Value | Why |
|---|---|---|
| `ARC1_PLUGINS` | `/home/vcap/app/dist/extensions/nova-sap-notes/index.js` (buildpack) or the absolute path of `dist/extensions/nova-sap-notes/index.js` | Loads the extension; without it nothing here is reachable. |
| `SAP_ALLOW_WRITES` | `true` | Server write ceiling; the download is a mutation. |
| `SAP_ALLOW_PLUGIN_RAW_WRITES` | `true` | Allows a plugin `POST` to a non-ADT (ICF) path. |
| `SAP_DENY_ACTIONS` | at least `SAPWrite,SAPActivate,SAPManage,SAPTransport,SAPGit` | **Required.** `SAP_ALLOW_WRITES=true` would otherwise let the model rewrite the Nova service classes that schedule the download jobs. |
| `SAP_ALLOWED_PACKAGES` | must not match the configured `NOVA_SAP_NOTES_PACKAGE` (default `$ZNOVA`; keep the default `$TMP`, never `$*` or `*`) | Second barrier against ABAP writes into the Nova package. |
| `NOVA_SAP_NOTES_SERVICE_PATH` | default `/sap/bc/znova_sap_notes` | ICF path of the HTTP node; never under `/sap/bc/adt/`. |
| `NOVA_SAP_NOTES_PACKAGE` | default `$ZNOVA` | Local package that must own the handler class; must start with `$`. Change it together with the ABAP constant `c_local_package`. |
| `NOVA_SAP_NOTES_HANDLER_CLASS` | default `ZCL_NOVA_SAP_NOTES_HTTP` | Class whose package is checked. Change it together with the ABAP constant `c_handler_class`. |
| `NOVA_SAP_NOTES_MAX_PER_CALL` | default `20` | Notes per call; can be lowered, never raised above 20. |

An invalid value stops server start. The user needs the `write` scope for the download and the
`data` scope for status and text, plus the SAP authorizations below.

**Emergency switch.** Adding `Custom_NovaSapNotesDownload` to `SAP_DENY_ACTIONS` (next to the required core tools) refuses the download and keeps
the reads. Over stdio no scopes apply. Removing the path from `ARC1_PLUGINS` unloads everything. Both need a restart (on CF,
`cf restart` after `cf set-env`, or the next deploy).

**Limits of the core gates.** `SAP_ALLOWED_PACKAGES` does not apply to ICF paths; the `$`-package
check replaces it here. `SAP_ALLOW_DATA_PREVIEW` is not enforced on plugin reads (FEAT-61 v1); deny
the read tools by name if they must be off. ARC-1's audit records every call with the plugin name,
user, note numbers and outcome.

## Installing the ABAP service (Basis, once per development system)

The source is in
[`docs/extensions/nova-sap-notes/abap/`](https://github.com/Raistlin82/arc-1-fork/tree/main/docs/extensions/nova-sap-notes/abap).
ARC-1 never installs it.

1. Complete the [live checks](#live-checks-before-first-use) on a test system first.
2. In the **development system only**, create the local package `$ZNOVA` (no transport layer,
   software component `LOCAL`). Never create it in quality or production systems, and never move
   its objects to a transportable package.
3. Create `ZCL_NOVA_SAP_NOTES` (with its test class include) and `ZCL_NOVA_SAP_NOTES_HTTP` in
   `$ZNOVA` from the sample. Replace every `VERIFY LIVE` point with the verified value; in
   particular set `c_note_parameter` to the real selection parameter of the download report.
   Until then the service refuses every download.
4. Activate, run the ABAP Unit tests, and run ATC with the system's default variant.
5. Create the HTTP node in SICF (S/4HANA and ECC), a service node such as `/sap/bc/znova_sap_notes`
   (any customer path; set `NOVA_SAP_NOTES_SERVICE_PATH` to it) with handler
   `ZCL_NOVA_SAP_NOTES_HTTP`, logon through the normal SAP logon procedure (no stored user), and
   `S_ICF` authorization on the node.
6. Give the users who call it (the per-user SAP identities of WOLF's procedures): `S_ICF` for the
   node; `S_TCODE` `SNOTE` (the service checks it) and the SNOTE authorization to **download** notes,
   not to implement them; `S_BTCH_JOB` to schedule **and release** their own jobs (without release
   the service deletes the job and reports `failed`); and ADT read of the handler class
   (`S_ADT_RES`, `S_DEVELOP` display for `CLAS` in `$ZNOVA`), which the extension needs for its
   package check. The service's `SELECT`s on `CWBNT*`, `CWBCIOBJ`, `CWBPRSTATT` and `TBTCO` check no
   table authorization: the `S_ICF` and `SNOTE` checks are the gates for the reads.
7. Make sure the client role of the development client is the one the service accepts
   (`T000-CCCATEGORY` = `C`); the service refuses other clients.
8. Set the extension settings above and restart the Nova ARC-1 instance.

**After every support package or upgrade** re-run the ABAP Unit tests and repeat the live checks
for the download report and the note-text reader. **To remove it,** delete the HTTP node and the
package `$ZNOVA`; downloaded notes stay in SNOTE.

## Live checks before first use

None of these points has been verified on a SAP system. Record the result for each release.

| Check | Why |
|---|---|
| `SCWN_NOTE_DOWNLOAD` exists (`TRDIR`), what it does, and the name of its note-number selection parameter | The plan names the report; the parameter is a placeholder (`VERIFY_ME`). |
| A job of that report downloads one small note without implementing it, and what it does for a note already downloaded or obsolete | Download-only boundary, job outcome reporting. |
| Digitally signed note download is set up (SAP Note 2836302) and the connection to SAP works (SAP-side destinations / SAP Support Backbone) | Without it the job fails. |
| Field names of `CWBNTHEAD`, `CWBNTSTXT`, `CWBNTCUST`, `CWBPRSTATT`, `CWBNTVALID`, `CWBCIOBJ` used by the sample | The sample's `SELECT`s will not activate otherwise. |
| Interface of `SCWB_NOTE_READ` and type `BCWBN_NOTE` (key, short text, long-text table, HTML or plain text) | The text answer depends on it. |
| `/UI2/CL_JSON` is available | JSON serialization. |
| Client role check (`T000-CCCATEGORY`) matches how the customer marks the development client | Avoid refusing the right client or accepting a wrong one. |
| Authorizations for download-only (no implementation), and whether `S_TCODE SNOTE` is the right check | Least privilege; the service's only explicit check. |
| `JOB_CLOSE` `job_was_released` and `BP_JOB_DELETE` behave as the sample assumes | Failed scheduling must not leave jobs behind. |
| `JOB_OPEN` commits its `TBTCO` row before returning (visible to other sessions), and `TBTCO-SDLDATE`/`SDLTIME` hold the scheduling time in system time | The re-check after `JOB_OPEN` that stops two concurrent calls from both scheduling depends on both. |
| Default ICF path and node creation (`IF_HTTP_EXTENSION` handler in SICF) | The path is configurable; confirm the customer's naming. |
| Note language key is the 1-character SAP key (`E`), text format (HTML or ITF lines) | Shape of the status and text answers. |
| On S/4HANA Cloud Private Edition, who may configure SNOTE and HTTP nodes (SAP ECS) | Ownership. |
