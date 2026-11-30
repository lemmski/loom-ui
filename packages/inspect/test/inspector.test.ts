import { afterEach, describe, expect, it } from "vitest";
import {
  batch,
  binding,
  computed,
  createRoot,
  effect,
  onCleanup,
  resource,
  signal,
  type DisposeFn,
} from "@loom-ui/core";
import {
  getDevHooks,
  getNodeRuntimeId,
  nextRuntimeId,
  runAction,
} from "@loom-ui/core/internal";
import {
  attachInspector,
  LOOM_INSPECT_SCHEMA_CONTRACT,
  LOOM_INSPECT_SCHEMA_VERSION,
  type LoomInspector,
} from "@loom-ui/inspect";

let activeInspectors: LoomInspector[] = [];

function createInspector(options?: Parameters<typeof attachInspector>[0]): LoomInspector {
  const inspector = attachInspector(options);
  activeInspectors.push(inspector);
  return inspector;
}

afterEach(() => {
  for (const inspector of activeInspectors.reverse()) {
    inspector.detach();
  }
  activeInspectors = [];
});

describe("@loom-ui/inspect — live graph, slice, explain, trace, privacy & diagnostics", () => {
  it("exports versioned schema constants and runtime contract", () => {
    expect(LOOM_INSPECT_SCHEMA_VERSION).toBe("1.0.0");
    expect(LOOM_INSPECT_SCHEMA_CONTRACT.schemaVersion).toBe("1.0.0");
    expect(LOOM_INSPECT_SCHEMA_CONTRACT.privacyDefault.captureValues).toBe(false);
    expect(Object.keys(LOOM_INSPECT_SCHEMA_CONTRACT.commands)).toEqual(
      expect.arrayContaining(["check", "status", "graph", "slice", "explain", "trace", "diagnostics"])
    );
  });

  it("captures live owners, signals, computeds, effects, bindings, resources, and DOM bindings", async () => {
    const inspector = createInspector();

    let disposeRoot!: DisposeFn;
    let sigId!: string;
    let compId!: string;
    let bindId!: string;
    let resId!: string;
    let domId!: string;
    let ownerId!: string;

    createRoot(
      (dispose) => {
        disposeRoot = dispose;
        const count = signal(1, { name: "count" });
        const doubled = computed(() => count.get() * 2, { name: "doubled" });
        const countBinding = binding({
          name: "countBinding",
          get: () => count.get(),
          set: (next) => count.set(next),
        });

        const res = resource(
          () => count.get(),
          async (n) => `item-${n}`,
          { name: "itemResource" }
        );

        sigId = getNodeRuntimeId(count)!;
        compId = getNodeRuntimeId(doubled)!;
        bindId = getNodeRuntimeId(countBinding)!;
        resId = getNodeRuntimeId(res)!;

        // Simulate a DOM binding created & updated inside an effect (matching @loom-ui/dom)
        domId = nextRuntimeId("dom");
        const hooks = getDevHooks();
        ownerId = inspector.graph().nodes.find((n) => n.kind === "owner" && n.name === "appRoot")!
          .runtimeId;

        hooks?.onNodeCreate?.({
          runtimeId: domId,
          kind: "dom",
          name: "countText",
          compilerId: "c:src/App.tsx:Counter:text:0",
          ownerId,
          bindingKind: "text",
          staticDeps: ["doubled"],
          location: { file: "src/App.tsx", line: 12, column: 8 },
        });

        effect(
          () => {
            const val = doubled.get();
            getDevHooks()?.onDomUpdate?.({
              bindingId: domId,
              bindingKind: "text",
              compilerId: "c:src/App.tsx:Counter:text:0",
              ownerId,
              value: String(val),
              batchId: null,
            });
          },
          { name: "renderCountText" }
        );
      },
      { name: "appRoot" }
    );

    await Promise.resolve();
    await Promise.resolve();

    const snap = inspector.graph();
    expect(snap.schemaVersion).toBe("1.0.0");
    expect(snap.command).toBe("graph");

    const byId = new Map(snap.nodes.map((n) => [n.runtimeId, n]));
    expect(byId.get(ownerId)?.kind).toBe("owner");
    expect(byId.get(sigId)?.kind).toBe("signal");
    expect(byId.get(compId)?.kind).toBe("computed");
    expect(byId.get(bindId)?.kind).toBe("binding");
    expect(byId.get(resId)?.kind).toBe("resource");
    expect(byId.get(domId)?.kind).toBe("dom");
    expect(byId.get(domId)?.compilerId).toBe("c:src/App.tsx:Counter:text:0");
    expect(byId.get(domId)?.staticDeps).toEqual(["doubled"]);

    const effNode = snap.nodes.find((n) => n.kind === "effect" && n.name === "renderCountText");
    expect(effNode).toBeDefined();

    // Verify edges: depends, owns, binds
    expect(snap.edges).toEqual(
      expect.arrayContaining([
        { from: compId, to: sigId, kind: "depends" },
        { from: effNode!.runtimeId, to: compId, kind: "depends" },
        { from: ownerId, to: effNode!.runtimeId, kind: "owns" },
        { from: ownerId, to: domId, kind: "owns" },
        { from: domId, to: effNode!.runtimeId, kind: "binds" },
      ])
    );

    // Disposal marks nodes disposed and omits them unless includeDisposed: true
    disposeRoot();
    const afterDispose = inspector.graph();
    expect(afterDispose.nodes.find((n) => n.runtimeId === ownerId)).toBeUndefined();
    expect(afterDispose.nodes.find((n) => n.runtimeId === effNode!.runtimeId)).toBeUndefined();

    const withDisposed = inspector.graph({ includeDisposed: true });
    expect(withDisposed.nodes.find((n) => n.runtimeId === ownerId)?.status).toBe("disposed");
    expect(withDisposed.nodes.find((n) => n.runtimeId === effNode!.runtimeId)?.status).toBe(
      "disposed"
    );
  });

  it("tracks repeated component instances with the same compilerId and distinct runtimeIds", () => {
    const inspector = createInspector();
    const sharedCompilerId = "c:src/Row.tsx:Row:text:0";

    const mountRow = (label: string) => {
      let rowDomId = "";
      let rowSigId = "";
      const rootDispose = createRoot(
        (dispose) => {
          const text = signal(label, { name: `rowText:${label}` });
          rowSigId = getNodeRuntimeId(text)!;
          rowDomId = nextRuntimeId("dom");
          getDevHooks()?.onNodeCreate?.({
            runtimeId: rowDomId,
            kind: "dom",
            compilerId: sharedCompilerId,
            bindingKind: "text",
            staticDeps: ["text"],
          });
          effect(
            () => {
              const v = text.get();
              getDevHooks()?.onDomUpdate?.({
                bindingId: rowDomId,
                bindingKind: "text",
                compilerId: sharedCompilerId,
                value: v,
                batchId: null,
              });
            },
            { name: `rowEffect:${label}` }
          );
          return dispose;
        },
        { name: `Row:${label}` }
      );
      return { rowDomId, rowSigId, dispose: rootDispose };
    };

    const rowA = mountRow("alpha");
    const rowB = mountRow("beta");

    expect(rowA.rowDomId).not.toBe(rowB.rowDomId);

    const snap = inspector.graph();
    const sharedNodes = snap.nodes.filter((n) => n.compilerId === sharedCompilerId);
    expect(sharedNodes).toHaveLength(2);
    expect(sharedNodes.map((n) => n.runtimeId).sort()).toEqual(
      [rowA.rowDomId, rowB.rowDomId].sort()
    );

    // Slicing by shared compilerId resolves both instances
    const sliceByCompilerId = inspector.slice({
      node: sharedCompilerId,
      direction: "upstream",
      depth: 2,
    });
    expect(sliceByCompilerId.resolvedTargets.sort()).toEqual(
      [rowA.rowDomId, rowB.rowDomId].sort()
    );

    // Slicing by specific runtimeId isolates only that instance
    const sliceByRuntimeId = inspector.slice({
      node: rowA.rowDomId,
      direction: "upstream",
      depth: 2,
    });
    expect(sliceByRuntimeId.resolvedTargets).toEqual([rowA.rowDomId]);
    const sliceIds = new Set(sliceByRuntimeId.nodes.map((n) => n.runtimeId));
    expect(sliceIds.has(rowA.rowSigId)).toBe(true);
    expect(sliceIds.has(rowB.rowSigId)).toBe(false);
    expect(sliceIds.has(rowB.rowDomId)).toBe(false);

    rowA.dispose();
    rowB.dispose();
  });

  it("computes minimal causal slices (upstream, downstream, both, depth) without dumping unrelated clusters", () => {
    const inspector = createInspector();

    let s1Id = "";
    let c1Id = "";
    let c2Id = "";
    let e1Id = "";
    let unrelatedSigId = "";
    let unrelatedEffId = "";

    const dispose = createRoot((d) => {
      // Cluster A: s1 -> c1 -> c2 -> e1
      const s1 = signal(10, { name: "s1" });
      const c1 = computed(() => s1.get() + 1, { name: "c1" });
      const c2 = computed(() => c1.get() * 2, { name: "c2" });
      effect(
        () => {
          c2.get();
        },
        { name: "e1" }
      );

      // Cluster B (unrelated): uSig -> uEff
      const uSig = signal("isolated", { name: "uSig" });
      effect(
        () => {
          uSig.get();
        },
        { name: "uEff" }
      );

      s1Id = getNodeRuntimeId(s1)!;
      c1Id = getNodeRuntimeId(c1)!;
      c2Id = getNodeRuntimeId(c2)!;
      unrelatedSigId = getNodeRuntimeId(uSig)!;

      const all = inspector.graph().nodes;
      e1Id = all.find((n) => n.name === "e1")!.runtimeId;
      unrelatedEffId = all.find((n) => n.name === "uEff")!.runtimeId;
      return d;
    });

    // Upstream depth 1 from c2 -> only c2 and c1 (not s1, not e1, not Cluster B)
    const up1 = inspector.slice({ node: "c2", direction: "upstream", depth: 1 });
    expect(up1.schemaVersion).toBe("1.0.0");
    expect(up1.command).toBe("slice");
    expect(up1.nodes.map((n) => n.runtimeId).sort()).toEqual([c1Id, c2Id].sort());

    // Upstream depth 2 from e1 -> e1, c2, c1 (not s1 which is 3 hops away)
    const up2 = inspector.slice({ node: e1Id, direction: "upstream", depth: 2 });
    expect(up2.nodes.map((n) => n.runtimeId).sort()).toEqual([c1Id, c2Id, e1Id].sort());

    // Upstream depth 3 from e1 -> full Cluster A, zero Cluster B
    const up3 = inspector.slice({ node: e1Id, direction: "upstream", depth: 3 });
    const up3Ids = new Set(up3.nodes.map((n) => n.runtimeId));
    expect(up3Ids).toEqual(new Set([s1Id, c1Id, c2Id, e1Id]));
    expect(up3Ids.has(unrelatedSigId)).toBe(false);
    expect(up3Ids.has(unrelatedEffId)).toBe(false);

    // Downstream depth 2 from s1 -> s1, c1, c2 (not e1 which is 3 hops away)
    const down2 = inspector.slice({ node: s1Id, direction: "downstream", depth: 2 });
    expect(down2.nodes.map((n) => n.runtimeId).sort()).toEqual([s1Id, c1Id, c2Id].sort());

    // Both depth 1 from c1 -> s1, c1, c2
    const both1 = inspector.slice({ node: c1Id, direction: "both", depth: 1 });
    expect(both1.nodes.map((n) => n.runtimeId).sort()).toEqual([s1Id, c1Id, c2Id].sort());

    // Missing target returns clean empty slice
    const missing = inspector.slice({ node: "does-not-exist" });
    expect(missing.nodes).toEqual([]);
    expect(missing.edges).toEqual([]);
    expect(missing.resolvedTargets).toEqual([]);

    dispose();
  });

  it("explains causal chains across diamond graphs, equality cutoffs, dynamic dep switches, DOM events, and resources", async () => {
    const inspector = createInspector();

    let s!: ReturnType<typeof signal<number>>;
    let cond!: ReturnType<typeof signal<boolean>>;
    let aSig!: ReturnType<typeof signal<number>>;
    let bSig!: ReturnType<typeof signal<number>>;
    let unrelated!: ReturnType<typeof signal<number>>;
    let domBindingId = "";

    const dispose = createRoot((d) => {
      // Diamond with one equality-cutoff branch:
      // s -> doubled (changes), s -> isEven (cuts off when parity stays same) -> summary -> domEffect -> domBinding
      s = signal(2, { name: "sourceNum" });
      unrelated = signal(0, { name: "unrelated" });
      const doubled = computed(() => s.get() * 2, { name: "doubled" });
      const isEven = computed(() => s.get() % 2 === 0, { name: "isEven" });
      const summary = computed(() => `${doubled.get()}:${isEven.get()}`, { name: "summary" });

      domBindingId = nextRuntimeId("dom");
      getDevHooks()?.onNodeCreate?.({
        runtimeId: domBindingId,
        kind: "dom",
        name: "summaryDom",
        compilerId: "c:src/Demo.tsx:Demo:text:0",
        bindingKind: "text",
      });

      effect(
        () => {
          const text = summary.get();
          getDevHooks()?.onDomUpdate?.({
            bindingId: domBindingId,
            bindingKind: "text",
            compilerId: "c:src/Demo.tsx:Demo:text:0",
            value: text,
            batchId: null,
          });
        },
        { name: "summaryEffect" }
      );

      // Dynamic branch effect: cond ? aSig : bSig
      cond = signal(true, { name: "cond" });
      aSig = signal(1, { name: "branchA" });
      bSig = signal(2, { name: "branchB" });
      effect(
        () => {
          if (cond.get()) {
            aSig.get();
          } else {
            bSig.get();
          }
        },
        { name: "branchEffect" }
      );

      return d;
    });

    // 1. Trigger diamond update via DOM click action + nested batch, along with an unrelated signal write
    // s changes 2 -> 4: doubled changes (4 -> 8), isEven hits earlyCutoff (true -> true), summary & dom update!
    runAction(
      {
        name: "click:incrementEven",
        eventName: "click",
        bindingId: "dom#btn",
        compilerId: "c:src/Demo.tsx:Demo:event:0",
      },
      () => {
        batch(() => {
          unrelated.set(999);
          s.set(4);
        });
      }
    );

    const domExplain = inspector.explain({ node: domBindingId });
    expect(domExplain.schemaVersion).toBe("1.0.0");
    expect(domExplain.command).toBe("explain");
    expect(domExplain.target?.runtimeId).toBe(domBindingId);
    expect(domExplain.origin.kind).toBe("dom-event");
    expect(domExplain.origin.eventName).toBe("click");
    expect(domExplain.unknownReasons).toBeUndefined();

    // Unrelated signal write MUST NOT appear in causal chain
    expect(domExplain.chain.some((step) => step.nodeName === "unrelated")).toBe(false);
    // Diamond steps MUST appear in causal order, including the early cutoff branch!
    expect(domExplain.chain.some((step) => step.kind === "action")).toBe(true);
    expect(domExplain.chain.some((step) => step.nodeName === "sourceNum")).toBe(true);
    expect(
      domExplain.chain.some((step) => step.nodeName === "doubled" && step.outcome === "changed")
    ).toBe(true);
    expect(
      domExplain.chain.some(
        (step) => step.nodeName === "isEven" && step.outcome === "unchanged-cutoff"
      )
    ).toBe(true);
    expect(
      domExplain.chain.some((step) => step.nodeName === "summary" && step.outcome === "changed")
    ).toBe(true);
    const effIdx = domExplain.chain.findIndex((step) => step.nodeName === "summaryEffect");
    const domIdx = domExplain.chain.findIndex((step) => step.nodeId === domBindingId);
    expect(effIdx).toBeGreaterThan(-1);
    expect(domIdx).toBeGreaterThan(effIdx);

    // 2. Pure equality cutoff on `isEven` itself
    const cutoffExplain = inspector.explain({ node: "isEven" });
    expect(cutoffExplain.origin.kind).toBe("dom-event");
    expect(
      cutoffExplain.chain.some(
        (step) => step.nodeName === "isEven" && step.outcome === "unchanged-cutoff"
      )
    ).toBe(true);
    expect(cutoffExplain.summary.toLowerCase()).toContain("early cutoff");

    // 3. Downstream effect observing ONLY `isEven`: write s=6 -> isEven cuts off, effect does NOT run
    const parityDispose = createRoot((d) => {
      const parityOnly = computed(() => s.get() % 2 === 0, { name: "parityOnly" });
      effect(
        () => {
          parityOnly.get();
        },
        { name: "parityEffect" }
      );
      return d;
    });
    s.set(6); // still even -> parityOnly hits early cutoff!
    const writeEvents = inspector
      .trace()
      .events.filter((e) => e.kind === "signal:write" && e.nodeName === "sourceNum");
    const latestWriteSeq = writeEvents[writeEvents.length - 1]!.seq;

    const noUpdateExplain = inspector.explain({ node: "parityEffect", event: latestWriteSeq });
    expect(noUpdateExplain.origin.kind).toBe("signal-write");
    expect(noUpdateExplain.summary.toLowerCase()).toContain("did not update");
    expect(noUpdateExplain.summary.toLowerCase()).toContain("early cutoff");
    parityDispose();

    // 4. Dynamic dependency switch: cond true -> false prunes branchA and adds branchB
    cond.set(false);
    const branchExplain = inspector.explain({ node: "branchEffect" });
    expect(branchExplain.origin.kind).toBe("signal-write");
    expect(branchExplain.origin.nodeName).toBe("cond");
    const branchStep = branchExplain.chain.find((st) => st.nodeName === "branchEffect");
    expect(branchStep?.addedDeps).toEqual([getNodeRuntimeId(bSig)!]);
    expect(branchStep?.removedDeps).toEqual([getNodeRuntimeId(aSig)!]);

    // 5. Async resource completion origin
    let resolveFetch!: (val: string) => void;
    const resDispose = createRoot((d) => {
      const query = signal("hello", { name: "searchQuery" });
      const searchRes = resource(
        () => query.get(),
        () =>
          new Promise<string>((resolve) => {
            resolveFetch = resolve;
          }),
        { name: "searchRes" }
      );
      effect(
        () => {
          searchRes.data.get();
        },
        { name: "searchConsumer" }
      );
      return d;
    });

    resolveFetch("result-payload");
    await Promise.resolve();
    await Promise.resolve();

    const resExplain = inspector.explain({ node: "searchConsumer" });
    expect(resExplain.origin.kind).toBe("resource");
    expect(resExplain.chain.some((st) => st.kind === "resource:state")).toBe(true);

    resDispose();
    dispose();
  });

  it('honestly reports origin "unknown" with unknownReasons when history is evicted or missing', () => {
    // Small ring buffer so earlier origin events get evicted
    const inspector = createInspector({ maxTraceEvents: 4 });

    const s = signal(1, { name: "evictSig" });
    const c1 = computed(() => s.get() + 1, { name: "c1" });
    const c2 = computed(() => c1.get() + 1, { name: "c2" });
    const c3 = computed(() => c2.get() + 1, { name: "c3" });
    const c4 = computed(() => c3.get() + 1, { name: "c4" });
    const stop = effect(
      () => {
        c4.get();
      },
      { name: "deepEffect" }
    );

    // One write produces batch/signal:write + 4 computed:evals + 1 effect:run = 6 events > capacity 4!
    // Therefore deepEffect's own event is retained, while its originating signal:write is evicted!
    batch(() => {
      s.set(2);
    });

    const traceAfter = inspector.trace();
    expect(traceAfter.events.length).toBe(4);
    expect(traceAfter.droppedEvents).toBeGreaterThan(0);

    const evictedOrigin = inspector.explain({ node: "deepEffect" });
    expect(evictedOrigin.target?.name).toBe("deepEffect");
    expect(evictedOrigin.origin.kind).toBe("unknown");
    expect(evictedOrigin.unknownReasons?.length).toBeGreaterThan(0);
    expect(evictedOrigin.unknownReasons!.join(" ").toLowerCase()).toContain("evicted");

    // Push more unrelated writes so deepEffect's own update event is ALSO evicted
    const noise = signal(0, { name: "noise" });
    for (let i = 1; i <= 10; i++) {
      noise.set(i);
    }

    const evictedTarget = inspector.explain({ node: "deepEffect" });
    expect(evictedTarget.origin.kind).toBe("unknown");
    expect(evictedTarget.eventSeq).toBeNull();
    expect(evictedTarget.chain).toEqual([]);
    expect(evictedTarget.unknownReasons!.join(" ").toLowerCase()).toContain("evicted");

    // Explicitly querying an evicted seq reports honest unknown
    const evictedSeqExplain = inspector.explain({ node: "deepEffect", event: 1 });
    expect(evictedSeqExplain.origin.kind).toBe("unknown");
    expect(evictedSeqExplain.unknownReasons!.join(" ").toLowerCase()).toContain("evicted");

    // Non-existent node
    const missing = inspector.explain({ node: "nonExistentNode" });
    expect(missing.target).toBeNull();
    expect(missing.origin.kind).toBe("unknown");
    expect(missing.unknownReasons?.length).toBeGreaterThan(0);

    // Never-updated signal
    const untouched = signal("idle", { name: "untouched" });
    expect(getNodeRuntimeId(untouched)).toBeDefined();
    const neverUpdated = inspector.explain({ node: "untouched" });
    expect(neverUpdated.origin.kind).toBe("unknown");
    expect(neverUpdated.unknownReasons?.length).toBeGreaterThan(0);

    stop();
  });

  it("enforces ring-buffer bounds and omits raw state values by default (captureValues: false) vs opt-in (true)", () => {
    const SECRET_PASSWORD = "SUPER_SECRET_PASSWORD_98765";
    const SECRET_API_KEY = "sk-live-secret-token-xyz";

    // 1. Default privacy mode: captureValues === false
    const safeInspector = createInspector({ maxTraceEvents: 8 });
    expect(safeInspector.captureValues).toBe(false);

    const secretText = signal("init", { name: "secretText" });
    const secretObj = signal<{ apiKey: string } | null>(null, { name: "secretObj" });
    const secretArr = signal<string[]>([], { name: "secretArr" });
    const derived = computed(() => `${secretText.get()}:${secretObj.get()?.apiKey ?? ""}`, {
      name: "secretDerived",
    });
    const stop = effect(
      () => {
        derived.get();
        secretArr.get();
      },
      { name: "secretEffect" }
    );

    secretText.set(SECRET_PASSWORD);
    secretObj.set({ apiKey: SECRET_API_KEY });
    secretArr.set([SECRET_PASSWORD]);
    secretObj.set(null);

    const allPayloadsJson = JSON.stringify({
      status: safeInspector.status(),
      graph: safeInspector.graph(),
      trace: safeInspector.trace(),
      slice: safeInspector.slice({ node: "secretEffect" }),
      explain: safeInspector.explain({ node: "secretEffect" }),
    });

    // Zero leakage of raw state values or object property keys!
    expect(allPayloadsJson).not.toContain(SECRET_PASSWORD);
    expect(allPayloadsJson).not.toContain(SECRET_API_KEY);
    expect(allPayloadsJson).not.toContain("apiKey");

    // Verify coarse JS valueType tags (including array & null distinction!) ARE captured
    const graphNodes = safeInspector.graph().nodes;
    expect(graphNodes.find((n) => n.name === "secretText")?.valueType).toBe("string");
    expect(graphNodes.find((n) => n.name === "secretText")?.valuePreview).toBeUndefined();
    expect(graphNodes.find((n) => n.name === "secretObj")?.valueType).toBe("null");
    expect(graphNodes.find((n) => n.name === "secretArr")?.valueType).toBe("array");

    // Verify ring buffer strictly bounded
    const traceReport = safeInspector.trace();
    expect(traceReport.captureValues).toBe(false);
    expect(traceReport.maxTraceEvents).toBe(8);
    expect(traceReport.events.length).toBeLessThanOrEqual(8);
    expect(traceReport.droppedEvents).toBe(traceReport.totalEvents - traceReport.events.length);
    expect(traceReport.droppedEvents).toBeGreaterThan(0);

    // Verify limit & sinceSeq filtering
    const limited = safeInspector.trace({ limit: 3 });
    expect(limited.events).toHaveLength(3);
    const pivotSeq = limited.events[0]!.seq;
    const afterPivot = safeInspector.trace({ sinceSeq: pivotSeq, limit: 2 });
    expect(afterPivot.events).toHaveLength(2);
    expect(afterPivot.events.every((e) => e.seq > pivotSeq)).toBe(true);

    stop();
    safeInspector.detach();

    // 2. Explicit opt-in: captureValues === true (bounded & safe on circular/huge values)
    const verboseInspector = createInspector({ captureValues: true, maxTraceEvents: 100 });
    expect(verboseInspector.captureValues).toBe(true);

    const previewSig = signal<unknown>("initial", { name: "previewSig" });
    previewSig.set("visible-preview");

    // Circular object + throwing getter must not crash preview formatter
    const circular: Record<string, unknown> = { label: "ok" };
    circular["self"] = circular;
    Object.defineProperty(circular, "boom", {
      enumerable: true,
      get() {
        throw new Error("getter exploded");
      },
    });
    previewSig.set(circular);

    // Huge string must be truncated cleanly
    previewSig.set("x".repeat(500));

    const verboseTrace = verboseInspector.trace();
    const writes = verboseTrace.events.filter(
      (e) => e.kind === "signal:write" && e.nodeName === "previewSig"
    );
    expect(writes).toHaveLength(3);
    expect(writes[0]!.valuePreview).toBe('"visible-preview"');
    expect(writes[1]!.valuePreview).toContain("[Circular]");
    expect(writes[1]!.valuePreview).toContain("[Unreadable]");
    expect(writes[2]!.valuePreview!.length).toBeLessThanOrEqual(120);
  });

  it("records runtime diagnostics once without duplicates and supports clear/detach/global exposure", () => {
    const inspector = createInspector({ exposeGlobal: true });
    expect(globalThis.__LOOM_INSPECT__).toBe(inspector);

    // Trigger LOOM_RUNTIME_NO_OWNER warning
    onCleanup(() => {});

    // Trigger LOOM_RUNTIME_WRITE_IN_COMPUTED error
    const count = signal(0, { name: "diagCount" });
    const badComputed = computed(
      () => {
        count.set(1);
        return count.get();
      },
      { name: "badComputed" }
    );
    expect(() => badComputed.get()).toThrow(/LOOM_RUNTIME_WRITE_IN_COMPUTED/);

    const diagReport = inspector.diagnostics();
    expect(diagReport.schemaVersion).toBe("1.0.0");
    expect(diagReport.command).toBe("diagnostics");
    const codes = diagReport.diagnostics.map((d) => d.code);
    expect(codes.filter((c) => c === "LOOM_RUNTIME_NO_OWNER")).toHaveLength(1);
    expect(codes.filter((c) => c === "LOOM_RUNTIME_WRITE_IN_COMPUTED")).toHaveLength(1);

    // handleRequest works for all 6 commands and rejects invalid requests
    expect(inspector.handleRequest({ cmd: "status" }).command).toBe("status");
    expect(inspector.handleRequest({ cmd: "graph" }).command).toBe("graph");
    expect(inspector.handleRequest({ cmd: "slice", params: { node: "diagCount" } }).command).toBe(
      "slice"
    );
    expect(
      inspector.handleRequest({ cmd: "explain", params: { node: "diagCount" } }).command
    ).toBe("explain");
    expect(inspector.handleRequest({ cmd: "trace", params: { limit: 5 } }).command).toBe("trace");
    expect(inspector.handleRequest({ cmd: "diagnostics" }).command).toBe("diagnostics");

    expect(() => inspector.handleRequest({ cmd: "slice", params: {} })).toThrow(/node/i);
    expect(() =>
      inspector.handleRequest({ cmd: "bogus" as unknown as "status" })
    ).toThrow(/Unknown inspect command/);

    // clearTrace resets ring buffer counters cleanly
    inspector.clearTrace();
    expect(inspector.trace().totalEvents).toBe(0);
    expect(inspector.trace().events).toEqual([]);

    // detach removes global and stops recording
    inspector.detach();
    expect(inspector.attached).toBe(false);
    expect(globalThis.__LOOM_INSPECT__).toBeUndefined();
    count.set(42);
    expect(inspector.trace().totalEvents).toBe(0);

    // exposeGlobal: false does not register globalThis.__LOOM_INSPECT__
    const privateInspector = createInspector({ exposeGlobal: false });
    expect(globalThis.__LOOM_INSPECT__).toBeUndefined();
    privateInspector.detach();
  });

  it("handles lazy computed pulls, late-mounted effects, and synchronous resource triggers accurately", () => {
    const inspector = createInspector();

    // 1. Lazy computed pull after an unrelated signal write blames true upstream signal, not unrelated
    const a = signal(1, { name: "lazyA" });
    const unrelated = signal(0, { name: "lazyUnrelated" });
    const derived = computed(() => a.get() * 10, { name: "lazyDerived" });
    expect(derived.get()).toBe(10); // initial eval

    a.set(5);
    unrelated.set(999);
    expect(derived.get()).toBe(50); // lazy eval

    const lazyExplain = inspector.explain({ node: "lazyDerived" });
    expect(lazyExplain.origin.kind).toBe("signal-write");
    expect(lazyExplain.origin.nodeName).toBe("lazyA");
    expect(lazyExplain.chain.some((s) => s.nodeName === "lazyUnrelated")).toBe(false);

    // 2. Late-mounted effect created AFTER a previous signal write reports origin "initial" (no stale blame)
    const lateStop = effect(
      () => {
        a.get();
      },
      { name: "lateMountedEffect" }
    );
    const lateExplain = inspector.explain({ node: "lateMountedEffect" });
    expect(lateExplain.origin.kind).toBe("initial");
    lateStop();

    // 3. Synchronous resource pending transition traces back to source query signal write
    const disposeRes = createRoot((d) => {
      const q = signal<string | null>(null, { name: "syncQuery" });
      const res = resource(
        () => q.get(),
        () => new Promise<string>(() => {}),
        { name: "syncRes" }
      );
      effect(
        () => {
          res.loading.get();
        },
        { name: "loadingWatcher" }
      );

      q.set("loom");
      const explainPending = inspector.explain({ node: "loadingWatcher" });
      expect(explainPending.origin.kind).toBe("signal-write");
      expect(explainPending.origin.nodeName).toBe("syncQuery");
      return d;
    });

    disposeRes();
  });
});
