import { describe, expect, it } from "vitest";
import {
  computed,
  createRoot,
  effect,
  getOwner,
  onCleanup,
  runWithOwner,
  signal,
  type LoomDiagnostic,
  type Owner,
} from "@loom-ui/core";
import { getRuntimeStats, onRuntimeDiagnostic } from "@loom-ui/core/internal";

describe("@loom-ui/core ownership, cleanups, flush ordering & leak freedom", () => {
  it("runs effect cleanups in LIFO order before rerun and on disposal, with per-run child Owner", () => {
    const count = signal(0);
    const events: string[] = [];
    const seenOwners: Array<Owner | null> = [];

    createRoot((dispose) => {
      const rootOwner = getOwner();
      expect(rootOwner).not.toBeNull();
      expect(rootOwner!.depth).toBe(0);

      effect(() => {
        const v = count.get();
        const runOwner = getOwner();
        seenOwners.push(runOwner);
        expect(runOwner).not.toBeNull();
        expect(runOwner!.depth).toBe(1);

        events.push(`run:${v}`);
        onCleanup(() => events.push(`cleanupA:${v}`));
        onCleanup(() => events.push(`cleanupB:${v}`));
        return () => events.push(`teardown:${v}`);
      });

      expect(events).toEqual(["run:0"]);

      count.set(1);
      expect(events).toEqual(["run:0", "teardown:0", "cleanupB:0", "cleanupA:0", "run:1"]);
      expect(seenOwners[0]!.disposed).toBe(true);
      expect(seenOwners[1]!.disposed).toBe(false);
      expect(seenOwners[0]!.id).not.toBe(seenOwners[1]!.id);

      dispose();
      expect(rootOwner!.disposed).toBe(true);
      expect(seenOwners[1]!.disposed).toBe(true);
      expect(events).toEqual([
        "run:0",
        "teardown:0",
        "cleanupB:0",
        "cleanupA:0",
        "run:1",
        "teardown:1",
        "cleanupB:1",
        "cleanupA:1",
      ]);

      // Disposal is idempotent
      dispose();
      count.set(2);
      expect(events).toHaveLength(8);
    });
  });

  it("separates lifecycle ownership from mutation authority and supports runWithOwner", () => {
    // Parent-owned signal passed with write authority to child root
    const shared = signal("hello");
    const log: string[] = [];
    let capturedOwner: Owner | null = null;

    const disposeOuter = createRoot((dispose) => {
      capturedOwner = getOwner();
      createRoot((disposeChild) => {
        effect(() => {
          log.push(shared.get());
        });
        shared.set("world");
        expect(log).toEqual(["hello", "world"]);
        disposeChild();
      });

      // Child is gone, but parent signal stays alive & writable
      shared.set("after-child-dispose");
      expect(shared.peek()).toBe("after-child-dispose");
      expect(log).toEqual(["hello", "world"]);
      return dispose;
    });

    // Attach cleanup dynamically via runWithOwner
    let lateCleaned = false;
    runWithOwner(capturedOwner, () => {
      onCleanup(() => {
        lateCleaned = true;
      });
    });
    expect(lateCleaned).toBe(false);
    disposeOuter();
    expect(lateCleaned).toBe(true);
  });

  it("runs computed with currentOwner = null and emits diagnostics for missing/disposed owners", () => {
    const diags: LoomDiagnostic[] = [];
    const off = onRuntimeDiagnostic((d) => diags.push(d));

    // Orphan onCleanup outside any owner
    onCleanup(() => {});
    expect(diags.at(-1)?.code).toBe("LOOM_RUNTIME_NO_OWNER");

    // Inside computed: getOwner() is ALWAYS null even when pulled inside an active root
    const s = signal(1);
    let ownerInComputed: Owner | null | undefined;
    const comp = computed(() => {
      ownerInComputed = getOwner();
      onCleanup(() => {});
      return s.get() * 2;
    });

    createRoot((dispose) => {
      expect(getOwner()).not.toBeNull();
      expect(comp.get()).toBe(2);
      expect(ownerInComputed).toBeNull();
      expect(diags.filter((d) => d.code === "LOOM_RUNTIME_NO_OWNER")).toHaveLength(2);

      const owner = getOwner()!;
      dispose();

      // Registering effect / onCleanup under already-disposed owner warns and leaks nothing
      const before = getRuntimeStats();
      runWithOwner(owner, () => {
        let ran = false;
        effect(() => {
          ran = true;
          void s.get();
        });
        expect(ran).toBe(false);
        onCleanup(() => {});
      });
      const after = getRuntimeStats();
      expect(after.activeEffects).toBe(before.activeEffects);
      expect(after.activeSubscriptions).toBe(before.activeSubscriptions);
      expect(diags.filter((d) => d.code === "LOOM_RUNTIME_DISPOSED_OWNER").length).toBeGreaterThanOrEqual(2);
    });

    off();
  });

  it("flushes in ascending (ownerDepth, creationOrder) and skips zombie children disposed by outer scope", () => {
    const user = signal<{ name: string } | null>({ name: "Ada" });
    const order: string[] = [];
    let childCrashed = false;
    let disposeChildRoot: (() => void) | null = null;

    createRoot((disposeOuter) => {
      const outerOwner = getOwner()!;
      // Simulate <Show when={user.get()}> at depth 0 owning a persistent branch root at depth 1
      effect(() => {
        order.push("parent");
        const u = user.get();
        if (u === null) {
          disposeChildRoot?.();
          disposeChildRoot = null;
          return;
        }
        if (disposeChildRoot === null) {
          runWithOwner(outerOwner, () => {
            createRoot((disposeChild) => {
              disposeChildRoot = disposeChild;
              // Child effect at depth 1 (child root owned by outerOwner)
              effect(() => {
                order.push("child");
                const current = user.get();
                if (current === null) {
                  childCrashed = true;
                  throw new Error("zombie child crash!");
                }
                void current.name;
              });
            });
          });
        }
      });

      expect(order).toEqual(["parent", "child"]);

      // Update user to non-null: parent runs BEFORE child
      user.set({ name: "Grace" });
      expect(order).toEqual(["parent", "child", "parent", "child"]);

      // Update user to null: parent disposes child BEFORE child would run -> NO zombie crash!
      user.set(null);
      expect(childCrashed).toBe(false);
      expect(order).toEqual(["parent", "child", "parent", "child", "parent"]);

      disposeOuter();
    });
  });

  it("isolates cleanup errors so remaining cleanups and unsubscriptions still run", () => {
    const diags: LoomDiagnostic[] = [];
    const off = onRuntimeDiagnostic((d) => diags.push(d));
    const s = signal(1);
    const ran: string[] = [];
    const baseline = getRuntimeStats();

    expect(() => {
      createRoot((dispose) => {
        effect(() => {
          void s.get();
        });
        onCleanup(() => ran.push("first-registered"));
        onCleanup(() => {
          ran.push("throwing");
          throw new Error("cleanup boom");
        });
        onCleanup(() => ran.push("last-registered"));
        dispose();
      });
    }).toThrow("cleanup boom");

    expect(ran).toEqual(["last-registered", "throwing", "first-registered"]);
    expect(diags.some((d) => d.code === "LOOM_RUNTIME_CLEANUP_ERROR")).toBe(true);
    expect(getRuntimeStats().activeOwners).toBe(baseline.activeOwners);
    expect(getRuntimeStats().activeEffects).toBe(baseline.activeEffects);
    expect(getRuntimeStats().activeSubscriptions).toBe(baseline.activeSubscriptions);
    off();
  });

  it("leaves zero leaked owners, effects, or subscriptions across repeated mount/unmount cycles", () => {
    const sharedA = signal(1);
    const sharedB = signal(2);
    const baseline = getRuntimeStats();

    for (let i = 0; i < 200; i++) {
      createRoot((dispose) => {
        const derived = computed(() => sharedA.get() + sharedB.get() + i);
        const derived2 = computed(() => derived.get() * 2);
        createRoot(() => {
          effect(() => {
            void derived2.get();
          });
        });
        sharedA.set(i);
        dispose();
      });
    }

    const after = getRuntimeStats();
    expect(after.activeOwners).toBe(baseline.activeOwners);
    expect(after.activeEffects).toBe(baseline.activeEffects);
    expect(after.activeSubscriptions).toBe(baseline.activeSubscriptions);
  });
});
