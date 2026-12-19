# Clean Core Refactor Workflow

This is the operator view of [`SKILL.md`](./SKILL.md). Decisions are defined in
[`DECISION_MATRIX.md`](./DECISION_MATRIX.md), machine routing in [`chain.json`](./chain.json), and
validated ARC-1 payloads in [`action-catalog.json`](./action-catalog.json). Start with
[`README.md`](./README.md) when onboarding.

## Operator quickstart

The examples in this section are skill invocations in an AI agent, not shell commands and not
ARC-1 CLI subcommands. In Codex, invoke `$sap-erp-clean-core-refactor`; in a namespaced Claude Code
plugin installation, use the equivalent `/arc-1:sap-erp-clean-core-refactor` command.

### 0. Confirm the two layers

ARC-1 provides the live SAP tools. The orchestrator is a separate skill that tells the agent how to
use those tools. If the skill is not already installed, install it once (requires an arc-1 npm
release that ships this skill; from a repository checkout use the local equivalent):

```bash
npx arc-1@latest skills install sap-erp-clean-core-refactor --agent codex --global
# from a checkout of this repository:
npm run build && node dist/cli.js skills install sap-erp-clean-core-refactor --agent codex --global
```

Start with ARC-1 read-only. Confirm that the connection works before requesting any plan or write.

### 1. Declare scope and business requirement

Prefer one package and its subpackages for the first pass. A single known object is also valid. Give
the business requirement when known; without it, standard parity and AEM decisions remain evidence
gaps rather than agent assumptions.

```text
Use $sap-erp-clean-core-refactor on package ZSD_CUSTOM in discover mode.
Landscape auto, domain auto, no SAP writes.
Business requirement: sales-order approval and operational reporting.
```

For one object:

```text
Use $sap-erp-clean-core-refactor on object CLAS ZCL_ORDER_APPROVAL in discover mode.
Landscape auto, domain auto, no SAP writes.
```

The discover result must identify the live landscape and release, ARC-1 capabilities, the system's
ATC check variants and default, package and transport constraints, logical units, touchpoints, owners
and missing evidence. Correct the scope or ownership before continuing.

### 2. Size the work without choosing targets

```text
Use $sap-erp-clean-core-refactor on ZSD_CUSTOM in estimate mode.
Reuse the accepted discovery evidence and remain read-only.
```

