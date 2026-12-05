#!/usr/bin/env node
/** Validate the Clean Core decision contract, ARC-1 examples, and skill coverage. */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import Ajv from 'ajv';
import {
  resolveCleanCorePlan,
  resolveDecision,
  resolveDispatches,
  resolveExecutionPlan,
  resolveUpgradeAssessment,
} from '../resolve-clean-core-decision.mjs';
import { GraphSyncError, KNOWLEDGE_DIR as GRAPH_KNOWLEDGE_DIR, fileState, loadManifest } from './sync-clean-core-graph.mjs';

const SKILLS_DIR = 'skills';
const CLEAN_CORE_DIR = join(SKILLS_DIR, 'sap-erp-clean-core-refactor');
const CHAIN_JSON = join(CLEAN_CORE_DIR, 'chain.json');
const AEM_MODEL = join(CLEAN_CORE_DIR, 'aem-model.json');
const RUNTIME_RESOLVER = join(CLEAN_CORE_DIR, 'runtime', 'resolve-clean-core.mjs');
const RUNTIME_CLI = join(CLEAN_CORE_DIR, 'runtime', 'resolve-plan.mjs');
const ACTION_CATALOG = join(CLEAN_CORE_DIR, 'action-catalog.json');
const DECISION_SCENARIOS = join(CLEAN_CORE_DIR, 'decision-scenarios.json');
const KNOWLEDGE_RULES = join(CLEAN_CORE_DIR, 'knowledge', 'clean-core-extensibility', 'decision-rules.json');
const CURATED_GRAPH = join(
  CLEAN_CORE_DIR,
  'knowledge',
  'clean-core-extensibility',
  'graphify-out',
  'graph.curated.json',
);
const TOOL_COVERAGE = join('scripts', 'ci', 'clean-core-tool-coverage.json');
const DECISION_MATRIX = join(CLEAN_CORE_DIR, 'DECISION_MATRIX.md');
const README = join(CLEAN_CORE_DIR, 'README.md');
const WORKFLOW = join(CLEAN_CORE_DIR, 'WORKFLOW.md');
const SKILL_MD = join(CLEAN_CORE_DIR, 'SKILL.md');
const PATTERNS_MD = join(CLEAN_CORE_DIR, 'PATTERNS.md');
const UPGRADE_CLI = join(CLEAN_CORE_DIR, 'runtime', 'resolve-upgrade.mjs');
const TOOL_FIXTURES = 'tests/fixtures/tool-definitions';
const errors = [];

function fail(message) {
  errors.push(message);
}

function readText(file) {
  return readFileSync(file, 'utf8');
}

function readJson(file) {
  try {
    return JSON.parse(readText(file));
  } catch (error) {
    fail(`${file} is not valid JSON: ${error.message}`);
    return undefined;
  }
}

// A tool-definition fixture is normally an array of tools, but single-tool snapshots (such as the
// live-relations SAPNavigate variant) are stored as one bare definition object.
function readToolFixture(file) {
  const json = readJson(file);
  if (Array.isArray(json)) return json;
  if (json && typeof json === 'object' && typeof json.name === 'string') return [json];
  if (json !== undefined) fail(`${file} is neither a tool-definition array nor a single tool definition`);
  return [];
}

function walkMarkdown(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) out.push(...walkMarkdown(path));
    else if (name.endsWith('.md')) out.push(path);
  }
  return out;
}

function localSkillNames() {
  return readdirSync(SKILLS_DIR)
    .map((name) => join(SKILLS_DIR, name, 'SKILL.md'))
    .filter((path) => existsSync(path))
    .map((path) => basename(dirname(path)))
    .sort();
}

