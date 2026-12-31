# UI5 app deployment — contract for callers

Decision: [ADR-0019](../adr/0019-ui5-app-deployment-through-abap-repository-srv.md). Written before the code so
that Nova WOLF can build against it. **No live system was used**; section 9 lists what only a real system
can confirm.

## 1. Switch and permissions

| Need | Reads (section 2) | `upload_ui5`, `check_ui5`, `deploy_ui5`, `undeploy_ui5` |
|---|---|---|
| `SAP_ALLOW_UI5_DEPLOY=true` (default `false`) | no | yes |
| `SAP_ALLOW_WRITES=true`, `SAP_ALLOW_TRANSPORT_WRITES=true` | no | yes, also for `$TMP` |
| Scopes | `read` | `write` and `transports` |
| `SAP_ALLOWED_PACKAGES`, per-user package list | no | yes, on the real package |
| `SAP_ALLOWED_TRANSPORTS` | no | yes |
| `ARC1_MAX_HTTP_REQUEST_BYTES` | no | raise it for useful parts: 6 MiB (`6291456`) carries parts of 4 MiB. Default 100 KiB, maximum 16 MiB |

The check without saving is a **write** for permissions. `unattended-writer` has the needed scopes;
`unattended-reader` does not. Multi-target routes refuse the four actions. With the switch off, the tool
list is unchanged and the actions answer `ui5_deploy_disabled`.

## 2. Reads

### Exact file: `SAPRead(type="BSP", name, include, format="structured")`

`include` is the case-sensitive path. Same ADT file store path and authorization as today.

```json
{"kind":"file","app":"ZAPP","path":"i18n/i18n.properties","size":120,"sha256":"<64 hex>",
 "contentType":"application/octet-stream","contentBase64":"..."}
```

`sha256` and `size` are those of the bytes received from SAP; nothing is decoded or normalised. A folder answers
`{"kind":"folder","app","path","entries":[{"name","path","type","etag"}]}`, one level only. **`entries[].path` starts with a slash**
(`/Component.js`); the `path` of a file answer and the paths in an archive do not. `include` takes both forms. A file above
16 MiB comes in parts, see below. An HTML answer is an error, never content, when the path does not end in `.html` or `.htm`, when it is a logon page (SAP, SAML, identity provider), and when it is empty: an empty page can be a failed logon, so an app with a really empty HTML file cannot be saved this way.

### A file from 16 to 100 MiB: parts

The first call is the same as above. ARC-1 reads the file from SAP once, into a temporary file, and answers with another `kind`:

```json
{"kind":"file_part","app":"ZAPP","path":"model/big.json","size":31457280,"sha256":"<of the whole file>",
 "contentType":"application/octet-stream","downloadId":"…","offset":0,"length":8388608,"partSha256":"…",
 "nextOffset":8388608,"expiresInSeconds":900,"contentBase64":"…"}
```

Next calls: the same `name` and `include`, `downloadId`, `offset` = `nextOffset`, and if wanted `length` (at most 8 MiB, the
default). `nextOffset` is `null` with the last part. **Check `sha256` over all parts together.** A part can be asked again.

- Same permission as every file read, checked at every call; the deployment switch is not needed. The first call can take 5 minutes.
- The file belongs to the caller that read it. It ends after 15 minutes without a call, 60 in all, or with a restart.
- One at a time per instance, apart from deployments: a reader never stops a publication. When every part has been
  delivered another caller may take the place. Another large file of the same caller gets `busy` too, until two minutes
  without a call (the answer with the `downloadId` may have been lost).
- Errors are JSON: `{"kind":"error","code","message"}` with `busy` (and `retryAfterSeconds`), `download_not_found`,
  `file_too_large` (over 100 MiB), `download_failed`, `invalid_request`.
- **Not known without a live system:** whether SAP's file store builds the whole answer in its own memory first. ARC-1
  takes it as it arrives, and does not need it to have a declared length.

### Service and app state: `SAPRead(type="BSP_DEPLOY", name, format="structured")`

```json
{"service":"active","app":"present","info":{"name":"ZAPP","package":"ZPKG","description":"...","info":""}}
{"service":"active","app":"absent","absentMayBeStale":false}
{"service":"inactive","app":"unknown","code":"service_inactive","status":403,"message":"..."}
```

