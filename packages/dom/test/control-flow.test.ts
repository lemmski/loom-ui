// @vitest-environment happy-dom
import {
  batch,
  LoomRuntimeError,
  onCleanup,
  signal,
  type LoomDiagnostic,
  type Readable,
} from "@loom-ui/core";
import { onRuntimeDiagnostic } from "@loom-ui/core/internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addEvent,
  createBranch,
  createComponent,
  ErrorBoundary,
  For,
  getDomRuntimeStats,
  mount,
  setText,
  Show,
} from "../src/index.js";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("createBranch", () => {
  it("switches only on Boolean(cond) change and immediately disposes previous branch owner", () => {
    const container = document.createElement("div");
    const cond = signal<number>(1);
    let truthyMounts = 0;
    let truthyDisposals = 0;
    let falsyMounts = 0;
    let falsyDisposals = 0;

    const dispose = mount(
      () =>
        createBranch(
          () => cond.get(),
          () => {
            truthyMounts += 1;
            onCleanup(() => {
              truthyDisposals += 1;
            });
            const el = document.createElement("span");
            el.textContent = "truthy";
            return el;
          },
          () => {
            falsyMounts += 1;
            onCleanup(() => {
              falsyDisposals += 1;
            });
            const el = document.createElement("em");
            el.textContent = "falsy";
            return el;
          }
        ),
      container
    );

    const firstEl = container.querySelector("span")!;
    expect(firstEl.textContent).toBe("truthy");
    expect(truthyMounts).toBe(1);
    expect(falsyMounts).toBe(0);

    // Truthy -> truthy preserves DOM node & owner!
    cond.set(2);
    expect(container.querySelector("span")).toBe(firstEl);
    expect(truthyMounts).toBe(1);
    expect(truthyDisposals).toBe(0);

    // Truthy -> falsy disposes truthy immediately
    cond.set(0);
    expect(truthyDisposals).toBe(1);
    expect(container.querySelector("span")).toBeNull();
    const falsyEl = container.querySelector("em")!;
    expect(falsyEl.textContent).toBe("falsy");
    expect(falsyMounts).toBe(1);

    // Falsy -> falsy (0 -> NaN) preserves falsy branch
    cond.set(Number.NaN);
    expect(container.querySelector("em")).toBe(falsyEl);
    expect(falsyMounts).toBe(1);
    expect(falsyDisposals).toBe(0);

    // Falsy -> truthy disposes falsy immediately
    cond.set(99);
    expect(falsyDisposals).toBe(1);
    expect(truthyMounts).toBe(2);

    dispose();
    expect(truthyDisposals).toBe(2);
  });
});

describe("Show", () => {
  it("preserves DOM and child state on truthy->truthy updates while updating narrowed Readable in place, and disposes on truthy->falsy", () => {
    const container = document.createElement("div");
    interface User {
      id: number;
      name: string;
    }
    const user = signal<User | null>({ id: 1, name: "Ada" });
    let mounts = 0;
    let disposals = 0;
    let fallbackMounts = 0;
    let fallbackDisposals = 0;
    let childLocalState = 0;

    const dispose = mount(
      () =>
        Show({
          // Also verify compiler-style thunk returning Readable<T> unwraps properly!
          when: () => user,
          fallback: () => {
            fallbackMounts += 1;
            onCleanup(() => {
              fallbackDisposals += 1;
            });
            const p = document.createElement("p");
            p.textContent = "No user";
            return p;
          },
          children: (u: Readable<User>) => {
            mounts += 1;
            childLocalState += 100;
            onCleanup(() => {
              disposals += 1;
            });
            const div = document.createElement("div");
            const text = document.createTextNode("");
            div.appendChild(text);
            setText(text, () => `${u.get().id}:${u.get().name}`);
            return div;
          },
        }),
      container
    );

    const mountedDiv = container.querySelector("div")!;
    expect(mountedDiv.textContent).toBe("1:Ada");
    expect(mounts).toBe(1);
    expect(fallbackMounts).toBe(0);

    // Truthy -> truthy with a new object preserves exact DOM node, Owner, and local state!
    user.set({ id: 2, name: "Grace" });
    expect(container.querySelector("div")).toBe(mountedDiv);
    expect(mountedDiv.textContent).toBe("2:Grace");
    expect(mounts).toBe(1);
    expect(disposals).toBe(0);
    expect(childLocalState).toBe(100);

    // Truthy -> falsy disposes truthy branch immediately and mounts fallback
    user.set(null);
    expect(disposals).toBe(1);
    expect(container.querySelector("div")).toBeNull();
    expect(container.querySelector("p")?.textContent).toBe("No user");
    expect(fallbackMounts).toBe(1);

    // Falsy -> truthy disposes fallback and creates a fresh truthy branch
    user.set({ id: 3, name: "Margaret" });
    expect(fallbackDisposals).toBe(1);
    expect(mounts).toBe(2);
    expect(container.querySelector("div")?.textContent).toBe("3:Margaret");

    dispose();
    expect(disposals).toBe(2);
  });

  it("prevents zombie-child crashes when hiding a branch in the same batch that nulls shared state", () => {
    const container = document.createElement("div");
    const user = signal<{ name: string } | null>({ name: "Ada" });
    const reads: string[] = [];

    const dispose = mount(
      () =>
        Show({
          when: () => user.get() !== null,
          children: () => {
            const span = document.createElement("span");
            const text = document.createTextNode("");
            span.appendChild(text);
            setText(text, () => {
              // Would throw TypeError if this child ran after user became null!
              const name = user.get()!.name;
              reads.push(name);
              return name;
            });
            return span;
          },
        }),
      container
    );

    expect(reads).toEqual(["Ada"]);
    expect(() => {
      batch(() => {
        user.set(null);
      });
    }).not.toThrow();
    expect(reads).toEqual(["Ada"]);
    expect(container.querySelector("span")).toBeNull();

    dispose();
  });
});

