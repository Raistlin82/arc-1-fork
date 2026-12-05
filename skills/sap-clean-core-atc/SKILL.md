---
name: sap-clean-core-atc
description: Classifies SAP ABAP custom-code logical units as Clean Core Level A, B, C, D or Unknown using live ARC-1 ATC/API-state evidence plus official released-object data. Separates assessment variants from development/transport gates and supports S/4HANA Public Cloud, Private Cloud, on-premise and BTP ABAP Environment without treating Level A as BTP-only. Use for package-wide Clean Core baselines, readiness reports, target planning and post-remediation reclassification.
---

# SAP Clean Core ATC Classification

Produce evidence, not migration. This skill classifies logical units and their touchpoints. Use
[`../migrate-custom-code/SKILL.md`](../migrate-custom-code/SKILL.md) to remediate selected findings
and [`../sap-erp-clean-core-refactor/SKILL.md`](../sap-erp-clean-core-refactor/SKILL.md) to choose a
target architecture.

## Input

```text
<package-or-object> [--landscape=auto|s4-public-cloud|s4-private-cloud|s4-on-premise|btp-abap-environment]
                    [--assessment-variant=<name>] [--gate-variant=<name>]
```

CLI flags stay kebab-case; every EMITTED landscape value uses the machine contract's snake_case
identifiers (`s4_public_cloud`, `s4_private_cloud`, `s4_on_premise`, `btp_abap_environment`) so the
classification JSON feeds `chain.json`/`aem-model.json` and the runtime resolver without mapping.

Do not silently default to Public Cloud. Probe the landscape or ask once. Landscape constrains the
acceptable target; it does not change the factual current classification.

## Classification model

| Level | Required evidence |
|---|---|
| A | Allowed extension technology and released SAP/customer APIs or extension points for every relevant touchpoint |
| B | Documented classic API, BAdI or classic extension technology that SAP permits for Private Edition/on-premise |
| C | Internal SAP object or non-released implementation detail without an approved classic API status |
| D | Modification, clone, no-API-zone access or technology explicitly not recommended by authoritative evidence |
| Unknown | Release state, technology, exception or successor evidence is missing/contradictory |

Unknown is not D. Keep `provisionalWorstKnownLevel` separately when some findings are known but the
logical unit is incomplete.

Level A may be Key User on-stack, Developer Extensibility on-stack or side-by-side through released
touchpoints. This classifier does not infer deployment location from the level.

These are the **extensibility** levels of SAP Note 3578329 — which SAP APIs and extension
technologies the code relies on. SAP Note 3690029 defines a separate A–D scale for **integration**
technologies (RFC, IDoc, SEGW OData, file transfer), which complements this one without overlapping
it. Same letters, different axis: never merge the two into one score. Emit the level here as
`extensibilityLevel` and take the integration axis from the Integration Interfaces section of
[`../sap-migration-dossier/SKILL.md`](../sap-migration-dossier/SKILL.md).

## Protocol

### 1. Establish live context

1. Read the system context produced by `bootstrap-system-context`; refresh when stale.
2. Record system release, edition/landscape, components and feature probes. Enumerate the system's
   check variants and its default with `SAPDiagnose(action="atc_variants", variant="*")`, and confirm
   `ABAP_CLOUD_READINESS` and the governed copy of `ABAP_CLOUD_DEVELOPMENT_DEFAULT` against that list
   before running anything. Never probe a variant by attempting a run: SAP answers HTTP 200 for an
   unknown name and silently runs the Code Inspector variant literally named `DEFAULT`. ARC-1 checks
   the name first and refuses an unknown one. Where the variant list is unreachable ARC-1 still runs
   the named variant but reports `variantSource: "requestedUnverified"` — degraded evidence, recorded
   as such.
3. Discover an official SAP documentation MCP exact-object capability when exposed; record its
   namespace. Otherwise use official structured SAP release data.

### 2. Inventory logical units

