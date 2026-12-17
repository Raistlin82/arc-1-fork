# TRAN — Transaction Code

## TL;DR
Canonical TADIR R3TR `TRAN` (transaction code, table TSTC). ARC-1's spelling is correct,
but the URL prefix and slash alias deserve scrutiny:
- **Slash form `TRAN/O`** is not corroborated by the local Eclipse jar grep (no `TRAN/`
  hits at all). ADT historically uses `TRAN/T` in some contexts; ARC-1's `TRAN/O` may
  be a copy/paste from older docs. Treat as **inferred / unverified** until checked
  against a live `<adtcore:objectType>` response.
- **URL `/sap/bc/adt/vit/wb/object_type/trant/object_name/<name>`** is the *VIT generic
  workbench URL*, not a dedicated transaction endpoint. This is real (VIT = "Virtual
  Inspection Tool" / generic object viewer) and works on on-prem; it returns metadata
  XML that `parseTransactionMetadata` consumes. Worth flagging that this is not a
  first-class ADT endpoint and may not exist on BTP/Steampunk.

## TADIR ground truth
- **R3TR type**: `TRAN`.
- **LIMU sub-objects**: none.
- **abap-file-formats support**: ❌ `tran` not in `file-formats/` (verified via gh api).
  Transactions are generally not a cloud-released artifact.

## ADT slash subtypes
| Slash code | Meaning | URL prefix | Verified on |
|---|---|---|---|
| `TRAN/O` (in ARC-1) | Transaction (alias used by ARC-1) | `/sap/bc/adt/vit/wb/object_type/trant/object_name/<name>` | not in Eclipse jar grep — **suspect** |

The "real" ADT slash subtype for transactions returned by `<adtcore:objectType>` is more
commonly `TRAN/T` in observed XML. We could not confirm on a live system within this audit.

## SAP docs & notes
- Table TSTC, transaction `SE93`, ABAP keyword `CALL TRANSACTION`.
- VIT generic-object endpoint: `/sap/bc/adt/vit/wb/object_type/<TYPE>/object_name/<NAME>`.

## Other MCP servers / cross-reference
- mcp-abap-abap-adt-api: also reads transactions via VIT path.

## Live verification
### a4h (S/4HANA 2023)
- `SAPRead(type='TRAN', name='SE38')` should hit
  `/sap/bc/adt/vit/wb/object_type/trant/object_name/SE38` and parse description/program.
- TSTC follow-up SQL is gated behind `allowFreeSQL`.

### 7.50 (NW 7.50)
- Same VIT endpoint expected to work (legacy generic viewer present).

## ARC-1 current surface
| Location | Line(s) | Form used | Correct? |
|---|---|---|---|
| `SLASH_TYPE_MAP` | 2588 | `TRAN/O → TRAN` | ⚠️ unverified — keep but reconfirm |
| `objectBasePath` | 2706–2707 | `/sap/bc/adt/vit/wb/object_type/trant/object_name/` | ✅ functional |
| `handleSAPRead` | 1633–1648 | `case 'TRAN'` | ✅ |
| `client.getTransaction` | 521–525 | matches base path | ✅ |

## Verdict
- **Status**: legacy-tolerable (with one unverified alias)
- **Evidence**: verified-from-source (TADIR R3TR TRAN, VIT endpoint shape) — slash alias `TRAN/O` is **inferred**, not verified on a live system
- **Issue**: minor — `TRAN/O` alias is unconfirmed; the practical impact is low because the
  alias only affects user-typed slash inputs, not anything ADT returns.

## Recommendation
- Keep `TRAN` (canonical) and `TRAN/O` alias for now; add a fixture-backed test capturing
  an actual `<adtcore:objectType>` from a real transaction search response. If it turns out
  to be `TRAN/T`, add that alias too (don't remove `TRAN/O` unless we're sure no clients
  depend on it).
- **Breaking change**: no
- **Test gap to close**: live capture of `objectType=TRAN` search response and an integration
  test asserting that whatever slash form ADT returns is normalized to canonical `TRAN`.


## Relation Explorer identity evidence — SAP_BASIS 758 (2026-09-10)

This dated section concerns read-only relationship roots, not new SAPRead operations, writes, or a global slash alias. The metadata root and `adtcore:type` attribute below were retained from an actual metadata **GET**, not a create template. Namespace prefixes are preserved. Authors, descriptions and unrelated fields were removed; identity values were not invented or rewritten.

### TRAN/T

- Observed object: `ZABAPGIT`; GET `/sap/bc/adt/vit/wb/object_type/trant/object_name/ZABAPGIT`.
- Recorded: 2026-09-09T23:02:36.586Z; metadata QName: `adtcore:mainObject`.
- [Sanitized wire fixture](../../../../tests/fixtures/relations/tran-t.json) also preserves one observed ENV edge and original-body SHA-256 values. It is a projection, not a complete network.

```xml
<adtcore:mainObject adtcore:name="ZABAPGIT" adtcore:type="TRAN/T" adtcore:version="active" xmlns:adtcore="http://www.sap.com/adt/core">
<adtcore:packageRef adtcore:uri="/sap/bc/adt/packages/%24abapgit" adtcore:type="DEVC/K" adtcore:name="$ABAPGIT"/>
</adtcore:mainObject>
```

Qualification and limitations: [per-type research](../../2026-09-10-live-relations-types.md). CI binds every qualified native identity to this document and replays the independent recorded fixtures. This proves the observed 758 shapes, not support on other releases or relationship completeness.


## Write path evidence (2026-12-17)

Question (Nova Fase F, ECC → S/4HANA double maintenance): is there an official ADT way to create or
update a transaction per release?

| Release | ADT write resource | Evidence |
|---|---|---|
| 7.50 (NPL SP02 fixture, ECC EhP8 SP31 probe) | none: `/sap/bc/adt/aps/iam/tran` not in discovery | [2026-04-28 research](../../2026-04-28-adt-transaction-source-write.md) |
| 7.58 (S/4HANA 2023) | none: absent from discovery, collection/object/source 404 | same research, live GET probes |
| 8.16 (S/4HANA 2025) | none: 404 | [TTYP plan](../../../plans/completed/2026-06-25-ttyp-read-write.md) |
| any | `/sap/bc/adt/vit/wb/object_type/trant/object_name/<N>` is a read-only metadata view (`TRAN/T`) | section above |

The server-driven `TRAN/T` object (blue XML, `application/vnd.sap.adt.blues.v1/v2+xml`, JSON source
`application/json`, creation content `application/vnd.sap.adt.serverdriven.content.v1+json`) is known
only from sapcli; no tested on-premise release exposes it. Core keeps it as FEAT-62.

SAP API release data (SAP/abap-atc-cr-cv-s4hc, private cloud and on-premise, read 2026-12-17):
`RPY_TRANSACTION_INSERT` and `RPY_TRANSACTION_DELETE` (FUGR `STRAN_DT_API`, BC-SEC-AUT-TXN) are
**classic APIs** (clean-core level B). No `RPY_TRANSACTION_UPDATE` exists in the list.

**Decision (product owner, 17 December 2026; ADR-0014):** transactions are copied as they are, by
transport of copies and TMS import, so neither core nor the fork writes them through an API. If a
write is ever needed again, `RPY_TRANSACTION_INSERT` (classic API) through an extension service is the
researched path; its formal parameters, type codes (report, dialog, parameter, variant), the
`PARAM_VALUES` line type and the variant handling were never verified live, and a parameter
transaction wrapping an SAP transaction (e.g. `SE16N` with edit flags) is a privilege-escalation
pattern that would need an allowlist of parent transactions.
