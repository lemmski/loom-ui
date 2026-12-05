/**
 * Versioned JSON response types and runtime schema contracts for `@loom-ui/inspect`.
 *
 * All responses carry `schemaVersion: "1.0.0"` matching `docs/semantics.md` §7.
 * This module contains zero Node built-ins or compiler runtime imports so it is
 * completely safe to import in browser bundles (dev mode only).
 */

import type { LoomDiagnostic, SourceLocation } from "@loom-ui/core";
import type { DevNodeKind, RuntimeStats } from "@loom-ui/core/internal";
import type { CompiledBindingRecord, CompiledTemplateRecord } from "@loom-ui/compiler";
import type { SolidAnalyzedNodeRecord } from "@loom-ui/solid/analyzer";
import type { ValueTypeTag } from "./value-format.js";

export const LOOM_INSPECT_SCHEMA_VERSION = "1.0.0" as const;

export type InspectNodeKind = DevNodeKind;
export type InspectNodeStatus = "active" | "disposed";

/**
 * A node tracked in the live reactive/DOM inspection graph.
 *
 * Identity model (`docs/semantics.md` §7.3):
 * - `runtimeId` is unique per mounted instance within a process/page session (`sig#1`, `dom#6`, etc.).
 * - `compilerId` is deterministic across builds (`c:<relPath>:<symbol>:<kind>:<ordinal>`) and may be
 *   shared by multiple mounted instances of the same component.
 */
export interface InspectNode {
  runtimeId: string;
  compilerId?: string;
  name?: string;
  kind: InspectNodeKind;
  status: InspectNodeStatus;
  location?: SourceLocation;
  ownerId?: string;
  staticDeps?: string[];
  /** For `dom` nodes: binding category (e.g. `text`, `prop`, `attr`, `bindValue`, `event`, `show`, `for`). */
  bindingKind?: string;
  /** For `resource` nodes: latest status (`idle` | `pending` | `success` | `error`). */
  resourceStatus?: string;
  /** Coarse JS value type tag (never raw values when `captureValues: false`). */
  valueType?: ValueTypeTag;
  /** Bounded sanitized value preview, present ONLY when `captureValues: true`. */
  valuePreview?: string;
  /** Number of observed mutations, evaluations, runs, DOM updates, or transitions. */
  updateCount: number;
  createdAtSeq: number;
  lastUpdatedSeq?: number;
  disposedAtSeq?: number;
}

/**
 * Edge kinds and direction semantics:
 * - `"depends"`: `{ from: observerId, to: dependencyId }` — `from` depends on `to` (downstream -> upstream).
 * - `"binds"`: `{ from: consumerOrDomId, to: sourceOrEffectId }` — `from` binds/is driven by `to` (downstream -> upstream).
 * - `"owns"`: `{ from: parentOwnerId, to: childNodeId }` — `from` owns lifecycle of `to`.
 */
export type InspectEdgeKind = "depends" | "owns" | "binds";

export interface InspectEdge {
  from: string;
  to: string;
  kind: InspectEdgeKind;
}

export type TraceEventKind =
  | "action"
  | "batch:start"
  | "batch:end"
  | "signal:write"
  | "computed:eval"
  | "effect:run"
  | "dom:update"
  | "resource:state"
  | "node:create"
  | "node:dispose"
  | "diagnostic";

/**
 * A structured entry in the bounded inspector trace ring buffer.
 *
 * Privacy guarantee: When `captureValues === false` (default), raw state values are NEVER stored;
 * only `valueType` / `prevValueType` type tags are recorded. `valuePreview` / `prevValuePreview`
 * are only populated when `captureValues === true`.
 */
export interface TraceEvent {
  seq: number;
  timestamp: number;
  kind: TraceEventKind;
  nodeId?: string;
  nodeName?: string;
  compilerId?: string;
  nodeKind?: InspectNodeKind;
  batchId?: number;
  batchDepth?: number;
  triggerEventSeq?: number;
  origin?: string;
  changed?: boolean;
  earlyCutoff?: boolean;
  runCount?: number;
  addedDeps?: string[];
  removedDeps?: string[];
  bindingKind?: string;
  eventName?: string;
  resourceStatus?: string;
  requestId?: number;
  diagnosticCode?: string;
  diagnosticSeverity?: "error" | "warning" | "info";
  errorMessage?: string;
  detail?: string;
  /** Safe coarse JS value type tag (never contains raw values). */
  valueType?: ValueTypeTag;
  prevValueType?: ValueTypeTag;
  /** Bounded preview string, populated ONLY when `captureValues: true`. */
  valuePreview?: string;
  prevValuePreview?: string;
}

