/**
 * SolidJS Live Inspector & Browser Dev Bridge for `@loom-ui/inspect`
 * (exported via `@loom-ui/inspect/solid`).
 *
 * 100% browser-safe: ZERO `node:*`, ZERO `@babel/*`, ZERO `@loom-ui/compiler` imports.
 *
 * Applications MUST only import and call this inside a development-only guard:
 * ```ts
 * if (import.meta.env.DEV) {
 *   const { connectSolidViteInspector } = await import("@loom-ui/inspect/solid");
 *   connectSolidViteInspector({ hot: import.meta.hot });
 * }
 * ```
 * Production builds MUST NOT import `@loom-ui/inspect/solid`.
 */

import {
  getSolidDevHooks,
  getSolidRuntimeStats,
  installSolidNativeHooks,
  IS_SOLID_DEV,
  onSolidDiagnostic,
  setSolidDevHooks,
} from "@loom-ui/solid/internal";
import { createInspectorWithAdapter } from "./inspector.js";
import type { ConnectViteInspectorOptions, ViteHotContext } from "./browser.js";
import type {
  InspectBridgeRequest,
  InspectBridgeResponse,
  InspectCommand,
  InspectorOptions,
  LoomInspector,
} from "./schemas.js";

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
 * Attaches a live `@loom-ui/inspect` inspector to `@loom-ui/solid/internal`
 * (capturing BOTH `@loom-ui/solid` wrappers AND vanilla `solid-js` signals/memos/effects
 * via SolidJS's native `DEV.hooks`).
 *
 * Defaults:
 * - `maxTraceEvents`: `500`
 * - `captureValues`: `false` (privacy-first: never stores raw values)
 * - `exposeGlobal`: `true` (exposes `globalThis.__LOOM_INSPECT__`)
 */
export function attachSolidInspector(options?: InspectorOptions): LoomInspector {
  return createInspectorWithAdapter(
    {
      attachHooks(hooks) {
        setSolidDevHooks(hooks);
        const disposeNative = installSolidNativeHooks(hooks);
        return () => {
          try {
            disposeNative();
          } finally {
            if (getSolidDevHooks() === hooks) {
              setSolidDevHooks(null);
            }
          }
        };
      },
      subscribeDiagnostics(listener) {
        return onSolidDiagnostic(listener);
      },
      getStats() {
        return getSolidRuntimeStats();
      },
    },
    options
  );
}

/**
 * Attaches the SolidJS runtime inspector and connects it to Vite's HMR WebSocket bridge
 * (`loom:inspect:req` / `loom:inspect:res`) when `options.hot` is provided, matching
 * `connectViteInspector` verbatim.
 */
export function connectSolidViteInspector(
  options?: ConnectViteInspectorOptions
): LoomInspector {
  const inspector = attachSolidInspector(options);
  const hot = options?.hot;

  if (!IS_SOLID_DEV || hot === undefined) {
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

export { LOOM_INSPECT_SCHEMA_VERSION } from "./schemas.js";
export type { ConnectViteInspectorOptions, ViteHotContext };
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