Review clusters, current A/B/C/D/Unknown evidence, unused candidates, effort ranges and confidence.
`Unknown` is an evidence gap, never an automatic D classification.
The estimate proposes for every unit a target A or B, never C or D (except retirement); a doubt is `to_confirm` at that
target, with the open point ([SKILL.md, Assessment target](./SKILL.md#assessment-target)).

### 3. Produce the read-only plan

```text
Use $sap-erp-clean-core-refactor on ZSD_CUSTOM in plan mode.
Landscape s4-private-cloud, domain auto, report dossier, no SAP writes.
```

When the units come from an assessment already made (its dossier in `docs/analysis/`), the plan starts from it: a fact
of the assessment with its source is a fact, and only the points it left `to_confirm` are researched again
([SKILL.md, Inherited assessment](./SKILL.md#inherited-assessment)).

The plan must resolve standard-first and AEM before selecting a Clean Core action. Populate every
required fact in [`aem-model.json`](./aem-model.json); do not set `selectedDomain` as a substitute for
the questionnaire. For every logical unit, review the business owner, source level, derived target
domain, target level, exact action, operation IDs, evidence, confidence, gates, effort, rollback or
retirement path, target package and transport.

For a unit that changes DDIC objects, the plan must also record:

- every changed table, structure, data element, domain or table type with its as-found definition,
  include/append tree and a complete where-used;
- the `ddicDbImpact` class of each change (PATTERNS §15) and the unit's most severe class;
- for `ddic_database_handoff`, the database plan per system, the retention approval for any deleted
  table or field, and the owners.

An empty development table is not evidence for any class.

Run the deterministic resolver from the ARC-1 repository/package:

```bash
npm run --silent clean-core:resolve -- --facts docs/refactor/unit-facts.json
```

An independently installed skill contains the same entry point at `runtime/resolve-plan.mjs`. The
resolver is read-only: it returns the AEM record, decision, recursively expanded action plan,
skills, ARC-1 operation IDs, gate phases and pending MUST gates. Incomplete input, conflicting
on-stack/side-by-side signals, an incompatible runtime or a supplied domain that disagrees with AEM
returns `ResearchRequired`.

For `embedded_abap_cloud_on_stack` Level A, the plan must additionally prove all of the following:

- the target package/software component is approved for embedded ABAP Cloud development;
- `abapLanguageVersion="cloudDevelopment"` is confirmed from live object metadata when ARC-1 exposes it;
- every relevant SAP and custom touchpoint is released under a supported contract;
- the ABAP Cloud assessment variant passes.

ATC success alone is not proof of the object language version. If current ARC-1 metadata coverage
cannot prove the language version for an object type, attach verified ADT/package evidence manually.
Without that evidence, retain `research_required` and do not declare Level A. Evidence carried by an inherited
assessment with its source counts as evidence here.

For every side-by-side Level A target on BTP, the plan must prove:

- the exact existing API, custom RAP API or event crossing the ERP boundary;
- every relevant touchpoint is released and no direct S/4 database/unreleased access remains;
- `dataOwnership` with consistency controls — per target: `s4`, `btp_abap`, `replicated` or
  `none` for BTP ABAP Environment; `s4`, `cap`, `replicated` or `none` for CF/Kyma CAP
  (`btp_abap` ownership never pairs with a CAP runtime and vice versa);
- SAP and CAP transaction boundaries, retries, idempotency and compensation;
- authentication, principal propagation/technical identity and authorization ownership;
- independent lifecycle, support and ERP retirement or stable-boundary plan;
- why BTP ABAP Environment, CF or Kyma fits. CAP business applications prefer CF unless a concrete
  Kubernetes need is evidenced.

For `side_by_side_btp_abap`, the target ARC-1 connection must point to the BTP ABAP Environment and
the plan must prove its ABAP Cloud package, object language version and remote released ERP
boundary. Source-system operations and target-system writes remain explicitly separated. For CAP,
run `modernize-abap-side-by-side-core`, then select `cdsTarget`, `capServiceRequired`, exactly one
`uiTarget` and CF or Kyma. Missing facts remain `research_required`; BTP deployment is not
classification evidence.

### 4. Approve logical units explicitly

Approve decisions per logical unit, not for the package as a whole. Use the unit identifiers emitted
by the plan. A valid approval is concrete and records exclusions:

```text
Approve this plan subset:
- ORDER_APPROVAL: rewrite_on_stack_abap_cloud, target package ZSD_CC
- ORDER_LEGACY_API: create_or_use_wrapper, outcome A+B, wrapper package ZSD_CC_WRAPPERS
- ORDER_OLD_REPORT: remove_unused
- ORDER_STATUS_TABLE: ddic_database_handoff, owners DEV team and Basis, database plan attached

Transport: DEVK900123
Keep ORDER_EXTERNAL_SYNC as research_required. Do not execute unlisted units.
```

Key User decisions approve a manual handoff, not an invented ARC-1 write. A DDIC database handoff
approves the database plan and its owners; the owners make the change, and ARC-1 only verifies the
target definition afterwards. Kyma deployment approval
is separate from architecture approval and requires a real cluster, registry, namespace and
delivery owner. Wrapper approval must include owner, exception class, isolated package, successor
watch and retirement trigger.

### 5. Open only the required write ceiling

Configure ARC-1 outside the skill before execution. Scope writes to the approved packages. Enable
transport writes only when ARC-1 must create or release a transport; ordinary object writes still
require `SAP_ALLOW_WRITES`.

```text
SAP_ALLOW_WRITES=true
SAP_ALLOWED_PACKAGES=ZSD_CUSTOM,ZSD_CUSTOM/**,ZSD_CC,ZSD_CC/**,ZSD_CC_WRAPPERS,ZSD_CC_WRAPPERS/**
```

Only when ARC-1 must create or release a transport, also enable:

```text
SAP_ALLOW_TRANSPORT_WRITES=true
```

The server safety ceiling, authenticated user scope and native SAP authorization must all pass. Use
the approved existing transport or create one only after the package route and target are known.

### 6. Execute the approved subset

```text
Use $sap-erp-clean-core-refactor on ZSD_CUSTOM in execute mode.
Push only ORDER_APPROVAL and ORDER_LEGACY_API to A, using approved transport DEVK900123.
Stop after each logical unit for concrete diff approval.
```

Execution captures an as-found baseline, applies deterministic findings first, runs the selected
architecture action, checks candidate syntax, presents the concrete diff for approval, writes
through ARC-1 only after that approval, activates, runs ATC and tests, and reclassifies the
accepted unit. A failed gate stops that unit and does not authorize work on the next one.
Deterministic SAP quick fixes are the one exception: their batch shares one explicit
package/transport approval instead of per-diff approval (PATTERNS §10). A unit that changes DDIC
objects runs `adjust_ddic_in_place` before its code, or waits for its `ddic_database_handoff`
(see [DDIC adjustment sequence](#ddic-adjustment-sequence)).

### 7. Review transport and govern

Run `sap-transport-review` before any release, with `SAPTransport(action="diff", id="<TR>")` as the
evidence for the whole request. Transport release remains a separate explicit approval. DDIC objects
have no version feed, so the plan's as-found and target definitions are their review evidence, and a
request carrying `add_columns` changes is released with the ALTER TABLE noted for each import. After
accepted execution, request governance:

```text
Use $sap-erp-clean-core-refactor on ZSD_CUSTOM in govern mode.
Report KPI deltas, ATC regression, wrapper successors, exception expiry and the next review backlog.
```

The durable output is the reviewed plan plus execution evidence, not the chat transcript. Keep the
plan under `docs/refactor/<date>-clean-core-plan.md` and update it after every accepted unit.

## End-to-end flow

Two diagrams, because they answer different questions and drawing them as one produced a figure
nobody could read. Shading is consistent across every diagram in this file: grey collects evidence,
outlined-teal is a decision point, filled-teal is executable through ARC-1, ochre needs a human,
brick blocks.

**From requirement to a decided action.** Every branch converges on the touchpoint classification
before an action is resolved — the runtime changes packaging, never the compliance verdict.

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontSize':'13px','primaryColor':'#EBF0F0','primaryTextColor':'#0F1518','primaryBorderColor':'#5B7275','lineColor':'#5B7275','edgeLabelBackground':'#FFFFFF'},'flowchart':{'curve':'basis','nodeSpacing':30,'rankSpacing':44}}}%%
flowchart TD
    R["Business requirement and landscape"] --> P["Pre-flight and capability probe"]
    P --> I["Logical-unit, touchpoint and DDIC-impact inventory"]
    I --> S{"SAP standard covers the need?"}
    S -->|Yes| STD["Replace with standard and retire custom code"]
    S -->|No| U{"Unused?"}
    U -->|Yes| DEL["Evidence, owner approval, retire"]
    U -->|No| AEM["AEM: use case, users, coupling, consistency, data, lifecycle, TCO"]
    AEM --> KU{"Key User fits?"}
    KU -->|Yes| KUH["Level A on-stack Key User handoff"]
    KU -->|No| DOM{"Target domain"}
    DOM -->|Tight S/4 coupling| ONS["Embedded ABAP Cloud on-stack"]
    DOM -->|Independent ABAP Cloud| BAE["BTP ABAP Environment side-by-side"]
    DOM -->|Independent CAP lifecycle| SBS["CF or Kyma core decision"]
    DOM -->|Both| HYB["Hybrid responsibility split"]
    SBS --> RUN{"Runtime fit"}
    RUN -->|Business CAP| CF["Cloud Foundry"]
    RUN -->|Kubernetes need| KYM["Kyma"]
    ONS --> CC["Classify all touchpoints A/B/C/D or Unknown"]
    BAE --> CC
    CF --> CC
    KYM --> CC
    HYB --> CC
    CC --> ACT{"Resolve first evidenced chain.json decision"}
    ACT --> NOA["No action (retain proven A)"]
    ACT --> REL["Release custom API"]
    ACT --> RW["Rewrite on-stack ABAP Cloud"]
    ACT --> BTPABAP["Rewrite in BTP ABAP Environment"]
    ACT --> EXT["Extract to side-by-side CF or Kyma (CAP)"]
    ACT --> HYBX["Hybrid split (on-stack + CF/Kyma extraction)"]
    ACT --> WR["A consumer plus B/C wrapper"]
    ACT --> KEEP["Keep B on Private/on-prem"]
    ACT --> MECH0["Deterministic remediation (migrate_custom_code)"]
    ACT --> RES["ResearchRequired"]

    classDef gather fill:#F4F6F6,stroke:#8C9C9F,stroke-width:1px,color:#243033
    classDef decision fill:#FFFFFF,stroke:#0B5D5D,stroke-width:1.5px,color:#0F1518
    classDef arc1 fill:#DDEBEA,stroke:#0B5D5D,stroke-width:1px,color:#08302F
    classDef human fill:#FAEFD6,stroke:#86660F,stroke-width:1px,color:#3D2F05
    classDef stop fill:#F6E0D9,stroke:#9B3520,stroke-width:1px,color:#4A180C

    class R,P,I,AEM,CC gather
    class S,U,KU,DOM,RUN,ACT decision
    class ONS,BAE,SBS,HYB,CF,KYM,RW,BTPABAP,EXT,HYBX,REL,MECH0,DEL,STD arc1
    class KUH,KEEP,NOA,WR human
    class RES stop
```

**From the reviewed plan to governance.** Every action above lands in the plan, and the plan is the
human gate: nothing below it runs before per-unit approval.

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontSize':'14px','primaryColor':'#EBF0F0','primaryTextColor':'#0F1518','primaryBorderColor':'#5B7275','lineColor':'#5B7275','edgeLabelBackground':'#FFFFFF'},'flowchart':{'curve':'basis','nodeSpacing':36,'rankSpacing':50}}}%%
flowchart LR
    PLAN["Reviewed plan · every decided action lands here"]
    PLAN -->|Approved executable action| BASE["As-found source and documentation baseline"]
    PLAN -->|Manual capability| HAND["Owned handoff and acceptance criteria"]
    BASE --> MECH["migrate-custom-code deterministic pass"]
    MECH --> EXEC["Per-unit guarded execution"]
    EXEC --> VERIFY["Syntax, activation, ATC, tests, diff approval"]
    VERIFY --> TR["sap-transport-review"]
    TR --> GOV["KPI baseline and continuous governance"]
    HAND -->|DDIC target verified| EXEC
    HAND --> GOV

    classDef human fill:#FAEFD6,stroke:#86660F,stroke-width:1.5px,color:#3D2F05
    classDef arc1 fill:#DDEBEA,stroke:#0B5D5D,stroke-width:1px,color:#08302F
    classDef proof fill:#EBF0F0,stroke:#5B7275,stroke-width:1.5px,color:#1B2426

    class PLAN,HAND human
    class BASE,MECH,EXEC arc1
    class VERIFY,TR,GOV proof
```

## Five operator movements

| Movement | Command | Main outputs | Writes |
|---|---|---|---|
| Understand | `sap-erp-clean-core-refactor ZPKG discover` | system context, capabilities, inventory, touchpoints | No |
| Size | `sap-erp-clean-core-refactor ZPKG estimate` | clusters, current levels, effort range, evidence gaps | No |
| Decide | `sap-erp-clean-core-refactor ZPKG plan` | AEM records, decision rows, operation IDs, approvals | No |
| Execute | `sap-erp-clean-core-refactor ZPKG execute` | accepted changes, validation evidence, handoffs | Yes, approved branches only |
| Govern | `sap-erp-clean-core-refactor ZPKG govern` | KPIs, regression, wrapper/exemption lifecycle | No by default |

These compact forms describe the mode contract; invoke them through the agent syntax shown in the
operator quickstart.

The human plan gate sits between Decide and Execute. No write-capable delegate may run before it.
For side-by-side actions, `chain.json.gatePhases` separates plan, build, accept and retire gates;
parity, CAP verification and retirement proof are outcomes of later phases, not circular build
prerequisites.

## Plan sequence

1. `bootstrap-system-context` captures release, system type, components and ADT capabilities;
   operation `atc_variants` confirms which check variants and default this system really has.
   Central or scheduled ATC evidence (run series, S/4HANA readiness) is read with
   `atc_central_results` / `atc_central_result_findings`; it replaces asking the ATC administrator
   for an export, but a run series is still scheduled by that administrator in transaction ATC.
2. `sap-transport-overview` identifies open-request conflicts.
3. ARC-1 inventory operations collect package contents and exact object metadata. The package
   listing is partial by construction — capped, and blind to many repository types — so an exact
   TADIR census closes it before any unit is declared unused or the scope complete.
4. The orchestrator clusters compilation/logical units, maps extension touchpoints and classifies
   every DDIC change by database impact (PATTERNS §15).
5. `sap-unused-code` supplies removal evidence where SQL/runtime data is available.
6. `sap-clean-core-atc` classifies current evidence without treating unknown as D.
7. `explain-abap-code` documents intent for every non-trivial non-A unit.
8. The local curated knowledge index supplies bounded rules and page provenance.
9. `aem-model.json` derives the target domain and records matched signals or blocking conflicts.
10. Live SAP release state and official documentation confirm the specific successor or extension
   point.
11. The decision matrix selects an action and the runtime resolver expands every nested dispatch.
    The output is editable and read-only.

## Side-by-side Level A sequence

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontSize':'13px','primaryColor':'#EBF0F0','primaryTextColor':'#0F1518','primaryBorderColor':'#5B7275','lineColor':'#5B7275','edgeLabelBackground':'#FFFFFF'},'flowchart':{'curve':'basis','nodeSpacing':34,'rankSpacing':46}}}%%
flowchart TD
    A["Approved AEM side-by-side candidate"] --> B["modernize-abap-side-by-side-core"]
    B --> C{"Released ERP boundary"}
    C -->|Existing API/event| D["Consume contract"]
    C -->|Custom RAP| E["sap-abap-cds plus researched RAP branch"]
    C -->|Wrapper B/C| X["Composite A+B or A+C, not pure A"]
    D --> O{"Data ownership"}
    E --> O
    O -->|S/4 or none| S["No CAP persistence generation"]
    O -->|CAP or replicated| P["modernize-abap-cap-schema"]
    S --> V["modernize-abap-cap-service when required"]
    P --> V
    V --> U{"UI target"}
    U -->|CAP Fiori Elements| FE["scaffold-cap-fiori-elements"]
    U -->|Freestyle UI5| UI5["modernize-ui5-app"]
    U -->|None or external| T["generate-cap-cds-test"]
    FE --> T
    UI5 --> T
    T --> R{"Runtime"}
    R -->|CF| CF["MTA and CF delivery"]
    R -->|Kyma| K["deploy-cap-to-kyma"]
    CF --> Q["Parity, operations and ERP retirement proof"]
    K --> Q
    Q -->|S/4 tables retired| RT["ddic_database_handoff with retention approval"]

    classDef decision fill:#FFFFFF,stroke:#0B5D5D,stroke-width:1.5px,color:#0F1518
    classDef skill fill:#DDEBEA,stroke:#0B5D5D,stroke-width:1px,color:#08302F
    classDef gather fill:#F4F6F6,stroke:#8C9C9F,stroke-width:1px,color:#243033
    classDef caution fill:#F6E0D9,stroke:#9B3520,stroke-width:1px,color:#4A180C
    classDef proof fill:#EBF0F0,stroke:#5B7275,stroke-width:1.5px,color:#1B2426
    classDef human fill:#FAEFD6,stroke:#86660F,stroke-width:1.5px,color:#3D2F05

    class C,O,U,R decision
    class B,E,P,V,FE,UI5,T,K skill
    class A,D,S,CF gather
    class X caution
    class Q proof
    class RT human
```

ABAP CDS and CAP CDS may both appear only for `cdsTarget=dual_boundary`: ABAP CDS/RAP exposes the
released S/4 boundary; CAP CDS models CAP-owned or replicated state. They never model the same
ownership accidentally.

## Execution sequence

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontSize':'13px','primaryColor':'#EBF0F0','primaryTextColor':'#0F1518','primaryBorderColor':'#5B7275','lineColor':'#5B7275','edgeLabelBackground':'#FFFFFF'},'flowchart':{'curve':'basis','nodeSpacing':32,'rankSpacing':50}}}%%
flowchart LR
    A["Approved unit"] --> B["Mirror and as-found documentation"]
    B --> T["Transport scope check"]
    T --> K{"DDIC changes?"}
    K -->|None| C{"Deterministic findings?"}
    K -->|No database adjustment| DD["adjust_ddic_in_place"]
    K -->|Adjustment, gap or unknown| DH["ddic_database_handoff until the target is verified"]
    DD --> C
    DH --> C
    C -->|Yes| D["migrate-custom-code"]
    C -->|No| E["Action executor"]
    D --> E
    E --> F["Candidate lint and syntax"]
    F -->|Fail| STOP["Proposal only / ResearchRequired"]
    F -->|Pass| I["Concrete diff approval"]
    I -->|Reject| STOP
    I -->|Accept| G["ARC-1 write and activation"]
    G --> H["ATC and tests"]
    H -->|Regression| R["Rollback from version baseline"]
    H -->|Pass| J["Reclassify and update plan"]

    classDef gather fill:#F4F6F6,stroke:#8C9C9F,stroke-width:1px,color:#243033
    classDef decision fill:#FFFFFF,stroke:#0B5D5D,stroke-width:1.5px,color:#0F1518
    classDef arc1 fill:#DDEBEA,stroke:#0B5D5D,stroke-width:1px,color:#08302F
    classDef human fill:#FAEFD6,stroke:#86660F,stroke-width:1.5px,color:#3D2F05
    classDef stop fill:#F6E0D9,stroke:#9B3520,stroke-width:1.5px,color:#4A180C
    classDef proof fill:#EBF0F0,stroke:#5B7275,stroke-width:1.5px,color:#1B2426

    class A,B gather
    class C,K decision
    class T,D,E,G,DD arc1
    class I,DH human
    class STOP,R stop
    class F,H,J proof
```

Deterministic SAP quick fixes may reuse one explicit approval scoped to package and transport. They
still pass syntax, activation, ATC and tests. Mechanical transformations without an SAP proposal,
and every generated redesign, require concrete diff approval.

## DDIC adjustment sequence

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontSize':'13px','primaryColor':'#EBF0F0','primaryTextColor':'#0F1518','primaryBorderColor':'#5B7275','lineColor':'#5B7275','edgeLabelBackground':'#FFFFFF'},'flowchart':{'curve':'basis','nodeSpacing':32,'rankSpacing':46}}}%%
flowchart TD
    A["Unit with DDIC changes"] --> B["As-found definitions, include/append tree, complete where-used"]
    B --> C{"Database impact, worst class of the unit"}
    C -->|no_db_change or add_columns| E["adjust_ddic_in_place"]
    C -->|db_adjustment| H["ddic_database_handoff"]
    C -->|capability_gap| H
    C -->|unknown| H
    E --> E1["Create, change metadata, change sources, activate together"]
    H --> H1["Database plan per system, retention approval, owners"]
    H1 --> H2["Owner changes the object and schedules every import"]
    E1 --> V["Target definition re-read and verified"]
    H2 --> V
    V --> Q["ATC over the consumers"]
    Q --> W["Unit code writes continue"]

    classDef gather fill:#F4F6F6,stroke:#8C9C9F,stroke-width:1px,color:#243033
    classDef decision fill:#FFFFFF,stroke:#0B5D5D,stroke-width:1.5px,color:#0F1518
    classDef arc1 fill:#DDEBEA,stroke:#0B5D5D,stroke-width:1px,color:#08302F
    classDef human fill:#FAEFD6,stroke:#86660F,stroke-width:1.5px,color:#3D2F05
    classDef proof fill:#EBF0F0,stroke:#5B7275,stroke-width:1.5px,color:#1B2426

    class A,B gather
    class C decision
    class E,E1,W arc1
    class H,H1,H2 human
    class V,Q proof
```

The class comes from PATTERNS §15 and never from the data in development: every transport import
adjusts the table again, and converts it when the change requires it. `ddicContract` in
`chain.json` gives each `ddicDbImpact` value exactly one route. Code that uses the changed
definitions is written only after the target definition is verified, whichever route it took.

## Action routing

| Action | Primary executor | Important boundary |
|---|---|---|
| `replace_with_standard` | Human/SAP configuration plus ARC-1 retirement | Parity approval before deletion |
| `replace_with_key_user_extensibility` | Key User owner, manual SAP app handoff | ARC-1 provides evidence; it does not automate key-user apps |
| `rewrite_on_stack_abap_cloud` | ARC-1 plus ABAP/RAP skills | Level A can remain embedded in S/4HANA |
| `rewrite_side_by_side_btp_abap` | Source ARC-1 evidence plus a distinct target ARC-1 connection | BTP ABAP Environment is side-by-side; target package/language and remote released boundary are mandatory |
| `release_api` | ARC-1 | Use the live supported contract, then reclassify consumers |
| `create_or_use_wrapper` | ARC-1 plus human exception governance | Wrapper package/component is separate; report composite level |
| `extract_to_side_by_side_cf` | Common side-by-side contract, conditional CAP/CDS/UI/test chain, CF packaging | Old ERP code retires only after parity and operations proof |
| `extract_to_side_by_side_kyma` | Same common CAP chain plus official CAP Kyma/Helm workflow | Requires a concrete Kubernetes need and cluster/registry delivery approval |
| `hybrid_extension` | Composite on-stack and CF/Kyma executors (`sideBySideRuntime` picks the extraction) | Record responsibility and transaction boundaries |
| `no_action` | Documentation only | Retain proven Level A; governance baseline still records it |
| `migrate_custom_code` | ARC-1 deterministic quick-fix loop | One explicit package/transport approval; syntax, activation, ATC, tests remain mandatory |
| `keep_at_level_b` | Documentation/governance | Private/on-prem only; Level B needs no informational ATC exemption |
| `remove_unused` | ARC-1 after evidence and owner approval | Final references check immediately before delete |
| `adjust_ddic_in_place` | ARC-1 after the DDIC classification | Only `no_db_change` and `add_columns`; DDIC objects are never written through a parent's generic write |
| `ddic_database_handoff` | Developer plus Basis or DBA, manual | Database plan per system and retention approval; the unit's writes wait for the verified target definition |
| `research_required` | Read-only research | Never converted to D without evidence; never set again for a fact an inherited assessment proves with its source |

## Wrapper workflow

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontSize':'13px','primaryColor':'#EBF0F0','primaryTextColor':'#0F1518','primaryBorderColor':'#5B7275','lineColor':'#5B7275','edgeLabelBackground':'#FFFFFF'},'flowchart':{'curve':'basis','nodeSpacing':34,'rankSpacing':46}}}%%
flowchart TD
    N["No released successor"] --> L{"Landscape permits managed B/C debt?"}
    L -->|No| X["Redesign, side-by-side or ResearchRequired"]
    L -->|Yes| API{"Classic documented API available?"}
    API -->|Yes| B["Isolated wrapper Level B"]
    API -->|No, approved exception| C["Isolated wrapper Level C"]
    B --> W["Release wrapper API"]
    C --> W
    W --> CON["Rewrite ABAP Cloud consumer"]
    CON --> O["Outcome: consumer A plus wrapper B/C"]
    O --> G["Tests, SKTD, owner, expiry and successor watch"]

    classDef gather fill:#F4F6F6,stroke:#8C9C9F,stroke-width:1px,color:#243033
    classDef decision fill:#FFFFFF,stroke:#0B5D5D,stroke-width:1.5px,color:#0F1518
    classDef debtB fill:#FAEFD6,stroke:#86660F,stroke-width:1.5px,color:#3D2F05
    classDef debtC fill:#F6E0D9,stroke:#9B3520,stroke-width:1.5px,color:#4A180C
    classDef arc1 fill:#DDEBEA,stroke:#0B5D5D,stroke-width:1px,color:#08302F
    classDef proof fill:#EBF0F0,stroke:#5B7275,stroke-width:1.5px,color:#1B2426

    class N gather
    class L,API decision
    class B debtB
    class C,X debtC
    class W,CON arc1
    class O,G proof
```

Never place the wrapper in the ABAP Cloud software component. Do not wrap SAP GUI technology,
uncontrolled commits/rollbacks or an API whose semantics cannot be stabilized.

## Release upgrade sequence

Upgrade mode, read-only, around a release upgrade of SAP S/4HANA Private Edition or on-premise
(`chain.json` `upgradeContract`, PATTERNS §16):

1. Record `--upgrade-from`, `--upgrade-to` and `--upgrade-phase`. The two releases must differ.
2. **Before** (SUM still ahead), on the development system at the source release:
   - collect `upgradeEffortDriver` per unit: business modifications from the modification inventory,
     implicit enhancement implementations, internal objects the SAP object changelog reports as
     changed incompatibly for the target release, internal objects without changelog evidence;
   - only when the `nova-spau` extension is loaded: take the business modifications from
     `Custom_NovaSpauModifications` (read-only `SMODILOG` inventory with the R1–R6 class per object);
     without it, use the other inventory sources and leave the class unset;
   - resolve every unit with `runtime/resolve-plan.mjs`; record `successorAvailableInSource` when the
     decision relies on a successor;
   - run `runtime/resolve-upgrade.mjs --units <file>`: the units come back ranked, with their
     decision and `phaseFit` (`before`, or `after` when the successor exists only in the target);
   - plan the before-upgrade waves from the ranked list: retirement, standard replacement,
     modifications moved to extension points, changes valid on both releases.
3. **After** (SUM done, SPDD/SPAU closed), on the development system at the target release.
   While SPAU is still open, and only when the `nova-spau` extension is loaded, `Custom_NovaSpauModifications`
   gives the person working in SPAU a read-only class per object (conflict first; reset candidate only
   with proof); the decisions stay in SPAU, SE95 and SNOTE. Once SPAU is closed:
   - confirm the release with `system_probe` and `read_system` (`targetReleaseConfirmed`);
   - for every unit at B, C or D: `read_dependencies`, `read_api_state` on every SAP touchpoint,
     `atc_batch_assessment` with the Clean Core variant confirmed by `atc_variants`; record
     `releasedSuccessor`, `releasedExtensionPoint`, `classicApiAvailable`, `deterministicFindingsOnly`
     and `upgradeEvidenceComplete`;
   - run `runtime/resolve-upgrade.mjs --units <file>` and keep the result file
     (`kind: clean-core-upgrade-assessment`, `counts.reread`, `riseToA`, `riseToB`, `stay`);
   - a person approves proposals per unit; approved units enter after-upgrade waves and are planned
     there with `plan` mode.
4. Exit code 2 (`research_required`) means the input is not an upgrade, the landscape has no
   customer-run upgrade, or the target release is not proven: fix the evidence, never import it.

## Governance loop

| Control | Frequency | Output |
|---|---|---|
| ATC assessment | Per plan and after every unit | current classification and regression delta; `atc_batch_assessment` for multi-object units |
| Development/transport ATC gate | Every changed transport | `atc_ci_gate` over the package tree: `fail` against the `failOnSeverity` threshold under the governed variant |
| Package unit-test gate | Every changed transport | `unittest_ci_gate`: ABAP Unit over the package tree, incomplete runs fail |
| Wrapper successor watch | Every SAP upgrade/release review | replace/retain decision and retirement date |
| Upgrade re-assessment | After every release upgrade (`upgrade --upgrade-phase after`) | units at B, C, D that can rise to A or B, with evidence and effort band |
| Exception expiry | Monthly or release cycle | renew, remediate or close |
| Unused-code refresh | Quarterly | removal candidates and Unused Code Share |
| KPI review | Release or quarterly | Clean Core Share, Technical Debt Score, Unused Code Share, Business Modifications |

## Acceptance checklist

- The plan records business need, landscape, target domain and source evidence.
- The selected action exists in `chain.json` and all operation IDs exist in `action-catalog.json`.
- The ATC variants in use were confirmed with `atc_variants`, not assumed or probed with a full run,
  and every ATC result relied on reports `variantSource` `requested` or `systemDefault` and
  `complete: true`.
- The inventory's completeness state is recorded: a package listing alone is never a complete scope.
- Units that expose an interface carry `integrationLevel` beside `extensibilityLevel`, never merged.
- Fan-in figures come from `total` (`usageCount`/`summary` for usages/impact); a `truncated` result is
  recorded as degraded evidence rather than reported as a complete consumer list.
- The transport scope was checked before the first write, not after it.
- Every DDIC change carries its PATTERNS §15 class. `db_adjustment`, `capability_gap` and `unknown`
  went to `ddic_database_handoff`, and no DDIC object was written outside `adjust_ddic_in_place`.
- No DDIC class was derived from the data in development, and every deleted table or field carries a
  retention approval.
- Requests with `add_columns` changes were released with the ALTER TABLE noted for each import.
- Manual Key User branches contain owner, implementation app/tool and acceptance criteria.
- Every write is inside ARC-1 package, transport and authorization gates.
- Every generated diff has explicit approval.
- Every changed unit has syntax, activation, ATC and applicable test evidence.
- Every `embedded_abap_cloud_on_stack` Level A unit proves its ABAP Cloud target package, object language
  version and released touchpoints; missing metadata blocks the A classification.
- Every `side_by_side_btp_abap` unit proves a distinct target connection, ABAP Cloud target package,
  object language version, released remote ERP boundary and side-by-side lifecycle evidence.
- Every side-by-side Level A unit has the complete side-by-side decision contract. Schema, service,
  UI and runtime skills match its facts; no unresolved `501`/migration TODO remains.
- `dataOwnership=s4|none` never dispatches `modernize-abap-cap-schema`; CAP Fiori Elements and
  freestyle UI5 are never dispatched together.
- Composite wrapper debt and retirement triggers remain visible in governance output.
- `sap-transport-review` passes before release.
