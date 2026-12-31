# ADR-0019: UI5 app deployment through the SAP ABAP repository service

Status: accepted for the fork (product owner: yes to publishing); not live-qualified
Related: [contract for callers](../plans/2026-12-31-ui5-deploy-contract.md),
[ADR-0009](0009-abap-execution-and-rfc-belong-in-extensions.md),
[ADR-0018](0018-unattended-keys-sharing-one-instance.md)

## Context

ARC-1 can read the files of a deployed UI5 app, as text only, and the metadata of an app. A caller that
publishes approved apps (Nova WOLF) needs exact bytes, a check without saving, create, update and removal.
SAP documents the OData V2 service `/UI5/ABAP_REPOSITORY_SRV` for this purpose; its own deployment tools use
it. The April 2026 plan (`docs/plans/2026-04-09-phase4-deploy-fiori-app.md`) predates the current write
rules: it retried writes, guessed create or update, treated every 404 as "app absent" and left SafeMode off.
This ADR replaces its Tasks 4a–4e; app generation is not adopted.

## Decision

1. **Existing SAP API, inside core.** `SAPManage` actions `upload_ui5`, `check_ui5`, `deploy_ui5` and
   `undeploy_ui5` take a ready ZIP archive. ARC-1 never builds, generates or executes an app.
2. **Own switch, off by default:** `SAP_ALLOW_UI5_DEPLOY`. They need it **and**
   `SAP_ALLOW_WRITES` **and** `SAP_ALLOW_TRANSPORT_WRITES`, plus the `write` and `transports` scopes. In
   `SafetyConfig` an absent value refuses. While it is off the listed tools are byte-identical to before.
   Multi-target routes never admit the actions.
3. **The caller states the intent.** `mode` is `create` or `update`; ARC-1 compares it with SAP and refuses a
   mismatch. It never switches from one to the other.
4. **`SafeMode=true` on every upload**, with no argument to turn it off. SAP's default is off. A 412 is a
   refusal; there is no force. The archive must have a root `manifest.json` and must not carry
   `.Ui5RepositoryUploadParameters`, which can set upload parameters behind the caller's back.
5. **Real package.** For an existing app the package comes from SAP and is checked against the allowlist; an
   unreadable one refuses. The caller's `package` must equal it: an update never moves an app.
6. **Transport.** Required outside `$` packages, refused inside them, subject to `SAP_ALLOWED_TRANSPORTS`,
   and it must be readable and modifiable. The answer separates the requested from the actual request, because
   the BAdI `/UI5/BADI_REPOSITORY_LOAD` can change it.
7. **One send.** Writes use `noReplay`: no retry for 401, CSRF, 406/415, 429, 503 or a timeout, and no
   redirect. An unconfirmed result is `unknown`. The caller rereads and decides.
8. **Structured answers.** Every answer of these actions, once they start, is one JSON object with
   `outcome`, `changed` (`yes`, `no`, `unknown`) and `code`. The three meanings of "not found" and the two
   meanings of 403 have different codes.
9. **Reads do not depend on the switch.** `SAPRead(type="BSP", format="structured")` returns exact bytes and
   `SAPRead(type="BSP_DEPLOY", format="structured")` the service state. Both combinations were refused
   before, use an already advertised value, and need no additional permission or path for the file read.

## Alternatives

- SAP's `@sap-ux/deploy-tooling` in the caller: a second door to SAP, with credentials outside ARC-1, and it
  retries by default.
- `testMode` as a boolean of `deploy_ui5`: a lost or misread flag would publish. A separate action cannot.
- Reading files from the BSP pages: SAP stores text there altered (trailing spaces, lines over 254).

## Consequences

- Archives up to 100 MiB travel in parts (`upload_ui5`) into an unnamed temporary file and leave as a stream, so memory does not
  grow with them. One large request was measured and discarded: over 1 GB of memory for 100 MiB. The price is state between
  calls: one place per instance, bound to its caller, with an end, and a single application instance.
- Files from 16 to 100 MiB are read in parts the same way, in a place of their own.
- A stale CSRF token fails the call instead of being replayed. The token is fetched from this very service
  immediately before the write.
- SAP Cloud: the documented technical scenario `SAP_COM_0B28` only updates. ARC-1 refuses `create` on BTP
  unless the call carries a per-user identity.
- Until live evidence exists, response shapes come from SAP documentation and SAP's public code. The open
  list is in the contract.
