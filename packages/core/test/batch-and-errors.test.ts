import { describe, expect, it } from "vitest";
import {
  batch,
  binding,
  computed,
  createRoot,
  effect,
  getOwner,
  LOOM_SCHEMA_VERSION,
  LoomRuntimeError,
  onCleanup,
  signal,
  untrack,
  type LoomDiagnostic,
} from "@loom-ui/core";
import {
  createInternalSignal,
  onRuntimeDiagnostic,
  registerOwnerErrorHandler,
  setInternalSignal,
} from "@loom-ui/core/internal";

describe("@loom-ui/core batching, error recovery, write guards & cycle detection", () => {
  it("propagates synchronously outside batch and coalesces nested batches", () => {
    const a = signal(1);
    const b = signal(2);
    const sum = computed(() => a.get() + b.get());
    const log: number[] = [];

    const stop = effect(() => {
      log.push(sum.get());
    });
    expect(log).toEqual([3]);

    // Outside batch: synchronous flush before set() returns
    a.set(10);
    expect(log).toEqual([3, 12]);

    // Nested batches: computed reads observe live writes inside batch, effect flushes once after outermost
    const ret = batch(() => {
      a.set(20);
      expect(a.get()).toBe(20);
      expect(sum.get()).toBe(22);
      expect(log).toEqual([3, 12]);

      batch(() => {
        b.set(30);
        expect(sum.get()).toBe(50);
      });

      // Inner batch exit MUST NOT flush
      expect(log).toEqual([3, 12]);
      a.set(40);
      expect(sum.get()).toBe(70);
      return "ok";
    });

    expect(ret).toBe("ok");
    expect(log).toEqual([3, 12, 70]);
    stop();
  });

  it("defers initial run of effects created inside batch and skips if disposed before exit", () => {
    const a = signal(0);
    const b = signal(0);
    const seen: Array<[number, number]> = [];
    let cancelledRuns = 0;

    let stopLive: (() => void) | undefined;
    batch(() => {
      a.set(1);
      stopLive = effect(() => {
        seen.push([a.get(), b.get()]);
      });
      const stopCancelled = effect(() => {
        cancelledRuns += 1;
        void a.get();
      });
      stopCancelled();
      b.set(2);
      expect(seen).toEqual([]);
    });

    expect(seen).toEqual([[1, 2]]);
    expect(cancelledRuns).toBe(0);
    stopLive?.();
  });

  it("warns on async batch and does not keep batch open across await", async () => {
    const diags: LoomDiagnostic[] = [];
    const off = onRuntimeDiagnostic((d) => diags.push(d));

    const x = signal(0);
    const log: number[] = [];
    const stop = effect(() => {
      log.push(x.get());
    });

    await batch(async () => {
      x.set(1);
      await Promise.resolve();
      // Runs unbatched after await
      x.set(2);
      x.set(3);
    });

    expect(log).toEqual([0, 1, 2, 3]);
    expect(diags.some((d) => d.code === "LOOM_RUNTIME_ASYNC_BATCH" && d.severity === "warning")).toBe(true);

    stop();
    off();
  });

  it("handles throw inside outermost batch: no rollback, error-isolated flush before rethrow, clean recovery", () => {
    const a = signal(0);
    const seenHealthy: number[] = [];
    const diags: LoomDiagnostic[] = [];
    const off = onRuntimeDiagnostic((d) => diags.push(d));

    const stopBad = effect(() => {
      if (a.get() === 1) {
        throw new Error("secondary observer failure");
      }
    });
    const stopHealthy = effect(() => {
      seenHealthy.push(a.get());
    });
    expect(seenHealthy).toEqual([0]);

    const originalError = new Error("batch failure");
    expect(() => {
      batch(() => {
        a.set(1);
        throw originalError;
      });
    }).toThrow(originalError);

    // 1. No rollback: write before throw persisted
    expect(a.get()).toBe(1);
    // 2. Healthy observer still flushed despite sibling observer throwing
    expect(seenHealthy).toEqual([0, 1]);
    // 3. Secondary observer error was reported via diagnostics without masking originalError
    expect(diags.some((d) => d.code === "LOOM_RUNTIME_EFFECT_ERROR")).toBe(true);
    // 4. Scheduler fully recovered for subsequent updates
    a.set(2);
    expect(seenHealthy).toEqual([0, 1, 2]);

    stopBad();
    stopHealthy();
    off();
  });

  it("defers flush when an inner nested batch throws and outer batch catches", () => {
    const a = signal(0);
    const log: number[] = [];
    const stop = effect(() => {
      log.push(a.get());
    });

    batch(() => {
      try {
        batch(() => {
          a.set(1);
          throw new Error("inner fail");
        });
      } catch {
        // Still inside outer batch: flush must NOT have happened yet
        expect(log).toEqual([0]);
      }
      a.set(2);
      expect(log).toEqual([0]);
    });

    expect(log).toEqual([0, 2]);
    stop();
  });

  it("isolates errors during normal flush, routes to owner error handler, and aggregates multiple unhandled errors", () => {
    const s = signal(0);
    const healthyLog: number[] = [];

    // Handled via owner error boundary
    const caught: unknown[] = [];
    createRoot((dispose) => {
      registerOwnerErrorHandler(getOwner()!, (err) => {
        caught.push(err);
        return true;
      });
      effect(() => {
        if (s.get() === 1) throw new Error("caught by boundary");
      });
      effect(() => {
        healthyLog.push(s.get());
      });

      s.set(1);
      expect(caught).toHaveLength(1);
      expect(healthyLog).toEqual([0, 1]);
      dispose();
    });

    // Multiple unhandled errors -> all remaining effects still flush, throws AggregateError
    const s2 = signal(0);
    const healthy2: number[] = [];
    const stop1 = effect(() => {
      if (s2.get() === 1) throw new Error("err1");
    });
    const stop2 = effect(() => {
      if (s2.get() === 1) throw new Error("err2");
    });
    const stop3 = effect(() => {
      healthy2.push(s2.get());
    });

    let thrown: unknown;
    try {
      s2.set(1);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors).toHaveLength(2);
    expect(healthy2).toEqual([0, 1]);

    // Scheduler remains healthy afterwards
    s2.set(2);
    expect(healthy2).toEqual([0, 1, 2]);

    stop1();
    stop2();
    stop3();
  });

  it("restores scheduler context before invoking owner error handlers (for both effect and cleanup errors)", () => {
    const trigger = signal(0);
    const unrelated = signal("u0");
    const fallbackError = signal<string | null>(null);
    let failingEffectRuns = 0;
    let fallbackCleaned = false;
    let disposeChildSubtree: (() => void) | null = null;

    createRoot((disposeBoundary) => {
      const boundaryOwner = getOwner()!;

      registerOwnerErrorHandler(boundaryOwner, (err) => {
        // 1. Owner is boundaryOwner, NOT the failing effect's runOwner
        expect(getOwner()).toBe(boundaryOwner);
        // 2. Reading a signal inside the handler MUST NOT subscribe the failing effect
        void unrelated.get();
        // 3. Writing a signal inside the handler MUST succeed (execPhase restored to IDLE)
        fallbackError.set(err instanceof Error ? err.message : String(err));
        // 4. Disposing the failed child subtree while mounting fallback under boundaryOwner
        //    MUST NOT dispose the newly mounted fallback!
        disposeChildSubtree?.();
        disposeChildSubtree = null;
        createRoot(() => {
          onCleanup(() => {
            fallbackCleaned = true;
          });
        });
        return true;
      });

      createRoot((disposeChild) => {
        disposeChildSubtree = disposeChild;
        effect(() => {
          failingEffectRuns += 1;
          if (trigger.get() === 1) {
            throw new Error("reactive boom");
          }
        });
      });

      expect(failingEffectRuns).toBe(1);
      trigger.set(1);
      expect(failingEffectRuns).toBe(2);
      expect(fallbackError.get()).toBe("reactive boom");
      expect(fallbackCleaned).toBe(false);

      // Mutating `unrelated` MUST NOT re-trigger anything in the disposed/failing effect
      unrelated.set("u1");
      expect(failingEffectRuns).toBe(2);

      // Also verify cleanup error invokes handler with clean restored phase (can write signal!)
      const cleanupCaptured = signal<string | null>(null);
      createRoot((disposeInner) => {
        const innerBoundary = getOwner()!;
        registerOwnerErrorHandler(innerBoundary, (err) => {
          expect(getOwner()).toBe(innerBoundary);
          cleanupCaptured.set(err instanceof Error ? err.message : String(err));
          return true;
        });
        const stopEff = effect(() => {
          onCleanup(() => {
            throw new Error("cleanup boom");
          });
        });
        stopEff();
        expect(cleanupCaptured.get()).toBe("cleanup boom");
        disposeInner();
      });

      disposeBoundary();
      expect(fallbackCleaned).toBe(true);
    });
  });

  it("rejects signal and binding writes during computed evaluation (including equal-value and untrack)", () => {
    const a = signal(1, { name: "a" });
    const b = signal(10, { name: "b" });
    let updateCallbackCalled = false;
    let bindingSetterCalled = false;
    const bindB = binding({
      get: () => b.get(),
      set: (v) => {
        bindingSetterCalled = true;
        b.set(v);
      },
      name: "bindB",
    });

    // Direct set (even equal value!)
    const badSet = computed(
      () => {
        a.set(a.peek());
        return 0;
      },
      { name: "badSet" }
    );

    let err: unknown;
    try {
      badSet.get();
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(LoomRuntimeError);
    expect((err as LoomRuntimeError).code).toBe("LOOM_RUNTIME_WRITE_IN_COMPUTED");
    expect((err as LoomRuntimeError).diagnostic.schemaVersion).toBe(LOOM_SCHEMA_VERSION);
    expect(a.peek()).toBe(1);

    // update() callback must NOT run
    const badUpdate = computed(() => {
      b.update((n) => {
        updateCallbackCalled = true;
        return n + 1;
      });
      return 0;
    });
    expect(() => badUpdate.get()).toThrowError(LoomRuntimeError);
    expect(updateCallbackCalled).toBe(false);
    expect(b.peek()).toBe(10);

    // binding.set inside untrack inside computed must STILL reject
    const badUntrackedBinding = computed(() => {
      untrack(() => {
        bindB.set(99);
      });
      return 0;
    });
    expect(() => badUntrackedBinding.get()).toThrowError(LoomRuntimeError);
    expect(bindingSetterCalled).toBe(false);
    expect(b.peek()).toBe(10);

    // Tracking & phase restored after throws: normal writes work
    a.set(5);
    expect(a.peek()).toBe(5);
  });

  it("rejects synchronous signal writes inside effect body and effect cleanup, while allowing async callbacks and internal signals", async () => {
    const trigger = signal(0, { name: "trigger" });
    const target = signal(0, { name: "target" });

    // Synchronous write (even equal value) in effect body throws LOOM_RUNTIME_WRITE_IN_EFFECT
    let caught: unknown;
    createRoot((disposeBad) => {
      try {
        effect(
          () => {
            void trigger.get();
            target.set(target.peek());
          },
          { name: "badEffect" }
        );
      } catch (e) {
        caught = e;
      }
      disposeBad();
    });
    expect(caught).toBeInstanceOf(LoomRuntimeError);
    expect((caught as LoomRuntimeError).code).toBe("LOOM_RUNTIME_WRITE_IN_EFFECT");
    expect(target.peek()).toBe(0);

    // Synchronous write inside effect cleanup throws LOOM_RUNTIME_WRITE_IN_EFFECT
    const stopCleanupBad = effect(() => {
      void trigger.get();
      onCleanup(() => {
        target.set(42);
      });
    });
    let cleanupErr: unknown;
    try {
      stopCleanupBad();
    } catch (e) {
      cleanupErr = e;
    }
    expect(cleanupErr).toBeInstanceOf(LoomRuntimeError);
    expect((cleanupErr as LoomRuntimeError).code).toBe("LOOM_RUNTIME_WRITE_IN_EFFECT");
    expect(target.peek()).toBe(0);

    // Async callback registered by effect IS allowed to write signals
    let asyncDone = false;
    const stopAsync = effect(() => {
      const v = trigger.get();
      if (v === 1) {
        queueMicrotask(() => {
          target.set(100);
          asyncDone = true;
        });
      }
    });
    trigger.set(1);
    await Promise.resolve();
    expect(asyncDone).toBe(true);
    expect(target.peek()).toBe(100);
    stopAsync();

    // Internal signal write hook works inside effect without unlocking user signal writes
    const internalRow = createInternalSignal("init");
    const observedInternal: string[] = [];
    const stopInternalWatcher = effect(() => {
      observedInternal.push(internalRow.get());
    });
    const stopController = effect(() => {
      const v = trigger.get();
      setInternalSignal(internalRow, `row-${v}`);
    });
    expect(observedInternal).toEqual(["init", "row-1"]);
    trigger.set(2);
    expect(observedInternal).toEqual(["init", "row-1", "row-2"]);
    stopController();
    stopInternalWatcher();
  });

  it("detects self, multi-node, and dynamic cycles in computed with cyclePath and recovers cleanly", () => {
    // 1. Self-cycle
    const selfComp: { get(): number } = computed((): number => selfComp.get() + 1, { name: "self" });
    let err1: unknown;
    try {
      selfComp.get();
    } catch (e) {
      err1 = e;
    }
    expect(err1).toBeInstanceOf(LoomRuntimeError);
    expect((err1 as LoomRuntimeError).code).toBe("LOOM_RUNTIME_CYCLE");
    const path1 = (err1 as LoomRuntimeError).diagnostic.details?.["cyclePath"] as string[];
    expect(path1).toHaveLength(2);
    expect(path1[0]).toBe(path1[1]);

    // 2. 3-node dynamic cycle that recovers when branch flips back
    const cyclic = signal(false);
    const c: { get(): number } = computed((): number => (cyclic.get() ? a.get() + 1 : 10), { name: "C" });
    const b = computed(() => c.get() + 1, { name: "B" });
    const a = computed(() => b.get() + 1, { name: "A" });

    expect(a.get()).toBe(12);

    cyclic.set(true);
    let err2: unknown;
    try {
      a.get();
    } catch (e) {
      err2 = e;
    }
    expect(err2).toBeInstanceOf(LoomRuntimeError);
    expect((err2 as LoomRuntimeError).code).toBe("LOOM_RUNTIME_CYCLE");
    const path2 = (err2 as LoomRuntimeError).diagnostic.details?.["cyclePath"] as string[];
    expect(path2.length).toBe(4);
    expect(path2[0]).toContain("A");
    expect(path2[1]).toContain("B");
    expect(path2[2]).toContain("C");
    expect(path2[3]).toContain("A");

    // Flipping cyclic back to false recovers cleanly!
    cyclic.set(false);
    expect(a.get()).toBe(12);
  });

  it("caches computed errors until tracked dependency changes and allows downstream catch/recovery", () => {
    const denom = signal(0);
    let evals = 0;
    const ratio = computed(() => {
      evals += 1;
      const d = denom.get();
      if (d === 0) throw new Error("divide by zero");
      return 100 / d;
    });

    const safe = computed(() => {
      try {
        return `ok:${ratio.get()}`;
      } catch (e) {
        return `err:${(e as Error).message}`;
      }
    });

    expect(() => ratio.get()).toThrow("divide by zero");
    expect(evals).toBe(1);
    // Cached: re-reading while denom unchanged does not re-evaluate
    expect(() => ratio.get()).toThrow("divide by zero");
    expect(evals).toBe(1);

    // Downstream computed catches and recovers when denom changes
    const log: string[] = [];
    const stop = effect(() => {
      log.push(safe.get());
    });
    expect(log).toEqual(["err:divide by zero"]);
    expect(evals).toBe(1);

    denom.set(4);
    expect(evals).toBe(2);
    expect(log).toEqual(["err:divide by zero", "ok:25"]);
    stop();
  });
});