describe("For", () => {
  interface Item {
    id: number;
    label: string;
  }

  it("preserves DOM identity & child state on reorder with minimal LIS moves, updates items/indices in place, and disposes removed rows", () => {
    const container = document.createElement("div");
    const items = signal<Item[]>(
      Array.from({ length: 20 }, (_, i) => ({ id: i + 1, label: `Item ${i + 1}` }))
    );

    const createdKeys: number[] = [];
    const disposedKeys: number[] = [];
    const indexUpdates = new Map<number, number>();

    const table = document.createElement("table");
    const tbody = document.createElement("tbody");
    table.appendChild(tbody);
    container.appendChild(table);

    const disposeList = mount(
      () =>
        For({
          each: () => items,
          key: (item) => item.id,
          fallback: () => {
            const tr = document.createElement("tr");
            tr.className = "empty";
            tr.textContent = "Empty";
            return tr;
          },
          children: (item, index) => {
            const id = item.peek().id;
            createdKeys.push(id);
            onCleanup(() => {
              disposedKeys.push(id);
            });
            const tr = document.createElement("tr");
            tr.dataset.id = String(id);
            const tdIdx = document.createElement("td");
            const tdLabel = document.createElement("td");
            const idxText = document.createTextNode("");
            const labelText = document.createTextNode("");
            tdIdx.appendChild(idxText);
            tdLabel.appendChild(labelText);
            tr.append(tdIdx, tdLabel);

            setText(idxText, () => {
              const idx = index.get();
              indexUpdates.set(id, (indexUpdates.get(id) ?? 0) + 1);
              return idx;
            });
            setText(labelText, () => item.get().label);
            return tr;
          },
        }),
      tbody
    );

    const initialRows = Array.from(tbody.querySelectorAll("tr"));
    expect(initialRows.length).toBe(20);
    expect(createdKeys.length).toBe(20);
    const rowById = new Map(initialRows.map((tr) => [Number(tr.dataset.id), tr]));

    // 1. Swap row 1 and row 18 (JS Framework Benchmark swap pattern!)
    const insertSpy = vi.spyOn(tbody, "insertBefore");
    indexUpdates.clear();

    const swapped = [...items.peek()];
    const tmp = swapped[1]!;
    swapped[1] = swapped[18]!;
    swapped[18] = tmp;
    items.set(swapped);

    // LIS keeps 18 rows completely stationary -> strictly 2 DOM moves!
    expect(insertSpy).toHaveBeenCalledTimes(2);
    // Only the 2 swapped rows had their index signals change!
    expect(Array.from(indexUpdates.keys()).sort((a, b) => a - b)).toEqual([2, 19]);
    // Exact DOM node identity preserved for EVERY row!
    const afterSwapRows = Array.from(tbody.querySelectorAll("tr"));
    expect(afterSwapRows[1]).toBe(rowById.get(19));
    expect(afterSwapRows[18]).toBe(rowById.get(2));
    expect(afterSwapRows[1]!.firstChild?.textContent).toBe("1");
    expect(afterSwapRows[18]!.firstChild?.textContent).toBe("18");
    insertSpy.mockClear();

    // 2. In-place item replacement (same keys, new object for id=5) -> ZERO DOM moves, ZERO recreations!
    items.update((list) =>
      list.map((it) => (it.id === 5 ? { id: 5, label: "Item 5 UPDATED" } : it))
    );
    expect(insertSpy).toHaveBeenCalledTimes(0);
    expect(createdKeys.length).toBe(20);
    expect(disposedKeys.length).toBe(0);
    expect(rowById.get(5)!.lastChild?.textContent).toBe("Item 5 UPDATED");

    // 3. Remove rows (drop id=10 and id=15) -> immediate disposal & DOM removal, ZERO moves for survivors!
    items.update((list) => list.filter((it) => it.id !== 10 && it.id !== 15));
    expect(insertSpy).toHaveBeenCalledTimes(0);
    expect(disposedKeys.sort((a, b) => a - b)).toEqual([10, 15]);
    expect(tbody.querySelectorAll("tr").length).toBe(18);
    expect(tbody.querySelector('[data-id="10"]')).toBeNull();
    expect(tbody.querySelector('[data-id="15"]')).toBeNull();

    // 4. Reverse remaining list -> exact DOM nodes preserved in reversed order
    const beforeReverseOrder = Array.from(tbody.querySelectorAll("tr")).map((r) => r.dataset.id);
    items.update((list) => [...list].reverse());
    const afterReverseOrder = Array.from(tbody.querySelectorAll("tr")).map((r) => r.dataset.id);
    expect(afterReverseOrder).toEqual([...beforeReverseOrder].reverse());
    for (const tr of tbody.querySelectorAll("tr")) {
      expect(tr).toBe(rowById.get(Number(tr.dataset.id)));
    }

    // 5. Empty list -> all remaining rows disposed and fallback mounted
    items.set([]);
    expect(disposedKeys.length).toBe(20);
    expect(tbody.querySelector("tr.empty")?.textContent).toBe("Empty");

    // 6. Repopulate -> fallback disposed and new rows mounted
    items.set([{ id: 100, label: "Fresh" }]);
    expect(tbody.querySelector("tr.empty")).toBeNull();
    expect(tbody.querySelectorAll("tr").length).toBe(1);
    expect(tbody.querySelector("tr")?.textContent).toBe("0Fresh");

    insertSpy.mockRestore();
    disposeList();
    expect(disposedKeys).toContain(100);
  });

  it("throws LOOM_RUNTIME_DUPLICATE_KEY before mutating DOM and preserves committed DOM uncorrupted", () => {
    const container = document.createElement("div");
    const items = signal([
      { id: "a", text: "Alpha" },
      { id: "b", text: "Beta" },
    ]);
    const diagnostics: LoomDiagnostic[] = [];
    const stopDiag = onRuntimeDiagnostic((d) => diagnostics.push(d));

    const dispose = mount(
      () =>
        For({
          each: () => items.get(),
          key: (x) => x.id,
          children: (item) => {
            const li = document.createElement("li");
            const t = document.createTextNode("");
            li.appendChild(t);
            setText(t, () => item.get().text);
            return li;
          },
        }),
      container
    );

    const committedNodes = Array.from(container.querySelectorAll("li"));
    expect(committedNodes.map((n) => n.textContent)).toEqual(["Alpha", "Beta"]);

    let caught: unknown;
    try {
      items.set([
        { id: "a", text: "Alpha-2" },
        { id: "c", text: "Gamma" },
        { id: "a", text: "Alpha-DUP" },
      ]);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(LoomRuntimeError);
    const runtimeErr = caught as LoomRuntimeError;
    expect(runtimeErr.code).toBe("LOOM_RUNTIME_DUPLICATE_KEY");
    expect(runtimeErr.diagnostic.schemaVersion).toBe("1.0.0");
    expect(runtimeErr.diagnostic.details?.key).toBe("a");
    expect(runtimeErr.diagnostic.details?.indices).toEqual([0, 2]);
    expect(diagnostics.some((d) => d.code === "LOOM_RUNTIME_DUPLICATE_KEY")).toBe(true);

    // Committed DOM must be 100% untouched (neither mutated nor partially updated)!
    const afterNodes = Array.from(container.querySelectorAll("li"));
    expect(afterNodes).toEqual(committedNodes);
    expect(afterNodes.map((n) => n.textContent)).toEqual(["Alpha", "Beta"]);

    // Subsequent valid update recovers cleanly!
    items.set([
      { id: "a", text: "Alpha-Recovered" },
      { id: "c", text: "Gamma" },
    ]);
    expect(Array.from(container.querySelectorAll("li")).map((n) => n.textContent)).toEqual([
      "Alpha-Recovered",
      "Gamma",
    ]);

    stopDiag();
    dispose();
  });

  it("handles rows returning LoomControlNode (<Show>) cleanly across reorders and removals", () => {
    const container = document.createElement("div");
    const items = signal([
      { id: 1, visible: true, label: "One" },
      { id: 2, visible: false, label: "Two" },
      { id: 3, visible: true, label: "Three" },
    ]);

    const dispose = mount(
      () =>
        For({
          each: items,
          key: (x) => x.id,
          children: (item) =>
            Show({
              when: () => item.get().visible,
              children: () => {
                const span = document.createElement("span");
                const t = document.createTextNode("");
                span.appendChild(t);
                setText(t, () => item.get().label);
                return span;
              },
            }),
        }),
      container
    );

    expect(Array.from(container.querySelectorAll("span")).map((s) => s.textContent)).toEqual([
      "One",
      "Three",
    ]);

    // Reverse and toggle visibility of row 2
    items.set([
      { id: 3, visible: true, label: "Three" },
      { id: 2, visible: true, label: "Two" },
      { id: 1, visible: true, label: "One" },
    ]);
    expect(Array.from(container.querySelectorAll("span")).map((s) => s.textContent)).toEqual([
      "Three",
      "Two",
      "One",
    ]);

    dispose();
    expect(container.childNodes.length).toBe(0);
  });

  it("prevents zombie-child crashes when removing rows in the same batch that nulls row data", () => {
    const container = document.createElement("div");
    const rowData = signal<{ label: string } | null>({ label: "alive" });
    const items = signal([{ id: 1 }]);
    const observed: string[] = [];

    const dispose = mount(
      () =>
        For({
          each: items,
          key: (x) => x.id,
          children: () => {
            const p = document.createElement("p");
            const t = document.createTextNode("");
            p.appendChild(t);
            setText(t, () => {
              const label = rowData.get()!.label;
              observed.push(label);
              return label;
            });
            return p;
          },
        }),
      container
    );

    expect(observed).toEqual(["alive"]);
    expect(() => {
      batch(() => {
        items.set([]);
        rowData.set(null);
      });
    }).not.toThrow();
    expect(observed).toEqual(["alive"]);
    expect(container.querySelector("p")).toBeNull();

    dispose();
  });
});

describe("ErrorBoundary", () => {
  it("catches synchronous render errors, cleans up partial subtree, renders fallback, and recovers on reset()", () => {
    const container = document.createElement("div");
    const shouldFail = signal(true);
    let partialCleanupRan = 0;
    let resetFn: (() => void) | null = null;

    function MaybeBuggy() {
      onCleanup(() => {
        partialCleanupRan += 1;
      });
      if (shouldFail.peek()) {
        throw new Error("sync-render-boom");
      }
      const p = document.createElement("p");
      p.textContent = "Healthy";
      return p;
    }

    const dispose = mount(
      () =>
        ErrorBoundary({
          fallback: (err, reset) => {
            resetFn = reset;
            const div = document.createElement("div");
            div.className = "fallback";
            div.textContent = `Caught: ${(err as Error).message}`;
            return div;
          },
          children: () => createComponent(MaybeBuggy, {}),
        }),
      container
    );

    expect(partialCleanupRan).toBe(1);
    expect(container.querySelector(".fallback")?.textContent).toBe("Caught: sync-render-boom");
    expect(container.querySelector("p")).toBeNull();

    // Fix state and reset!
    shouldFail.set(false);
    resetFn!();

    expect(container.querySelector(".fallback")).toBeNull();
    expect(container.querySelector("p")?.textContent).toBe("Healthy");

    dispose();
  });

  it("catches reactive effect errors and <For> duplicate-key errors, disposes failed subtree listeners/effects, and supports reset()", () => {
    const container = document.createElement("div");
    const count = signal(1);
    let childDisposed = 0;
    let resetBtn!: HTMLButtonElement;
    const baselineListeners = getDomRuntimeStats().activeListeners;

    const dispose = mount(
      () =>
        ErrorBoundary({
          fallback: (err, reset) => {
            const box = document.createElement("div");
            box.className = "err-box";
            const msg = document.createElement("span");
            msg.textContent = (err as Error).message;
            resetBtn = document.createElement("button");
            resetBtn.textContent = "Retry";
            addEvent(resetBtn, "click", () => {
              count.set(1);
              reset();
            });
            box.append(msg, resetBtn);
            return box;
          },
          children: () => {
            onCleanup(() => {
              childDisposed += 1;
            });
            const el = document.createElement("div");
            addEvent(el, "click", () => {});
            const t = document.createTextNode("");
            el.appendChild(t);
            setText(t, () => {
              const v = count.get();
              if (v < 0) {
                throw new Error("negative-count");
              }
              return `count=${v}`;
            });
            return el;
          },
        }),
      container
    );

    expect(container.textContent).toBe("count=1");
    expect(getDomRuntimeStats().activeListeners).toBe(baselineListeners + 1);

    // Trigger reactive effect error
    expect(() => count.set(-1)).not.toThrow();
    expect(childDisposed).toBe(1);
    expect(container.querySelector(".err-box span")?.textContent).toBe("negative-count");
    // Old child listener disposed; only fallback button listener active!
    expect(getDomRuntimeStats().activeListeners).toBe(baselineListeners + 1);

    // Click Retry button -> recovers cleanly
    resetBtn.dispatchEvent(new MouseEvent("click"));
    expect(container.querySelector(".err-box")).toBeNull();
    expect(container.textContent).toBe("count=1");
    expect(getDomRuntimeStats().activeListeners).toBe(baselineListeners + 1);

    dispose();
    expect(getDomRuntimeStats().activeListeners).toBe(baselineListeners);
  });

  it("bubbles fallback errors to an outer ErrorBoundary", () => {
    const container = document.createElement("div");

    const dispose = mount(
      () =>
        ErrorBoundary({
          fallback: (err) => {
            const div = document.createElement("div");
            div.className = "outer-fb";
            div.textContent = (err as Error).message;
            return div;
          },
          children: () =>
            ErrorBoundary({
              fallback: () => {
                throw new Error("inner-fallback-failed");
              },
              children: () => {
                throw new Error("inner-child-failed");
              },
            }),
        }),
      container
    );

    expect(container.querySelector(".outer-fb")?.textContent).toBe("inner-fallback-failed");
    dispose();
  });

  it("catches <For> duplicate-key LoomRuntimeError cleanly and recovers on reset()", () => {
    const container = document.createElement("div");
    const items = signal([
      { id: "k1", label: "One" },
      { id: "k2", label: "Two" },
    ]);
    let resetFn: (() => void) | null = null;
    let caughtCode = "";

    const dispose = mount(
      () =>
        ErrorBoundary({
          fallback: (err, reset) => {
            resetFn = reset;
            caughtCode = err instanceof LoomRuntimeError ? err.code : "other";
            const p = document.createElement("p");
            p.className = "dup-fallback";
            p.textContent = caughtCode;
            return p;
          },
          children: () =>
            For({
              each: items,
              key: (x) => x.id,
              children: (item) => {
                const li = document.createElement("li");
                const t = document.createTextNode("");
                li.appendChild(t);
                setText(t, () => item.get().label);
                return li;
              },
            }),
        }),
      container
    );

    expect(container.querySelectorAll("li").length).toBe(2);

    expect(() => {
      items.set([
        { id: "k1", label: "A" },
        { id: "k1", label: "B" },
      ]);
    }).not.toThrow();

    expect(caughtCode).toBe("LOOM_RUNTIME_DUPLICATE_KEY");
    expect(container.querySelector(".dup-fallback")?.textContent).toBe("LOOM_RUNTIME_DUPLICATE_KEY");
    expect(container.querySelectorAll("li").length).toBe(0);

    items.set([{ id: "k3", label: "Recovered" }]);
    resetFn!();
    expect(container.querySelector(".dup-fallback")).toBeNull();
    expect(Array.from(container.querySelectorAll("li")).map((n) => n.textContent)).toEqual([
      "Recovered",
    ]);

    dispose();
  });
});

describe("mount", () => {
  it("is idempotent on dispose and preserves pre-existing sibling nodes in container", () => {
    const container = document.createElement("div");
    const preExisting = document.createElement("header");
    preExisting.textContent = "keep-me";
    container.appendChild(preExisting);

    let cleanups = 0;
    const dispose = mount(() => {
      onCleanup(() => {
        cleanups += 1;
      });
      const main = document.createElement("main");
      main.textContent = "mounted";
      return main;
    }, container);

    expect(container.childNodes.length).toBe(2);
    dispose();
    dispose(); // idempotent

    expect(cleanups).toBe(1);
    expect(container.childNodes.length).toBe(1);
    expect(container.firstChild).toBe(preExisting);
  });
});