export type StaticCheckFramework = "loom" | "solid" | "auto";

export interface StaticCheckSummary {
  errors: number;
  warnings: number;
  info: number;
}

export interface StaticCheckReport {
  schemaVersion: typeof LOOM_INSPECT_SCHEMA_VERSION;
  command: "check";
  framework?: StaticCheckFramework;
  filesChecked: number;
  summary: StaticCheckSummary;
  diagnostics: LoomDiagnostic[];
  bindings: Array<CompiledBindingRecord | SolidAnalyzedNodeRecord>;
  templates: CompiledTemplateRecord[];
}

export interface GraphSnapshot {
  schemaVersion: typeof LOOM_INSPECT_SCHEMA_VERSION;
  command: "graph";
  timestamp: number;
  stats: RuntimeStats;
  nodes: InspectNode[];
  edges: InspectEdge[];
}

export type SliceDirection = "upstream" | "downstream" | "both";

export interface CausalSliceReport {
  schemaVersion: typeof LOOM_INSPECT_SCHEMA_VERSION;
  command: "slice";
  target: string;
  resolvedTargets: string[];
  direction: SliceDirection;
  depth: number;
  nodes: InspectNode[];
  edges: InspectEdge[];
}

export type ExplainOriginKind =
  | "dom-event"
  | "batch"
  | "signal-write"
  | "resource"
  | "initial"
  | "unknown";

export interface ExplainOrigin {
  kind: ExplainOriginKind;
  eventSeq: number | null;
  batchId?: number;
  nodeId?: string;
  nodeName?: string;
  compilerId?: string;
  eventName?: string;
  label: string;
}

export type ExplainStepOutcome =
  | "changed"
  | "unchanged-cutoff"
  | "executed"
  | "updated"
  | "error"
  | "transitioned"
  | "started"
  | "ended";

export interface ExplainStep {
  seq: number;
  kind: TraceEventKind;
  nodeId?: string;
  nodeName?: string;
  compilerId?: string;
  nodeKind?: InspectNodeKind;
  outcome?: ExplainStepOutcome;
  addedDeps?: string[];
  removedDeps?: string[];
  valueType?: ValueTypeTag;
  valuePreview?: string;
  detail: string;
}

export interface ExplainReport {
  schemaVersion: typeof LOOM_INSPECT_SCHEMA_VERSION;
  command: "explain";
  target: InspectNode | null;
  eventSeq: number | null;
  origin: ExplainOrigin;
  chain: ExplainStep[];
  summary: string;
  unknownReasons?: string[];
}

export interface TraceReport {
  schemaVersion: typeof LOOM_INSPECT_SCHEMA_VERSION;
  command: "trace";
  captureValues: boolean;
  maxTraceEvents: number;
  totalEvents: number;
  droppedEvents: number;
  events: TraceEvent[];
}

export interface DiagnosticsReport {
  schemaVersion: typeof LOOM_INSPECT_SCHEMA_VERSION;
  command: "diagnostics";
  diagnostics: LoomDiagnostic[];
}

export interface InspectorStatusReport {
  schemaVersion: typeof LOOM_INSPECT_SCHEMA_VERSION;
  command: "status";
  connected: boolean;
  attached: boolean;
  captureValues: boolean;
  maxTraceEvents: number;
  totalEvents: number;
  droppedEvents: number;
  diagnosticCount: number;
  stats: RuntimeStats;
  /** Populated when queried from the Vite dev server bridge. */
  bridge?: string;
  dev?: boolean;
  connectedClients?: number;
  pendingRequests?: number;
  timeoutMs?: number;
}

export type InspectCommand =
  | "status"
  | "graph"
  | "slice"
  | "explain"
  | "trace"
  | "diagnostics";

export interface InspectRequest {
  cmd: InspectCommand;
  params?: Record<string, unknown>;
}

export interface InspectBridgeRequest extends InspectRequest {
  id: string;
}

export type InspectResponseData =
  | InspectorStatusReport
  | GraphSnapshot
  | CausalSliceReport
  | ExplainReport
  | TraceReport
  | DiagnosticsReport;

export interface InspectBridgeSuccessResponse {
  id: string;
  ok: true;
  data: InspectResponseData;
}

export interface InspectBridgeErrorResponse {
  id: string;
  ok: false;
  error: string;
}