- Enumerate package contents through ARC-1 and recurse into subpackages.
- Cluster main programs and includes, function groups/functions/includes, classes/local includes,
  and complete CDS/RAP stacks.
- Treat a shared include or dependency as separate evidence, not as an independent business unit
  unless it has its own ownership and lifecycle.
- Record non-source touchpoints that ATC cannot discover automatically: Key User artifacts, UI
  adaptations, forms, integration configuration and business ownership.

### 3. Run assessment ATC

Use `ABAP_CLOUD_READINESS` once step 1 confirmed it exists on this system:

```text
SAPDiagnose(action="atc", type="CLAS", name="ZCL_EXAMPLE", variant="ABAP_CLOUD_READINESS", resultFormat="structured")
```

If unavailable, use the Clean Core variant registered for the program or system, else the SAP standard
`ABAP_CLEAN_CORE_DEVELOPMENT` after checking with `SAPDiagnose(action="atc_variants")` that the system has it. A
customer variant (Z, Y or a namespace) only when its check list is documented beside the analysis; never the system
default variant silently. Record the exact name and mark Level A evidence degraded when the variant is not the
readiness one. Do not claim equivalent coverage without comparing the checks. In the volumes and in the levels count
only the Clean Core findings (Usage of APIs, API release, Critical Statements, Allowed SAP Enhancement Technologies,
modifications, deprecated objects), not the extended program check, performance or system-configuration messages.

If `SAP_DENY_ACTIONS` blocks `SAPDiagnose.atc` (the shipped single-basic BTP profile denies it), the
ATC gate is blocked, not passed: set `atc.degraded=true` and `classificationStatus=incomplete`, and use
`atc_results` (a scheduled/central run) or `atc_remote` when the admin has not denied those actions.

When the assessment already ran centrally (a run series scheduled in transaction ATC, for example
`S4HANA_READINESS_<release>` on a central check system for an SAP ERP conversion), read that result
instead of asking the ATC administrator for an export:

```text
SAPDiagnose(action="atc_results", atcResult={scope:"central", sysId:"ERP"}, variant="S4HANA_READINESS*")
SAPDiagnose(action="atc_results", id="<displayId>", maxResults=100, atcResult={objectName:"ZCL_EXAMPLE"})
```

Record the result's `checkVariant`, `createdAt` and `complete`; an incomplete or missing result is
degraded evidence. On a checked system configured for the ATC developer scenario, run the check ad
hoc with `SAPDiagnose(action="atc_remote", objects=[{type:"CLAS", name:"ZCL_EXAMPLE"}], variant="<local reference variant>")`
— SAP delegates it to the central check system. ARC-1 cannot start a run series or pick an RFC
destination/object provider; the ATC administrator schedules the series once.

ATC complements API release evidence. A released object may still be used through a forbidden
statement or technology; an ATC finding may also require edition/release-specific confirmation.

### 4. Resolve every material touchpoint

For customer or SAP dependencies, read live API state where supported:

```text
SAPRead(type="API_STATE", name="ZIF_EXAMPLE", objectType="INTF")
```

For SAP objects, when the SAP Docs MCP exact-object capability of step 1 is exposed, call it once per
unique object with the target level A:

```text
sap_get_object_details(object_type="<type>", object_name="<name>", system_type="<public_cloud|private_cloud|on_premise|btp>", target_clean_core_level="A")
```

It returns `cleanCoreLevel` (the extensibility axis), `state`, `complianceStatus` against level A and
`successorObjects`. Cache the answer by `(object_type, object_name)`: many units reference the same
SAP class. `found: false` means the object is outside the dataset: record it Unknown, never D. Without
the capability, query the official structured release data (SAP/abap-atc-cr-cv-s4hc) and say so.
Record:

- object name and type;
- customer edition/landscape and source release;
- release state and contract/extension-point status;
- successor and source URL/date;
- conflicting live versus external evidence.

