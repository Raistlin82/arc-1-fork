---
name: sap-erp-clean-core-refactor
description: Plans, estimates, executes and governs SAP Clean Core extensibility for Z/Y custom code across S/4HANA Public Cloud, Private Cloud, on-premise, embedded ABAP Cloud and BTP. Uses a curated SAP Clean Core knowledge base plus live ARC-1 evidence to choose SAP standard, Key User on-stack, embedded ABAP Cloud on-stack, BTP ABAP Environment side-by-side, Cloud Foundry, Kyma, hybrid, wrapper, Level B retention or retirement paths. Use for Clean Core refactoring, AEM extension decisions, wrapper strategy, custom API release, package migration planning and governed remediation.
---

# SAP ERP Clean Core Refactor

Architect and execute Clean Core remediation without equating Level A with BTP. Level A may be
SAP standard, Key User on-stack, Developer Extensibility with embedded ABAP Cloud, or a
side-by-side extension using released ERP touchpoints.

Read [`README.md`](./README.md) for orientation, the
[`WORKFLOW.md` operator quickstart](./WORKFLOW.md#operator-quickstart) before a live run,
[`DECISION_MATRIX.md`](./DECISION_MATRIX.md) for human-readable decisions,
[`aem-model.json`](./aem-model.json) for the architecture questionnaire, [`chain.json`](./chain.json)
for the executable contract and [`action-catalog.json`](./action-catalog.json) for validated ARC-1
payload shapes. Use [`runtime/resolve-plan.mjs`](./runtime/resolve-plan.mjs) for deterministic runtime
resolution.

## Modes

| Mode | Result | SAP writes |
|---|---|---|
| `discover` | Landscape, capability and logical-unit inventory | No |
| `estimate` | Inventory, classification, clusters and effort ranges | No |
| `plan` | Approved-target proposal, decision record, action sequence and evidence gaps | No |
| `execute` | Apply only approved and currently supported actions | Yes |
| `govern` | KPI baseline, ATC regression, exception/wrapper lifecycle and review backlog | No by default |
| `upgrade` | Around a release upgrade: before it, the units whose debt costs upgrade effort, ranked; after it, the units at B, C and D re-read against the target release with a proposal A, B or stay | No |

## Input

```text
<package-or-object> [mode] [flags]
```

| Flag | Values | Rule |
|---|---|---|
| `--landscape` | `auto`, `s4-public-cloud`, `s4-private-cloud`, `s4-on-premise`, `btp-abap-environment` | Probe when `auto`; never silently assume Public Cloud or BTP |
| `--domain` | `auto`, `standard`, `key-user`, `embedded-abap-cloud`, `side-by-side-btp-abap`, `side-by-side-cf`, `side-by-side-kyma`, `hybrid` | `auto` runs AEM; an explicit value is checked against AEM and never overrides a conflict |
| `--target-level` | `A`, `B` | Optional constraint, not a deployment selector: the resolver turns a decision below it into `research_required` (`targetLevelContract`) |
| `--push-to-a` | comma-separated logical units | Selective escalation after architecture review |
| `--upgrade-from`, `--upgrade-to` | release names, e.g. `SAP S/4HANA 2021`, `SAP S/4HANA 2023` | `upgrade` mode only; required, and never the same release |
| `--upgrade-phase` | `before`, `after` | `upgrade` mode only: before SUM on the source release, or after it on the target release |
| `--force-refresh` | boolean | Ignore cached external evidence |
| `--report` | `markdown`, `dossier` | `dossier` delegates to `sap-migration-dossier` |

If landscape or business requirement cannot be inferred from live context, ask once before the
target-domain decision. Do not default to BTP Cloud Foundry.

## Invariants

1. Decide from the business requirement and extension touchpoints before using A/B/C/D.
2. Search for SAP standard before designing an extension.
3. Treat missing classification evidence as `Unknown`, never automatically as D.
4. Classify logical units, not isolated includes.
5. Level A requires allowed technology and released status for every relevant touchpoint.
6. Embedded ABAP Cloud on-stack Level A also requires an approved ABAP Cloud target package and proven object
   language version; ATC success alone is insufficient.
7. Report wrappers as `A consumer + B wrapper` or `A consumer + C wrapper`.
8. BTP Level A requires a released boundary plus proven ownership, consistency, transaction,
   identity, lifecycle, runtime and ERP retirement/boundary facts; CF/Kyma alone prove nothing.
9. SAP BTP ABAP Environment is side-by-side. Never classify it as embedded on-stack ABAP Cloud.
10. ABAP CDS/RAP and CAP CDS are separate branches. Invoke each only for its selected target.
11. Key User is a manual handoff until an exposed implementation capability validates.
12. ARC-1 is the only SAP writer. Optional skills and MCP servers advise or research.
13. Deterministic quick fixes require one explicit package/transport approval. Generative changes
   always require approval of the concrete diff.
14. A plan is not complete without evidence, confidence, owner, gates and rollback/retirement path.
15. A DDIC change runs automatically only when no system of the landscape must adjust existing data
   for it. An empty development table proves nothing: every transport import adjusts the table
   again, and converts it when the change requires it.

## Protocol

### 1. Establish context

- Delegate system discovery to `bootstrap-system-context` and transport conflicts to
  `sap-transport-overview`.
- Confirm ARC-1 with `SAPManage(action="probe")`.
- Enumerate the system's ATC check variants and its default with operation `atc_variants`; never
  infer variant availability from an ATC run. SAP answers HTTP 200 for an unknown variant and
  silently runs the Code Inspector variant literally named `DEFAULT`, so a run proves nothing about
  the name. ARC-1 refuses unknown names; when the variant list is unreachable it runs the name as
  given and reports `variantSource: "requestedUnverified"`, recorded as degraded evidence.
- Record landscape, release, installed components, available ADT features, write ceiling, package
  allowlist, transport policy, confirmed ATC variants and optional MCP/skill capabilities.
- When the assessment ran centrally (for example an S/4HANA readiness run series
  `S4HANA_READINESS_<release>` on a central check system), read it with operation
  `atc_central_results` and then `atc_central_result_findings` instead of asking the ATC
  administrator for an export; record the result's `checkVariant`, `createdAt` and `complete`. On a
  checked system configured for the ATC developer scenario, `atc_remote_assessment` runs an ad-hoc
  check that SAP delegates to the central check system. Neither operation can start a run series:
  the ATC administrator schedules it once in transaction ATC. Both depend on the landscape, so
  missing results or a capability refusal are recorded as degraded evidence, never as clean.
- When the landscape is S/4HANA Cloud Public Edition and no live ARC-1 source context exists, read
  the [S/4HANA Public Cloud setup](https://github.com/Raistlin82/arc-1-fork/blob/main/docs_page/s4hana-public-cloud.md)
  and complete or hand off that runtime setup before inventory. Do not confuse ARC-1 running on BTP
  with a separately connected SAP BTP ABAP Environment target.
- Load the smallest relevant evidence pack from
  `knowledge/clean-core-extensibility/decision-rules.json`. Use
  `npm run clean-core:query -- <terms>` during repository development.
- The SAP source text (`knowledge/clean-core-extensibility/raw/`) is never shipped. If it is absent,
  cite rules by source page and never quote SAP wording you cannot see; if a private install has it,
  read the cited chunk before relying on a rule. See [SOURCES.md](./SOURCES.md#private-raw-corpus).

### 2. Inventory logical units and touchpoints

- Use operation `inventory_package` with `maxResults` lifted to 1000; recurse into subpackages.
  A package listing never proves completeness: it reports `possiblyTruncated` and always states
  `completeness: "unknown"`, because ADT search omits many repository object types. Record the
  inventory as partial until an exact TADIR census closes the gap.
- Use `exact_tadir_lookup` only for known names. Detect legacy SEGW through generated classes,
  service evidence and targeted lookup because DEVC inventory may omit it.
- Cluster PROG/includes, FUGR/FUNC/includes, CLAS/local includes and complete CDS/RAP stacks.
- For each unit record UI, forms, reports, integrations/events, business logic/BAdIs, APIs,
  persistence, runtime use, fan-in, ownership and transport state.
- Classify an exposed interface on its own axis. RFC-enabled function modules, IDoc types, SEGW
  OData services and file transfers carry an `integrationLevel` under SAP Note 3690029, separate
  from the `extensibilityLevel` (Note 3578329) that drives this decision. Take it from the
  Integration Interfaces section of `sap-migration-dossier` and never merge the two into one score:
  a unit can be extensibility A and still expose a Level D integration that blocks its retirement.
- Record every DDIC object a unit changes with its as-found definition (`read_source`), its
  include/append tree (`read_ddic_structure`) and a complete `find_references`, then classify each
  change by database impact ([`PATTERNS.md`](./PATTERNS.md) §15) into `ddicDbImpact`. The unit
  takes its most severe class, and incomplete evidence is `unknown`, never a guess.
- Delegate usage evidence to `sap-unused-code`, classification to `sap-clean-core-atc`, intent
  explanation to `explain-abap-code`, and dossier output when requested.

### 3. Run the architecture decision

For every logical unit, in this order:

1. Can SAP standard replace it with acceptable parity?
2. Is the unit unused?
3. Which extension use case and touchpoints remain?
4. Run every required fact in `aem-model.json`: `keyUserFit` and `releasedExtensionPoint` feed the
   key-user branch, and the on-stack/side-by-side signals decide whether one dominates or an
   explicit responsibility split is required.
5. Does the AEM result select Key User extensibility? Key-user fit is an AEM outcome, never a
   pre-AEM shortcut: evidenced side-by-side drivers block that branch rather than losing to it.
6. What are the current level and all relevant API/extension-point release states?
7. Can a released successor or released custom API reach A?
8. If not, is an isolated wrapper allowed and governable?
9. For side-by-side, what owns the data and which released API/event crosses the ERP boundary?
10. Which implementation model, UI and BTP ABAP/CF/Kyma runtime are justified?
11. Which implementation capability is actually available?

Persist the facts for the logical unit and run `node runtime/resolve-plan.mjs --facts <file>` from
the installed skill directory, or `npm run --silent clean-core:resolve -- --facts <file>` in the ARC-1
repository. Accept `aem_recorded` only when the result is `resolved` or `not_required`. The resolver
derives the domain, applies [`DECISION_MATRIX.md`](./DECISION_MATRIX.md), expands nested dispatches
and reports pending gates. Otherwise select `research_required`.

### 4. Emit the plan

Write `docs/refactor/<date>-clean-core-plan.md` with:

- landscape and capability matrix;
- business requirement, touchpoints and standard-first result;
- one AEM record per logical unit;
- source level, target domain, target level and action;
- `extensibilityLevel` and, for units that expose an interface, `integrationLevel` as separate
  fields — the inventory's completeness state beside them;
- for embedded ABAP Cloud on-stack Level A, target package/software component and live or manually verified
  `abapLanguageVersion="cloudDevelopment"` evidence;
- for BTP ABAP Environment, a distinct target ARC-1 connection, target package/language proof and
  released remote ERP boundary;
- for side-by-side Level A, the `modernize-abap-side-by-side-core` contract: service boundary,
  all released touchpoints, ownership, consistency, transactions, identity, lifecycle, runtime fit,
  UI target and ERP retirement/boundary plan;
- composite wrapper level where applicable;
- `ddicChangeRequired`, `ddicDbImpact` and the per-object DDIC delta; for `ddic_database_handoff`,
  the database plan per system (expected adjustment, data volume, import window, backup, retention
  approval) and its owners;
- exact operation IDs from [`action-catalog.json`](./action-catalog.json);
- MUST/SHOULD gates, confidence, evidence, owner, effort and open questions;
- Key User manual handoff and any unavailable CF/Kyma delivery capabilities;
- governance baseline and continuous controls.

`estimate` stops before per-unit target approval. `plan` remains read-only. The operator may edit
the plan before execution.

### 5. Execute approved capabilities

- Capture the as-found source and documentation baseline first.
- Delegate deterministic findings to `migrate-custom-code`; do not duplicate its quick-fix loop.
- Execute one approved logical unit at a time using the action's `operationIds` from `chain.json`.
- Block `rewrite_on_stack_abap_cloud` unless the approved ABAP Cloud target package, object language
  version and all released touchpoints satisfy the `abap_cloud_target_proven` gate.
- Block `rewrite_side_by_side_btp_abap` unless source and target ARC-1 contexts are explicit, the
  target is SAP BTP ABAP Environment and `btp_abap_target_connected` is proven. Never send target
  writes through the source S/4 connection.
- Run `modernize-abap-side-by-side-core` before any CAP generation. Use
  `modernize-abap-to-btp-cap` for the runtime-neutral CAP build, then CF packaging or
  `deploy-cap-to-kyma` according to the approved contract.
- Invoke `modernize-abap-cap-schema` only for `dataOwnership=cap|replicated`; invoke
  `scaffold-cap-fiori-elements` and `modernize-ui5-app` as mutually exclusive UI branches.
- Block acceptance while CAP handlers contain unresolved `501`/migration TODOs or
  `generate-cap-cds-test` has not proven the solution.
- For Key User, produce implementation steps, required SAP app, fields/extension points, owner and
  acceptance tests; do not invent an ARC-1 write.
- For wrappers, isolate the wrapper package/component, release only the wrapper API, rewrite the
  consumers, record the exception and retirement trigger, and test after upgrades.
- Write DDIC objects only through `adjust_ddic_in_place`, never through a parent's generic
  `write_update`, and only for `no_db_change` or `add_columns`. ARC-1 keeps no version history for
  TABL, DOMA or DTEL, so the as-found capture comes first; then create, change metadata, change
  sources, activate together, re-read the target definitions and run ATC over the consumers.
- A pending `ddic_database_handoff` holds the unit's writes until `ddic_target_state_verified`
  proves the target definition in development. Code is never written against a DDIC definition
  that does not exist yet.
- Reclassify after every accepted unit. One released dependency does not prove the whole consumer A.

### 6. Prove and govern

- Every changed unit must pass syntax, activation, ATC, applicable tests and approved diff.
- Use `sap-transport-review` before release, with operation `transport_diff` as the evidence for the
  request as a whole. DDIC objects have no version feed, so their review evidence is the plan's
  as-found and target definitions. A request that carries `add_columns` changes is released with
  the ALTER TABLE noted for each target system's import.
- `govern` reports Clean Core Share, Technical Debt Score, Unused Code Share and Business
  Modifications, plus ATC regression, wrapper successor watch, exception expiry, unused-code
  refresh and SAP API changelog review.
- Run the package gates in `govern`: `atc_ci_gate` with the governed development variant and a
  `failOnSeverity` threshold, and `unittest_ci_gate` for ABAP Unit. Both are read-scope and fail
  closed — an incomplete run is a failure, not a pass. Where the CI APIs are absent, fall back to
  per-unit `atc_assessment` and `run_unit_tests` and record the gate as degraded.
- Use `ABAP_CLOUD_READINESS` for A assessment once `atc_variants` confirmed it on this system. Use a
  governed customer copy of `ABAP_CLOUD_DEVELOPMENT_DEFAULT` for development/transport blocking.
  Record fallbacks.
- Do not create exemptions for informational Level B findings. C/D exceptions must be explicit,
  finding-level, time-bound and owned.

### 7. Upgrade mode

Run it around a release upgrade of SAP S/4HANA (Private Edition or on-premise; Public Edition upgrades are SAP's).
It is read-only, adds no decision and reuses the decisions above per unit (`chain.json` `upgradeContract`,
[`PATTERNS.md`](./PATTERNS.md) §16, [`WORKFLOW.md`](./WORKFLOW.md#release-upgrade-sequence)).

- `before` (`prioritize_before_upgrade`): record `upgradeEffortDriver` for every unit from the modification inventory
  (business modifications), the enhancement inventory (implicit enhancement implementations) and the SAP object
  changelog against the target release (an incompatible change of a used internal object, or no changelog: Level C
  unverified). Resolve each unit with `runtime/resolve-plan.mjs` as usual. Work before SUM only on what is valid on
  both releases: a unit whose successor is released only in the target release (`successorAvailableInSource=false`)
  moves to `after`.
- SPAU (before and after SUM): only when the `nova-spau` extension is loaded (`ARC1_PLUGINS`), read the modification
  inventory with `Custom_NovaSpauModifications` (read-only `SMODILOG` plus versions, deterministic R1–R6 class per
  object: conflict, reset candidate only with proof, adopt not verified, adopt note, adjust, review). It feeds the business modifications
  of `upgradeEffortDriver`; a person still decides every entry in SPAU. Without the extension, use the inventory
  sources above; never infer the class. See `docs_page/nova-spau.md`.
- `after` (`reassess_after_upgrade`): prove the system runs the target release (`system_probe`, `read_system`:
  `targetReleaseConfirmed`), then for every unit at B, C or D re-read its dependencies (`read_dependencies`) and the
  API state of every SAP touchpoint on the target release (`read_api_state`), with `atc_batch_assessment` under the
  Clean Core variant confirmed by `atc_variants`. A unit whose touchpoints were not all re-read keeps
  `upgradeEvidenceComplete=false` and stays. `releasedSuccessor`, `releasedExtensionPoint` and `classicApiAvailable`
  mean *in the target release*. Units at A or Unknown are not re-read: Unknown is missing evidence, never a level.
- Run `node runtime/resolve-upgrade.mjs --units <file>` (repository: `npm run --silent clean-core:upgrade -- --units
  <file>`) and write the result to the file the caller names (in a NOVA program `docs/program/upgrade-opportunities.json`).
  It carries `counts` (`reread`, `riseToA`, `riseToB`, `stay`), the effort sum and, per unit, the proposal, the rule,
  the successors, the evidence and the PATTERNS §13 effort band. Exit code 2 means `research_required`: read
  `conflicts`, never import it as a result.
- A proposal is not an approval. An approved proposal enters a wave and is decided there with the decisions above.

## Assessment target

A Clean Core assessment (`discover` and `estimate`, read-only) proposes for every logical unit a target A or B,
never C or D, except retirement:

- **Primary target.** A where it is reachable (released successor, rewrite to RAP or an application job, EML on a released
  business object, side-by-side), else B (classic API, isolated wrapper). Record the effort range, the risk and the
  declared confidence with it; a high effort is said, it does not lower the target.
- **Doubt is `to_confirm`, never a lower level.** Missing evidence, an unverified field coverage, a sensitive area or a
  `research_required` refusal of the decision matrix leave the unit at its primary target A or B with
  `targetStatus: "to_confirm"`, the open point and what verifies it. The trade-off is decided later, in `plan` mode or in
  the approval of the units of the program; `estimate` never answers it with a C or D target.
- **Read the fields first.** Before marking `to_confirm`, read the fields of the candidate released views and business
  objects (`SAPRead` of the DDLS and of the BDEF on the system, or the field list on the SAP Business Accelerator Hub) and
  record the field map from the table to the successor (for example KNUMV, KPOSN, KSCHL, KBETR, KWERT). `to_confirm` only
  for a real gap, naming the missing field.
- **D that writes SAP data.** The primary target is the released write (EML on the released business object, for example
  I_JournalEntryTP or I_SalesOrderTP, at A; a BAPI at B), with high effort and risk and the coverage as an assumption.
- **Retirement.** Without usage data a retirement candidate is a *signal of no use* with its proofs (versions, callers,
  syntax check, Simplification Item), never a proven retirement; retired code has no target level.
- **Read-only and economical.** The assessment makes no SAPTransport call, neither read nor write; it reads object
  versions on a sample per package, not object by object; it reuses the local source mirror and the perimeter reads
  instead of reading them again; ATC/dataset disagreements follow `sap-clean-core-atc` (recorded as `conflict`).

## Inherited assessment

When the refactoring starts from a Clean Core assessment already made (Nova copies its dossier into `docs/analysis/`: the
outcome of the logical units with the chosen option, the unit cards, the diagrams and the ATC solutions of the finding
groups), `plan` and `apply` start from it and never redo its research:

- **A fact of the assessment with its source is a fact.** Levels, findings, touchpoints, released successors, field maps,
  usage and the chosen option enter `unit-facts.json` with `source: "analysis:<path in docs/analysis/>"`; the resolver
  takes them as evidence, and they never become `research_required` again because this run did not read them itself.
- **Only what the assessment left open is researched.** A unit or a point with `targetStatus: "to_confirm"` keeps its open
  point and what verifies it; that, and only that, is read again on the system before the plan decides.
- **A fact that changed on the system wins, and is said.** When a live read contradicts the assessment (an object changed
  after it, a successor no longer released), record the conflict with both sources; never silently keep the older fact.
- **The unit dossier is updated, never rewritten.** `apply` adds what it changed and verified to the unit's dossier from
  the assessment.

## Confidence policy

| Change | Confidence | Automation |
|---|---|---|
| SAP-proposed deterministic quick fix, syntax clean | High | May persist after one package/transport approval |
| Mechanical transformation without SAP proposal | Medium | Diff approval required |
| Generated redesign or wrapper | Variable | Diff approval, tests and owner approval required |
| Syntax-failing or incomplete proposal | Low | Never write; retain as proposal/research |

## Supporting references

- [`GETTING-STARTED.md`](./GETTING-STARTED.md): beginner step-by-step user guide (two-layer model, five modes, worked example, glossary).
- [`WORKFLOW.md`](./WORKFLOW.md#operator-quickstart): operator quickstart, sequence and gates.
- [`INTEGRATIONS.md`](./INTEGRATIONS.md): ARC-1, local skills, SAP skills and MCP capability map.
- [`PATTERNS.md`](./PATTERNS.md): architecture, wrapper, execution and governance patterns.
- [`SOURCES.md`](./SOURCES.md): evidence precedence and authoritative sources.
- [S/4HANA Public Cloud setup](https://github.com/Raistlin82/arc-1-fork/blob/main/docs_page/s4hana-public-cloud.md):
  SAML trust, destination and NOVA MTA deployment for Public Cloud.
- [`knowledge/clean-core-extensibility/ARC1_RUNTIME_ACTION_MAP.md`](./knowledge/clean-core-extensibility/ARC1_RUNTIME_ACTION_MAP.md): knowledge-to-runtime bridge.

## Refusal rules

In `estimate` mode for an assessment a refusal below is recorded on the unit as `to_confirm` at its primary target
A or B (see [Assessment target](#assessment-target)), never as a C or D target. Otherwise, stop or return
`research_required` when the landscape is unknown, the business owner or parity
decision is missing, a target capability is unavailable, a released successor is unproven, BTP
ownership/boundary/runtime evidence is incomplete, a wrapper cannot be isolated, a DDIC change has
an unproven database impact, an upgrade re-assessment runs on a system not proven to be at the target
release, a required gate is degraded without accepted fallback, or a change would bypass ARC-1 safety
controls.