`service` is `active`, `inactive`, `path_closed`, `not_authorized` or `unknown`. `app="absent"` is said only
when the service itself answered and the 404 came from it. `absentMayBeStale=true` means that SAP
may be repeating an older 404, kept for about a minute (seen on 7.50 for ADT resources). It is true whenever the answer
does not carry SAP's cache header, **so also on the first read**: ARC-1 cannot know who asked for that app before. A
caller that needs certainty asks again after a minute. `false` means that SAP said the answer is fresh. These answers are not tool errors.
Without `format`, both types answer exactly as before.

## 3. Actions of `SAPManage`

| Argument | `check_ui5` | `deploy_ui5` | `undeploy_ui5` |
|---|---|---|---|
| `name` — app (BSP) name, `/NS/APP` allowed | required | required | required |
| `mode` — `create` or `update` | required | required | not accepted |
| `package` | required | required | required |
| `description` — up to 60 characters | with `create` only | with `create` only | not accepted |
| `uploadId` — an archive sent before with `upload_ui5` | this or `archive` | this or `archive` | not accepted |
| `archive` — small ZIP in the call itself, base64, at most 11 MiB decoded | this or `uploadId` | this or `uploadId` | not accepted |
| `archiveSha256` — of the whole ZIP, always | required | required | not accepted |
| `transport` — `SIDK123456` | outside `$` packages | outside `$` packages | outside `$` packages |

`create`: the app must be absent; `package` is where it goes. `update`: the app must exist and `package`
must equal the one SAP returns; the description stays SAP's. The object type is always `WAPA`.
There is no argument for SafeMode, retry or force.

**Local packages without `$`.** Only a name that starts with `$` counts as local. A package of software component `LOCAL`
with another name (`DLVUNIT` = `LOCAL`) still needs a request here, and SAP may record nothing in it: `transport.actual` is
then `null` (`not_known`).

**First removal.** SAP really answers 400 to a first `DELETE` at times; its own deployment client sends it again. ARC-1 does
not: the answer is `sap_rejected`, `changed:"unknown"`. The caller reads the app back and, if it is still there, a person
decides on a second removal.

### Large archives: `upload_ui5`, up to 100 MiB

The ZIP travels in parts, in order, and waits in a temporary file of the instance. Nothing reaches SAP.

| Argument | First part | Next parts |
|---|---|---|
| `name`, `package` | required; checked against the allowed packages before anything is stored | not accepted |
| `archiveSize` (bytes), `archiveSha256` | required, of the whole ZIP | not accepted |
| `uploadId` | only to replace the caller's own open upload | required, from the first answer |
| `offset` | `0` | the `received` of the last answer |
| `chunk` — base64, at most 8 MiB decoded | required | required |
| `chunkSha256` — of the decoded part | required | required |

```json
{"action":"upload_ui5","app":"ZAPP","outcome":"uploading","changed":"no","code":"ok","sent":false,
 "uploadId":"…","received":4194304,"archiveSize":73400320,"maxChunkBytes":8388608,"expiresInSeconds":900}
```

- With the last part `outcome` is `uploaded`: size, hash and content of the ZIP have been checked. If they are wrong,
  the upload is thrown away and starts again from the first part.
- **Lost answer:** send the same part again. A part that is already there is confirmed, not added twice.
- Then call `check_ui5` and `deploy_ui5` with `uploadId`, the same `name`, `package` and `archiveSha256`. The check keeps
  the archive; a deployment that was sent to SAP discards it, whatever the result. A refusal before the send keeps it.
- An upload belongs to the caller that started it. It ends after 15 minutes without a call, 60 minutes in all, or when
  the instance restarts. 
- **Two jobs with one credential are one caller for ARC-1**, so a new upload never replaces an open one by itself:
  - the first part of the same archive for the same app and package goes on with the open upload and returns its `uploadId`
    and `received` (the first answer was lost);
  - the first part of another archive gets `busy`. To give up the old upload on purpose, send its `uploadId` with that first part.
- **One at a time per instance.** While one caller uploads, checks, publishes or removes, everyone else is told `busy` at
  once, with `retryAfterSeconds`, and nothing is stored.
- **One application instance.** The file is local: with several instances a part can reach another one and get
  `upload_not_found`, whose message says so. Install the ARC-1 of the writes with `instances: 1`; the same holds for an
  instance that reads files over 16 MiB.
- **Temporary files.** They lose their name as soon as they are open: no other process can open them, and the system frees them
  when they are closed or the process ends, crash included. Nothing on the disk names an app, a caller or a system.

## 4. Answers

Every answer is one JSON object in one text block. `isError` is true only when `outcome` is
`refused` or `unknown`.

