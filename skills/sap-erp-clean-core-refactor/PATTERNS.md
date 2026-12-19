# Clean Core Architecture and Execution Patterns

This reference contains the reusable patterns used by [`SKILL.md`](./SKILL.md). It does not repeat
the exact AEM contract in [`aem-model.json`](./aem-model.json), routing in [`chain.json`](./chain.json) or tool payloads in
[`action-catalog.json`](./action-catalog.json).

## 1. Decision record

Every logical unit receives an Architecture Decision Record with these fields:

| Field | Required content |
|---|---|
| Business requirement | Outcome, users, process and measurable acceptance criteria |
| Current implementation | Logical-unit members, touchpoints, ownership and runtime evidence |
| Standard-first result | SAP standard capability considered, gap and parity decision |
| Quality attributes | Coupling, LUW consistency, latency, data volume, availability, scaling, security, lifecycle and TCO |
| Current evidence | A/B/C/D/Unknown per relevant touchpoint, ATC and release-state sources |
| Integration exposure | `integrationLevel` (SAP Note 3690029) for units that expose RFC, IDoc, SEGW OData or file interfaces — a separate axis from the extensibility level above, never merged into it |
| DDIC impact | `ddicChangeRequired`, `ddicDbImpact` and the per-object delta (§15); for a handoff, the database plan per system and its owner |
| Target | domain, level, action and responsibility boundary |
| Capability | executable, manual handoff, degraded or unavailable |
| Governance | owner, gates, exception, expiry, retirement trigger and KPIs |

Do not use one source-level label as a substitute for the architecture decision.

## 2. Standard-first

Use before every extension decision:

1. Express the requirement without reference to the current custom implementation.
2. Check active S/4 scope, available Fiori apps, configuration, released extension points and
   roadmap/lifecycle evidence.
3. Compare business parity, not source-code similarity.
4. Prefer configuration or standard process when parity and TCO are acceptable.
5. Retire the custom implementation only after owner-approved acceptance tests.

Outcome options are `replace_with_standard`, extension required, or `research_required`.

## 3. Extension touchpoint inventory

Classify the requirement across all tiers:

| Tier | Touchpoints |
|---|---|
| Presentation | Fiori adaptation, custom UI, SAP GUI, forms, output management |
| Application | BAdIs, business logic, RAP behavior, workflows, jobs, validations |
| Data | custom fields/tables, CDS, DCL, analytical models, direct SQL |
| Integration | released APIs, events, IDocs, RFC/BAPI, OData, Integration Suite |
| Lifecycle | transports, tests, monitoring, ownership, upgrade dependency |

A unit reaches Level A only when every relevant touchpoint uses an allowed technology and released
contract/extension point. A released API does not erase a remaining classic UI or internal-table
dependency.

The Integration row is where the two clean core axes meet. An interface a unit *consumes* is a
touchpoint on the extensibility axis; an interface it *exposes* to other systems is rated on the
integration axis of SAP Note 3690029. Exposure changes what an action may do: an RFC-enabled
function module called from outside cannot be retired or rewritten on the strength of the
extensibility level alone.

## 4. Target-domain selection

The runtime resolver requires the complete AEM questionnaire. It records which authoritative
on-stack and side-by-side signals matched. Both groups without an approved responsibility split,
no matched group, missing facts, an incompatible implementation/runtime pair or a domain hint that
disagrees with the derived result all produce `ResearchRequired`.

### Key User on-stack

Prefer when the requirement is bounded to supported custom fields, UI adaptation, forms, analytics,
workflows or custom business objects exposed by the product's Key User tools.

Required handoff:

- SAP app/tool and tenant/system;
- released extension point or supported business context;
- fields/objects, naming and lifecycle owner;
- downstream data/API impact;
- transport/publication process;
- acceptance and regression tests.

ARC-1 may inventory and document the replaced code but does not automate Key User apps.

### Embedded ABAP Cloud on-stack

Prefer when:

