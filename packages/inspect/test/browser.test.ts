import { afterEach, describe, expect, it } from "vitest";
import { computed, effect, signal } from "@loom-ui/core";
import {
  connectViteInspector,
  VITE_INSPECT_REQ_EVENT,
  VITE_INSPECT_RES_EVENT,
  type InspectBridgeResponse,
  type LoomInspector,
  type ViteHotContext,
} from "@loom-ui/inspect/browser";

let activeInspectors: LoomInspector[] = [];

afterEach(() => {
  for (const inspector of activeInspectors.reverse()) {
    inspector.detach();
  }
  activeInspectors = [];
});

function createMockViteHot() {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const disposeCallbacks: Array<(data: unknown) => void> = [];
  const sent: Array<{ event: string; payload: unknown }> = [];

  const hot: ViteHotContext = {
    on(event, cb) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(cb);
    },
    off(event, cb) {
      listeners.get(event)?.delete(cb);
    },
    send(event, payload) {
      sent.push({ event, payload });
    },
    dispose(cb) {
      disposeCallbacks.push(cb);
    },
  };

  return {
    hot,
    sent,
    emit(event: string, payload: unknown) {
      for (const cb of [...(listeners.get(event) ?? [])]) {
        cb(payload);
      }
    },
    triggerDispose() {
      for (const cb of [...disposeCallbacks]) {
        cb({});
      }
    },
    listenerCount(event: string) {
      return listeners.get(event)?.size ?? 0;
    },
  };
}

describe("@loom-ui/inspect/browser — connectViteInspector HMR bridge", () => {
  it("handles loom:inspect:req messages and replies on loom:inspect:res with versioned payloads", () => {
    const mockHot = createMockViteHot();
    const inspector = connectViteInspector({ hot: mockHot.hot, exposeGlobal: true });
    activeInspectors.push(inspector);

    expect(globalThis.__LOOM_INSPECT__).toBe(inspector);
    expect(mockHot.listenerCount(VITE_INSPECT_REQ_EVENT)).toBe(1);

    const count = signal(1, { name: "browserCount" });
    const tripled = computed(() => count.get() * 3, { name: "browserTripled" });
    const stop = effect(
      () => {
        tripled.get();
      },
      { name: "browserEffect" }
    );
    count.set(2);

    // Dispatch graph, slice, explain, trace, diagnostics, status over HMR
    mockHot.emit(VITE_INSPECT_REQ_EVENT, { id: "req-1", cmd: "graph" });
    mockHot.emit(VITE_INSPECT_REQ_EVENT, {
      id: "req-2",
      cmd: "slice",
      params: { node: "browserEffect", direction: "upstream", depth: 2 },
    });
    mockHot.emit(VITE_INSPECT_REQ_EVENT, {
      id: "req-3",
      cmd: "explain",
      params: { node: "browserEffect" },
    });
    mockHot.emit(VITE_INSPECT_REQ_EVENT, {
      id: "req-4",
      cmd: "trace",
      params: { limit: 10 },
    });
    mockHot.emit(VITE_INSPECT_REQ_EVENT, { id: "req-5", cmd: "diagnostics" });
    mockHot.emit(VITE_INSPECT_REQ_EVENT, { id: "req-6", cmd: "status" });

    expect(mockHot.sent).toHaveLength(6);
    for (const msg of mockHot.sent) {
      expect(msg.event).toBe(VITE_INSPECT_RES_EVENT);
      const res = msg.payload as InspectBridgeResponse;
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.schemaVersion).toBe("1.0.0");
      }
    }

    const explainRes = mockHot.sent[2]!.payload as InspectBridgeResponse;
    expect(explainRes.ok).toBe(true);
    if (explainRes.ok && explainRes.data.command === "explain") {
      expect(explainRes.data.origin.kind).toBe("signal-write");
      expect(explainRes.data.origin.nodeName).toBe("browserCount");
    }

    // Invalid command replies with ok: false error without crashing
    mockHot.emit(VITE_INSPECT_REQ_EVENT, { id: "req-err", cmd: "unknownCmd" });
    const errRes = mockHot.sent[6]!.payload as InspectBridgeResponse;
    expect(errRes).toEqual({
      id: "req-err",
      ok: false,
      error: expect.stringContaining("Unknown inspect command"),
    });

    // Missing required params replies with ok: false
    mockHot.emit(VITE_INSPECT_REQ_EVENT, { id: "req-missing", cmd: "slice", params: {} });
    const missingRes = mockHot.sent[7]!.payload as InspectBridgeResponse;
    expect(missingRes.ok).toBe(false);

    // Detach cleans up listener and stops replying
    inspector.detach();
    expect(mockHot.listenerCount(VITE_INSPECT_REQ_EVENT)).toBe(0);
    mockHot.emit(VITE_INSPECT_REQ_EVENT, { id: "req-after-detach", cmd: "status" });
    expect(mockHot.sent).toHaveLength(8);

    stop();
  });

  it("cleans up automatically on hot.dispose and works cleanly without hot", () => {
    const mockHot = createMockViteHot();
    const inspector = connectViteInspector({ hot: mockHot.hot });
    activeInspectors.push(inspector);

    expect(inspector.attached).toBe(true);
    mockHot.triggerDispose();
    expect(inspector.attached).toBe(false);
    expect(mockHot.listenerCount(VITE_INSPECT_REQ_EVENT)).toBe(0);

    // Without hot context
    const standalone = connectViteInspector({ exposeGlobal: false });
    activeInspectors.push(standalone);
    expect(standalone.attached).toBe(true);
    expect(standalone.status().schemaVersion).toBe("1.0.0");
  });
});