| Field | Meaning |
|---|---|
| `action`, `app`, `mode` | what was asked |
| `outcome` | `deployed`, `removed`, `checked`, `uploading`, `uploaded`, `refused`, `unknown` |
| `changed` | **the field to decide on**: `yes` SAP confirmed; `no` nothing was saved; `unknown` reread before anything else |
| `code` | see section 5; `ok` on success |
| `message` | one sentence |
| `httpStatus` | SAP's status, when there was one |
| `cause` | with a failure, the short reason: `timeout`, `cancelled`, a network code such as `ECONNRESET`, or `HTTP 503` |
| `sent` | whether the write request left ARC-1 |
| `lockKnown` | after sending, outside `$` packages: `false` when SAP did not say whether another request holds the app |
| `package`, `transport` | after a deployment, see below |
| `messages` | SAP messages `{severity, code, text}`; `messagesComplete` is false when the list may be cut |

After `deployed`:

- `package`: `{"requested","actual","changed"}`, reread from SAP. `actual` is `null` when not readable.
- `transport`: `{"requested","actual","source"}`. `actual` is the request in which SAP recorded the app,
  reread after the write (`source`: `request_contents` or `transport_check`), or `null` with
  `source:"not_known"`. **Never assume that `actual` equals `requested`.** Both are `null` for `$` packages.

After `removed`: `verified` is `true` when ARC-1 reread the service and the app was gone, `false` when that read failed.

`deployed` means that SAP confirmed the upload. It does not mean that every file is there: SAP skips a file whose
type it does not recognise and says so in a warning. The caller compares the files with section 2.

### `check_ui5`

`outcome:"checked"`, `changed:"no"`, plus:

| Field | Meaning |
|---|---|
| `testResult` | `ok` or `errors`. `ok` does not guarantee the upload (SAP documentation) |
| `log` | SAP's log lines, up to 256 KiB; `logTruncated` |
| `archiveFiles` | number of files in the archive, without the control files |
| `controlFiles` | `.Ui5RepositoryTextFiles` and `.Ui5RepositoryBinaryFiles` at the root. SAP documents them for this service to recognise more file types; whether it also stores them is not documented, so do not expect them in the comparison |
| `filesNotInLog` | archive files that the log does not name (first 200), `filesNotInLogCount` |
| `filesComplete` | `true` only when every file has its own line, with its whole path, that says it is created or updated. SAP writes the log in the logon language and does not document its wording: a line ARC-1 does not understand counts as missing. When `false`, do not read the log as a full list |

## 5. Codes

`changed` is `no` for all codes of the first group, and nothing was sent as a write.

| Code | When |
|---|---|
| `ui5_deploy_disabled`, `writes_disabled` | a switch or the caller's scope is missing |
| `package_not_allowed`, `transport_not_allowed` | outside the allowed lists |
| `invalid_request` | name, mode, description or transport not accepted, or an argument that does not belong |
| `archive_invalid` | not base64, not a ZIP, unsafe path, encrypted, symbolic link, two paths equal or different only in case, a local header that contradicts the directory, a comment or bytes outside the files, no root `manifest.json`, `.Ui5RepositoryUploadParameters` inside, `.Ui5RepositoryIgnore` inside (SAP would leave files out silently) |
| `archive_hash_mismatch`, `archive_too_large` | also an archive that unpacks to more than section 6 allows |
| `busy` | another upload, check, deployment or removal is running or open; `retryAfterSeconds` |
| `upload_not_found` | unknown, expired, of another caller, or sent to another instance: start again |
| `upload_incomplete` | `check_ui5` or `deploy_ui5` before the last part; `received` |
| `upload_out_of_order` | wrong `offset`; go on from `received` with `uploadId`, both in the answer |
| `chunk_invalid` | the part is empty, too large, not base64 or not the one of `chunkSha256`; the upload stays as it was |
| `upload_failed` | the instance could not write or read its temporary file |
| `app_exists` / `app_not_found` | contradicts `mode`, or nothing to remove. `app_exists` carries `foundPackage` (`null` when not known). For `create` ARC-1 also asks ADT (repository search and file store): it finds an app that the service does not show yet, and a classic BSP application of the same name |
| `app_state_unclear` | `create`: ADT did not answer, so nothing confirms that the name is free. When only the file store answers, its 404 counts if it is ADT's own (`ExceptionResourceNotFound`) and fresh (SAP's cache header, missing on 7.50) |
| `package_mismatch`, `package_unreadable` | the first carries `foundPackage`, the real one |
| `transport_required`, `transport_not_applicable` | |
| `transport_not_found`, `transport_not_modifiable`, `transport_unreadable` | |
| `locked_in_other_transport` | the app is in another open request, returned in `lockedIn` (`null` when SAP names several) |
| `create_not_supported` | SAP Cloud without a per-user identity |
| `service_inactive`, `path_closed`, `not_authorized`, `service_unclear` | from the reads before the write |
| `sap_unreachable` | no answer to a read before the write |