- logic is part of an S/4 business process;
- one SAP LUW and strong consistency matter;
- high-volume local data access or low latency is required;
- an existing S/4 application is being extended;
- released APIs and extension points can support the design.

Use embedded ABAP Cloud language/version rules, released SAP/custom APIs, RAP/CDS where appropriate,
and strict package/software-component boundaries.

### SAP BTP ABAP Environment side-by-side

This is ABAP Cloud, but it is not on-stack. Select it for an independently operated side-by-side
ABAP solution when AEM favors side-by-side and `implementationModel=abap_cloud` with
`sideBySideRuntime=btp_abap`.

Level A additionally requires a released remote ERP API/event boundary, explicit data and
transaction ownership, identity, independent lifecycle and a connected target ARC-1 context. The
target package and object language version must prove ABAP Cloud. Never route BTP target writes
through the source S/4 connection.

### Side-by-side on Cloud Foundry

Prefer when:

- users are outside SAP or need consumer/mobile/freestyle UX;
- the solution is SaaS or a multi-system hub;
- lifecycle, scaling, availability or downtime must be independent;
- integration can be remote/event-driven and loosely coupled;
- the team requires frequent independent releases.

Prefer CF for conventional CAP business applications and managed BTP service integration. The
solution reaches A only when every relevant touchpoint is released, no direct S/4 persistence or
unreleased access remains, and ownership, consistency, transactions, identity, lifecycle,
operations and ERP retirement/stable-boundary evidence are complete. BTP deployment alone proves
nothing.

### Kyma

Select Kyma only for a concrete Kubernetes/container requirement such as workload controls,
operators, sidecars, non-buildpack runtime constraints or cluster-level integration. CAP supports
official Kyma/Helm preparation, but deployment still requires real cluster, registry, namespace,
security, operations and delivery evidence. Kyma and CF apply the same Clean Core Level A rules.

### Hybrid

Split responsibilities explicitly:

- on-stack owns transactional consistency and core process extension;
- side-by-side owns independent UX, orchestration, cross-system logic or scale;
- the boundary uses released APIs/events;
- retries, idempotency, authorization and failure ownership are documented.

Hybrid is not permission to duplicate business ownership on both sides.

## 5. Classification

| Level | Evidence pattern | Typical examples |
|---|---|---|
| A | Allowed technology plus released SAP/customer APIs and extension points | Key User, ABAP Cloud/RAP with released touchpoints, side-by-side over released APIs |
| B | Documented classic API or classic extension technology | unreleased classic BAPI/API, classic BAdI/enhancement technology where SAP permits it |
| C | Internal SAP object or technology not intended as a stable customer API | direct internal table/class/function use |
| D | Modification, no-API zone or not-recommended technology | SAP modification, clone, implicit enhancement or forbidden extension pattern |
| Unknown | Evidence incomplete or contradictory | object missing from source data, uncertain exit exception, unverified successor |

Classification is edition- and release-dependent. Names in examples are never universal proof.
Use live API state, ATC and official structured SAP data.

## 6. Released custom API

Use when many consumers are non-A only because a stable customer-owned interface is not released.

1. Read current release state and supported contracts.
2. Measure fan-in and compatibility obligations. Take the count from the response's `total`, not from
   the returned rows: `find_references` caps its list (100 by default, 1000 max), so a large consumer
   base is truncated in the list while `total` still reports it. `truncated=true` means the consumer
   inventory is incomplete — record the fan-in as degraded and do not claim a complete rewrite scope.
3. Review naming, semantics, authorization, error behavior and lifecycle.
4. Obtain API-owner approval.
5. Release the appropriate live-supported contract.
6. Re-run ATC and reclassify every consumer independently.

Contract choice is type- and release-specific. C1 is common for local use but not universal; remote
services and classic object types may require C0, C3 or another supported contract.

## 7. Wrapper

### Use only when

- no suitable released successor exists;
- the requirement cannot be removed or redesigned economically;
- Private Edition/on-premise permits managed B/C debt;
- access can be isolated behind a stable released custom API;
- exception ownership and a retirement trigger exist.

