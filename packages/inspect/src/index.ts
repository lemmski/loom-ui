/**
 * `@loom-ui/inspect` — Versioned JSON schemas, live reactive graph inspector,
 * causal slice & explain queries, and bounded privacy-first trace capture.
 *
 * Browser-safe entrypoint: contains zero Node built-ins or compiler runtime imports.
 */

export { attachInspector } from "./inspector.js";
export { TraceRingBuffer, type SequencedRecord } from "./ring-buffer.js";
export {
  DEFAULT_VALUE_PREVIEW_MAX_LENGTH,
  formatValuePreview,
  getValueType,
  type ValueTypeTag,
} from "./value-format.js";
export {
  LOOM_INSPECT_SCHEMA_CONTRACT,
  LOOM_INSPECT_SCHEMA_VERSION,
  type CausalSliceReport,
  type DiagnosticsReport,
  type ExplainOrigin,
  type ExplainOriginKind,
  type ExplainQueryOptions,
  type ExplainReport,
  type ExplainStep,
  type ExplainStepOutcome,
  type GraphQueryOptions,
  type GraphSnapshot,
  type InspectBridgeErrorResponse,
  type InspectBridgeRequest,
  type InspectBridgeResponse,
  type InspectBridgeSuccessResponse,
  type InspectCommand,
  type InspectEdge,
  type InspectEdgeKind,
  type InspectNode,
  type InspectNodeKind,
  type InspectNodeStatus,
  type InspectorOptions,
  type InspectorStatusReport,
  type InspectRequest,
  type InspectResponseData,
  type InspectSchemaCommandContract,
  type LoomInspector,
  type SliceDirection,
  type SliceQueryOptions,
  type StaticCheckFramework,
  type StaticCheckReport,
  type StaticCheckSummary,
  type TraceEvent,
  type TraceEventKind,
  type TraceQueryOptions,
  type TraceReport,
} from "./schemas.js";