After the write was sent:

| Code | `changed` | When |
|---|---|---|
| `different_app_id` | `no` | 412: SAP holds another `sap.app/id`; in a check also SAP's safe-mode messages |
| `csrf_rejected` | `no` | SAP asked for a new security token and did not process the request |
| `service_inactive`, `path_closed` | `no` | |
| `not_authorized` | `no` only for 401 and for a 403 of the Gateway hub (`/IWFND/`); `unknown` for any other 403 about authorizations | the other 403 are `sap_rejected`, `unknown`: SAP can save and then answer 403 |
| `sap_rejected` | `unknown` | any other 4xx, with SAP's messages |
| `sap_reported_errors` | `unknown` | a 2xx whose messages (header or body) contain an error: severity `error`, `E`, `A` or `X` |
| `not_visible` | `unknown` | a 2xx, but neither the service nor ADT finds the app afterwards |
| `no_answer` | `unknown` | timeout, broken connection, 408, 429, 5xx |
| `unexpected_answer` | `unknown` | a redirect, a 2xx that the service did not write (it counts only with 204 and no body, `sap-message`, JSON with `d`, or an Atom entry), a 2xx whose `sap-message` cannot be read, or an answer that ARC-1 cannot interpret |
| `still_present` | `unknown` | removal accepted, but the app is still readable |
| `check_unclear` | `unknown` | `check_ui5` without SAP's test-run message, or with one that says neither good nor bad |

**Unknown means one send.** ARC-1 never repeats it and SAP may still finish. Wait, reread, then decide.

Errors that are not JSON (missing scope, denied action, invalid argument type, HTTP 413, HTTP 503
`HTTP_BODY_CAPACITY`) come before the action starts: nothing was sent. If the MCP call itself is lost, the
outcome is unknown.

## 6. Limits and times

| What | Value |
|---|---|
| Archive in parts | 100 MiB |
| Archive inside the call | 11 MiB decoded, if `ARC1_MAX_HTTP_REQUEST_BYTES` allows it |
| One part | 8 MiB decoded; in base64, with the rest of the call, it must fit `ARC1_MAX_HTTP_REQUEST_BYTES` |
| Files in the archive | 50,000 |
| Unpacked | 500 MiB in all, 100 MiB per file, and at most 200 times the packed size for a file over 1 MiB. ARC-1 unpacks to count, not to store |
| Single file read | 16 MiB in one answer, 100 MiB in parts of at most 8 MiB |
| Write request to SAP | 7 minutes. **The caller should wait 10 minutes** |
| Reads before and after | 60 seconds each; the exact file read 5 minutes |

A body over 100 KiB is read only after ARC-1 verified the credentials of the caller. The scopes, the switches and the
package are checked when the part has been read and before it is stored: a part is at most one request.

**Why parts.** One request of 100 MB does not fit the 512 MB instance. Peak memory of the whole server process, measured with a pretend SAP over HTTP, one operation at a time
and no other load; parts of 4 MiB:

| Archive | One large request (discarded design) | Upload and deployment in parts | The same, heap capped at 384 MiB |
|---|---|---|---|
| 11 MiB | 243 MiB | 203 MiB | 217 MiB |
| 35 MiB | 425 MiB | 273 MiB | 198 MiB |
| 100 MiB | 1,064 MiB | 296 MiB | 209 MiB |

Reading a file of 100 MiB in parts: 339 to 376 MiB, 250 to 281 MiB with the capped heap.

**Recommended for the instance of the writes:** `memory: 512M`, better `1G` when it also serves other callers;
`disk-quota: 1024M` (an archive and a file can wait together, 200 MiB); `instances: 1`;
`ARC1_MAX_HTTP_REQUEST_BYTES=6291456` with parts of 4 MiB.

Cloud Connector, Web Dispatcher and SAP have limits of their own, not known here: a large archive can still be refused
there, and the answer is then `unknown`.

## 7. Requests to SAP

1. `GET /sap/opu/odata/UI5/ABAP_REPOSITORY_SRV/` with `X-CSRF-Token: Fetch`: is the service there; security token.
2. `GET …/Repositories('<APP>')`: app and real package.
   For `create`, before it: ADT repository search and file store of `<APP>`.