### Placement

- Put the wrapper in a dedicated Standard ABAP software component/package, such as the landscape's
  HOME component.
- Never place it in the ABAP Cloud software component that contains the consumer.
- Keep forbidden/internal access inside the wrapper only.
- Release the wrapper interface/class/CDS contract, not the underlying SAP internal object.

### Recommended shapes

| Source dependency | Wrapper target |
|---|---|
| RAP business object | class/interface using EML |
| Function module/BAPI | class/interface |
| Classic class/interface | released class/interface facade |
| Table | CDS view, with DCL where authorization semantics require it |
| CDS | released CDS plus DCL |

Avoid wrappers for SAP GUI technology, unstable global state, uncontrolled `COMMIT WORK` or
`ROLLBACK WORK`, or semantics that cannot be represented safely.

### Result and lifecycle

- Classic API wrapper: consumer A plus wrapper B.
- Internal object wrapper: consumer A plus wrapper C exception.
- The program is not wholly A while wrapper debt exists; report both components.
- Unit-test the wrapper and consumer boundary.
- Review after SAP upgrades and API changelog updates.
- Replace and retire when a released successor appears.

Level B informational ATC findings do not require exemptions. Level C and exceptional D findings
need finding-level, owned, time-bound governance; exemption creation is currently manual.

## 8. Rewrite on-stack

Execution sequence:

1. Mirror source and capture active versions.
2. Establish behavior tests where feasible.
3. Confirm the transport scope with `transport_check` before anything mutates — the write operations
   already take the transport, so discovering the route afterwards proves nothing.
4. Delegate deterministic findings to `migrate-custom-code`.
5. Design against released APIs/extension points and release-supported ABAP syntax.
6. Take an editable snapshot (`read_editable_source`) and generate the candidate from it without
   persisting it.
7. Lint, format and run SAP syntax checks on the candidate (`lint_candidate`, `syntax_check`).
8. Present the concrete diff for approval.
9. Write and activate through ARC-1 (`write_update` for a whole source, `edit_unit` for a single
   FORM/MODULE in a PROG/INCL, `edit_method` for one class method), each with the snapshot's
   `expectedSourceHash`: a source saved by someone else during the approval refuses the write.
10. Run ATC and applicable unit/CDS/RAP tests, then compare against the captured baseline
    (`read_diff`).
11. Reclassify the logical unit and update the plan.

Specialized dispatches are chosen only after the architecture action:

- DDIC change: `adjust_ddic_in_place` when no system needs a database adjustment, otherwise
  `ddic_database_handoff` (§15); either one runs before the code that uses the changed definitions;
- SEGW service: `migrate-segw-to-rap`;
- embedded analytics: `generate-analytics-star-schema` and `generate-cds-analytical-query`;
- RAP behavior gap: `generate-rap-logic`;
- full production RAP stack: `generate-rap-service-researched`.

## 9. Side-by-side Level A on BTP

The side-by-side plan must define:

- released ERP API/event boundary and communication arrangement;
- data ownership and replication policy;
- synchronous versus asynchronous interaction;
- identity propagation and authorization;
- retry, idempotency and compensation;
- TCO, digital-access/commercial review where applicable;
- availability, observability, transport and operations;
- business parity and ERP retirement sequence. Retiring S/4 tables whose data moved to BTP is a
  `db_adjustment` (§15): it goes through `ddic_database_handoff` with a retention approval, inside
  the retire phase, never as part of the build.

The AEM resolver first distinguishes BTP ABAP Environment from CF/Kyma. For CAP, run
`modernize-abap-side-by-side-core` and persist `side-by-side-decision.json`; then dispatch only the
selected implementation branches.

### Data ownership

| Ownership | CAP modeling rule |
|---|---|
| `s4` | Consume a released remote API/event; no generated CAP persistence for S/4 tables |
| `btp_abap` | Persist only the bounded context approved for BTP ABAP Environment; do not dispatch CAP CDS |
| `cap` | Generate CAP CDS only for the approved bounded context |
| `replicated` | Generate CAP CDS plus source contract, key, ordering, idempotency, reconciliation, retention and deletion controls |
| `none` | Keep the service stateless |

