// Public extension API types (@experimental — may break in any release; gated by `apiVersion`).
// See docs/research/2026-06-17-extension-framework-spec.md §2.

import type { ZodTypeAny } from 'zod';
import type { ReadOnlyAdtClient } from './read-only-client.js';

export type { ReadOnlyAdtClient } from './read-only-client.js';

import type { OperationTypeCode } from '../adt/safety.js';
import type { Scope } from '../authz/policy.js';
import type { ToolResult } from '../registry/tool-registry.js';
import type { SafeHttpClient } from '../server/safe-http-client.js';

export type { SafeHttpClient, Scope, ToolResult };

/**
 * Named, privileged operations a plugin can invoke (e.g. executing a class or report). Each op is
 * gated server-side; calling one when its gate is closed throws `AdtSafetyError`. SAP may represent
 * execution errors as text in an HTTP 200 response; these operations return that text verbatim.
 */
export interface PluginRunOps {
  /**
   * Run an ABAP **console class** (one implementing `IF_OO_ADT_CLASSRUN`) and return its console
   * output (`out->write( … )`) as plain text. Wraps `POST /sap/bc/adt/oo/classrun/{class}`.
   *
   * Gated (all must hold): the server opt-in `SAP_ALLOW_PLUGIN_EXECUTE=true`, `SAP_ALLOW_WRITES=true`
   * (executing ABAP is a mutation vector), and the calling tool must declare `write` scope. SAP-side
   * the user still needs execute authorization. The class name is validated (no path injection).
   */
  classRun(className: string): Promise<string>;

  /**
   * Run an active executable ABAP **report** (`PROG`) and return its classic list output as plain
   * text. Wraps `POST /sap/bc/adt/programs/programrun/{program}`. Runtime selection parameters and
   * variants are not supported by this ADT endpoint.
   *
   * Gated identically to {@link classRun}: `SAP_ALLOW_PLUGIN_EXECUTE=true`,
   * `SAP_ALLOW_WRITES=true`, and a `write`-scoped tool. The program name is validated.
   */
  programRun(programName: string): Promise<string>;
}

/**
 * Read-only views of the server's write ceiling (ADR-0016). They let an extension that writes through
 * its OWN SAP service (non-ADT path, so core cannot see the object) apply the same
 * `SAP_ALLOWED_PACKAGES` and `SAP_ALLOWED_TRANSPORTS` rules core applies to ADT writes. They check
 * only and grant nothing; refusals carry a generic message that does not reveal the allowlists. An
 * undecidable case (package hierarchy lookup failed) always throws, never answers "not allowed".
 */
export interface PluginGates {
  /** Refuse unless `SAP_ALLOWED_PACKAGES` allows writes into `pkg` (subtree rules resolved against
   *  SAP, fail-closed). Mirrors the core package gate for ADT writes. */
  checkObjectPackage(pkg: string): Promise<void>;
  /** `true`/`false` only on an explicit decision of `SAP_ALLOWED_PACKAGES`; throws `AdtSafetyError`
   *  when it cannot decide (e.g. hierarchy lookup failed). Use it to assert a package is NOT writable. */
  isObjectPackageAllowed(pkg: string): Promise<boolean>;
  /** Refuse unless `SAP_ALLOWED_TRANSPORTS` (empty = any) allows `transport`. */
  checkTransportRequest(transport: string): void;
  /** Refuse unless the server allows transport mutations (`SAP_ALLOW_WRITES` and
   *  `SAP_ALLOW_TRANSPORT_WRITES`), as `SAPTransport` create/release need. Call it before creating a
   *  request or recording objects in one through a non-ADT service. */
  checkTransportWrite(): void;
}

/** One table read through core's TABLE_QUERY path (ADR-0016). */
export interface PluginTableQuery {
  /** Columns to select (at least one; no `SELECT *`). */
  columns: string[];
  /** AND-combined conditions with core's TABLE_QUERY operators (e.g. `=`, `IN`, `STARTS_WITH`). */
  where?: Array<{ field: string; op: string; value?: string }>;
  /** Row cap (core clamps it). */
  maxRows?: number;
}