3. ADT `transportrequests/<id>` and `transportchecks`: request state and lock.
4. One `POST …/Repositories`, `PUT …/Repositories('<APP>')` or `DELETE …/Repositories('<APP>')`, with
   `CodePage='UTF8'`, `CondenseMessagesInHttpResponseHeader=X`, `TransportRequest`, `SafeMode=true` for
   uploads and `TestMode=true` for the check.
5. After a confirmed write: reads 2 and 3 again.

Cloud Connector must expose `/sap/opu/odata/UI5/ABAP_REPOSITORY_SRV` with sub-paths, next to `/sap/bc/adt`.
SAP users: `S_DEVELOP` on `WAPA` and `SMIM` (01, 02, 03; 06 to remove), `S_SERVICE` for the service,
`S_ADT_RES` for `/sap/bc/adt/filestore/ui5-bsp` and its sub-paths to read files, plus the transport
authorizations already in use. Confirm the minimum with a trace.

## 8. Sources

| Point | Source |
|---|---|
| Service, operations, `CodePage`, `TestMode`, `TransportRequest`, `SafeMode` default `false`, 412, SAP_UI 7.53 | [UI5 topic a883327a](https://ui5.sap.com/#/topic/a883327a82ef4cc792f3c1e7b7a48de8) |
| Condensed header: 6 messages; 8 kB header limit; `SAP_COM_0B28` updates only; upload BAdI; ignored and unrecognised files | same topic, SAP Note 2875647 (cited there, not read) |
| Authorizations, virus scan profile | [UI5 topic 91f3ecc0](https://ui5.sap.com/#/topic/91f3ecc06f4d1014b6dd926db0e91070) |
| `manifest.json` at the root; `.Ui5RepositoryUploadParameters` in the archive (documented for the reports; refused here as a precaution); delta mode | [UI5 topic a560bd6e](https://ui5.sap.com/#/topic/a560bd6ed4654fd1b338df065d331872) |
| Text kept in BSP pages: `&nbsp;` for trailing spaces, lines broken after 254 characters | [UI5 topic 5a814d99](https://ui5.sap.com/#/topic/5a814d9945d148b0a1ad941791c3c723) |
| Atom payload, headers, POST/PUT/DELETE, 403 in test mode, bytes from the ADT file store, URI for the transport check | `@sap-ux/axios-extension` 2.2.0, `ui5-abap-repository-service.js`, `filestore-service`, `transportcheck-service.js` |
| 412 means another `sap.app/id` | `@sap-ux/deploy-tooling` 1.0.75, `base/deploy.js` |
| Failed test run: `/UI5/UI5_REP_LOAD/006`, log in `errordetails`, safe-mode messages `/UI5/APP_API` 172–174 | [open-ux-tools fixture](https://github.com/SAP/open-ux-tools/blob/main/packages/axios-extension/test/abap/mockResponses/errordetails.json) |
| Successful test run: 403 with `/UI5/UI5_REP_LOAD/004`; `errordetails` also directly in `innererror` on SAP_UI 7.54 | user report, [ui5-nwabap-deployer issue 52](https://github.com/pfefferf/ui5-nwabap-deployer/issues/52) — not SAP |
| Unregistered Gateway service: 403 `/IWFND/MED/170`; ICF "Service cannot be reached"; Cloud Connector text | already verified in this repository (`src/adt/errors.ts`, multi-target tests) |

## 9. Only a live system can confirm

1. The token fetched from the service is accepted by its own write, also through Cloud Connector and principal propagation.
2. The answer of a **successful** check: status, message 004, its log and whether the condensed parameter shortens it.
3. That a check saves nothing: no app, no request entry.
4. The 404 for an absent app, for an inactive node and for a closed Cloud Connector path.
5. The 412 body, and what SafeMode does for a new app whose `sap.app/id` exists in another app.
6. Whether the file store returns bytes as uploaded: trailing spaces, lines over 254, CRLF, non-UTF-8, long
   paths, and its media type for `.html`.
7. Whether an update removes files that are no longer in the archive.
8. Duration, size limits of Cloud Connector, ICM and SAP with 35 and 100 MB, and what SAP does after a timeout.
9. Which objects land in the request, and whether the transport check knows an app's lock.
10. Minimum authorizations; antivirus refusal; the effect of a customer BAdI.
11. A classic BSP application with the same name: is it reported as absent.
12. Removal of a new app, including its ICF node; whether a removal needs the same or another request.
