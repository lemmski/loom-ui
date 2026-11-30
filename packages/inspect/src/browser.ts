/**
 * Browser Dev Bridge for `@loom-ui/inspect` (exported via `@loom-ui/inspect/browser`).
 *
 * Applications MUST only import and call this inside a development-only guard:
 * ```ts
 * if (import.meta.env.DEV) {
 *   const { connectViteInspector } = await import("@loom-ui/inspect/browser");
 *   connectViteInspector({ hot: import.meta.hot });
 * }
 * ```
 * Production builds MUST NOT import `@loom-ui/inspect/browser` (`docs/semantics.md` §7.5).
 */

import { IS_DEV } from "@loom-ui/core/internal";
import { attachInspector } from "./inspector.js";
import type {
  InspectBridgeRequest,
  InspectBridgeResponse,
  InspectCommand,
  InspectorOptions,
  LoomInspector,
} from "./schemas.js";

export interface ViteHotContext {
  on(event: string, cb: (payload: unknown) => void): void;
  send(event: string, payload?: unknown): void;
  off?(event: string, cb: (payload: unknown) => void): void;
  dispose?(cb: (data: unknown) => void): void;
}

export interface ConnectViteInspectorOptions extends InspectorOptions {
  /** Vite's `import.meta.hot` context for relaying CLI inspection queries over HMR. */
  hot?: ViteHotContext;
}

export const VITE_INSPECT_REQ_EVENT = "loom:inspect:req" as const;
export const VITE_INSPECT_RES_EVENT = "loom:inspect:res" as const;

function isBridgeRequest(payload: unknown): payload is InspectBridgeRequest {
  if (payload === null || typeof payload !== "object") {
    return false;
  }
  const obj = payload as Record<string, unknown>;
  return typeof obj["id"] === "string" && typeof obj["cmd"] === "string";
}

/**
 * Attaches the Loom runtime inspector and connects it to Vite's HMR WebSocket bridge
 * (`loom:inspect:req` / `loom:inspect:res`) when `options.hot` is provided.
 */
export function connectViteInspector(options?: ConnectViteInspectorOptions): LoomInspector {
  const inspector = attachInspector(options);
  const hot = options?.hot;

  if (!IS_DEV || hot === undefined) {
    return inspector;
  }

  let disconnected = false;

  const onRequest = (payload: unknown): void => {
    if (disconnected || !inspector.attached) {
      return;
    }
    if (!isBridgeRequest(payload)) {
      return;
    }

    const reqId = payload.id;
    let response: InspectBridgeResponse;
    try {
      const data = inspector.handleRequest({
        cmd: payload.cmd as InspectCommand,
        ...(payload.params !== undefined ? { params: payload.params } : {}),
      });
      response = {
        id: reqId,
        ok: true,
        data,
      };
    } catch (err) {
      response = {
        id: reqId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    try {
      hot.send(VITE_INSPECT_RES_EVENT, response);
    } catch {
      // Never allow HMR transport failures to crash the running application.
    }
  };

  hot.on(VITE_INSPECT_REQ_EVENT, onRequest);

  const originalDetach = inspector.detach.bind(inspector);
  const wrappedDetach = (): void => {
    if (!disconnected) {
      disconnected = true;
      try {
        hot.off?.(VITE_INSPECT_REQ_EVENT, onRequest);
      } catch {
        // Ignore cleanup errors from custom HMR stubs.
      }
    }
    originalDetach();
  };

  inspector.detach = wrappedDetach;

  if (typeof hot.dispose === "function") {
    hot.dispose(() => {
      wrappedDetach();
    });
  }

  return inspector;
}

export { attachInspector } from "./inspector.js";
export { LOOM_INSPECT_SCHEMA_VERSION } from "./schemas.js";
export type {
  CausalSliceReport,
  DiagnosticsReport,
  ExplainOrigin,
  ExplainOriginKind,
  ExplainQueryOptions,
  ExplainReport,
  ExplainStep,
  ExplainStepOutcome,
  GraphQueryOptions,
  GraphSnapshot,
  InspectBridgeErrorResponse,
  InspectBridgeRequest,
  InspectBridgeResponse,
  InspectBridgeSuccessResponse,
  InspectCommand,
  InspectEdge,
  InspectEdgeKind,
  InspectNode,
  InspectNodeKind,
  InspectNodeStatus,
  InspectorOptions,
  InspectorStatusReport,
  InspectRequest,
  InspectResponseData,
  LoomInspector,
  SliceDirection,
  SliceQueryOptions,
  TraceEvent,
  TraceEventKind,
  TraceQueryOptions,
  TraceReport,
} from "./schemas.js";