### CDS split

| Target | Skill family | Responsibility |
|---|---|---|
| S/4 boundary | `sap-abap-cds`, RAP skills, `generate-cds-unit-test` | ABAP CDS/RAP and released ERP contract |
| BTP ABAP Environment | `sap-abap`, `sap-abap-cds`, ABAP unit/CDS tests | Side-by-side ABAP Cloud implementation and released remote boundary |
| CAP model/service | `sap-cap-capire`, `modernize-abap-cap-schema`, `modernize-abap-cap-service`, `generate-cap-cds-test` | CAP CDS persistence, service and tests |

Use both only for `cdsTarget=dual_boundary`. A custom RAP boundary built entirely on released
touchpoints may support pure A. A wrapper over classic/internal access remains a visible A+B/A+C
outcome even when CAP consumes its released facade.

### Conditional UI and runtime

- `uiTarget=cap_fiori_elements`: `scaffold-cap-fiori-elements` using CAP OData V4 metadata and CAP
  annotations;
- `uiTarget=ui5_freestyle`: `modernize-ui5-app`;
- `uiTarget=none|external`: neither UI skill;
- `sideBySideRuntime=cf`: CF/MTA packaging;
- `sideBySideRuntime=kyma`: `deploy-cap-to-kyma` after CAP verification.

The fact key is `sideBySideRuntime` everywhere (aem-model, chain conditions, resolver facts
files) — a facts file keyed `runtime` silently drops the value.

The generated target is accepted only after `generate-cap-cds-test` proves compilation, contracts,
authorization, events/replication where applicable and business parity. Placeholder `501`/TODO
handlers are an acceptance failure.

## 10. Deterministic and generated fixes

| Class | Example | Policy |
|---|---|---|
| Deterministic/high | SAP quickfix proposal applied exactly | One explicit package/transport approval may cover the batch; syntax/activation/ATC/tests remain mandatory |
| Mechanical/medium | Agent-authored bounded syntax modernization | Concrete diff approval before write |
| Generative/variable | API redesign, RAP conversion, wrapper, CAP extraction | Architecture approval, concrete diff, tests and owner approval |
| Low | Syntax failure, missing context, uncertain behavior | Proposal only; no write |

Package-wide deterministic execution must exclude unrelated refactoring and multi-object proposals
whose affected sources cannot all be reviewed and validated.

## 11. ATC

Enumerate first, then use two purposes explicitly:

| Purpose | Variant policy | Result |
|---|---|---|
| Availability | `atc_variants` lists the system's variants and its default | Variant availability becomes live evidence, not an assumption |
| Assessment | `ABAP_CLOUD_READINESS`, confirmed present; `atc_batch_assessment` runs a multi-object unit as one batch | Evidence for Level A readiness and successors |
| Development/transport gate | Governed customer copy of `ABAP_CLOUD_DEVELOPMENT_DEFAULT`, run by `atc_ci_gate` over the package tree | Block findings at or above `failOnSeverity` before release |

The development variant should include Usage of APIs, Allowed SAP Enhancement Technologies,
Critical Statements, modification search and optional security checks. Record any system-specific
fallback and reduce confidence accordingly. Do not probe availability by launching an ATC run:
SAP answers an unknown variant with HTTP 200 and silently runs its literal `DEFAULT` variant.
ATC also skips `$TMP`, so an empty result there proves nothing.

A finding count is evidence only with its provenance. Accept a clean result when `variantSource`
is `requested` or `systemDefault` and `complete` is `true`; `requestedUnverified` and `sapFallback`
are degraded, and an incomplete run is reported with its `incompleteReasons`, never as clean. The
package gate fails closed on its own: `atc_ci` returns `fail: true` for a run that does not
complete.

## 12. Governance

### Minimum roles

