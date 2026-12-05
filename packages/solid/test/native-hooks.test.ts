import {
  createEffect as solidCreateEffect,
  createMemo as solidCreateMemo,
  createRoot as solidCreateRoot,
  createSignal as solidCreateSignal,
  DEV,
} from "solid-js";
import { describe, expect, it } from "vitest";
import { computed, createRoot, effect, signal } from "@loom-ui/solid";
import {
  getNodeRuntimeId,
  getSolidRuntimeStats,
  hasSolidNativeDevHooks,
  installSolidNativeHooks,
  setSolidDevHooks,
  type DevNodeMeta,
  type LoomDevHooks,
} from "@loom-ui/solid/internal";

describe("@loom-ui/solid native SolidJS DEV.hooks bridge", () => {
  it("loads solid-js development build with DEV.hooks active in Vitest", () => {
    expect(DEV).toBeDefined();
    expect(DEV?.hooks).toBeDefined();
    expect(hasSolidNativeDevHooks()).toBe(true);
  });

  it("captures vanilla solid-js createSignal, createMemo (with earlyCutoff), createEffect, deps, and disposal", () => {
    const before = getSolidRuntimeStats();
    const created: DevNodeMeta[] = [];
    const disposed: Array<{ id: string; kind: string }> = [];
    const writes: Array<{ signalId: string; prev: unknown; next: unknown }> = [];
    const compEvals: Array<{ id: string; changed: boolean; earlyCutoff: boolean }> = [];
    const effRuns: Array<{ id: string; runCount: number }> = [];
    const depsUpdates: Array<{
      observerId: string;
      deps: readonly string[];
      added: readonly string[];
      removed: readonly string[];
    }> = [];

    const hooks: LoomDevHooks = {
      onNodeCreate(meta) {
        created.push(meta);
      },
      onNodeDispose(runtimeId, kind) {
        disposed.push({ id: runtimeId, kind });
      },
      onSignalWrite(info) {
        writes.push({ signalId: info.signalId, prev: info.prevValue, next: info.nextValue });
      },
      onComputedEvalEnd(info) {
        compEvals.push({ id: info.computedId, changed: info.changed, earlyCutoff: info.earlyCutoff });
      },
      onEffectRunEnd(info) {
        effRuns.push({ id: info.effectId, runCount: info.runCount });
      },
      onDepsUpdate(observerId, depIds, addedIds, removedIds) {
        depsUpdates.push({ observerId, deps: depIds, added: addedIds, removed: removedIds });
      },
    };

    const detachNative = installSolidNativeHooks(hooks);
    try {
      let setCount!: (v: number) => void;
      let setFlag!: (v: boolean) => void;
      const disposeRoot = solidCreateRoot((d) => {
        const [count, _setCount] = solidCreateSignal(1, { name: "nativeCount" });
        const [flag, _setFlag] = solidCreateSignal(true, { name: "nativeFlag" });
        setCount = _setCount;
        setFlag = _setFlag;

        const isOdd = solidCreateMemo(() => count() % 2 === 1, undefined, { name: "nativeIsOdd" });
        const branch = solidCreateMemo(() => (flag() ? count() : 0), undefined, {
          name: "nativeBranch",
        });

        solidCreateEffect(
          () => {
            void isOdd();
            void branch();
          },
          undefined,
          { name: "nativeLog" }
        );

        return d;
      });

      const sigCount = created.find((n) => n.kind === "signal" && n.name === "nativeCount");
      const sigFlag = created.find((n) => n.kind === "signal" && n.name === "nativeFlag");
      const memoOdd = created.find((n) => n.kind === "computed" && n.name === "nativeIsOdd");
      const memoBranch = created.find((n) => n.kind === "computed" && n.name === "nativeBranch");
      const effLog = created.find((n) => n.kind === "effect" && n.name === "nativeLog");

      expect(sigCount).toBeDefined();
      expect(sigFlag).toBeDefined();
      expect(memoOdd).toBeDefined();
      expect(memoBranch).toBeDefined();
      expect(effLog).toBeDefined();
      expect(memoOdd!.ownerId).toBeTruthy();

      // Verify dependency edges captured for vanilla memos & effect
      const oddDeps = depsUpdates.find((d) => d.observerId === memoOdd!.runtimeId);
      expect(oddDeps?.deps).toContain(sigCount!.runtimeId);
      const effDeps = depsUpdates.find((d) => d.observerId === effLog!.runtimeId);
      expect(effDeps?.deps).toContain(memoOdd!.runtimeId);
      expect(effDeps?.deps).toContain(memoBranch!.runtimeId);

      // Update count 1 -> 3: nativeIsOdd stays true (earlyCutoff: true!), nativeBranch changes
      setCount(3);
      expect(
        writes.some((w) => w.signalId === sigCount!.runtimeId && w.prev === 1 && w.next === 3)
      ).toBe(true);
      expect(
        compEvals.some(
          (e) => e.id === memoOdd!.runtimeId && e.changed === false && e.earlyCutoff === true
        )
      ).toBe(true);
      expect(effRuns.filter((r) => r.id === effLog!.runtimeId)).toHaveLength(2);

      // Toggle flag false -> nativeBranch prunes dependency on nativeCount!
      setFlag(false);
      const prunedUpdate = depsUpdates
        .filter((d) => d.observerId === memoBranch!.runtimeId)
        .at(-1);
      expect(prunedUpdate?.removed).toContain(sigCount!.runtimeId);

      disposeRoot();
      expect(disposed.some((d) => d.id === effLog!.runtimeId)).toBe(true);
      expect(disposed.some((d) => d.id === memoOdd!.runtimeId)).toBe(true);
    } finally {
      detachNative();
    }

    const after = getSolidRuntimeStats();
    expect(after.activeOwners).toBe(before.activeOwners);
    expect(after.activeComputeds).toBe(before.activeComputeds);
    expect(after.activeEffects).toBe(before.activeEffects);
    expect(after.activeSubscriptions).toBe(before.activeSubscriptions);
  });

  it("deduplicates @loom-ui/solid wrappers and bridges dependency edges bidirectionally with vanilla solid-js", () => {
    const created: DevNodeMeta[] = [];
    const depsByObserver = new Map<string, readonly string[]>();

    const hooks: LoomDevHooks = {
      onNodeCreate(meta) {
        created.push(meta);
      },
      onDepsUpdate(observerId, depIds) {
        depsByObserver.set(observerId, depIds);
      },
    };

    setSolidDevHooks(hooks);
    const detachNative = installSolidNativeHooks(hooks);
    try {
      const dispose = createRoot((d) => {
        const loomSig = signal(1, { name: "loomSig" });
        const [vanillaGet, vanillaSet] = solidCreateSignal(10, { name: "vanillaSig" });

        // Direction 1: @loom-ui/solid computed reading vanilla solid-js signal
        const loomComp = computed(() => vanillaGet() + loomSig.get(), { name: "loomComp" });
        // Direction 2: vanilla solid-js effect reading @loom-ui/solid signal & computed
        solidCreateEffect(
          () => {
            void loomSig.get();
            void loomComp.get();
          },
          undefined,
          { name: "vanillaEff" }
        );
        // And @loom-ui/solid effect reading vanilla signal
        effect(
          () => {
            void vanillaGet();
          },
          { name: "loomEff" }
        );

        return { dispose: d, loomSig, loomComp, vanillaSet };
      });

      // Zero duplicate creations for @loom-ui/solid nodes!
      expect(created.filter((n) => n.name === "loomSig")).toHaveLength(1);
      expect(created.filter((n) => n.name === "loomComp")).toHaveLength(1);
      expect(created.filter((n) => n.name === "loomEff")).toHaveLength(1);
      expect(created.filter((n) => n.name === "vanillaSig")).toHaveLength(1);
      expect(created.filter((n) => n.name === "vanillaEff")).toHaveLength(1);

      const loomSigId = getNodeRuntimeId(dispose.loomSig)!;
      const loomCompId = getNodeRuntimeId(dispose.loomComp)!;
      const vanillaSigId = created.find((n) => n.name === "vanillaSig")!.runtimeId;
      const vanillaEffId = created.find((n) => n.name === "vanillaEff")!.runtimeId;
      const loomEffId = created.find((n) => n.name === "loomEff")!.runtimeId;

      // Cross-boundary edges exist in BOTH directions!
      expect(depsByObserver.get(loomCompId)).toContain(loomSigId);
      expect(depsByObserver.get(loomCompId)).toContain(vanillaSigId);
      expect(depsByObserver.get(vanillaEffId)).toContain(loomSigId);
      expect(depsByObserver.get(vanillaEffId)).toContain(loomCompId);
      expect(depsByObserver.get(loomEffId)).toContain(vanillaSigId);

      dispose.dispose();
    } finally {
      detachNative();
      setSolidDevHooks(null);
    }
  });

  it("emits vanilla solid-js signal:write strictly before downstream @loom-ui/solid computed:eval and effect:run", () => {
    const order: string[] = [];
    let vanillaSigId = "";
    const hooks: LoomDevHooks = {
      onNodeCreate(meta) {
        if (meta.name === "vanillaSubtotal") {
          vanillaSigId = meta.runtimeId;
        }
      },
      onSignalWrite(info) {
        order.push(`write:${info.signalId}`);
      },
      onComputedEvalStart(id) {
        order.push(`compStart:${id}`);
      },
      onEffectRunStart(id) {
        order.push(`effStart:${id}`);
      },
    };

    setSolidDevHooks(hooks);
    const detachNative = installSolidNativeHooks(hooks);
    try {
      let setSubtotal!: (v: number) => void;
      let totalId = "";
      const dispose = createRoot((d) => {
        const [subtotal, _setSubtotal] = solidCreateSignal(100, { name: "vanillaSubtotal" });
        setSubtotal = _setSubtotal;
        const finalTotal = computed(() => subtotal() + 10, { name: "finalTotal" });
        totalId = getNodeRuntimeId(finalTotal)!;
        effect(
          () => {
            void finalTotal.get();
          },
          { name: "totalEffect" }
        );
        return d;
      });

      order.length = 0;
      setSubtotal(250);

      const writeIdx = order.indexOf(`write:${vanillaSigId}`);
      const compIdx = order.indexOf(`compStart:${totalId}`);
      const effIdx = order.findIndex((e) => e.startsWith("effStart:"));

      expect(writeIdx).toBeGreaterThanOrEqual(0);
      expect(compIdx).toBeGreaterThan(writeIdx);
      expect(effIdx).toBeGreaterThan(compIdx);

      dispose();
    } finally {
      detachNative();
      setSolidDevHooks(null);
    }
  });

  it("chains pre-existing DEV.hooks callbacks and restores them on dispose", () => {
    const solidHooks = DEV!.hooks;
    const origCreateSignal = solidHooks.afterCreateSignal;
    const origCreateOwner = solidHooks.afterCreateOwner;
    const origRegisterGraph = solidHooks.afterRegisterGraph;
    const origUpdate = solidHooks.afterUpdate;

    let priorSigCalls = 0;
    let priorOwnerCalls = 0;
    let priorUpdateCalls = 0;

    const priorSigHook = (): void => {
      priorSigCalls += 1;
    };
    const priorOwnerHook = (): void => {
      priorOwnerCalls += 1;
    };
    const priorUpdateHook = (): void => {
      priorUpdateCalls += 1;
    };

    solidHooks.afterCreateSignal = priorSigHook;
    solidHooks.afterCreateOwner = priorOwnerHook;
    solidHooks.afterUpdate = priorUpdateHook;

    try {
      const detach = installSolidNativeHooks({});
      const dispose = solidCreateRoot((d) => {
        const [x, setX] = solidCreateSignal(0);
        solidCreateEffect(() => {
          void x();
        });
        setX(1);
        return d;
      });
      dispose();

      expect(priorSigCalls).toBeGreaterThanOrEqual(1);
      expect(priorOwnerCalls).toBeGreaterThanOrEqual(2);
      expect(priorUpdateCalls).toBeGreaterThanOrEqual(1);

      detach();
      expect(solidHooks.afterCreateSignal).toBe(priorSigHook);
      expect(solidHooks.afterCreateOwner).toBe(priorOwnerHook);
      expect(solidHooks.afterUpdate).toBe(priorUpdateHook);
    } finally {
      solidHooks.afterCreateSignal = origCreateSignal;
      solidHooks.afterCreateOwner = origCreateOwner;
      solidHooks.afterRegisterGraph = origRegisterGraph;
      solidHooks.afterUpdate = origUpdate;
    }
  });
});