/**
 * Table reads for `data`-scoped extension tools (ADR-0016). Available only when the admin sets
 * `SAP_ALLOW_PLUGIN_DATA_READ=true`; each call also needs `SAP_ALLOW_DATA_PREVIEW=true`, passes
 * `SAP_BLOCKED_DATA_SOURCES` and the data-result limits exactly like `SAPQuery TABLE_QUERY`, and
 * throws `AdtSafetyError` when a gate is closed. No free SQL.
 */
export interface PluginDataReader {
  tableQuery(table: string, query: PluginTableQuery): Promise<{ columns: string[]; rows: Record<string, string>[] }>;
}

/** Minimal structured logger handed to plugins (stderr only — never `console.log`). */
export interface PluginLogger {
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
}

/** Per-call context a plugin tool receives. Built fresh per request (never bound at registration). */
export interface ToolContext {
  readonly client: ReadOnlyAdtClient; // high-level reads only — `.http`/`.safety` blocked at runtime too
  readonly http: SafeHttpClient; // the ONLY low-level HTTP path — gated. GET/HEAD always; POST/PUT/DELETE
  // to NON-ADT (OData/ICF) paths only when the admin sets SAP_ALLOW_PLUGIN_RAW_WRITES (+ allowWrites + write scope).
  readonly run: PluginRunOps; // named privileged ops (classRun/programRun) — each gated server-side
  /** Package/transport checks against the server ceiling (ADR-0016). Optional only for test doubles
   *  and older hosts: an extension that writes must refuse when it is absent. */
  readonly gates?: PluginGates;
  /** Gated table reads (ADR-0016). Optional only for test doubles and older hosts. */
  readonly data?: PluginDataReader;
  readonly logger: PluginLogger;
  readonly authInfo?: { userName?: string; scopes: string[]; clientId?: string };
  readonly requestId: string;
  // Optional, capability-detected (PR5) — present only when the client supports the capability:
  /** Ask the user for input mid-tool (elicitation). `requestedSchema` defaults to a confirm. */
  readonly elicit?: (message: string, requestedSchema?: Record<string, unknown>) => Promise<ElicitOutcome>;
  /** Send a client-visible progress/log line (distinct from the stderr `logger`). */
  readonly notify?: (level: 'info' | 'warning' | 'error', message: string) => Promise<void>;
  /** Ask the LLM a sub-question (sampling). Returns the text answer. */
  readonly sampling?: (systemPrompt: string, userMessage: string, maxTokens?: number) => Promise<string>;
}

/** The outcome of `ctx.elicit` — the MCP elicitation result. */
export interface ElicitOutcome {
  action: 'accept' | 'decline' | 'cancel';
  content?: Record<string, unknown>;
}

/** A plugin tool definition (code tier). Named to avoid colliding with the internal MCP ToolDefinition. */
export interface PluginToolDefinition {
  readonly name: `Custom_${string}`;
  readonly description: string;
  readonly schema: ZodTypeAny; // input validation; converted to JSON Schema for tools/list (PR3)
  readonly policy: { scope: Scope; opType: OperationTypeCode };
  /** System-type visibility, enforced in `tools/list`: a non-`all` tool is hidden when the resolved
   *  system type is known and differs (e.g. `btp` tool on an on-prem system). Default `all`. */
  readonly availableOn?: 'all' | 'onprem' | 'btp';
  /** Tables this tool may read through `ctx.data` (ADR-0016). Enforced by the host on every call;
   *  a tool that declares none cannot read any table. */
  readonly dataTables?: readonly string[];
  handler(args: unknown, ctx: ToolContext): Promise<ToolResult>;
}

/** The default export shape of an `ARC1_PLUGINS` code plugin. */
export interface Plugin {
  readonly name: string;
  readonly version: string;
  readonly apiVersion: number;
  readonly tools: PluginToolDefinition[];
  readonly manifests?: string[];
}