| Role | Accountable for |
|---|---|
| Business owner | requirement, parity and retirement approval |
| Extension architect | AEM, target domain and responsibility boundary |
| API owner | released custom API compatibility |
| Development owner | implementation, tests and support |
| Clean Core governance | variants, exceptions, KPIs and lifecycle review |
| Operations/security | runtime, identity, monitoring and production acceptance |
| Basis/DBA | database plan per system, import windows and post-import consistency for DDIC adjustments |

### KPIs

| KPI | Definition for this orchestrator |
|---|---|
| Clean Core Share | proportion of in-scope logical units classified A after evidence review |
| Technical Debt Score | weighted B/C/D and exception burden, including wrapper debt |
| Unused Code Share | proportion of in-scope units proven unused and awaiting/after retirement |
| Business Modifications | count and trend of modifications/clones/no-API-zone implementations |

Do not hide C debt inside an A consumer count. Report both gross A consumers and residual wrapper
debt.

## 13. Effort model

Estimate logical units, not TADIR rows. Start with evidence-backed ranges and recalibrate from actual
execution.

| Action | Base range (person-days) | Main multipliers |
|---|---:|---|
| No action/document | 0.1-0.5 | missing ownership/evidence |
| Replace with standard | 1-8 | process/configuration and parity testing |
| Key User handoff/implementation | 0.5-5 | fields, forms, workflow and tenant transport |
| Deterministic remediation | 0.25-2 | finding count and affected objects |
| Rewrite on-stack | 2-20 | behavior complexity, fan-in, tests, released successor quality |
| Release custom API | 1-8 | fan-in, contract design and compatibility obligations |
| Wrapper | 3-15 | dependency semantics, isolation, exception and tests |
| Side-by-side BTP ABAP Environment | 8-50+ | target connection/package setup, released remote boundary, ABAP Cloud rewrite, identity, tests, parity and source retirement |
| Side-by-side CF | 10-60+ | data, UI, integration, security, operations and parity |
| Side-by-side Kyma | 15-75+ | CF factors plus container, cluster, registry, Helm, network and operational ownership |
| Hybrid | sum of owned parts plus 20-40% boundary overhead | consistency, events, failure handling |
| Retirement | 0.5-5 | references, business approval and cleanup |
| DDIC adjustment in place | 0.25-2 | objects touched, consumers to re-check with ATC |
| DDIC database handoff | 1-10 | data volume per system, import windows, retention decisions, consumers waiting on the change |

Apply multipliers separately for criticality, fan-in, missing tests, release uncertainty, data
volume, UI redesign, external integrations and regulatory/security scope. Never report a single
point estimate without assumptions and confidence. The two DDIC rows are initial ranges with no
execution history behind them yet: recalibrate them after the first units.

The fan-in multiplier reads `total` from `find_references`, never the number of returned rows (see
§6). An estimate built on a truncated consumer list understates exactly the units that need the most
work, so a `truncated` fan-in lowers estimate confidence instead of silently sizing the unit.

## 14. Scenario checks

The decision engine must correctly handle at least:

1. Existing A on-stack implementation remains on-stack.
2. Custom field/UI requirement selects Key User A with manual handoff.
3. Tight transaction/high-volume requirement selects embedded ABAP Cloud A.
4. Independently operated ABAP Cloud selects BTP ABAP Environment side-by-side, never on-stack.
5. SaaS/mobile/multi-system CAP requirement selects CF only after the complete Level A BTP contract.
6. Classic BAPI wrapper reports A+B.
7. Internal-table wrapper reports A+C and a time-bound exception.
8. Stable custom dependency selects API release and then reclassification.
9. Level D modification selects released BAdI A, classic B or side-by-side based on live evidence.
10. Unused unit retires after final references and owner approval.
11. Mixed custom field plus mobile use case selects hybrid and expands its nested runtime actions.
12. Public Cloud refuses B and wrapper debt.
13. Missing or conflicting AEM evidence selects `ResearchRequired`, never D by assumption.
14. CAP-owned data dispatches CAP schema; S/4-owned data does not.
15. A justified Kubernetes requirement selects Kyma; runtime preference alone does not.
16. CAP Fiori Elements and freestyle UI5 are mutually exclusive dispatches.
17. A DDIC change that only adds non-key fields or changes metadata runs through
    `adjust_ddic_in_place`; deleting, renaming or retyping a table field, changing a key or deleting
    a table goes to `ddic_database_handoff`.