function unique(values) {
  return [...new Set(values)];
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

for (const required of [
  CHAIN_JSON,
  AEM_MODEL,
  RUNTIME_RESOLVER,
  RUNTIME_CLI,
  UPGRADE_CLI,
  ACTION_CATALOG,
  DECISION_SCENARIOS,
  KNOWLEDGE_RULES,
  DECISION_MATRIX,
  README,
  WORKFLOW,
  SKILL_MD,
]) {
  if (!existsSync(required)) fail(`${required} is missing`);
}

const chain = existsSync(CHAIN_JSON) ? readJson(CHAIN_JSON) : undefined;
const aemModel = existsSync(AEM_MODEL) ? readJson(AEM_MODEL) : undefined;
const catalog = existsSync(ACTION_CATALOG) ? readJson(ACTION_CATALOG) : undefined;
const scenarios = existsSync(DECISION_SCENARIOS) ? readJson(DECISION_SCENARIOS) : undefined;
const knowledge = existsSync(KNOWLEDGE_RULES) ? readJson(KNOWLEDGE_RULES) : undefined;
// The graph is downloaded at build from the pin in UPSTREAM.json (scripts/ci/sync-clean-core-graph.mjs):
// validate the pin, require every pinned file at its pinned bytes, then check the graph contract below.
try {
  const upstream = loadManifest();
  if (!upstream) fail(`${join(GRAPH_KNOWLEDGE_DIR, 'UPSTREAM.json')} is missing: the Clean Core graph has no pinned source`);
  for (const file of upstream?.files ?? []) {
    const state = fileState(file);
    if (state !== 'ok') {
      fail(
        `${join(GRAPH_KNOWLEDGE_DIR, file.target)} is ${state === 'missing' ? 'missing' : 'not the pinned version'}; ` +
          'run `npm run clean-core:graph-sync` (it downloads and sha256-verifies the pinned graph)',
      );
    }
  }
} catch (error) {
  if (!(error instanceof GraphSyncError)) throw error;
  fail(error.message);
}
const curatedGraph = existsSync(CURATED_GRAPH) ? readJson(CURATED_GRAPH) : undefined;

if (chain) {
  if (chain.version !== 2) fail(`chain.json version must be 2, got ${JSON.stringify(chain.version)}`);
  if (chain.orchestrator !== 'sap-erp-clean-core-refactor') fail('chain.json has the wrong orchestrator');
  if (chain.aemModel !== basename(AEM_MODEL)) fail(`chain.json must reference ${basename(AEM_MODEL)}`);
  for (const mode of ['discover', 'estimate', 'plan', 'execute', 'govern']) {
    if (!chain.modes?.includes(mode)) fail(`chain.json modes[] is missing ${mode}`);
  }

  const actions = chain.actions && typeof chain.actions === 'object' ? chain.actions : {};
  const gates = chain.gateCatalog && typeof chain.gateCatalog === 'object' ? chain.gateCatalog : {};
  const decisions = Array.isArray(chain.decisions) ? chain.decisions : [];
  const dispatches = Array.isArray(chain.specializedDispatches) ? chain.specializedDispatches : [];
  const actionNames = new Set(Object.keys(actions));
  const gateNames = new Set(Object.keys(gates));
  const operationNames = new Set(Object.keys(catalog?.operations ?? {}));
  const decisionIds = decisions.map((decision) => decision.id);
  const precedences = decisions.map((decision) => decision.precedence);
  const allowedSources = new Set(['A', 'B', 'C', 'D', 'Unknown']);
  const allowedTargets = new Set(['A', 'B', 'A+B', 'A+C', 'Removed', 'ArchitectureDependent', 'ResearchRequired']);
  const allowedDomains = new Set(chain.targetDomains ?? []);

  if (!gates.abap_cloud_target_proven) fail('chain.json needs the abap_cloud_target_proven gate');
  if (!actions.rewrite_on_stack_abap_cloud?.gates?.includes('abap_cloud_target_proven')) {
    fail('rewrite_on_stack_abap_cloud must require abap_cloud_target_proven');
  }
  const onStackDecision = decisions.find((decision) => decision.id === 'ON_STACK_LEVEL_A');
  const onStackFacts = new Set((onStackDecision?.conditions ?? []).map((condition) => condition.fact));
  for (const fact of ['landscape', 'abapCloudTargetPackageApproved', 'abapCloudLanguageVersionProven']) {
    if (!onStackFacts.has(fact)) fail(`ON_STACK_LEVEL_A must require ${fact}`);
  }
  if (chain.landscapes?.btp_abap_environment?.allowedDomains?.includes('embedded_abap_cloud_on_stack')) {
    fail('BTP ABAP Environment cannot be classified as embedded on-stack ABAP Cloud');
  }
  if (!decisions.some((decision) => decision.id === 'SIDE_BY_SIDE_BTP_ABAP')) {
    fail('chain.json is missing SIDE_BY_SIDE_BTP_ABAP');
  }

  if (new Set(decisionIds).size !== decisionIds.length) fail('chain.json has duplicate decision ids');
  if (new Set(precedences).size !== precedences.length) fail('chain.json has duplicate decision precedence values');

  for (const [name, gate] of Object.entries(gates)) {
    if (!['must', 'should'].includes(gate.severity)) fail(`gate ${name} has invalid severity`);
    if (!gate.executor || !gate.fallback) fail(`gate ${name} needs executor and fallback`);
  }

  const allowedExecutions = new Set([
    'read_only',
    'hybrid',
    'manual_handoff',
    'arc1_guarded',
    'arc1_target_guarded',
    'arc1_guarded_composite',
    'documented_exception',
    'delegated_guarded',
    'composite',
    'may_only',
  ]);
  for (const [name, action] of Object.entries(actions)) {
    if (!action.execution) fail(`action ${name} needs execution`);
    else if (!allowedExecutions.has(action.execution)) {
      fail(`action ${name} has unknown execution ${action.execution} (writeBlocked semantics hinge on this vocabulary)`);
    }
    if (!Array.isArray(action.localSkills)) fail(`action ${name} needs localSkills[]`);
    if (!Array.isArray(action.gates) || action.gates.length === 0) fail(`action ${name} needs non-empty gates[]`);
    if (!Array.isArray(action.operationIds)) fail(`action ${name} needs operationIds[]`);
    if (action.externalSkills !== undefined && !Array.isArray(action.externalSkills)) {
      fail(`action ${name} externalSkills must be an array`);
    }
    for (const gate of action.gates ?? []) if (!gateNames.has(gate)) fail(`action ${name} references unknown gate ${gate}`);
    for (const operation of action.operationIds ?? []) {
      if (!operationNames.has(operation)) fail(`action ${name} references unknown operation ${operation}`);
    }
    for (const [phase, phaseGates] of Object.entries(action.gatePhases ?? {})) {
      if (!Array.isArray(phaseGates) || phaseGates.length === 0) fail(`action ${name} gate phase ${phase} needs gates[]`);
      for (const gate of phaseGates ?? []) {
        if (!gateNames.has(gate)) fail(`action ${name} gate phase ${phase} references unknown gate ${gate}`);
        if (!action.gates.includes(gate)) fail(`action ${name} gate phase ${phase} omits ${gate} from action gates[]`);
      }
    }
  }

  // Gate-to-operation closure: a MUST gate whose executor is arc-1 needs the ARC-1 operation that
  // can prove it, in a position where it actually can. syntax_clean must run before the first
  // source-bearing write; transport_scoped before the first mutation; atc_no_regression and
  // tests_green after the last source-bearing write, or they only prove the pre-change state.
  // Operations that carry no ABAP source (create_wrapper_package) and proposal-only calls
  // (quickfix_apply, scaffold_rap_handlers) are deliberately not source writes.
  const SOURCE_WRITE_OPS = new Set([
    'write_update',
    'edit_method',
    'edit_unit',
    'batch_create_objects',
    'create_wrapper_class',
  ]);
  // DDIC metadata writes (DOMA/DTEL) carry no source, so no syntax check precedes them, but they
  // change what every consumer compiles against: they are mutations, and a proof that must follow
  // the last write must follow them too.
  const DEFINITION_WRITE_OPS = new Set(['write_ddic_metadata']);
  const MUTATING_OPS = new Set([
    ...SOURCE_WRITE_OPS,
    ...DEFINITION_WRITE_OPS,
    'delete_object',
    'create_wrapper_package',
    'release_api',
    'write_governance_document',
  ]);
  const GATE_OPERATIONS = {
    syntax_clean: { proofs: ['syntax_check'], position: 'before_source_write' },
    transport_scoped: { proofs: ['transport_check'], position: 'before_mutation' },
    atc_no_regression: { proofs: ['atc_assessment', 'atc_batch_assessment'], position: 'after_source_write' },
    tests_green: { proofs: ['run_unit_tests'], position: 'after_source_write' },
    ddic_target_state_verified: { proofs: ['read_source'], position: 'after_source_write' },
  };
  for (const [name, action] of Object.entries(actions)) {
    const operations = action.operationIds ?? [];
    if (!operations.length) continue;
    const firstSourceWrite = operations.findIndex((operation) => SOURCE_WRITE_OPS.has(operation));
    const firstMutation = operations.findIndex((operation) => MUTATING_OPS.has(operation));
    let lastWrite = -1;
    operations.forEach((operation, index) => {
      if (SOURCE_WRITE_OPS.has(operation) || DEFINITION_WRITE_OPS.has(operation)) lastWrite = index;
    });
    for (const [gate, { proofs, position }] of Object.entries(GATE_OPERATIONS)) {
      if (!action.gates?.includes(gate)) continue;
      const label = proofs.join(' or ');
      const at = operations.flatMap((candidate, index) => (proofs.includes(candidate) ? [index] : []));
      if (!at.length) {
        fail(`action ${name} requires gate ${gate} but never runs ${label}`);
        continue;
      }
      if (position === 'before_source_write' && firstSourceWrite >= 0 && !at.some((index) => index < firstSourceWrite)) {
        fail(`action ${name}: ${label} must run before ${operations[firstSourceWrite]} to satisfy ${gate}`);
      }
      if (position === 'before_mutation' && firstMutation >= 0 && !at.some((index) => index < firstMutation)) {
        fail(`action ${name}: ${label} must run before ${operations[firstMutation]} to satisfy ${gate}`);
      }
      if (position === 'after_source_write' && lastWrite >= 0 && !at.some((index) => index > lastWrite)) {
        fail(`action ${name}: ${label} must run after ${operations[lastWrite]} to satisfy ${gate}`);
      }
    }
  }

  // Optimistic concurrency: a write that replaces existing source must carry the sourceHash of a
  // read_editable_source taken earlier in the same sequence, or a change another developer saved
  // between the read and the approved write is silently overwritten. TABL/structure sources are
  // the one exception ARC-1 cannot guard, so the DDIC action may update without it.
  const HASH_GUARDED_WRITE_OPS = new Set(['write_update', 'edit_method', 'edit_unit']);
  for (const [name, action] of Object.entries(actions)) {
    if (name === chain.ddicContract?.executableAction) continue;
    const operations = action.operationIds ?? [];
    const firstGuardedWrite = operations.findIndex((operation) => HASH_GUARDED_WRITE_OPS.has(operation));
    if (firstGuardedWrite < 0) continue;
    const read = operations.indexOf('read_editable_source');
    if (read < 0 || read > firstGuardedWrite) {
      fail(`action ${name}: read_editable_source must run before ${operations[firstGuardedWrite]} to guard the source`);
    }
  }
  for (const id of ['edit_method', 'edit_unit']) {
    if (!catalog?.operations?.[id]?.requiredInputs?.includes('expectedSourceHash')) {
      fail(`operation ${id} must require expectedSourceHash`);
    }
  }
  if (!catalog?.operations?.write_update?.conditionalInputs?.expectedSourceHash) {
    fail('operation write_update must state when expectedSourceHash is required (conditionalInputs)');
  }

  // Catalog closure: an operation no action runs rots silently. Session-scope operations are driven
  // by the protocol rather than by a per-unit action sequence: SKILL.md pre-flight, govern-mode
  // package gates, operator transport handling, and discovery-gated evidence that a mandatory
  // sequence cannot rely on (read_relations exists only in single-target standard mode when the
  // system advertises it).
  const SESSION_SCOPE_OPERATIONS = new Set([
    'system_probe',
    'read_system',
    'atc_variants',
    // Persisted/central ATC results and the developer-scenario remote run depend on the landscape
    // (central check system, run series, checked-system configuration); no per-unit sequence may require them.
    'atc_central_results',
    'atc_central_result_findings',
    'atc_remote_assessment',
    'atc_ci_gate',
    'unittest_ci_gate',
    'read_relations',
    'format_candidate',
    'transport_diff',
    'transport_create',
    'transport_release',
  ]);
  const operationsUsedByActions = new Set(Object.values(actions).flatMap((action) => action.operationIds ?? []));
  for (const operation of operationNames) {
    if (!operationsUsedByActions.has(operation) && !SESSION_SCOPE_OPERATIONS.has(operation)) {
      fail(`operation ${operation} is used by no action — wire it into an action or declare it session-scope`);
    }
  }

  for (const decision of decisions) {
    if (!decision.id) fail('decision without id in chain.json');
    if (!Number.isInteger(decision.precedence)) fail(`decision ${decision.id} needs integer precedence`);
    if (!actionNames.has(decision.action)) fail(`decision ${decision.id} references unknown action ${decision.action}`);
    if (!Array.isArray(decision.sourceLevels) || decision.sourceLevels.length === 0) {
      fail(`decision ${decision.id} needs non-empty sourceLevels[]`);
    }
    for (const source of decision.sourceLevels ?? []) {
      if (!allowedSources.has(source)) fail(`decision ${decision.id} has invalid source level ${source}`);
    }
    if (!allowedTargets.has(decision.targetLevel)) fail(`decision ${decision.id} has invalid target level ${decision.targetLevel}`);
    if (!allowedDomains.has(decision.targetDomain)) fail(`decision ${decision.id} has invalid target domain ${decision.targetDomain}`);
    if (!decision.trigger) fail(`decision ${decision.id} needs a trigger`);
    if (!Array.isArray(decision.conditions) || decision.conditions.length === 0) {
      fail(`decision ${decision.id} needs conditions[]`);
    }
    for (const condition of decision.conditions ?? []) {
      const supported =
        condition.always === true ||
        (typeof condition.fact === 'string' &&
          (Object.hasOwn(condition, 'equals') || Object.hasOwn(condition, 'notEquals') || Array.isArray(condition.in)));
      if (!supported) fail(`decision ${decision.id} has unsupported condition ${JSON.stringify(condition)}`);
    }
    if (!Array.isArray(decision.evidenceRequired) || decision.evidenceRequired.length === 0) {
      fail(`decision ${decision.id} needs evidenceRequired[]`);
    }
  }

  for (const dispatch of dispatches) {
    const parents = Array.isArray(dispatch.parentActions) ? dispatch.parentActions : [];
    if (dispatch.mode !== undefined && dispatch.mode !== 'mayOnly') {
      fail(`dispatch ${dispatch.condition} has unknown mode ${dispatch.mode}`);
    }
    if (dispatch.mode === 'mayOnly' && parents.length) fail(`MAY-only dispatch ${dispatch.condition} cannot have parents`);
    if (dispatch.mode !== 'mayOnly' && !parents.length) fail(`dispatch ${dispatch.condition} needs parentActions[]`);
    for (const parent of parents) if (!actionNames.has(parent)) fail(`dispatch ${dispatch.condition} has unknown parent ${parent}`);
    if (!actionNames.has(dispatch.action)) fail(`dispatch ${dispatch.condition} has unknown action ${dispatch.action}`);
    if (!Array.isArray(dispatch.conditions) || dispatch.conditions.length === 0) {
      fail(`dispatch ${dispatch.condition} needs structured conditions[]`);
    }
    for (const condition of dispatch.conditions ?? []) {
      const supported =
        condition.always === true ||
        (typeof condition.fact === 'string' &&
          (Object.hasOwn(condition, 'equals') || Object.hasOwn(condition, 'notEquals') || Array.isArray(condition.in)));
      if (!supported) fail(`dispatch ${dispatch.condition} has unsupported condition ${JSON.stringify(condition)}`);
    }
  }

  // DDIC contract: the executable and the handoff dispatch must partition the database-impact
  // vocabulary exactly. A value covered by neither would let a DDIC change fall through to a
  // parent's generic write; a value covered by both would run a conversion automatically. Every
  // parent that may execute a DDIC change must also be able to hand one off.
  const ddic = chain.ddicContract;
  if (!ddic || typeof ddic !== 'object') {
    fail('chain.json needs a ddicContract that partitions DDIC changes by database impact');
  } else {
    const factCatalogEntries = chain.decisionFactCatalog ?? {};
    const impactValues = factCatalogEntries[ddic.impactFact]?.type === 'enum' ? factCatalogEntries[ddic.impactFact].values : [];
    if (!impactValues.length) fail(`ddicContract.impactFact ${ddic.impactFact} must be an enum in decisionFactCatalog`);
    if (factCatalogEntries[ddic.changeFact]?.type !== 'boolean') {
      fail(`ddicContract.changeFact ${ddic.changeFact} must be a boolean in decisionFactCatalog`);
    }
    const executableImpacts = Array.isArray(ddic.executableImpacts) ? ddic.executableImpacts : [];
    const handoffImpacts = Array.isArray(ddic.handoffImpacts) ? ddic.handoffImpacts : [];
    for (const value of executableImpacts.filter((candidate) => handoffImpacts.includes(candidate))) {
      fail(`ddicContract makes ${ddic.impactFact}=${value} both executable and a handoff`);
    }
    for (const value of impactValues) {
      if (!executableImpacts.includes(value) && !handoffImpacts.includes(value)) {
        fail(`ddicContract leaves ${ddic.impactFact}=${value} without an executable or handoff route`);
      }
    }
    for (const value of [...executableImpacts, ...handoffImpacts]) {
      if (!impactValues.includes(value)) fail(`ddicContract names unknown ${ddic.impactFact} value ${value}`);
    }
    const sameValues = (left, right) => left.length === right.length && left.every((value) => right.includes(value));
    const routeTo = (actionName, impacts) => {
      const routes = dispatches.filter((dispatch) => dispatch.action === actionName && dispatch.mode !== 'mayOnly');
      if (routes.length !== 1) {
        fail(`ddicContract needs exactly one dispatch to ${actionName}, found ${routes.length}`);
        return undefined;
      }
      const conditions = routes[0].conditions ?? [];
      if (!conditions.some((condition) => condition.fact === ddic.changeFact && condition.equals === true)) {
        fail(`the dispatch to ${actionName} must require ${ddic.changeFact}=true`);
      }
      const impact = conditions.find((condition) => condition.fact === ddic.impactFact);
      if (!Array.isArray(impact?.in) || !sameValues(impact.in, impacts)) {
        fail(`the dispatch to ${actionName} must match ${ddic.impactFact} in ${JSON.stringify(impacts)} exactly`);
      }
      return routes[0];
    };
    const executableRoute = routeTo(ddic.executableAction, executableImpacts);
    const handoffRoute = routeTo(ddic.handoffAction, handoffImpacts);
    for (const parent of executableRoute?.parentActions ?? []) {
      if (handoffRoute && !(handoffRoute.parentActions ?? []).includes(parent)) {
        fail(`${parent} can execute a DDIC change but cannot hand one off; add it to the ${ddic.handoffAction} dispatch`);
      }
    }
    if (actions[ddic.handoffAction]?.execution !== 'manual_handoff') fail(`${ddic.handoffAction} must be a manual_handoff action`);
    for (const gate of ['ddic_change_classified', 'ddic_target_state_verified']) {
      if (!actions[ddic.executableAction]?.gates?.includes(gate)) fail(`${ddic.executableAction} must require ${gate}`);
    }
    for (const gate of ['ddic_database_plan_approved', 'ddic_target_state_verified']) {
      if (!actions[ddic.handoffAction]?.gates?.includes(gate)) fail(`${ddic.handoffAction} must require ${gate}`);
    }
  }

  // Fact-vocabulary closure: every condition fact must be documented in decisionFactCatalog,
  // and every catalog entry must actually be used by a decision, dispatch or the AEM model.
  const factCatalog = chain.decisionFactCatalog && typeof chain.decisionFactCatalog === 'object' ? chain.decisionFactCatalog : {};
  if (!Object.keys(factCatalog).length) fail('chain.json needs a decisionFactCatalog documenting every condition fact');
  const usedConditionFacts = new Set();
  for (const decision of decisions) {
    for (const condition of decision.conditions ?? []) if (condition.fact) usedConditionFacts.add(condition.fact);
  }
  for (const dispatch of dispatches) {
    for (const condition of dispatch.conditions ?? []) if (condition.fact) usedConditionFacts.add(condition.fact);
  }
  for (const fact of usedConditionFacts) {
    if (!factCatalog[fact]) fail(`condition fact ${fact} is missing from decisionFactCatalog`);
  }
  // The upgrade mode decides on its own rules (upgradeContract): their facts are condition facts too.
  const upgrade = chain.upgradeContract;
  for (const fact of [upgrade?.phaseFact, upgrade?.before?.driverFact, upgrade?.after?.unitEvidenceFact, upgrade?.after?.effortFact]) {
    if (fact) usedConditionFacts.add(fact);
  }
  for (const condition of [upgrade?.before?.deferWhen, ...(upgrade?.after?.requires ?? []), ...(upgrade?.after?.rules ?? []).flatMap((rule) => rule.conditions ?? [])]) {
    if (condition?.fact) usedConditionFacts.add(condition.fact);
  }
  for (const fact of usedConditionFacts) {
    if (!factCatalog[fact]) fail(`condition fact ${fact} is missing from decisionFactCatalog`);
  }
  const aemFactNames = new Set([
    ...Object.keys(aemModel?.requiredFacts ?? {}),
    ...Object.values(aemModel?.conditionalFacts ?? {}).flatMap((definitions) => Object.keys(definitions)),
  ]);
  for (const fact of Object.keys(factCatalog)) {
    if (!usedConditionFacts.has(fact) && !aemFactNames.has(fact)) {
      fail(`decisionFactCatalog entry ${fact} is used by no decision, dispatch or AEM fact — remove or wire it`);
    }
  }

  const sideBySideFacts = new Set(chain.sideBySideContract?.requiredDecisionFacts ?? []);
  for (const id of ['SIDE_BY_SIDE_BTP_ABAP', 'SIDE_BY_SIDE_CF', 'SIDE_BY_SIDE_KYMA']) {
    const decision = decisions.find((candidate) => candidate.id === id);
    if (!decision) {
      fail(`chain.json is missing ${id}`);
      continue;
    }
    const decisionFacts = new Set(decision.conditions.map((condition) => condition.fact));
    for (const fact of sideBySideFacts) {
      if (!decisionFacts.has(fact)) fail(`${id} must require side-by-side Level A fact ${fact}`);
    }
  }

  const matrix = existsSync(DECISION_MATRIX) ? readText(DECISION_MATRIX) : '';
  for (const id of decisionIds) if (!matrix.includes(`| ${id} |`)) fail(`${DECISION_MATRIX} is missing row ${id}`);
  for (const action of actionNames) if (!matrix.includes(`\`${action}\``)) fail(`${DECISION_MATRIX} does not mention ${action}`);

  const allSkills = localSkillNames();
  const coveredSkills = unique(Object.values(chain.skillCoverage ?? {}).flat());
  for (const skill of allSkills) if (!coveredSkills.includes(skill)) fail(`local skill ${skill} is not covered in skillCoverage`);
  for (const skill of coveredSkills) if (!allSkills.includes(skill)) fail(`skillCoverage references missing skill ${skill}`);
  for (const [actionName, action] of Object.entries(actions)) {
    for (const skill of action.localSkills ?? []) {
      if (!allSkills.includes(skill)) fail(`action ${actionName} references missing skill ${skill}`);
    }
  }
  if (!chain.skillCoverage?.mayOnly?.includes('generate-rap-service')) fail('generate-rap-service must remain MAY-only');
  for (const decision of decisions) {
    if ((actions[decision.action]?.localSkills ?? []).includes('generate-rap-service')) {
      fail(`generate-rap-service is used by decision ${decision.id}; it must remain MAY-only`);
    }
  }

  for (const [landscape, config] of Object.entries(chain.landscapes ?? {})) {
    if (!Array.isArray(config.allowedLevels) || !config.allowedLevels.length) fail(`landscape ${landscape} needs allowedLevels[]`);
    for (const domain of config.allowedDomains ?? []) {
      if (!allowedDomains.has(domain)) fail(`landscape ${landscape} references unknown domain ${domain}`);
    }
  }
}

if (aemModel && chain) {
  if (aemModel.version !== 1) fail('aem-model.json version must be 1');
  if (!Array.isArray(aemModel.sourcePages) || !aemModel.sourcePages.every(Number.isInteger)) {
    fail('aem-model.json needs integer sourcePages[]');
  }
  const allowedFactTypes = new Set(['boolean', 'string', 'stringArray', 'enum']);
  for (const [name, definition] of Object.entries(aemModel.requiredFacts ?? {})) {
    if (!allowedFactTypes.has(definition.type)) fail(`AEM fact ${name} has invalid type ${definition.type}`);
    if (definition.type === 'enum' && (!Array.isArray(definition.values) || !definition.values.length)) {
      fail(`AEM enum fact ${name} needs values[]`);
    }
  }
  for (const [domain, definitions] of Object.entries(aemModel.conditionalFacts ?? {})) {
    if (!chain.targetDomains.includes(domain)) fail(`AEM conditional facts reference unknown domain ${domain}`);
    for (const [name, definition] of Object.entries(definitions)) {
      if (!allowedFactTypes.has(definition.type)) {
        fail(`AEM conditional fact ${name} has invalid type ${definition.type}`);
      }
      if (definition.type === 'enum' && (!Array.isArray(definition.values) || !definition.values.length)) {
        fail(`AEM conditional enum fact ${name} needs values[]`);
      }
    }
  }
  const conditionGroups = [
    aemModel.keyUserSelector?.conditions,
    ...Object.values(aemModel.signals ?? {}).map((signals) =>
      signals.map(({ reason: _reason, ...condition }) => condition),
    ),
    ...(aemModel.sideBySideSelectors ?? []).map((selector) => selector.conditions),
  ];
  for (const conditions of conditionGroups) {
    for (const condition of conditions ?? []) {
      if (!aemModel.requiredFacts?.[condition.fact]) fail(`AEM condition references unknown fact ${condition.fact}`);
      const supported = Object.hasOwn(condition, 'equals') || Array.isArray(condition.in);
      if (!supported) fail(`AEM condition is unsupported: ${JSON.stringify(condition)}`);
    }
  }
  for (const selector of [aemModel.keyUserSelector, ...(aemModel.sideBySideSelectors ?? [])]) {
    if (!chain.targetDomains.includes(selector.domain)) {
      fail(`AEM selector references unknown domain ${selector.domain}`);
    }
  }
}

if (chain && scenarios) {
  if (scenarios.version !== 1) fail('decision-scenarios.json version must be 1');
  const ids = scenarios.scenarios?.map((scenario) => scenario.id) ?? [];
  if (new Set(ids).size !== ids.length) fail('decision-scenarios.json has duplicate scenario ids');
  const decisionIds = new Set(chain.decisions.map((decision) => decision.id));
  for (const scenario of scenarios.scenarios ?? []) {
    if (!scenario.facts || !scenario.expectedDecision) fail(`decision scenario ${scenario.id} is incomplete`);
    if (!decisionIds.has(scenario.expectedDecision)) fail(`decision scenario ${scenario.id} expects unknown decision ${scenario.expectedDecision}`);
    try {
      const actual = resolveDecision(chain, scenario.facts);
      if (actual?.id !== scenario.expectedDecision) {
        fail(`decision scenario ${scenario.id} expected ${scenario.expectedDecision}, got ${actual?.id ?? 'no match'}`);
      }
      if (Array.isArray(scenario.expectedDispatches) && actual) {
        const resolved = resolveDispatches(chain, actual.action, scenario.facts).map((dispatch) => dispatch.action);
        if (JSON.stringify(resolved) !== JSON.stringify(scenario.expectedDispatches)) {
          fail(
            `decision scenario ${scenario.id} expected dispatches ${JSON.stringify(scenario.expectedDispatches)}, got ${JSON.stringify(resolved)}`,
          );
        }
      }
      if (Array.isArray(scenario.expectedActionPlan) && actual) {
        const resolved = resolveExecutionPlan(chain, actual.action, scenario.facts).map((action) => action.action);
        if (JSON.stringify(resolved) !== JSON.stringify(scenario.expectedActionPlan)) {
          fail(
            `decision scenario ${scenario.id} expected action plan ${JSON.stringify(scenario.expectedActionPlan)}, got ${JSON.stringify(resolved)}`,
          );
        }
      }
    } catch (error) {
      fail(`decision scenario ${scenario.id} failed: ${error.message}`);
    }
  }
  for (const scenario of scenarios.runtimeScenarios ?? []) {
    if (!aemModel || !scenario.facts || !scenario.expectedDecision || !scenario.expectedAemStatus) {
      fail(`runtime decision scenario ${scenario.id} is incomplete`);
      continue;
    }
    try {
      const result = resolveCleanCorePlan(chain, aemModel, scenario.facts);
      if (result.aem.status !== scenario.expectedAemStatus) {
        fail(`runtime scenario ${scenario.id} expected AEM ${scenario.expectedAemStatus}, got ${result.aem.status}`);
      }
      if (scenario.expectedDomain && result.aem.selectedDomain !== scenario.expectedDomain) {
        fail(
          `runtime scenario ${scenario.id} expected domain ${scenario.expectedDomain}, got ${result.aem.selectedDomain}`,
        );
      }
      if (result.decision.id !== scenario.expectedDecision) {
        fail(`runtime scenario ${scenario.id} expected ${scenario.expectedDecision}, got ${result.decision.id}`);
      }
      if (Array.isArray(scenario.expectedActionPlan)) {
        const actions = result.actions.map((action) => action.action);
        if (JSON.stringify(actions) !== JSON.stringify(scenario.expectedActionPlan)) {
          fail(
            `runtime scenario ${scenario.id} expected action plan ${JSON.stringify(scenario.expectedActionPlan)}, got ${JSON.stringify(actions)}`,
          );
        }
      }
    } catch (error) {
      fail(`runtime decision scenario ${scenario.id} failed: ${error.message}`);
    }
  }

  // Replay coverage: every non-MAY-only specialized dispatch must be exercised by at least one
  // scenario, so a dispatch can never silently rot without a locking scenario.
  const coveredDispatchConditions = new Set();
  const collectCoverage = (facts, rootAction) => {
    try {
      for (const node of resolveExecutionPlan(chain, rootAction, facts)) {
        if (node.selectedBy && node.selectedBy !== 'decision') coveredDispatchConditions.add(node.selectedBy);
      }
    } catch {
      // scenario replay above already reported resolver failures
    }
  };
  for (const scenario of scenarios.scenarios ?? []) {
    const decision = resolveDecision(chain, scenario.facts);
    if (decision) collectCoverage(scenario.facts, decision.action);
  }
  for (const scenario of scenarios.runtimeScenarios ?? []) {
    if (!aemModel) break;
    try {
      const result = resolveCleanCorePlan(chain, aemModel, scenario.facts);
      for (const node of result.actions ?? []) {
        if (node.selectedBy && node.selectedBy !== 'decision') coveredDispatchConditions.add(node.selectedBy);
      }
    } catch {
      // already reported
    }
  }
  for (const dispatch of chain.specializedDispatches ?? []) {
    if (dispatch.mode === 'mayOnly') continue;
    if (!coveredDispatchConditions.has(dispatch.condition)) {
      fail(`specialized dispatch "${dispatch.condition}" is exercised by no decision/runtime scenario`);
    }
  }
}

// Upgrade mode (upgradeContract): the before ranking and the after re-assessment decide on data, so the data must be
// closed: read-only actions that exist, driver values equal to the catalog enum, proposals that only rise, a STAY
// fallback, effort bands that are PATTERNS §13 rows, and the target-level contract the resolver applies.
if (chain) {
  const upgrade = chain.upgradeContract;
  const facts = chain.decisionFactCatalog ?? {};
  if (!chain.modes?.includes('upgrade')) fail('chain.json modes[] is missing upgrade');
  if (!upgrade) fail('chain.json needs an upgradeContract for the upgrade mode');
  else {
    for (const phase of ['before', 'after']) {
      const action = chain.actions?.[upgrade[phase]?.action];
      if (!action) fail(`upgradeContract.${phase}.action ${upgrade[phase]?.action} is not an action`);
      else if (action.execution !== 'read_only') fail(`upgradeContract.${phase}.action must be read_only: proposals never write`);
    }
    if (JSON.stringify(facts[upgrade.phaseFact]?.values) !== JSON.stringify(['before', 'after'])) {
      fail(`upgradeContract.phaseFact ${upgrade.phaseFact} must be the enum [before, after]`);
    }
    const driverValues = facts[upgrade.before?.driverFact]?.values ?? [];
    const drivers = (upgrade.before?.drivers ?? []).map((driver) => driver.value);
    if (JSON.stringify([...driverValues].sort()) !== JSON.stringify([...drivers].sort())) {
      fail('upgradeContract.before.drivers must cover exactly the values of its driverFact');
    }
    const ranks = (upgrade.before?.drivers ?? []).map((driver) => driver.rank).filter((rank) => rank !== null);
    if (new Set(ranks).size !== ranks.length) fail('upgradeContract.before.drivers has duplicate ranks');
    const levelOrder = { A: 0, B: 1, C: 2, D: 3 };
    const rules = upgrade.after?.rules ?? [];
    if (rules.at(-1)?.proposal !== 'stay' || !rules.at(-1)?.conditions?.some((condition) => condition.always === true)) {
      fail('upgradeContract.after.rules must end with an unconditional stay rule');
    }
    for (const rule of rules) {
      if (!(upgrade.after.proposals ?? []).includes(rule.proposal)) fail(`upgrade rule ${rule.id} has unknown proposal ${rule.proposal}`);
      if (!Array.isArray(rule.evidenceRequired) || !rule.evidenceRequired.length) fail(`upgrade rule ${rule.id} needs evidenceRequired[]`);
      for (const level of rule.sourceLevels ?? []) {
        if (!(upgrade.after.sourceLevels ?? []).includes(level)) fail(`upgrade rule ${rule.id} re-reads level ${level} outside after.sourceLevels`);
        if (rule.proposal !== 'stay' && !(levelOrder[rule.proposal] < levelOrder[level])) {
          fail(`upgrade rule ${rule.id} proposes ${rule.proposal} from ${level}: a proposal only rises`);
        }
      }
      if (rule.proposal !== 'stay' && !rule.conditions?.some((condition) => condition.fact === upgrade.after.unitEvidenceFact && condition.equals === true)) {
        fail(`upgrade rule ${rule.id} must require ${upgrade.after.unitEvidenceFact}=true: no proposal without re-read evidence`);
      }
    }
    const patterns = existsSync(PATTERNS_MD) ? readText(PATTERNS_MD) : '';
    for (const [name, band] of Object.entries(upgrade.after?.effortBands ?? {})) {
      const row = new RegExp(`\\|\\s*${band.patternsRow}\\s*\\|\\s*${band.lowPd}-${band.highPd}\\s*\\|`);
      if (!row.test(patterns)) fail(`effort band ${name} (${band.lowPd}-${band.highPd}) is not the PATTERNS §13 row ${band.patternsRow}`);
    }
  }
  const target = chain.targetLevelContract;
  if (!target || JSON.stringify(target.values) !== JSON.stringify(['A', 'B'])) fail('chain.json needs targetLevelContract.values [A, B]');
}

if (chain && aemModel && scenarios) {
  for (const scenario of scenarios.upgradeScenarios ?? []) {
    try {
      const result = resolveUpgradeAssessment(chain, aemModel, scenario.input);
      if (result.status !== scenario.expectedStatus) {
        fail(`upgrade scenario ${scenario.id} expected status ${scenario.expectedStatus}, got ${result.status}`);
      }
      if (scenario.expectedCounts && JSON.stringify(result.counts) !== JSON.stringify(scenario.expectedCounts)) {
        fail(`upgrade scenario ${scenario.id} expected counts ${JSON.stringify(scenario.expectedCounts)}, got ${JSON.stringify(result.counts)}`);
      }
      if (scenario.expectedUnits) {
        const actual = result.units.map((unit) => `${unit.name}:${unit.proposal ?? `${unit.driver}/${unit.phaseFit}`}`);
        if (JSON.stringify(actual) !== JSON.stringify(scenario.expectedUnits)) {
          fail(`upgrade scenario ${scenario.id} expected units ${JSON.stringify(scenario.expectedUnits)}, got ${JSON.stringify(actual)}`);
        }
      }
    } catch (error) {
      fail(`upgrade scenario ${scenario.id} failed: ${error.message}`);
    }
  }
  for (const phase of ['before', 'after']) {
    if (!(scenarios.upgradeScenarios ?? []).some((scenario) => scenario.input?.upgrade?.phase === phase && scenario.expectedStatus === 'resolved')) {
      fail(`decision-scenarios.json needs a resolved upgrade scenario for the ${phase} phase`);
    }
  }
}

if (catalog) {
  if (catalog.version !== 1) fail('action-catalog.json version must be 1');
  const schemas = new Map();
  for (const file of readdirSync(TOOL_FIXTURES).filter((name) => name.endsWith('.json'))) {
    for (const tool of readToolFixture(join(TOOL_FIXTURES, file))) {
      const entries = schemas.get(tool.name) ?? [];
      entries.push({ file, schema: tool.inputSchema });
      schemas.set(tool.name, entries);
    }
  }
  const ajv = new Ajv({ allErrors: true, strict: false });
  for (const [id, operation] of Object.entries(catalog.operations ?? {})) {
    if (!operation.tool || !operation.exampleArgs) fail(`operation ${id} needs tool and exampleArgs`);
    if (!Array.isArray(operation.requiredInputs)) fail(`operation ${id} needs requiredInputs[]`);
    if (new Set(operation.requiredInputs ?? []).size !== (operation.requiredInputs ?? []).length) {
      fail(`operation ${id} has duplicate requiredInputs`);
    }
    for (const input of operation.requiredInputs ?? []) {
      if (!Object.hasOwn(operation.exampleArgs ?? {}, input)) {
        fail(`operation ${id} requires input ${input}, but exampleArgs has no matching property`);
      }
    }
    const candidates = schemas.get(operation.tool) ?? [];
    if (!candidates.length) {
      fail(`operation ${id} references unknown tool ${operation.tool}`);
      continue;
    }
    const valid = candidates.some(({ schema }) => ajv.validate(schema, operation.exampleArgs));
    if (!valid) {
      const details = candidates
        .map(({ file, schema }) => {
          ajv.validate(schema, operation.exampleArgs);
          return `${file}: ${ajv.errorsText(ajv.errors)}`;
        })
        .join(' | ');
      fail(`operation ${id} example does not match any ${operation.tool} schema: ${details}`);
    }
    if (
      operation.tool === 'SAPWrite' &&
      operation.exampleArgs?.action === 'create' &&
      ['SKTD', 'KTD'].includes(operation.exampleArgs?.type)
    ) {
      const supportedRefTypes = new Set([
        'BDEF/BAC',
        'BDEF/BAE',
        'BDEF/BAF',
        'BDEF/BAS',
        'BDEF/BDE',
        'BDEF/BDO',
        'BDEF/BSO',
        'BDEF/BVA',
        'DDLS/DF',
        'DEVC/K',
        'SRVB/SVB',
        'SRVD/SRV',
      ]);
      const refType = String(operation.exampleArgs.refObjectType ?? '').toUpperCase();
      const refName = String(operation.exampleArgs.refObjectName ?? operation.exampleArgs.name);
      if (!supportedRefTypes.has(refType)) fail(`operation ${id} has unsupported SKTD refObjectType ${refType || '(missing)'}`);
      if (String(operation.exampleArgs.name).toUpperCase() !== refName.toUpperCase()) {
        fail(`operation ${id} SKTD name must match refObjectName`);
      }
    }
  }
}

// Tool-surface coverage: every ARC-1 action is either used by a catalog operation or declared out of
// scope with a reason. This is what makes an upstream release that adds a capability fail loudly
// instead of leaving the chain quietly stale — and it fails on its own staleness too, so a pattern
// that no longer matches anything cannot sit here pretending to document something.
const coverage = existsSync(TOOL_COVERAGE) ? readJson(TOOL_COVERAGE) : undefined;
if (!existsSync(TOOL_COVERAGE)) fail(`${TOOL_COVERAGE} is missing`);
if (coverage && catalog) {
  if (coverage.version !== 1) fail(`${TOOL_COVERAGE} version must be 1`);
  const patterns = Object.entries(coverage.outOfScope ?? {});
  if (!patterns.length) fail(`${TOOL_COVERAGE} needs outOfScope entries`);

  const surface = new Map();
  for (const file of readdirSync(TOOL_FIXTURES).filter((name) => name.endsWith('.json'))) {
    for (const tool of readToolFixture(join(TOOL_FIXTURES, file))) {
      const actions = tool.inputSchema?.properties?.action?.enum;
      if (!Array.isArray(actions)) continue;
      const known = surface.get(tool.name) ?? new Set();
      for (const action of actions) known.add(action);
      surface.set(tool.name, known);
    }
  }

  const usedActions = new Set();
  for (const operation of Object.values(catalog.operations ?? {})) {
    if (operation.exampleArgs?.action) usedActions.add(`${operation.tool}.${operation.exampleArgs.action}`);
  }

  const matches = (pattern, key) =>
    pattern.endsWith('*') ? key.startsWith(pattern.slice(0, -1)) : pattern === key;
  const matchedPatterns = new Set();
  for (const [tool, actions] of surface) {
    for (const action of actions) {
      const key = `${tool}.${action}`;
      const pattern = patterns.find(([candidate]) => matches(candidate, key));
      if (usedActions.has(key)) {
        if (pattern) fail(`${TOOL_COVERAGE}: ${pattern[0]} declares ${key} out of scope, but the catalog uses it`);
        continue;
      }
      if (!pattern) {
        fail(
          `${key} is neither used by an action-catalog operation nor declared in ${TOOL_COVERAGE} — adopt it or record why the chain skips it`,
        );
        continue;
      }
      matchedPatterns.add(pattern[0]);
      if (!String(pattern[1] ?? '').trim()) fail(`${TOOL_COVERAGE}: ${pattern[0]} needs a reason`);
    }
  }
  for (const [pattern] of patterns) {
    if (!matchedPatterns.has(pattern)) {
      fail(`${TOOL_COVERAGE}: ${pattern} matches no unused action on the current tool surface — remove it`);
    }
  }
}

if (knowledge) {
  if (knowledge.version !== 1) fail('decision-rules.json version must be 1');
  const ids = (knowledge.rules ?? []).map((rule) => rule.id);
  if (new Set(ids).size !== ids.length) fail('decision-rules.json has duplicate ids');
  for (const rule of knowledge.rules ?? []) {
    if (!rule.statement || !Array.isArray(rule.topics) || !rule.topics.length) fail(`knowledge rule ${rule.id} is incomplete`);
    if (!Array.isArray(rule.sourcePages) || !rule.sourcePages.every(Number.isInteger)) {
      fail(`knowledge rule ${rule.id} needs integer sourcePages[]`);
    }
    if (!['authoritative', 'derived'].includes(rule.confidence)) fail(`knowledge rule ${rule.id} has invalid confidence`);
  }
}

if (curatedGraph) {
  if (curatedGraph.graph?.curation_version !== 1) fail('graph.curated.json curation_version must be 1');
  const nodeIds = new Set((curatedGraph.nodes ?? []).map((node) => node.id));
  const labels = new Set();
  const degree = new Map([...nodeIds].map((id) => [id, 0]));
  for (const node of curatedGraph.nodes ?? []) {
    const normalized = (node.norm_label ?? node.label ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (labels.has(normalized)) fail(`graph.curated.json has duplicate normalized label ${normalized}`);
    labels.add(normalized);
    for (const alias of node.alias_ids ?? []) {
      if (nodeIds.has(alias)) fail(`graph.curated.json alias ${alias} still exists as a node`);
    }
  }
  for (const link of curatedGraph.links ?? []) {
    if (!nodeIds.has(link.source) || !nodeIds.has(link.target)) {
      fail(`graph.curated.json link references a missing node: ${link.source} -> ${link.target}`);
      continue;
    }
    degree.set(link.source, (degree.get(link.source) ?? 0) + 1);
    degree.set(link.target, (degree.get(link.target) ?? 0) + 1);
  }
  for (const hyperedge of curatedGraph.hyperedges ?? []) {
    for (const id of hyperedge.nodes ?? []) {
      if (!nodeIds.has(id)) fail(`graph.curated.json hyperedge ${hyperedge.id} references missing node ${id}`);
      else degree.set(id, (degree.get(id) ?? 0) + 1);
    }
  }
  const isolates = [...degree].filter(([, count]) => count === 0).map(([id]) => id);
  if (isolates.length) fail(`graph.curated.json has zero-degree nodes: ${isolates.join(', ')}`);
}

const readme = existsSync(README) ? readText(README) : '';
for (const required of ['SKILL.md', 'WORKFLOW.md', 'DECISION_MATRIX.md', 'chain.json', 'aem-model.json', 'action-catalog.json', 'decision-scenarios.json', 'INTEGRATIONS.md', 'PATTERNS.md', 'SOURCES.md']) {
  if (readme && !readme.includes(required)) fail(`${README} should reference ${required}`);
}
for (const file of [WORKFLOW, SKILL_MD]) {
  if (!existsSync(file)) continue;
  const text = readText(file);
  for (const required of ['README.md', 'DECISION_MATRIX.md', 'chain.json', 'action-catalog.json']) {
    if (!text.includes(required)) fail(`${file} should reference ${required}`);
  }
}

if (existsSync(WORKFLOW)) {
  const workflow = readText(WORKFLOW);
  for (const required of [
    '## Operator quickstart',
    'SAP_ALLOW_WRITES=true',
    'SAP_ALLOWED_PACKAGES=',
    'abapLanguageVersion="cloudDevelopment"',
    'Approve decisions per logical unit',
  ]) {
    if (!workflow.includes(required)) fail(`${WORKFLOW} should include operator quickstart marker ${required}`);
  }
}
for (const file of [README, SKILL_MD]) {
  if (existsSync(file) && !readText(file).includes('WORKFLOW.md#operator-quickstart')) {
    fail(`${file} should link to the WORKFLOW operator quickstart`);
  }
}

for (const file of walkMarkdown(SKILLS_DIR)) {
  const text = readText(file);
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const loc = `${file}:${index + 1}`;
    if (/\/api-style-review|\/btp-destination-diagnose|\/abap-cloud-review|\/cap-deployment-checklist|\/btp-app-readiness-review/.test(line)) {
      fail(`${loc}: direct plugin slash command remains; capability-gate it`);
    }
    if (/sap_community_search\s*\(/.test(line) && !/only when exposed|when exposed/i.test(line)) {
      fail(`${loc}: sap_community_search must be capability-gated`);
    }
    if (/sap_discovery_center_search\s*\(/.test(line) && !/only when exposed|when exposed/i.test(line)) {
      fail(`${loc}: sap_discovery_center_search must be capability-gated`);
    }
  });
}

function extractSapCalls(text) {
  const calls = [];
  const regexp = /\b(SAP(?:Read|Search|Write|Activate|Navigate|Query|Transport|Git|Context|Lint|Diagnose|Manage))\s*\(/g;
  let match;
  while ((match = regexp.exec(text))) {
    const start = regexp.lastIndex;
    let depth = 1;
    let quote = null;
    let index = start;
    for (; index < text.length; index++) {
      const character = text[index];
      if (quote) {
        if (character === quote && text[index - 1] !== '\\') quote = null;
        continue;
      }
      if (character === '"' || character === "'") quote = character;
      else if (character === '(') depth++;
      else if (character === ')' && --depth === 0) break;
    }
    if (depth === 0) calls.push({ tool: match[1], args: text.slice(start, index), index: match.index });
  }
  return calls;
}

function hasArg(args, name) {
  return new RegExp(`\\b${name}\\s*=`).test(args);
}

for (const file of walkMarkdown(SKILLS_DIR)) {
  const text = readText(file);
  for (const call of extractSapCalls(text)) {
    const loc = `${file}:${lineOf(text, call.index)}`;
    const args = call.args;
    if (call.tool === 'SAPSearch' && /searchType\s*=\s*"tadir_lookup"/.test(args) && !hasArg(args, 'names')) {
      fail(`${loc}: tadir_lookup must pass names=[...]`);
    }
    if (call.tool === 'SAPDiagnose' && /action\s*=\s*"quickfix"/.test(args)) {
      for (const arg of ['type', 'name', 'source', 'line']) if (!hasArg(args, arg)) fail(`${loc}: quickfix missing ${arg}`);
    }
    if (call.tool === 'SAPDiagnose' && /action\s*=\s*"apply_quickfix"/.test(args)) {
      for (const arg of ['type', 'name', 'source', 'line', 'proposalUri', 'proposalUserContent']) {
        if (!hasArg(args, arg)) fail(`${loc}: apply_quickfix missing ${arg}`);
      }
    }
    if (call.tool === 'SAPDiagnose' && /action\s*=\s*"syntax"/.test(args)) {
      for (const arg of ['type', 'name', 'source']) if (!hasArg(args, arg)) fail(`${loc}: syntax missing ${arg}`);
    }
    if (call.tool === 'SAPTransport' && /action\s*=\s*"check"/.test(args)) {
      for (const arg of ['type', 'name', 'package']) if (!hasArg(args, arg)) fail(`${loc}: transport check missing ${arg}`);
    }
    if (call.tool === 'SAPTransport' && /action\s*=\s*"create"/.test(args) && !hasArg(args, 'package')) {
      fail(`${loc}: transport create missing package`);
    }
    // DOMA/DTEL/MSAG/SRVB/TTYP updates merge metadata fields into the stored object and carry no
    // source (ARC-1 isMetadataWriteType); every other update replaces the source.
    if (call.tool === 'SAPWrite' && /action\s*=\s*"update"/.test(args)) {
      const metadataUpdate = /type\s*=\s*"(DOMA|DTEL|MSAG|SRVB|TTYP)"/.test(args);
      for (const arg of metadataUpdate ? ['type', 'name'] : ['type', 'name', 'source']) {
        if (!hasArg(args, arg)) fail(`${loc}: SAPWrite update missing ${arg}`);
      }
    }
    if (call.tool === 'SAPRead' && /type\s*=\s*"VERSION_SOURCE"/.test(args) && !hasArg(args, 'versionUri')) {
      fail(`${loc}: VERSION_SOURCE missing versionUri`);
    }
    // ARC-1 caps references at 100 by default and reports the real count in "total". Fan-in is
    // decision evidence (CUSTOM_API_RELEASE) and an effort multiplier, so an implicit cap would
    // silently truncate it.
    if (call.tool === 'SAPNavigate' && /action\s*=\s*"references"/.test(args) && !hasArg(args, 'maxResults')) {
      fail(`${loc}: SAPNavigate(references) must pass maxResults — the default caps at 100 and truncates fan-in evidence`);
    }
    // A package listing defaults to 200 objects and never proves completeness. The chain builds its
    // logical-unit inventory from it, so its own instructions must lift the cap explicitly.
    // Scoped to the chain: delegated skills are governed by INTEGRATIONS.md, not patched upstream.
    if (
      file.startsWith(CLEAN_CORE_DIR) &&
      call.tool === 'SAPRead' &&
      /type\s*=\s*"DEVC"/.test(args) &&
      !hasArg(args, 'maxResults')
    ) {
      fail(`${loc}: SAPRead(type="DEVC") must pass maxResults — the default caps at 200 and truncates the inventory`);
    }
  }
}

// The Clean Core assessment (estimate mode) always proposes A or B, never C or D, except retirement; a doubt is
// `to_confirm`, the ATC/dataset disagreement is a `conflict` with both sources (NOVA product owner, 2026-12-04)
const ATC_SKILL_MD = join(SKILLS_DIR, 'sap-clean-core-atc', 'SKILL.md');
if (existsSync(SKILL_MD)) {
  const skill = readText(SKILL_MD);
  for (const required of ['## Assessment target', 'to_confirm', 'never C or D', 'field map', 'no SAPTransport call'])
    if (!skill.includes(required)) fail(`${SKILL_MD} assessment rule is missing «${required}»`);
}
if (existsSync(ATC_SKILL_MD)) {
  const atc = readText(ATC_SKILL_MD);
  for (const required of ['ABAP_CLEAN_CORE_DEVELOPMENT', 'conflict', '3627152', 'Simplification Item', 'syntax check of every D', 'only the Clean Core findings'])
    if (!atc.includes(required)) fail(`${ATC_SKILL_MD} is missing «${required}»`);
}

if (errors.length) {
  console.error(`check-clean-core-skills: ${errors.length} violation(s)\n`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log('check-clean-core-skills: OK');