export type InspectBridgeResponse =
  | InspectBridgeSuccessResponse
  | InspectBridgeErrorResponse;

export interface InspectorOptions {
  /** Maximum number of trace events retained in the ring buffer. Default: `500`. */
  maxTraceEvents?: number;
  /** Whether to record bounded string previews of signal/computed/DOM values. Default: `false`. */
  captureValues?: boolean;
  /** Whether to expose the inspector handle on `globalThis.__LOOM_INSPECT__`. Default: `true`. */
  exposeGlobal?: boolean;
}

export interface GraphQueryOptions {
  includeDisposed?: boolean;
}

export interface SliceQueryOptions {
  node: string;
  direction?: SliceDirection;
  depth?: number;
  includeDisposed?: boolean;
}

export interface ExplainQueryOptions {
  node: string;
  event?: number;
}

export interface TraceQueryOptions {
  limit?: number;
  sinceSeq?: number;
}

export interface LoomInspector {
  readonly schemaVersion: typeof LOOM_INSPECT_SCHEMA_VERSION;
  readonly attached: boolean;
  readonly captureValues: boolean;
  readonly maxTraceEvents: number;
  status(): InspectorStatusReport;
  graph(options?: GraphQueryOptions): GraphSnapshot;
  slice(options: SliceQueryOptions): CausalSliceReport;
  explain(options: ExplainQueryOptions): ExplainReport;
  trace(options?: TraceQueryOptions): TraceReport;
  diagnostics(): DiagnosticsReport;
  clearTrace(): void;
  clearDiagnostics(): void;
  handleRequest(request: InspectRequest): InspectResponseData;
  detach(): void;
}

export interface InspectSchemaCommandContract {
  readonly command: string;
  readonly requiredFields: readonly string[];
  readonly description: string;
}

/**
 * Runtime contract description of all `@loom-ui/inspect` versioned JSON responses.
 */
export const LOOM_INSPECT_SCHEMA_CONTRACT = {
  schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
  edgeDirections: {
    depends: "from (observer) -> to (dependency)",
    binds: "from (consumer or dom binding) -> to (source signal, binding, or driving effect)",
    owns: "from (parent owner) -> to (owned child node)",
  },
  privacyDefault: {
    captureValues: false,
    defaultMaxTraceEvents: 500,
    note: "Raw state values are never stored unless captureValues is explicitly true; only coarse JS typeof tags are recorded by default.",
  },
  commands: {
    check: {
      command: "check",
      requiredFields: [
        "schemaVersion",
        "command",
        "filesChecked",
        "summary",
        "diagnostics",
        "bindings",
        "templates",
      ],
      description: "Offline static compiler check across TypeScript/TSX/JSX source files.",
    },
    status: {
      command: "status",
      requiredFields: [
        "schemaVersion",
        "command",
        "connected",
        "attached",
        "captureValues",
        "maxTraceEvents",
        "totalEvents",
        "droppedEvents",
        "diagnosticCount",
        "stats",
      ],
      description: "Inspector attachment, trace buffer, and bridge connection status.",
    },
    graph: {
      command: "graph",
      requiredFields: ["schemaVersion", "command", "timestamp", "stats", "nodes", "edges"],
      description: "Full reactive and DOM binding graph snapshot.",
    },
    slice: {
      command: "slice",
      requiredFields: [
        "schemaVersion",
        "command",
        "target",
        "resolvedTargets",
        "direction",
        "depth",
        "nodes",
        "edges",
      ],
      description: "Minimal causal subgraph centered on a target runtimeId, compilerId, or name.",
    },
    explain: {
      command: "explain",
      requiredFields: [
        "schemaVersion",
        "command",
        "target",
        "eventSeq",
        "origin",
        "chain",
        "summary",
      ],
      description:
        "Ordered causal chain explaining why a target node updated (or honestly reporting unknown origin when untracked or evicted).",
    },
    trace: {
      command: "trace",
      requiredFields: [
        "schemaVersion",
        "command",
        "captureValues",
        "maxTraceEvents",
        "totalEvents",
        "droppedEvents",
        "events",
      ],
      description: "Bounded ring-buffer trace of reactive, DOM, resource, and diagnostic events.",
    },
    diagnostics: {
      command: "diagnostics",
      requiredFields: ["schemaVersion", "command", "diagnostics"],
      description: "Structured runtime diagnostics recorded while the inspector is attached.",
    },
  } satisfies Record<string, InspectSchemaCommandContract>,
} as const;