18. An empty development table never downgrades a database adjustment.
19. Unknown DDIC impact fails closed to the handoff, and so does creating an append or
    extension-include structure, even without a conversion.

## 15. DDIC adjustments

SAP adjusts a changed database table when it is activated in development, and again when the
transport is imported into every later system: the import runs a *structure conversion* step for
tables whose change requires one. Whether the development table is empty therefore decides
nothing. What decides automation is whether the change forces an adjustment of existing data in any
system of the landscape.

Classify every DDIC change of a unit into `ddicDbImpact`. The unit takes its most severe class; to
automate its no-adjustment part separately, record that part as its own logical unit.

| Change | `ddicDbImpact` | Why |
|---|---|---|
| New table, structure, data element, domain or table type | `no_db_change` | Created at import; no existing data is touched |
| Texts, labels, documentation, search help, value table, foreign keys, fixed values, enhancement category, delivery class, order of non-key fields | `no_db_change` | Dictionary metadata; SAP lets the dictionary field order differ from the database, except for key fields |
| Data element replaced by one with the same data type, length and decimals, such as an unreleased SAP data element swapped for a released or custom one | `no_db_change` | The column keeps its technical type; `read_source` on both data elements proves it |
| Technical change to a domain, data element, structure or table type that reaches no database table field | `no_db_change` | Only structures, table types and code are affected; a truncated `find_references` makes it `unknown` |
| New non-key field in a custom table, or in a structure included in the non-key part of custom tables | `add_columns` | ALTER TABLE keeps the data; the import into production is scheduled knowingly |
| Field deleted or renamed | `db_adjustment` | The import deletes that column's data in every system; a rename is a delete plus an append |
| Type, length or decimals of an existing table field changed, directly or through its data element or domain | `db_adjustment` | Existing data must be adjusted; ALTER TABLE or conversion is chosen per database and per system |
| Key field added, removed or reordered, client column added, null flag or table category changed | `db_adjustment` | The key or the table is rebuilt; a new client column copies the data into every client |
| Table deleted | `db_adjustment` | The import drops the table and its data everywhere; unused code does not prove the data may go |
| Append or extension-include structure created or edited | `capability_gap` | Creating one is an opaque ADT protocol ARC-1 cannot drive (live spike on 7.58), and editing one is unverified; use the ADT append wizard or the Custom Fields app |
| Technical settings: data class, size category, buffering | `capability_gap` | ARC-1 has no read/write contract for technical settings |
| Any change whose where-used or definition evidence is incomplete | `unknown` | Fails closed to the handoff |

`no_db_change` speaks only about the database. Data semantics still go through the concrete diff
approval: a removed fixed value, a changed conversion exit or a changed delivery class can break
existing data without touching a column.

Classify the extension itself as well (`CC-DDIC-CUSTOM-FIELD-LEVELS`): a custom field on an SAP table
or CDS view is Level A through a released extension include, Level B through an extension include
that is not released, and Level C through a classic append, monitored until an extension include
appears. A custom Z table carries no SAP API of its own; classify its touchpoints instead, such as
the SAP data elements it types its fields with.

### Executing in place

`adjust_ddic_in_place` runs only for `no_db_change` and `add_columns`:

1. Capture the as-found definitions first (`read_source`, `setup-abap-mirror`). ARC-1 has no version
   feed for TABL, DOMA or DTEL, so this capture is the only baseline for the diff and the rollback.
2. Create new objects (`batch_create_objects`), then change metadata (`write_ddic_metadata`), then
   table and structure sources (`write_update`), and activate them together (`activate_batch`).
