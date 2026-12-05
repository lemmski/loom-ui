import { describe, expect, it } from "vitest";
import {
  createRoot,
  effect,
  resource,
  runWithOwner,
  signal,
  getOwner,
  type LoomDiagnostic,
  type ResourceFetcherContext,
} from "@loom-ui/solid";
import {
  getSolidRuntimeStats,
  onSolidDiagnostic,
  setSolidDevHooks,
  type LoomDevHooks,
} from "@loom-ui/solid/internal";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("@loom-ui/solid async resource primitive", () => {
  it("handles idle/pending/success/error states, active falsy sources ('' and 0), and Object.is deduplication", async () => {
    const query = signal<string | number | null | undefined | false>(null);
    const calls: Array<{ q: string | number; reqId: number }> = [];
    const deferreds = new Map<number, Deferred<string>>();

    let res!: ReturnType<typeof resource<string | number, string>>;
    const dispose = createRoot((d) => {
      res = resource(
        () => query.get(),
        (q, ctx) => {
          calls.push({ q, reqId: ctx.requestId });
          const def = createDeferred<string>();
          deferreds.set(ctx.requestId, def);
          return def.promise;
        },
        { name: "search" }
      );
      return d;
    });

    expect(res.state.get()).toEqual({ status: "idle", data: undefined, error: undefined });
    expect(res.loading.get()).toBe(false);
    expect(calls).toHaveLength(0);

    // "" and 0 are active sources
    query.set("");
    expect(res.status.get()).toBe("pending");
    expect(res.loading.get()).toBe(true);
    expect(calls).toEqual([{ q: "", reqId: 1 }]);

    deferreds.get(1)!.resolve("empty-results");
    await flushMicrotasks();
    expect(res.state.get()).toEqual({ status: "success", data: "empty-results", error: undefined });

    query.set(0);
    expect(calls).toHaveLength(2);
    deferreds.get(2)!.resolve("zero-results");
    await flushMicrotasks();
    expect(res.data.get()).toBe("zero-results");

    // false returns to idle
    query.set(false);
    expect(res.state.get()).toEqual({ status: "idle", data: undefined, error: undefined });

    // Object.is deduplication on source derivation
    const filter = signal({ q: "solid", page: 1 });
    let fetchCount = 0;
    const disposeDedup = createRoot((d) => {
      resource(
        () => filter.get().q,
        async (q) => {
          fetchCount += 1;
          return q;
        }
      );
      return d;
    });

    expect(fetchCount).toBe(1);
    filter.set({ q: "solid", page: 2 });
    expect(fetchCount).toBe(1);
    filter.set({ q: "loom", page: 2 });
    expect(fetchCount).toBe(2);

    dispose();
    disposeDedup();
  });

  it("aborts superseded requests and rejects BOTH stale success and stale error completions even when AbortSignal is ignored", async () => {
    const query = signal("first");
    const contexts: ResourceFetcherContext[] = [];
    const deferreds: Array<Deferred<string>> = [];

    let res!: ReturnType<typeof resource<string, string>>;
    const dispose = createRoot((d) => {
      res = resource(
        () => query.get(),
        (_q, ctx) => {
          contexts.push(ctx);
          const def = createDeferred<string>();
          deferreds.push(def);
          return def.promise;
        }
      );
      return d;
    });

    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.signal.aborted).toBe(false);
    expect(contexts[0]!.requestId).toBe(1);

    query.set("second");
    expect(contexts[0]!.signal.aborted).toBe(true);
    expect(contexts[1]!.requestId).toBe(2);

    query.set("third");
    expect(contexts[1]!.signal.aborted).toBe(true);
    expect(contexts[2]!.requestId).toBe(3);

    // #3 finishes first
    deferreds[2]!.resolve("ok-3");
    await flushMicrotasks();
    expect(res.state.get()).toEqual({ status: "success", data: "ok-3", error: undefined });

    // Stale #1 resolves late -> ignored
    deferreds[0]!.resolve("stale-1");
    await flushMicrotasks();
    expect(res.state.get()).toEqual({ status: "success", data: "ok-3", error: undefined });

    // Stale #2 rejects late -> ignored (no error state, no unhandled rejection)
    deferreds[1]!.reject(new Error("stale-2-err"));
    await flushMicrotasks();
    expect(res.state.get()).toEqual({ status: "success", data: "ok-3", error: undefined });

    dispose();
  });

  it("honors retainPreviousData true vs false, initialData, refetch(), abort(), and sync throws", async () => {
    const q1 = signal("a");
    const defs1: Array<Deferred<string>> = [];
    let rRetain!: ReturnType<typeof resource<string, string>>;

    const d1 = createRoot((d) => {
      rRetain = resource(
        () => q1.get(),
        () => {
          const def = createDeferred<string>();
          defs1.push(def);
          return def.promise;
        },
        { initialData: "seed" }
      );
      return d;
    });

    // Starts pending while retaining initialData
    expect(rRetain.status.get()).toBe("pending");
    expect(rRetain.data.get()).toBe("seed");

    defs1[0]!.resolve("data-a");
    await flushMicrotasks();
    expect(rRetain.data.get()).toBe("data-a");

    // Next fetch fails -> retainPreviousData: true keeps "data-a"
    q1.set("b");
    expect(rRetain.status.get()).toBe("pending");
    expect(rRetain.data.get()).toBe("data-a");

    const boom = new Error("network");
    defs1[1]!.reject(boom);
    await flushMicrotasks();
    expect(rRetain.status.get()).toBe("error");
    expect(rRetain.error.get()).toBe(boom);
    expect(rRetain.data.get()).toBe("data-a");

    // refetch() starts a fresh request and abort() cancels pending -> idle
    rRetain.refetch();
    expect(rRetain.status.get()).toBe("pending");
    expect(rRetain.requestId.get()).toBe(3);
    rRetain.abort();
    expect(rRetain.status.get()).toBe("idle");
    defs1[2]!.resolve("after-abort");
    await flushMicrotasks();
    expect(rRetain.status.get()).toBe("idle");
    d1();

    // retainPreviousData: false clears data on pending and error
    const q2 = signal("x");
    const defs2: Array<Deferred<string>> = [];
    let rClear!: ReturnType<typeof resource<string, string>>;
    const d2 = createRoot((d) => {
      rClear = resource(
        () => q2.get(),
        () => {
          const def = createDeferred<string>();
          defs2.push(def);
          return def.promise;
        },
        { retainPreviousData: false }
      );
      return d;
    });

    defs2[0]!.resolve("val-x");
    await flushMicrotasks();
    expect(rClear.data.get()).toBe("val-x");

    q2.set("y");
    expect(rClear.status.get()).toBe("pending");
    expect(rClear.data.get()).toBeUndefined();

    defs2[1]!.reject(new Error("fail-y"));
    await flushMicrotasks();
    expect(rClear.status.get()).toBe("error");
    expect(rClear.data.get()).toBeUndefined();
    d2();

    // Synchronous throw in fetcher transitions cleanly to error
    let rSyncThrow!: ReturnType<typeof resource<string, string>>;
    const d3 = createRoot((d) => {
      rSyncThrow = resource(
        () => "go",
        () => {
          throw new Error("sync-boom");
        }
      );
      return d;
    });
    expect(rSyncThrow.status.get()).toBe("error");
    expect((rSyncThrow.error.get() as Error).message).toBe("sync-boom");
    d3();
  });

  it("batches async completion atomically, guards post-disposal commits, and reports dev hooks cleanly", async () => {
    const before = getSolidRuntimeStats();
    const transitions: string[] = [];
    const hooks: LoomDevHooks = {
      onResourceState(info) {
        transitions.push(`${info.status}#${info.requestId}`);
      },
    };

    setSolidDevHooks(hooks);
    try {
      const def = createDeferred<string>();
      const snapshots: Array<string> = [];
      let res!: ReturnType<typeof resource<string, string>>;
      let capturedSignal!: AbortSignal;

      const dispose = createRoot((d) => {
        res = resource(
          () => "item-1",
          (_src, ctx) => {
            capturedSignal = ctx.signal;
            return def.promise;
          },
          { name: "itemRes" }
        );
        effect(() => {
          snapshots.push(`${res.status.get()}:${String(res.loading.get())}:${String(res.data.get())}`);
        });
        return d;
      });

      expect(snapshots).toEqual(["pending:true:undefined"]);

      def.resolve("loaded-item");
      await flushMicrotasks();
      // Atomic single transition from pending -> success
      expect(snapshots).toEqual(["pending:true:undefined", "success:false:loaded-item"]);
      expect(transitions).toEqual(["pending#1", "success#1"]);

      // Disposal guard prevents post-unmount commits
      const def2 = createDeferred<string>();
      let res2!: ReturnType<typeof resource<string, string>>;
      let capturedOwner!: ReturnType<typeof getOwner>;
      const dispose2 = createRoot((d) => {
        capturedOwner = getOwner();
        res2 = resource(
          () => "item-2",
          (_src, ctx) => {
            capturedSignal = ctx.signal;
            return def2.promise;
          }
        );
        return d;
      });

      dispose2();
      expect(capturedSignal.aborted).toBe(true);
      def2.resolve("after-dispose");
      await flushMicrotasks();
      expect(res2.status.get()).toBe("pending"); // Never committed after dispose

      // Creating under disposed owner emits LOOM_RUNTIME_DISPOSED_OWNER
      const diags: LoomDiagnostic[] = [];
      const off = onSolidDiagnostic((diag) => diags.push(diag));
      runWithOwner(capturedOwner, () => {
        resource(() => "x", async () => "y");
      });
      expect(diags.some((d) => d.code === "LOOM_RUNTIME_DISPOSED_OWNER")).toBe(true);
      off();

      dispose();
    } finally {
      setSolidDevHooks(null);
    }

    const after = getSolidRuntimeStats();
    expect(after.activeResources).toBe(before.activeResources);
    expect(after.activeOwners).toBe(before.activeOwners);
    expect(after.activeEffects).toBe(before.activeEffects);
  });
});
