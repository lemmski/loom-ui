import { afterEach, describe, expect, it } from "vitest";
import {
  batch,
  computed,
  createRoot,
  effect,
  readonly,
  resource,
  signal,
  type LoomDiagnostic,
} from "@loom-ui/core";
import {
  getCurrentBatchId,
  getCurrentEffectId,
  getDevHooks,
  getNodeRuntimeId,
  runAction,
  setDevHooks,
  type LoomDevHooks,
} from "@loom-ui/core/internal";

afterEach(() => {
  setDevHooks(null);
});

describe("@loom-ui/core/internal dev hooks & inspection telemetry", () => {
  it("emits node lifecycle, dep diffs, batch/action attribution, early cutoff, and resource transitions", async () => {
    const events: string[] = [];
    const depDiffs: Array<{ observerId: string; added: readonly string[]; removed: readonly string[] }> = [];
    const diagnostics: LoomDiagnostic[] = [];

    const hooks: LoomDevHooks = {
      onNodeCreate(meta) {
        events.push(`create:${meta.kind}:${meta.name ?? meta.runtimeId}`);
      },
      onNodeDispose(id, kind) {
        events.push(`dispose:${kind}:${id.split("#")[0]}`);
      },
      onDepsUpdate(observerId, _deps, added, removed) {
        depDiffs.push({ observerId, added, removed });
      },
      onBatchStart(_batchId, depth) {
        events.push(`batch:start:${depth}`);
      },
      onBatchEnd(_batchId, depth) {
        events.push(`batch:end:${depth}`);
      },
      onAction(info) {
        events.push(`action:${info.name}:batch=${info.batchId !== null}`);
      },
      onSignalWrite(info) {
        events.push(`write:${info.changed}:${info.batchId !== null}`);
      },
      onComputedEvalEnd(info) {
        events.push(`computed:changed=${info.changed}:cutoff=${info.earlyCutoff}`);
      },
      onEffectRunStart(_id, runCount) {
        events.push(`effect:start:${runCount}`);
      },
      onResourceState(info) {
        events.push(`resource:${info.status}:${info.requestId}`);
      },
      onDiagnostic(diag) {
        diagnostics.push(diag);
      },
    };

    setDevHooks(hooks);
    expect(getDevHooks()).toBe(hooks);

    const cond = signal(true, { name: "cond" });
    const a = signal(2, { name: "a" });
    const b = signal(4, { name: "b" });
    const roA = readonly(a);
    expect(getNodeRuntimeId(roA)).toBe(getNodeRuntimeId(a));

    const parity = computed(() => (cond.get() ? a.get() : b.get()) % 2 === 0, { name: "parity" });

    let observedEffectId: string | null = null;
    let observedBatchId: number | null = null;

    const dispose = createRoot(
      (d) => {
        effect(
          () => {
            observedEffectId = getCurrentEffectId();
            observedBatchId = getCurrentBatchId();
            void parity.get();
          },
          { name: "watchParity" }
        );
        resource(
          () => (cond.get() ? "go" : null),
          async (v) => `done:${v}`,
          { name: "job" }
        );
        return d;
      },
      { name: "appRoot" }
    );

    expect(observedEffectId).toMatch(/^eff#\d+$/);
    expect(observedBatchId).toBeNull();
    expect(getCurrentEffectId()).toBeNull();

    await Promise.resolve();
    await Promise.resolve();

    // Early cutoff via runAction + batch attribution
    runAction({ name: "click:toggle", eventName: "click" }, () => {
      a.set(6); // still even -> earlyCutoff === true
    });
    expect(events).toContain("action:click:toggle:batch=true");
    expect(events).toContain("computed:changed=false:cutoff=true");

    // Branch switch records added/removed dep IDs
    batch(() => {
      cond.set(false);
    });
    expect(
      depDiffs.some(
        (d) =>
          d.added.includes(getNodeRuntimeId(b)!) && d.removed.includes(getNodeRuntimeId(a)!)
      )
    ).toBe(true);

    // Diagnostic forwarded to hooks
    expect(() => {
      const bad = computed(() => {
        a.set(99);
        return 0;
      });
      bad.get();
    }).toThrow();
    expect(diagnostics.some((d) => d.code === "LOOM_RUNTIME_WRITE_IN_COMPUTED")).toBe(true);

    dispose();
    expect(events.some((e) => e.startsWith("dispose:resource:"))).toBe(true);
    expect(events.some((e) => e.startsWith("dispose:owner:"))).toBe(true);

    // Detaching stops all hooks cleanly
    const countAfterDispose = events.length;
    setDevHooks(null);
    expect(getDevHooks()).toBeNull();
    a.set(123);
    expect(events.length).toBe(countAfterDispose);
  });
});
