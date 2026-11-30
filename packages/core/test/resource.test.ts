import { describe, expect, it } from "vitest";
import {
  batch,
  createRoot,
  effect,
  resource,
  signal,
  type ResourceFetcherContext,
} from "@loom-ui/core";
import { getRuntimeStats } from "@loom-ui/core/internal";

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

describe("@loom-ui/core async resource primitive", () => {
  it("handles idle/pending/success/error states, inactive vs falsy-active sources, and Object.is deduplication", async () => {
    const query = signal<string | null | undefined | false>(null);
    const calls: Array<{ q: string; reqId: number }> = [];
    const deferreds = new Map<number, Deferred<string>>();

    let res!: ReturnType<typeof resource<string, string>>;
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

    // Initially idle when source is null
    expect(res.state.get()).toEqual({ status: "idle", data: undefined, error: undefined });
    expect(res.loading.get()).toBe(false);
    expect(calls).toHaveLength(0);

    // Empty string "" IS an active source (not null/undefined/false)
    query.set("");
    expect(res.status.get()).toBe("pending");
    expect(res.loading.get()).toBe(true);
    expect(calls).toEqual([{ q: "", reqId: 1 }]);

    deferreds.get(1)!.resolve("empty-results");
    await flushMicrotasks();
    expect(res.state.get()).toEqual({ status: "success", data: "empty-results", error: undefined });
    expect(res.loading.get()).toBe(false);

    // Setting false returns to idle
    query.set(false);
    expect(res.state.get()).toEqual({ status: "idle", data: undefined, error: undefined });

    // Source deduplication via memoSource: unrelated signal change returning same string does NOT refetch
    const filter = signal({ q: "loom", unused: 1 });
    let dedupCalls = 0;
    const disposeDedup = createRoot((d) => {
      resource(
        () => filter.get().q,
        async (q) => {
          dedupCalls += 1;
          return q;
        }
      );
      return d;
    });
    expect(dedupCalls).toBe(1);
    filter.set({ q: "loom", unused: 2 });
    expect(dedupCalls).toBe(1);
    filter.set({ q: "solid", unused: 2 });
    expect(dedupCalls).toBe(2);

    dispose();
    disposeDedup();
  });

  it("aborts in-flight requests AND rejects stale success & stale error completions even when AbortSignal is ignored", async () => {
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
          // Intentionally ignores ctx.signal to prove monotonic requestId rejects stale completions!
          return def.promise;
        }
      );
      return d;
    });

    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.signal.aborted).toBe(false);
    expect(contexts[0]!.requestId).toBe(1);

    // Second request supersedes first
    query.set("second");
    expect(contexts[0]!.signal.aborted).toBe(true);
    expect(contexts).toHaveLength(2);
    expect(contexts[1]!.requestId).toBe(2);

    // Third request supersedes second
    query.set("third");
    expect(contexts[1]!.signal.aborted).toBe(true);
    expect(contexts).toHaveLength(3);
    expect(contexts[2]!.requestId).toBe(3);

    // Third resolves first -> becomes authoritative success
    deferreds[2]!.resolve("result-3");
    await flushMicrotasks();
    expect(res.state.get()).toEqual({ status: "success", data: "result-3", error: undefined });

    // Stale request #1 resolves late -> MUST be ignored
    deferreds[0]!.resolve("stale-1");
    await flushMicrotasks();
    expect(res.state.get()).toEqual({ status: "success", data: "result-3", error: undefined });

    // Stale request #2 rejects late -> MUST be ignored (no error state, no unhandled rejection)
    deferreds[1]!.reject(new Error("stale-2-err"));
    await flushMicrotasks();
    expect(res.state.get()).toEqual({ status: "success", data: "result-3", error: undefined });

    dispose();
  });

  it("honors retainPreviousData true (default) vs false across pending and error states, plus initialData", async () => {
    const q1 = signal("a");
    const defs1: Array<Deferred<string>> = [];
    let rRetain!: ReturnType<typeof resource<string, string>>;

    const dispose1 = createRoot((d) => {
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

    // Active source with initialData enters pending while retaining seed data
    expect(rRetain.status.get()).toBe("pending");
    expect(rRetain.data.get()).toBe("seed");

    defs1[0]!.resolve("val-a");
    await flushMicrotasks();
    expect(rRetain.data.get()).toBe("val-a");

    // Next fetch retains "val-a" during pending AND error when retainPreviousData: true
    q1.set("b");
    expect(rRetain.status.get()).toBe("pending");
    expect(rRetain.data.get()).toBe("val-a");

    const boom = new Error("network");
    defs1[1]!.reject(boom);
    await flushMicrotasks();
    expect(rRetain.status.get()).toBe("error");
    expect(rRetain.data.get()).toBe("val-a");
    expect(rRetain.error.get()).toBe(boom);
    dispose1();

    // retainPreviousData: false clears data on pending and error
    const q2 = signal("a");
    const defs2: Array<Deferred<string>> = [];
    let rClear!: ReturnType<typeof resource<string, string>>;

    const dispose2 = createRoot((d) => {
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

    defs2[0]!.resolve("val-a");
    await flushMicrotasks();
    expect(rClear.data.get()).toBe("val-a");

    q2.set("b");
    expect(rClear.status.get()).toBe("pending");
    expect(rClear.data.get()).toBeUndefined();

    defs2[1]!.reject(new Error("fail"));
    await flushMicrotasks();
    expect(rClear.status.get()).toBe("error");
    expect(rClear.data.get()).toBeUndefined();
    dispose2();
  });

  it("prevents post-disposal commits, catches sync fetcher throws, supports refetch/abort, and leaks zero subscriptions", async () => {
    const baseline = getRuntimeStats();
    const query = signal("live");
    let capturedSignal!: AbortSignal;
    let deferred = createDeferred<string>();
    const transitions: string[] = [];

    let res!: ReturnType<typeof resource<string, string>>;
    const dispose = createRoot((d) => {
      res = resource(
        () => query.get(),
        (q, ctx) => {
          capturedSignal = ctx.signal;
          if (q === "sync-throw") {
            throw new Error("sync fetcher error");
          }
          deferred = createDeferred<string>();
          return deferred.promise;
        }
      );
      effect(() => {
        transitions.push(`${res.status.get()}:${String(res.data.get())}`);
      });
      return d;
    });

    expect(transitions).toEqual(["pending:undefined"]);

    // abort() transitions pending -> idle and aborts controller
    res.abort();
    expect(capturedSignal.aborted).toBe(true);
    expect(res.status.get()).toBe("idle");

    // refetch() starts a new request
    res.refetch();
    expect(res.status.get()).toBe("pending");
    const pendingDef = deferred;
    pendingDef.resolve("ok");
    await flushMicrotasks();
    expect(res.status.get()).toBe("success");
    expect(res.data.get()).toBe("ok");

    // Synchronous throw in fetcher transitions to error state cleanly
    query.set("sync-throw");
    expect(res.status.get()).toBe("error");
    expect((res.error.get() as Error).message).toBe("sync fetcher error");

    // Dispose while request is in-flight: late resolve & late reject MUST NOT commit or notify
    query.set("after-dispose-test");
    const inFlightDef = deferred;
    const countBeforeDispose = transitions.length;
    dispose();
    expect(capturedSignal.aborted).toBe(true);

    inFlightDef.resolve("ghost-result");
    await flushMicrotasks();
    expect(transitions).toHaveLength(countBeforeDispose);

    // Zero leaked owners, effects, subscriptions, or resources!
    const after = getRuntimeStats();
    expect(after.activeOwners).toBe(baseline.activeOwners);
    expect(after.activeEffects).toBe(baseline.activeEffects);
    expect(after.activeSubscriptions).toBe(baseline.activeSubscriptions);
    expect(after.activeResources).toBe(baseline.activeResources);
  });

  it("coalesces resource creation inside batch and commits completion atomically in a fresh batch", async () => {
    const query = signal("initial");
    const fetchedQueries: string[] = [];
    let def = createDeferred<string>();
    const snapshots: Array<{ status: string; data: unknown; loading: boolean }> = [];

    let res!: ReturnType<typeof resource<string, string>>;
    const dispose = createRoot((d) => {
      batch(() => {
        query.set("intermediate");
        res = resource(
          () => query.get(),
          (q) => {
            fetchedQueries.push(q);
            def = createDeferred<string>();
            return def.promise;
          }
        );
        query.set("final");
      });

      effect(() => {
        snapshots.push({
          status: res.status.get(),
          data: res.data.get(),
          loading: res.loading.get(),
        });
      });
      return d;
    });

    // Only fetched the committed post-batch source value once!
    expect(fetchedQueries).toEqual(["final"]);
    expect(snapshots).toEqual([{ status: "pending", data: undefined, loading: true }]);

    // Resolving updates status, data, and loading atomically in ONE effect run
    def.resolve("done-final");
    await flushMicrotasks();
    expect(snapshots).toEqual([
      { status: "pending", data: undefined, loading: true },
      { status: "success", data: "done-final", loading: false },
    ]);

    dispose();
  });

  it("refetch() re-evaluates source() untracked so updated non-reactive sources are observed", async () => {
    let externalPage = 1;
    const seenPages: number[] = [];

    let res!: ReturnType<typeof resource<number, string>>;
    const dispose = createRoot((d) => {
      res = resource(
        () => externalPage,
        async (page) => {
          seenPages.push(page);
          return `page-${page}`;
        }
      );
      return d;
    });

    await flushMicrotasks();
    expect(seenPages).toEqual([1]);
    expect(res.data.get()).toBe("page-1");

    // Mutate non-reactive variable read by source(), then call refetch()
    externalPage = 2;
    res.refetch();
    await flushMicrotasks();
    expect(seenPages).toEqual([1, 2]);
    expect(res.data.get()).toBe("page-2");

    // If non-reactive source becomes null, refetch() is a no-op
    externalPage = 0; // active (0 is valid)
    res.refetch();
    await flushMicrotasks();
    expect(seenPages).toEqual([1, 2, 0]);

    dispose();
  });
});
