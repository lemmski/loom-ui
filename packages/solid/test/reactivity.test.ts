import {
  createEffect as solidCreateEffect,
  createMemo as solidCreateMemo,
  createRoot as solidCreateRoot,
  createSignal as solidCreateSignal,
} from "solid-js";
import { describe, expect, it } from "vitest";
import {
  batch,
  binding,
  computed,
  createRoot,
  effect,
  fromSolidAccessor,
  fromSolidSignal,
  getOwner,
  isBindable,
  isReadable,
  isWritable,
  LoomRuntimeError,
  onCleanup,
  readonly,
  runWithOwner,
  signal,
  untrack,
  type Computed,
  type LoomDiagnostic,
  type Writable,
} from "@loom-ui/solid";
import {
  getNodeRuntimeId,
  getSolidRuntimeStats,
  onSolidDiagnostic,
  setSolidDevHooks,
  type LoomDevHooks,
} from "@loom-ui/solid/internal";

describe("@loom-ui/solid reactivity, capabilities & dev guards", () => {
  it("delegates directly to solid-js reactivity (bidirectional interop with vanilla solid-js)", () => {
    const loomCount = signal(1, { name: "loomCount" });
    const [solidVal, setSolidVal] = solidCreateSignal(10, { name: "solidVal" });

    const seenBySolidEffect: number[] = [];
    const seenByLoomEffect: number[] = [];
    let solidDerived!: () => number;
    let loomDerived!: Computed<number>;

    const dispose = solidCreateRoot((d) => {
      solidDerived = solidCreateMemo(() => loomCount.get() * 2);
      loomDerived = computed(() => solidVal() + loomCount.get(), { name: "sum" });

      solidCreateEffect(() => {
        seenBySolidEffect.push(solidDerived());
      });
      effect(() => {
        seenByLoomEffect.push(loomDerived.get());
      });

      return d;
    });

    expect(solidDerived()).toBe(2);
    expect(loomDerived.get()).toBe(11);
    expect(seenBySolidEffect).toEqual([2]);
    expect(seenByLoomEffect).toEqual([11]);

    loomCount.set(3);
    expect(solidDerived()).toBe(6);
    expect(loomDerived.get()).toBe(13);
    expect(seenBySolidEffect).toEqual([2, 6]);
    expect(seenByLoomEffect).toEqual([11, 13]);

    setSolidVal(20);
    expect(loomDerived.get()).toBe(23);
    expect(seenByLoomEffect).toEqual([11, 13, 23]);

    dispose();

    // After disposal of solidCreateRoot, both vanilla and loom effects stopped tracking.
    loomCount.set(99);
    setSolidVal(100);
    expect(seenBySolidEffect).toEqual([2, 6]);
    expect(seenByLoomEffect).toEqual([11, 13, 23]);
  });

  it("enforces Object.is equality by default and safely stores function values", () => {
    const num = signal(Number.NaN);
    let runs = 0;

    const dispose = createRoot((d) => {
      effect(() => {
        num.get();
        runs += 1;
      });
      return d;
    });

    expect(runs).toBe(1);
    // Object.is(NaN, NaN) === true -> no-op
    num.set(Number.NaN);
    expect(runs).toBe(1);

    // Object.is(+0, -0) === false -> notifies
    num.set(0);
    expect(runs).toBe(2);
    num.set(-0);
    expect(runs).toBe(3);

    // Function-valued signal must NOT be invoked as an updater
    let invoked = 0;
    const fn1 = (): number => {
      invoked += 1;
      return 1;
    };
    const fn2 = (): number => {
      invoked += 1;
      return 2;
    };
    const fnSig = signal<() => number>(fn1);
    expect(fnSig.peek()).toBe(fn1);
    fnSig.set(fn2);
    expect(invoked).toBe(0);
    expect(fnSig.peek()).toBe(fn2);
    expect(fnSig.get()()).toBe(2);
    expect(invoked).toBe(1);

    dispose();
  });

  it("enforces compile-time & runtime read/write capability hierarchy", () => {
    const count = signal(5, { name: "count" });
    const doubled = computed(() => count.get() * 2, { name: "doubled" });
    const ro = readonly(count);
    const customBind = binding<string>({
      get: () => String(count.get()),
      set: (next) => count.set(Number(next)),
      name: "countStr",
    });

    expect(isReadable(count)).toBe(true);
    expect(isWritable(count)).toBe(true);
    expect(isBindable(count)).toBe(true);

    expect(isReadable(doubled)).toBe(true);
    expect(isWritable(doubled)).toBe(false);
    expect(isBindable(doubled)).toBe(false);
    expect("set" in doubled).toBe(false);
    expect("update" in doubled).toBe(false);

    expect(isReadable(ro)).toBe(true);
    expect(isWritable(ro)).toBe(false);
    expect(isBindable(ro)).toBe(false);
    expect(getNodeRuntimeId(ro)).toBe(getNodeRuntimeId(count));

    expect(customBind.kind).toBe("binding");
    expect(isBindable(customBind)).toBe(true);
    expect(customBind.get()).toBe("5");
    customBind.set("12");
    expect(count.peek()).toBe(12);
    customBind.update((prev) => String(Number(prev) + 3));
    expect(count.peek()).toBe(15);

    const requiresWritable = (_w: Writable<number>): void => {};
    requiresWritable(count);
    // @ts-expect-error Computed<number> must NOT satisfy Writable<number>
    requiresWritable(doubled);
    // @ts-expect-error ReadonlySignal<number> must NOT satisfy Writable<number>
    requiresWritable(ro);
  });

  it("adapts existing SolidJS signals and accessors via fromSolidSignal and fromSolidAccessor", () => {
    const solidPair = solidCreateSignal(1, { name: "nativeCount" });
    const wrapped = fromSolidSignal(solidPair, { name: "wrappedCount" });
    const [rawGet, rawSet] = solidPair;
    const roAcc = fromSolidAccessor(rawGet, { name: "wrappedRo" });

    expect(isWritable(wrapped)).toBe(true);
    expect(isReadable(roAcc)).toBe(true);
    expect(isWritable(roAcc)).toBe(false);

    const requiresWritable = (_w: Writable<number>): void => {};
    requiresWritable(wrapped);
    // @ts-expect-error fromSolidAccessor returns ReadonlySignal<T>, not Writable<T>
    requiresWritable(roAcc);

    const observed: number[] = [];
    const dispose = createRoot((d) => {
      effect(() => {
        observed.push(roAcc.get());
      });
      return d;
    });

    expect(observed).toEqual([1]);
    wrapped.set(2);
    expect(rawGet()).toBe(2);
    expect(observed).toEqual([1, 2]);
    wrapped.update((n) => n + 5);
    expect(observed).toEqual([1, 2, 7]);
    rawSet(10);
    expect(wrapped.peek()).toBe(10);
    expect(observed).toEqual([1, 2, 7, 10]);

    // Write guard applies to fromSolidSignal inside computed as well
    const bad = computed(() => {
      wrapped.set(999);
      return 0;
    });
    expect(() => bad.get()).toThrow(LoomRuntimeError);
    try {
      bad.get();
    } catch (err) {
      expect((err as LoomRuntimeError).code).toBe("LOOM_RUNTIME_WRITE_IN_COMPUTED");
    }

    dispose();
  });

  it("preserves glitch-free diamond evaluation, early cutoff, and dynamic dependency pruning", () => {
    const s = signal(1, { name: "s" });
    const a = computed(() => s.get() + 1, { name: "a" });
    const b = computed(() => s.get() * 10, { name: "b" });
    const c = computed(() => a.get() + b.get(), { name: "c" });
    const isOdd = computed(() => s.get() % 2 === 1, { name: "isOdd" });

    const diamondLog: Array<[number, number, number]> = [];
    let parityRuns = 0;

    const dispose = createRoot((d) => {
      effect(() => {
        diamondLog.push([a.get(), b.get(), c.get()]);
      });
      effect(() => {
        isOdd.get();
        parityRuns += 1;
      });
      return d;
    });

    expect(diamondLog).toEqual([[2, 10, 12]]);
    expect(parityRuns).toBe(1);

    // 1 -> 3: odd stays odd -> early cutoff skips parity effect; diamond runs once with consistent state
    s.set(3);
    expect(diamondLog).toEqual([
      [2, 10, 12],
      [4, 30, 34],
    ]);
    expect(parityRuns).toBe(1);

    // Dynamic dependency pruning
    const cond = signal(true);
    const left = signal("L");
    const right = signal("R");
    const branchSeen: string[] = [];

    const disposeBranch = createRoot((d) => {
      effect(() => {
        branchSeen.push(cond.get() ? left.get() : right.get());
      });
      return d;
    });

    expect(branchSeen).toEqual(["L"]);
    cond.set(false);
    expect(branchSeen).toEqual(["L", "R"]);
    // Writing pruned branch `left` must NOT re-run effect
    left.set("L2");
    expect(branchSeen).toEqual(["L", "R"]);
    right.set("R2");
    expect(branchSeen).toEqual(["L", "R", "R2"]);

    dispose();
    disposeBranch();
  });

  it("coalesces batch() updates, supports synchronous computed reads inside batch, and warns on async batch", () => {
    const a = signal(1);
    const b = signal(2);
    const sum = computed(() => a.get() + b.get());
    const observed: number[] = [];
    const diagnostics: LoomDiagnostic[] = [];
    const offDiag = onSolidDiagnostic((d) => diagnostics.push(d));

    const dispose = createRoot((d) => {
      effect(() => {
        observed.push(sum.get());
      });
      return d;
    });

    expect(observed).toEqual([3]);

    batch(() => {
      a.set(10);
      expect(sum.get()).toBe(12); // Synchronous computed read inside batch
      batch(() => {
        b.set(20);
      });
      expect(observed).toEqual([3]); // Inner batch exit does not flush
    });
    expect(observed).toEqual([3, 30]);

    // Async batch warning
    const p = batch(async () => 42);
    expect(p).toBeInstanceOf(Promise);
    expect(diagnostics.some((d) => d.code === "LOOM_RUNTIME_ASYNC_BATCH")).toBe(true);

    offDiag();
    dispose();
  });

  it("rejects synchronous writes inside computed() and effect() bodies/cleanups, while allowing async callbacks", async () => {
    const target = signal(0, { name: "target" });
    const trigger = signal(0, { name: "trigger" });
    const b = binding<number>({
      get: () => target.get(),
      set: (v) => target.set(v),
      name: "targetBind",
    });

    // 1. Write inside computed (even equal-value or inside untrack!)
    const badComp = computed(
      () => {
        untrack(() => target.set(target.peek()));
        return 1;
      },
      { name: "badComp" }
    );
    expect(() => badComp.get()).toThrow(LoomRuntimeError);
    try {
      badComp.get();
    } catch (err) {
      expect((err as LoomRuntimeError).code).toBe("LOOM_RUNTIME_WRITE_IN_COMPUTED");
    }

    const badBindingComp = computed(() => {
      b.set(1);
      return 1;
    });
    expect(() => badBindingComp.get()).toThrow(LoomRuntimeError);

    // 2. Write synchronously inside effect body (both inside createRoot and unowned)
    let caughtBodyErr: unknown = null;
    let dispose1: (() => void) | undefined;
    try {
      createRoot((d) => {
        dispose1 = d;
        effect(
          () => {
            target.set(target.peek());
          },
          { name: "badEffect" }
        );
      });
    } catch (err) {
      caughtBodyErr = err;
    } finally {
      dispose1?.();
    }
    expect(caughtBodyErr).toBeInstanceOf(LoomRuntimeError);
    expect((caughtBodyErr as LoomRuntimeError).code).toBe("LOOM_RUNTIME_WRITE_IN_EFFECT");

    let caughtUnownedErr: unknown = null;
    try {
      const stop = effect(
        () => {
          target.update((v) => v + 1);
        },
        { name: "badUnownedEffect" }
      );
      stop();
    } catch (err) {
      caughtUnownedErr = err;
    }
    expect(caughtUnownedErr).toBeInstanceOf(LoomRuntimeError);
    expect((caughtUnownedErr as LoomRuntimeError).code).toBe("LOOM_RUNTIME_WRITE_IN_EFFECT");

    // 3. Write synchronously inside effect cleanup / returned teardown
    let caughtCleanupErr: unknown = null;
    const dispose2 = createRoot((d) => {
      effect(
        () => {
          trigger.get();
          return () => {
            target.set(5);
          };
        },
        { name: "badCleanupEffect" }
      );
      return d;
    });
    try {
      trigger.set(1);
    } catch (err) {
      caughtCleanupErr = err;
    }
    expect(caughtCleanupErr).toBeInstanceOf(LoomRuntimeError);
    expect((caughtCleanupErr as LoomRuntimeError).code).toBe("LOOM_RUNTIME_WRITE_IN_EFFECT");
    dispose2();

    // 4. Async callback registered by effect IS allowed to write signals
    const asyncOut = signal("init");
    const dispose3 = createRoot((d) => {
      effect(() => {
        trigger.get();
        queueMicrotask(() => {
          asyncOut.set("updated-async");
        });
      });
      return d;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(asyncOut.peek()).toBe("updated-async");
    dispose3();
  });

  it("detects direct, mutual, and dynamic computed cycles with exact cyclePath", () => {
    // 1. Self cycle
    let selfComp!: Computed<number>;
    selfComp = computed(() => selfComp.get() + 1, { name: "self" });
    let selfErr: LoomRuntimeError | null = null;
    try {
      selfComp.get();
    } catch (err) {
      selfErr = err as LoomRuntimeError;
    }
    expect(selfErr).toBeInstanceOf(LoomRuntimeError);
    expect(selfErr!.code).toBe("LOOM_RUNTIME_CYCLE");
    const selfPath = selfErr!.diagnostic.details?.cyclePath as string[];
    expect(selfPath).toHaveLength(2);
    expect(selfPath[0]).toContain("self");
    expect(selfPath[1]).toBe(selfPath[0]);

    // 2. Mutual cycle: a -> b -> a
    let b!: Computed<number>;
    const a = computed(() => b.get() + 1, { name: "a" });
    b = computed(() => a.get() + 1, { name: "b" });
    let mutualErr: LoomRuntimeError | null = null;
    try {
      a.get();
    } catch (err) {
      mutualErr = err as LoomRuntimeError;
    }
    expect(mutualErr).toBeInstanceOf(LoomRuntimeError);
    expect(mutualErr!.code).toBe("LOOM_RUNTIME_CYCLE");
    const mutualPath = mutualErr!.diagnostic.details?.cyclePath as string[];
    expect(mutualPath).toHaveLength(3);
    expect(mutualPath[0]).toContain("a");
    expect(mutualPath[1]).toContain("b");
    expect(mutualPath[2]).toBe(mutualPath[0]);

    // 3. Dynamic cycle toggled by a signal
    const flag = signal(false);
    let dynB!: Computed<number>;
    const dynA = computed(() => (flag.get() ? dynB.get() : 1), { name: "dynA" });
    dynB = computed(() => dynA.get() + 1, { name: "dynB" });

    expect(dynB.get()).toBe(2);
    let dynErr: LoomRuntimeError | null = null;
    try {
      flag.set(true);
    } catch (err) {
      dynErr = err as LoomRuntimeError;
    }
    expect(dynErr).toBeInstanceOf(LoomRuntimeError);
    expect(dynErr!.code).toBe("LOOM_RUNTIME_CYCLE");
  });

  it("handles ownership LIFO cleanups, detached roots, and LOOM_RUNTIME_NO_OWNER / DISPOSED_OWNER warnings", () => {
    const diagnostics: LoomDiagnostic[] = [];
    const offDiag = onSolidDiagnostic((d) => diagnostics.push(d));

    // Unowned onCleanup warns
    onCleanup(() => {});
    expect(diagnostics.some((d) => d.code === "LOOM_RUNTIME_NO_OWNER")).toBe(true);

    // onCleanup inside computed warns
    const c = computed(() => {
      expect(getOwner()).toBeNull();
      onCleanup(() => {});
      return 1;
    });
    expect(c.get()).toBe(1);
    expect(diagnostics.filter((d) => d.code === "LOOM_RUNTIME_NO_OWNER").length).toBeGreaterThanOrEqual(2);

    // Effect cleanup order: returned teardown first, then onCleanup LIFO
    const order: string[] = [];
    const tick = signal(0);
    let capturedOwner!: ReturnType<typeof getOwner>;
    let detachedDisposed = false;
    let disposeDetached!: () => void;

    const disposeOuter = createRoot((d) => {
      capturedOwner = getOwner();
      effect(() => {
        const v = tick.get();
        onCleanup(() => order.push(`c1:${v}`));
        onCleanup(() => order.push(`c2:${v}`));
        return () => order.push(`teardown:${v}`);
      });

      runWithOwner(null, () => {
        createRoot((detDispose) => {
          disposeDetached = detDispose;
          onCleanup(() => {
            detachedDisposed = true;
          });
        });
      });

      return d;
    });

    tick.set(1);
    expect(order).toEqual(["teardown:0", "c2:0", "c1:0"]);

    disposeOuter();
    expect(order).toEqual(["teardown:0", "c2:0", "c1:0", "teardown:1", "c2:1", "c1:1"]);
    expect(capturedOwner!.disposed).toBe(true);
    expect(detachedDisposed).toBe(false);

    // Registering under disposed owner emits LOOM_RUNTIME_DISPOSED_OWNER
    runWithOwner(capturedOwner, () => {
      onCleanup(() => {});
      effect(() => {});
    });
    expect(diagnostics.filter((d) => d.code === "LOOM_RUNTIME_DISPOSED_OWNER").length).toBe(2);

    disposeDetached();
    expect(detachedDisposed).toBe(true);
    offDiag();
  });

  it("reports dev metadata, writes, computed evals, effect runs, and deps to setSolidDevHooks", () => {
    const events: string[] = [];
    const depsLog: Array<{ observerId: string; deps: readonly string[] }> = [];
    const hooks: LoomDevHooks = {
      onNodeCreate(meta) {
        events.push(`create:${meta.kind}:${meta.name ?? meta.runtimeId}:${meta.compilerId ?? ""}`);
      },
      onSignalWrite(info) {
        events.push(`write:${info.signalId}:${info.changed}`);
      },
      onComputedEvalEnd(info) {
        events.push(`comp:${info.computedId}:${info.changed}:${info.earlyCutoff}`);
      },
      onEffectRunEnd(info) {
        events.push(`eff:${info.effectId}:${info.runCount}`);
      },
      onDepsUpdate(observerId, depIds) {
        depsLog.push({ observerId, deps: depIds });
      },
      onNodeDispose(_id, kind) {
        events.push(`dispose:${kind}`);
      },
    };

    const beforeStats = getSolidRuntimeStats();
    setSolidDevHooks(hooks);
    try {
      const dispose = createRoot((d) => {
        const count = signal(1, { name: "count", compilerId: "c:App.tsx:Counter:signal:0" });
        const doubled = computed(() => count.get() * 2, {
          name: "doubled",
          compilerId: "c:App.tsx:Counter:computed:0",
        });
        effect(() => {
          doubled.get();
        }, { name: "render", compilerId: "c:App.tsx:Counter:effect:0" });

        return { dispose: d, count };
      });

      dispose.count.set(2);
      dispose.dispose();
    } finally {
      setSolidDevHooks(null);
    }

    expect(events.some((e) => e.includes("create:signal:count:c:App.tsx:Counter:signal:0"))).toBe(true);
    expect(events.some((e) => e.includes("create:computed:doubled:c:App.tsx:Counter:computed:0"))).toBe(true);
    expect(events.some((e) => e.includes("create:effect:render:c:App.tsx:Counter:effect:0"))).toBe(true);
    expect(events.some((e) => e.startsWith("write:"))).toBe(true);
    expect(events.some((e) => e.startsWith("comp:"))).toBe(true);
    expect(events.some((e) => e.startsWith("eff:"))).toBe(true);
    expect(events.some((e) => e === "dispose:effect")).toBe(true);
    expect(depsLog.length).toBeGreaterThanOrEqual(2);

    const afterStats = getSolidRuntimeStats();
    expect(afterStats.activeOwners).toBe(beforeStats.activeOwners);
    expect(afterStats.activeEffects).toBe(beforeStats.activeEffects);
    expect(afterStats.activeComputeds).toBe(beforeStats.activeComputeds);
  });
});