**ATC and dataset disagree.** The live ATC (for example «Usage of classic API», B) and the release dataset (read for
another edition, C) can disagree. Read the dataset for the edition and release of the system (`on_premise` or
`private_cloud`) and the state on the system of SAP Note 3627152 (the classification of classic APIs). If they still
disagree, record `conflict` with both sources and both levels; never take the worse level in silence.

**Simplification Items and D.** Check the Simplification Items of the SAP tables used (for example KONV, VBUK and VBUP,
MSEG and MKPF, KNKK, NAST, BSID and BSAK) and run the syntax check of every D object (the syntax
diagnosis of ARC-1). Each piece of evidence has its link, SAP Note, version and date; keep the original
output of the research beside the analysis, not only its summary.

Do not classify from object-name familiarity. User/customer exits may have SAP Note-specific
exceptions; unresolved exceptions are Unknown.

### 5. Aggregate the logical unit

Known severity order is A < B < C < D. Aggregate as follows:

1. If every relevant touchpoint is known, the unit level is the worst known level.
2. If any material touchpoint is Unknown, set `classificationStatus=incomplete`, `extensibilityLevel=Unknown`
   and retain `provisionalWorstKnownLevel` for prioritization only.
3. Report wrapper structures as separate components: consumer A and wrapper B/C. Do not flatten the
   program to A.
4. Releasing one custom API changes only that dependency. Re-run the full aggregation.

### 6. Evaluate target compliance separately

| Landscape | Acceptable target |
|---|---|
| S/4HANA Public Cloud | A only |
| BTP ABAP Environment | A only |
| S/4HANA Private Cloud | A preferred; B permitted; C only governed exception |
| S/4HANA on-premise | A preferred; B permitted; C only governed exception |

Current classification and target compliance are separate output fields. A current B unit in
Private Edition may be compliant without being A; the same unit is not acceptable for Public Cloud.

### 7. Record assessment versus gate

| Purpose | Variant |
|---|---|
| A-readiness assessment | `ABAP_CLOUD_READINESS` when available |
| Development/transport enforcement | governed customer copy of `ABAP_CLOUD_DEVELOPMENT_DEFAULT` |

The gate variant should include Usage of APIs, Allowed SAP Enhancement Technologies, Critical
Statements, modification checks and optional security checks according to governance policy. Do
not assume the assessment variant is configured as a blocking transport gate.

Level B informational findings require no ATC exemption. C exceptions require evidence that no A/B
successor exists. D exceptions are exceptional, finding-level, owned and time-bound.

## Output

Write a package/object report containing:

```json
{
  "logicalUnit": "ZCL_EXAMPLE",
  "members": ["ZCL_EXAMPLE"],
  "classificationStatus": "complete",
  "extensibilityLevel": "B",
  "provisionalWorstKnownLevel": "B",
  "targetCompliance": {
    "landscape": "s4_private_cloud",
    "acceptable": true
  },
  "touchpoints": [
    {
      "kind": "classic-api",
      "name": "EXAMPLE_API",
      "level": "B",
      "evidence": "official-object-source"
    }
  ],
  "atc": {
    "assessmentVariant": "ABAP_CLOUD_READINESS",
    "gateVariant": "Z_CLEAN_CORE_RELEASE",
    "degraded": false
  },
  "successors": [],
  "openEvidence": []
}
```

Package summary includes:

- logical-unit counts by A/B/C/D/Unknown;
- current Clean Core Share based on complete classifications;
- technical-debt contribution by B/C/D and wrapper debt;
- findings grouped by deterministic, mechanical, generative and research-required;
- target-compliance failures for the selected landscape;
- evidence source/date and degraded checks.

## Guardrails

- Never call `migrate-custom-code` automatically from a classification-only request.
- Never report "no findings" as proof of A when the variant coverage is unknown or ATC skipped the
  package/object.
- Never classify `$TMP` as clean merely because the ATC worklist returned no rows; verify checked
  object status and package eligibility.
- Never infer portability to BTP from Level A.
- Never create or suggest an exemption for Level B informational findings.
- Never replace Unknown with D to make rollups simpler.