3. Re-read every object and compare it with the approved target (`ddic_target_state_verified`),
   then run ATC over the consumers from `find_references` (`atc_batch_assessment`, 20 per batch).

DDIC objects are written only through this action, never through a parent's generic
`write_update`. Rolling back an `add_columns` change before the transport is released deletes a
field in development only; after release, removing the field is a `db_adjustment` like any other.

### Handing off

`ddic_database_handoff` carries `db_adjustment`, `capability_gap` and `unknown`. The handoff records:

- as-found and target definitions, with the delta per field;
- the adjustment each system of the landscape will run, which SAP chooses per database and data;
- data volume per system, the import window, backup and restore, supplied by Basis;
- a retention approval whenever a field or a table disappears;
- the owners (developer plus Basis or DBA) and the acceptance criteria: the target definition
  verified in development, and a consistent database in every system after its import.

The unit's writes wait for `ddic_target_state_verified`: code is never written against a DDIC
definition that does not exist yet. On SAP-managed landscapes (Public Cloud, BTP ABAP Environment)
there is no database utility; the adjustment runs under SAP's import, and the handoff records and
verifies it.

## 16. Release upgrade

A release upgrade of SAP S/4HANA (Private Edition or on-premise) is the moment the Clean Core level of
existing units can move without anyone touching them, both ways: SAP releases new APIs, may reclassify
an internal object as a classic API or as not recommended, and may change an internal object
incompatibly. The upgrade mode splits the work in two phases of the same program.

### Before the upgrade

Reduce what SUM and SPDD/SPAU will cost, with the decisions of this chain, in this order
(`upgradeContract.before.drivers`):

| Rank | Driver | Why it costs upgrade effort |
|---:|---|---|
| 1 | `business_modification` | SPDD/SPAU re-propose every modification; SAP counts business modifications as the critical ones for upgrade effort, unlike note corrections and technical modifications |
| 2 | `implicit_enhancement` | SPAU_ENH re-proposes enhancement implementations; implicit points carry no stability contract |
| 3 | `changed_internal_dependency` | the SAP object changelog reports an incompatible change of a used internal object between the two releases |
| 4 | `unverified_internal_dependency` | internal objects used without a changelog that proves them unchanged (Level C unverified) |

When the `nova-spau` extension is loaded, `Custom_NovaSpauModifications` is the read-only source of
the `business_modification` driver: the `SMODILOG` inventory with a deterministic R1–R6 class per
object. Without the extension, the driver comes from the other inventory sources. Either way a person
decides each SPAU entry.

Retire unused units first (`ANY_TO_REMOVED`), replace with standard where parity is accepted, then
move modifications to released or classic extension points. A change made before SUM must be valid
on both releases: when the released successor a decision needs exists only in the target release,
the unit moves to the after phase.

### After the upgrade

Re-read every unit at B, C or D on the development system at the target release
(`reassess_after_upgrade`): its dependencies, the API state of every SAP touchpoint, and ATC under
the Clean Core variant. The proposal per unit:

| Proposal | Rule | Evidence |
|---|---|---|
| A | `RISE_TO_A_RELEASED_SUCCESSOR` | a released (C1) successor for every non-released touchpoint, in the target release |
| A | `RISE_TO_A_RELEASED_EXTENSION_POINT` | a D unit whose modification or non-recommended enhancement a released extension point now covers |
| B | `RISE_TO_B_CLASSIC_API` | C or D unit whose remaining touchpoints are classic APIs (Private Edition and on-premise only) |
| stay | `STAY` | nothing new in the target release, or the unit was not completely re-read |

The effort band is the §13 row: *Deterministic remediation* when every finding has an SAP quick fix
or a bounded mechanical correction (`deterministicFindingsOnly`), *Rewrite on-stack* otherwise. A
proposal is never an approval: the approved ones enter waves, where the unit is decided with the
normal decisions, and wrappers whose released successor appeared go to wrapper retirement (§7).

