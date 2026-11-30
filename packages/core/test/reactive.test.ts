import { describe, expect, it } from "vitest";
import {
  batch,
  binding,
  computed,
  createRoot,
  effect,
  isBindable,
  isReadable,
  isWritable,
  readonly,
  signal,
  untrack,
  type Bindable,
  type Computed,
  type Readable,
  type ReadonlySignal,
  type Writable,
} from "@loom-ui/core";
import { getRuntimeStats } from "@loom-ui/core/internal";

describe("@loom-ui/core reactive primitives & push-pull graph", () => {
  it("enforces Readable vs Writable capability hierarchy at compile time and runtime", () => {
    const count = signal(1, { name: "count" });
    const doubled = computed(() => count.get() * 2, { name: "doubled" });
    const ro = readonly(count);
    const adapter = binding({
      get: () => String(count.get()),
      set: (v) => count.set(Number(v)),
      name: "countStr",
    });

    // Compile-time type safety assertions:
    const r1: Readable<number> = count;
    const r2: Readable<number> = doubled;
    const r3: Readable<number> = ro;
    const w1: Writable<number> = count;
    const b1: Bindable<number> = count;
    const b2: Bindable<string> = adapter;
    const c1: Computed<number> = doubled;
    const ro1: ReadonlySignal<number> = ro;
    expect([r1.peek(), r2.peek(), r3.peek(), w1.peek(), b1.peek(), b2.peek(), c1.peek(), ro1.peek()]).toEqual([
      1, 2, 1, 1, 1, "1", 2, 1,
    ]);

    // @ts-expect-error computed MUST NOT satisfy Writable<T>
    const badWritableFromComputed: Writable<number> = doubled;
    // @ts-expect-error readonly(sig) MUST NOT satisfy Writable<T>
    const badWritableFromReadonly: Writable<number> = ro;
    // @ts-expect-error computed MUST NOT satisfy Bindable<T>
    const badBindableFromComputed: Bindable<number> = doubled;
    void badWritableFromComputed;
    void badWritableFromReadonly;
    void badBindableFromComputed;

    // Runtime capability assertions:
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
    expect("set" in ro).toBe(false);
    expect("update" in ro).toBe(false);

    expect(isReadable(adapter)).toBe(true);
    expect(isWritable(adapter)).toBe(true);
    expect(isBindable(adapter)).toBe(true);
    expect(adapter.kind).toBe("binding");

    expect(isReadable(null)).toBe(false);
    expect(isReadable(42)).toBe(false);
    expect(isWritable({ get: () => 1, peek: () => 1 })).toBe(false);
  });

  it("supports Object.is default equality and custom equality on signal and computed", () => {
    const num = signal(Number.NaN);
    let runs = 0;
    const stop = effect(() => {
      num.get();
      runs += 1;
    });
    expect(runs).toBe(1);

    // Object.is(NaN, NaN) is true -> suppressed
    num.set(Number.NaN);
    expect(runs).toBe(1);

    // Object.is(+0, -0) is false -> triggers
    num.set(+0);
    expect(runs).toBe(2);
    num.set(-0);
    expect(runs).toBe(3);
    stop();

    // Custom equality on signal
    const point = signal({ x: 1, y: 2 }, { equals: (a, b) => a.x === b.x && a.y === b.y });
    let pointRuns = 0;
    const stopPoint = effect(() => {
      point.get();
      pointRuns += 1;
    });
    expect(pointRuns).toBe(1);
    point.set({ x: 1, y: 2 });
    expect(pointRuns).toBe(1);
    point.set({ x: 1, y: 3 });
    expect(pointRuns).toBe(2);
    stopPoint();

    // Custom equality & early cutoff on computed
    const raw = signal(1);
    let parityEvals = 0;
    const parity = computed(
      () => {
        parityEvals += 1;
        return { even: raw.get() % 2 === 0 };
      },
      { equals: (a, b) => a.even === b.even }
    );
    let effectRuns = 0;
    let lastEven: boolean | undefined;
    const stopParity = effect(() => {
      effectRuns += 1;
      lastEven = parity.get().even;
    });
    expect(parityEvals).toBe(1);
    expect(effectRuns).toBe(1);
    expect(lastEven).toBe(false);

    // 1 -> 3: parity re-evaluates, equality cutoff prevents effect rerun
    raw.set(3);
    expect(parityEvals).toBe(2);
    expect(effectRuns).toBe(1);

    // 3 -> 4: parity changes, effect runs
    raw.set(4);
    expect(parityEvals).toBe(3);
    expect(effectRuns).toBe(2);
    expect(lastEven).toBe(true);
    stopParity();
  });

  it("evaluates computed lazily, caches unobserved reads, and evaluates stale values on peek()", () => {
    const a = signal(2);
    let evalCount = 0;
    const sq = computed(() => {
      evalCount += 1;
      return a.get() * a.get();
    });

    // Never evaluated before first read
    expect(evalCount).toBe(0);
    a.set(3);
    expect(evalCount).toBe(0);

    // Cached across repeated reads while unchanged
    expect(sq.get()).toBe(9);
    expect(evalCount).toBe(1);
    expect(sq.get()).toBe(9);
    expect(evalCount).toBe(1);

    // Unobserved write stays lazy until read
    a.set(4);
    expect(evalCount).toBe(1);

    // peek() evaluates stale computed without subscribing outer observer
    let outerRuns = 0;
    let seenPeek = 0;
    const stop = effect(() => {
      outerRuns += 1;
      seenPeek = sq.peek();
    });
    expect(outerRuns).toBe(1);
    expect(seenPeek).toBe(16);
    expect(evalCount).toBe(2);

    // Changing `a` does NOT trigger outer effect because outer used peek()
    a.set(5);
    expect(outerRuns).toBe(1);
    expect(sq.peek()).toBe(25);
    expect(evalCount).toBe(3);
    stop();
  });

  it("guarantees glitch-free propagation across simple, deep, and asymmetric diamond graphs", () => {
    // Classic diamond: S -> A, B -> C -> E
    const s = signal(1);
    const a = computed(() => s.get() * 2);
    const b = computed(() => s.get() * 10);
    const sum = computed(() => a.get() + b.get());
    const observed: Array<[number, number, number]> = [];

    const stop = effect(() => {
      observed.push([a.get(), b.get(), sum.get()]);
    });
    expect(observed).toEqual([[2, 10, 12]]);

    s.set(2);
    expect(observed).toEqual([
      [2, 10, 12],
      [4, 20, 24],
    ]);

    // Asymmetric depth diamond: S -> D1 -> D2 -> Join, and S -> Join
    const d1 = computed(() => s.get() + 1);
    const d2 = computed(() => d1.get() * 2);
    const join = computed(() => `${s.get()}:${d2.get()}`);
    const joinLog: string[] = [];
    const stopJoin = effect(() => {
      joinLog.push(join.get());
    });
    expect(joinLog).toEqual(["2:6"]);

    s.set(5);
    expect(joinLog).toEqual(["2:6", "5:12"]);

    // Verify computed invariant inside effect: d2 === (s + 1) * 2 always
    batch(() => {
      s.set(10);
      expect(join.get()).toBe("10:22");
      s.set(20);
      expect(join.get()).toBe("20:42");
    });
    expect(joinLog).toEqual(["2:6", "5:12", "20:42"]);

    stop();
    stopJoin();
  });

  it("prunes obsolete dependencies immediately when conditional branches switch", () => {
    const cond = signal(true);
    const left = signal("L1");
    const right = signal("R1");
    const log: string[] = [];

    const baselineSubs = getRuntimeStats().activeSubscriptions;

    const stop = effect(() => {
      log.push(cond.get() ? left.get() : right.get());
    });
    expect(log).toEqual(["L1"]);
    expect(getRuntimeStats().activeSubscriptions).toBe(baselineSubs + 2);

    // Inactive branch `right` does not trigger
    right.set("R2");
    expect(log).toEqual(["L1"]);

    // Switch branch -> `left` is pruned, `right` is subscribed
    cond.set(false);
    expect(log).toEqual(["L1", "R2"]);
    expect(getRuntimeStats().activeSubscriptions).toBe(baselineSubs + 2);

    // Writing pruned `left` triggers zero reruns
    left.set("L2");
    expect(log).toEqual(["L1", "R2"]);

    right.set("R3");
    expect(log).toEqual(["L1", "R2", "R3"]);

    stop();
    expect(getRuntimeStats().activeSubscriptions).toBe(baselineSubs);
  });

  it("prunes obsolete dependencies inside computed and deactivates/reactivates computed subscriptions cleanly", () => {
    const cond = signal(true);
    const a = signal(1);
    const b = signal(10);
    let evals = 0;

    const derived = computed(() => {
      evals += 1;
      return cond.get() ? a.get() : b.get();
    });

    const baseline = getRuntimeStats().activeSubscriptions;

    // Unobserved computed holds 0 active upstream subscriptions
    expect(derived.get()).toBe(1);
    expect(evals).toBe(1);
    expect(getRuntimeStats().activeSubscriptions).toBe(baseline);

    // Observing activates upstream subscriptions (cond->derived, a->derived, derived->eff)
    const log: number[] = [];
    const stop = effect(() => {
      log.push(derived.get());
    });
    expect(log).toEqual([1]);
    expect(evals).toBe(1); // reused cached value!
    expect(getRuntimeStats().activeSubscriptions).toBe(baseline + 3);

    // Flip branch: `a` is pruned from `derived`, `b` is added
    cond.set(false);
    expect(log).toEqual([1, 10]);
    expect(evals).toBe(2);
    expect(getRuntimeStats().activeSubscriptions).toBe(baseline + 3);

    // Writing pruned `a` does NOT re-evaluate `derived` or `effect`
    a.set(999);
    expect(evals).toBe(2);
    expect(log).toEqual([1, 10]);

    // Disposing effect deactivates `derived` back to 0 active upstream subscriptions
    stop();
    expect(getRuntimeStats().activeSubscriptions).toBe(baseline);

    // Unobserved `derived` still stays cached while `b` unchanged, and updates when `b` changes
    expect(derived.get()).toBe(10);
    expect(evals).toBe(2);
    b.set(20);
    expect(derived.get()).toBe(20);
    expect(evals).toBe(3);
    expect(getRuntimeStats().activeSubscriptions).toBe(baseline);
  });

  it("does not wrap plain objects or arrays in deep proxies (explicit signals only)", () => {
    const obj = { name: "Ada", nested: { score: 1 } };
    const user = signal(obj);
    expect(user.peek()).toBe(obj); // exact identity, no Proxy wrapper

    let runs = 0;
    const stop = effect(() => {
      void user.get().name;
      runs += 1;
    });
    expect(runs).toBe(1);

    // In-place mutation does NOT trigger
    user.peek().name = "Grace";
    expect(runs).toBe(1);

    // Explicit immutable update DOES trigger
    user.update((u) => ({ ...u, name: "Margaret" }));
    expect(runs).toBe(2);
    expect(user.peek().name).toBe("Margaret");
    stop();
  });

  it("supports readonly() facade and explicit binding() adapter", () => {
    const celsius = signal(0);
    const roCelsius = readonly(celsius);
    const fahrenheit = binding({
      get: () => (celsius.get() * 9) / 5 + 32,
      set: (f) => celsius.set(((f - 32) * 5) / 9),
      name: "fahrenheit",
    });

    const log: number[] = [];
    const stop = effect(() => {
      log.push(fahrenheit.get());
    });
    expect(log).toEqual([32]);

    fahrenheit.set(212);
    expect(roCelsius.peek()).toBe(100);
    expect(log).toEqual([32, 212]);

    fahrenheit.update((f) => f - 180);
    expect(roCelsius.peek()).toBe(0);
    expect(log).toEqual([32, 212, 32]);

    // Default binding.peek() is untracked
    let peekRuns = 0;
    const stopPeek = effect(() => {
      peekRuns += 1;
      expect(fahrenheit.peek()).toBeTypeOf("number");
    });
    expect(peekRuns).toBe(1);
    celsius.set(25);
    expect(peekRuns).toBe(1);

    stop();
    stopPeek();
  });

  it("untrack() suspends read tracking without altering Owner", () => {
    const a = signal(1);
    const b = signal(10);
    let runs = 0;

    createRoot((dispose) => {
      effect(() => {
        runs += 1;
        void a.get();
        untrack(() => {
          void b.get();
        });
      });
      expect(runs).toBe(1);
      b.set(20);
      expect(runs).toBe(1);
      a.set(2);
      expect(runs).toBe(2);
      dispose();
    });
  });
});
