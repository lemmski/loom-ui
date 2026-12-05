import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  createEffect as solidCreateEffect,
  createMemo as solidCreateMemo,
  createRoot as solidCreateRoot,
  createSignal as solidCreateSignal,
} from "solid-js";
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
} from "@loom-ui/solid";
import { getNodeRuntimeId, hasSolidNativeDevHooks } from "@loom-ui/solid/internal";
import {
  createLoomSolidInspectBridge,
  type SolidInspectWsLike,
} from "@loom-ui/solid/vite";
import {
  attachSolidInspector,
  connectSolidViteInspector,
  LOOM_INSPECT_SCHEMA_VERSION,
  VITE_INSPECT_REQ_EVENT,
  VITE_INSPECT_RES_EVENT,
  type CausalSliceReport,
  type DiagnosticsReport,
  type ExplainReport,
  type GraphSnapshot,
  type InspectBridgeResponse,
  type LoomInspector,
  type TraceReport,
  type ViteHotContext,
} from "@loom-ui/inspect/solid";
import {
  detectFileFramework,
  runCli,
  type CliIO,
} from "@loom-ui/inspect/cli";
import type { StaticCheckReport } from "@loom-ui/inspect";

const tempDirs: string[] = [];
const activeServers: http.Server[] = [];
const activeInspectors: LoomInspector[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createMemoryIO(cwd?: string): {
  io: CliIO;
  stdout: string[];
  stderr: string[];
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      stdout(line: string) {
        stdout.push(line);
      },
      stderr(line: string) {
        stderr.push(line);
      },
      ...(cwd !== undefined ? { cwd } : {}),
    },
  };
}

function createMockViteHot() {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const disposeCallbacks: Array<(data: unknown) => void> = [];
  const sent: Array<{ event: string; payload: unknown }> = [];

  const hot: ViteHotContext = {
    on(event, cb) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(cb);
    },
    off(event, cb) {
      listeners.get(event)?.delete(cb);
    },
    send(event, payload) {
      sent.push({ event, payload });
    },
    dispose(cb) {
      disposeCallbacks.push(cb);
    },
  };

  return {
    hot,
    sent,
    emit(event: string, payload: unknown) {
      for (const cb of [...(listeners.get(event) ?? [])]) {
        cb(payload);
      }
    },
    triggerDispose() {
      for (const cb of [...disposeCallbacks]) {
        cb({});
      }
    },
    listenerCount(event: string) {
      return listeners.get(event)?.size ?? 0;
    },
  };
}

afterEach(async () => {
  for (const inspector of activeInspectors.reverse()) {
    inspector.detach();
  }
  activeInspectors.length = 0;

  for (const server of activeServers.reverse()) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  activeServers.length = 0;

  for (const dir of tempDirs.reverse()) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs.length = 0;
});

describe("@loom-ui/inspect/solid — browser purity, live SolidJS graph/slice/explain/trace, and CLI", () => {
  it("keeps @loom-ui/inspect/solid 100% browser-safe (ZERO node:*, @babel/*, or @loom-ui/compiler runtime imports)", () => {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    const browserDistFiles = [
      path.resolve(thisDir, "../dist/solid.js"),
      path.resolve(thisDir, "../dist/inspector.js"),
      path.resolve(thisDir, "../dist/schemas.js"),
      path.resolve(thisDir, "../dist/ring-buffer.js"),
      path.resolve(thisDir, "../dist/value-format.js"),
    ];

    for (const filePath of browserDistFiles) {
      if (!fs.existsSync(filePath)) continue;
      const content = fs.readFileSync(filePath, "utf8");
      const importMatches = content.match(/(?:import|export)\s[^;]*?from\s*["']([^"']+)["']/g) ?? [];
      for (const stmt of importMatches) {
        expect(stmt).not.toMatch(/["']node:/);
        expect(stmt).not.toMatch(/["']@babel\//);
        expect(stmt).not.toMatch(/["']@loom-ui\/compiler/);
        expect(stmt).not.toMatch(/["']@loom-ui\/solid\/analyzer/);
        expect(stmt).not.toMatch(/["']@loom-ui\/solid\/vite/);
      }
    }
  });

  it("captures live @loom-ui/solid reactive graphs, minimal slices, causal explanations, privacy-by-default traces, and diagnostics", async () => {
    const inspector = attachSolidInspector({ exposeGlobal: true, maxTraceEvents: 200 });
    activeInspectors.push(inspector);

    expect(globalThis.__LOOM_INSPECT__).toBe(inspector);
    expect(inspector.captureValues).toBe(false);

    const SECRET = "TOP_SECRET_SOLID_TOKEN_12345";
    let disposeRoot!: DisposeFn;
    let countSig!: ReturnType<typeof signal<number>>;
    let secretSig!: ReturnType<typeof signal<string>>;
    let doubledId!: string;
    let countId!: string;

    createRoot(
      (dispose) => {
        disposeRoot = dispose;
        countSig = signal(2, {
          name: "solidCount",
          compilerId: "c:src/App.tsx:App:signal:0",
        });
        secretSig = signal("init", { name: "solidSecret" });

        const doubled = computed(() => countSig.get() * 2, {
          name: "solidDoubled",
          compilerId: "c:src/App.tsx:App:computed:0",
        });
        const isEven = computed(() => countSig.get() % 2 === 0, {
          name: "solidIsEven",
        });
        const summary = computed(() => `${doubled.get()}:${isEven.get()}`, {
          name: "solidSummary",
        });

        // Unrelated cluster (must NOT leak into minimal causal slice!)
        const unrelated = signal(0, { name: "solidUnrelated" });
        effect(
          () => {
            unrelated.get();
          },
          { name: "solidUnrelatedEffect" }
        );

        const draft = binding({
          name: "solidDraft",
          get: () => secretSig.get(),
          set: (next) => secretSig.set(next),
        });
        void draft;

        const res = resource(
          () => countSig.get(),
          async (n) => `res-${n}`,
          { name: "solidRes" }
        );

        effect(
          () => {
            summary.get();
            res.status.get();
          },
          { name: "solidRenderEffect" }
        );

        countId = getNodeRuntimeId(countSig)!;
        doubledId = getNodeRuntimeId(doubled)!;
      },
      { name: "solidAppRoot" }
    );

    await Promise.resolve();
    await Promise.resolve();

    // Mutate signals: count 2 -> 4 (doubled changes, isEven cuts off!), write secret
    batch(() => {
      countSig.set(4);
    });
    secretSig.set(SECRET);

    // 1. Graph snapshot
    const graph = inspector.graph();
    expect(graph.schemaVersion).toBe(LOOM_INSPECT_SCHEMA_VERSION);
    expect(graph.nodes.some((n) => n.name === "solidCount" && n.compilerId === "c:src/App.tsx:App:signal:0")).toBe(true);
    expect(graph.nodes.some((n) => n.name === "solidDoubled")).toBe(true);
    expect(graph.nodes.some((n) => n.name === "solidRenderEffect")).toBe(true);
    expect(graph.edges).toEqual(
      expect.arrayContaining([{ from: doubledId, to: countId, kind: "depends" }])
    );

    // 2. Minimal causal slice excludes unrelated cluster
    const slice = inspector.slice({
      node: "solidDoubled",
      direction: "upstream",
      depth: 1,
    });
    expect(slice.nodes.map((n) => n.name).sort()).toEqual(["solidCount", "solidDoubled"]);
    expect(slice.nodes.some((n) => n.name === "solidUnrelated")).toBe(false);

    // 3. Causal explain traces solidRenderEffect back to solidCount write
    const explain = inspector.explain({ node: "solidRenderEffect" });
    expect(explain.schemaVersion).toBe("1.0.0");
    expect(explain.target?.name).toBe("solidRenderEffect");
    expect(explain.chain.some((s) => s.nodeName === "solidCount")).toBe(true);
    expect(explain.chain.some((s) => s.nodeName === "solidUnrelated")).toBe(false);

    // 4. Privacy by default: zero leakage of SECRET anywhere
    const serialized = JSON.stringify({
      status: inspector.status(),
      graph,
      slice,
      explain,
      trace: inspector.trace(),
    });
    expect(serialized).not.toContain(SECRET);
    expect(graph.nodes.find((n) => n.name === "solidSecret")?.valueType).toBe("string");
    expect(graph.nodes.find((n) => n.name === "solidSecret")?.valuePreview).toBeUndefined();

    // 5. Runtime diagnostic recorded once
    onCleanup(() => {}); // outside owner -> LOOM_RUNTIME_NO_OWNER
    const badComp = computed(
      () => {
        countSig.set(99);
        return countSig.get();
      },
      { name: "badSolidComp" }
    );
    expect(() => badComp.get()).toThrow(/LOOM_RUNTIME_WRITE_IN_COMPUTED/);

    const diagReport = inspector.diagnostics();
    expect(diagReport.diagnostics.filter((d) => d.code === "LOOM_RUNTIME_NO_OWNER")).toHaveLength(1);
    expect(
      diagReport.diagnostics.filter((d) => d.code === "LOOM_RUNTIME_WRITE_IN_COMPUTED")
    ).toHaveLength(1);

    disposeRoot();
    inspector.detach();
    expect(globalThis.__LOOM_INSPECT__).toBeUndefined();
    expect(inspector.attached).toBe(false);
  });

  it("captures vanilla solid-js createSignal/createMemo/createEffect via SolidJS DEV.hooks into graph/slice/explain/trace", () => {
    expect(hasSolidNativeDevHooks()).toBe(true);

    const inspector = attachSolidInspector({ exposeGlobal: false, maxTraceEvents: 200 });
    activeInspectors.push(inspector);

    let setNativeCount!: (v: number) => void;
    let disposeNative!: () => void;
    let effectRuns = 0;

    solidCreateRoot((dispose) => {
      disposeNative = dispose;
      const [count, setCount] = solidCreateSignal(1, { name: "vanillaCount" });
      setNativeCount = setCount;
      const doubled = solidCreateMemo(() => count() * 2, undefined, { name: "vanillaDoubled" });
      const [unrelated] = solidCreateSignal("iso", { name: "vanillaUnrelated" });

      solidCreateEffect(
        () => {
          void doubled();
          effectRuns += 1;
        },
        undefined,
        { name: "vanillaEffect" }
      );
      solidCreateEffect(
        () => {
          void unrelated();
        },
        undefined,
        { name: "vanillaUnrelatedEffect" }
      );
    });

    expect(effectRuns).toBe(1);
    setNativeCount(7);
    expect(effectRuns).toBe(2);

    // Graph contains vanilla solid-js signal, memo, effect, and depends edges!
    const snap = inspector.graph();
    const countNode = snap.nodes.find((n) => n.name === "vanillaCount");
    const memoNode = snap.nodes.find((n) => n.name === "vanillaDoubled");
    const effNode = snap.nodes.find((n) => n.name === "vanillaEffect");
    expect(countNode?.kind).toBe("signal");
    expect(memoNode?.kind).toBe("computed");
    expect(effNode?.kind).toBe("effect");
    expect(snap.edges).toEqual(
      expect.arrayContaining([
        { from: memoNode!.runtimeId, to: countNode!.runtimeId, kind: "depends" },
        { from: effNode!.runtimeId, to: memoNode!.runtimeId, kind: "depends" },
      ])
    );

    // Minimal causal slice on vanillaEffect excludes vanillaUnrelated
    const slice = inspector.slice({
      node: "vanillaEffect",
      direction: "upstream",
      depth: 2,
    });
    expect(slice.nodes.map((n) => n.name).sort()).toEqual([
      "vanillaCount",
      "vanillaDoubled",
      "vanillaEffect",
    ]);
    expect(slice.nodes.some((n) => n.name === "vanillaUnrelated")).toBe(false);

    // Explain traces vanillaEffect back to vanillaCount write
    const explain = inspector.explain({ node: "vanillaEffect" });
    expect(explain.origin.kind).toBe("signal-write");
    expect(explain.origin.nodeName).toBe("vanillaCount");
    expect(explain.chain.some((s) => s.nodeName === "vanillaDoubled")).toBe(true);

    // Bounded trace recorded signal:write -> computed:eval -> effect:run
    const trace = inspector.trace();
    expect(trace.captureValues).toBe(false);
    expect(trace.events.some((e) => e.kind === "signal:write" && e.nodeName === "vanillaCount")).toBe(true);
    expect(trace.events.some((e) => e.kind === "computed:eval" && e.nodeName === "vanillaDoubled")).toBe(true);
    expect(trace.events.some((e) => e.kind === "effect:run" && e.nodeName === "vanillaEffect")).toBe(true);

    // Mixed graph: @loom-ui/solid signal read by vanilla solid-js createMemo & createEffect
    let mixedSig!: ReturnType<typeof signal<number>>;
    let disposeMixed!: () => void;
    solidCreateRoot((dispose) => {
      disposeMixed = dispose;
      mixedSig = signal(10, { name: "mixedLoomSig" });
      const mixedMemo = solidCreateMemo(() => mixedSig.get() + 5, undefined, {
        name: "mixedVanillaMemo",
      });
      solidCreateEffect(
        () => {
          void mixedMemo();
        },
        undefined,
        { name: "mixedVanillaEffect" }
      );
    });
    mixedSig.set(20);

    const mixedExplain = inspector.explain({ node: "mixedVanillaEffect" });
    expect(mixedExplain.origin.kind).toBe("signal-write");
    expect(mixedExplain.origin.nodeName).toBe("mixedLoomSig");
    expect(mixedExplain.chain.some((s) => s.nodeName === "mixedVanillaMemo")).toBe(true);

    disposeMixed();
    disposeNative();
  });

  it("wires connectSolidViteInspector over HMR and cleans up on detach / hot.dispose", () => {
    const mockHot = createMockViteHot();
    const inspector = connectSolidViteInspector({ hot: mockHot.hot, exposeGlobal: true });
    activeInspectors.push(inspector);

    expect(globalThis.__LOOM_INSPECT__).toBe(inspector);
    expect(mockHot.listenerCount(VITE_INSPECT_REQ_EVENT)).toBe(1);

    let dispose!: DisposeFn;
    let num!: ReturnType<typeof signal<number>>;
    createRoot((d) => {
      dispose = d;
      num = signal(3, { name: "hmrSolidNum" });
      const tripled = computed(() => num.get() * 3, { name: "hmrSolidTripled" });
      effect(
        () => {
          tripled.get();
        },
        { name: "hmrSolidEffect" }
      );
    });
    // Mutate after createRoot completes initial effect flush
    num.set(10);

    mockHot.emit(VITE_INSPECT_REQ_EVENT, { id: "s-1", cmd: "graph" });
    mockHot.emit(VITE_INSPECT_REQ_EVENT, {
      id: "s-2",
      cmd: "explain",
      params: { node: "hmrSolidEffect" },
    });
    mockHot.emit(VITE_INSPECT_REQ_EVENT, { id: "s-3", cmd: "badCmd" });

    expect(mockHot.sent).toHaveLength(3);
    expect(mockHot.sent[0]!.event).toBe(VITE_INSPECT_RES_EVENT);
    const graphRes = mockHot.sent[0]!.payload as InspectBridgeResponse;
    expect(graphRes.ok).toBe(true);
    const explainRes = mockHot.sent[1]!.payload as InspectBridgeResponse;
    expect(explainRes.ok).toBe(true);
    if (explainRes.ok && explainRes.data.command === "explain") {
      expect(explainRes.data.origin.nodeName).toBe("hmrSolidNum");
    }
    const errRes = mockHot.sent[2]!.payload as InspectBridgeResponse;
    expect(errRes.ok).toBe(false);

    mockHot.triggerDispose();
    expect(inspector.attached).toBe(false);
    expect(mockHot.listenerCount(VITE_INSPECT_REQ_EVENT)).toBe(0);

    dispose();
  });

  it("supports `loom-inspect check --framework solid|auto|loom` CLI accurately", async () => {
    // Unit-check detectFileFramework
    expect(detectFileFramework(`import { createSignal } from "solid-js";`)).toBe("solid");
    expect(detectFileFramework(`import { signal } from "@loom-ui/solid";`)).toBe("solid");
    expect(detectFileFramework(`// solid-js mention\nimport { signal } from "@loom-ui/core";`)).toBe("loom");

    const tmp = createTempDir("loom-solid-check-");
    fs.mkdirSync(path.join(tmp, "solid-bad"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "solid-clean"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "mixed"), { recursive: true });

    // Solid file with error (LOOM_SOLID_WRITE_IN_MEMO) + warning (LOOM_SOLID_DESTRUCTURED_PROPS)
    fs.writeFileSync(
      path.join(tmp, "solid-bad", "BadSolid.tsx"),
      `import { createSignal, createMemo } from "solid-js";
export function BadSolid({ title }: { title: string }) {
  const [n, setN] = createSignal(0);
  const bad = createMemo(() => {
    setN(1);
    return n();
  });
  return <div>{title}: {bad()}</div>;
}
`,
      "utf8"
    );

    // Clean Solid file using Loom capability handles + destructuring
    fs.writeFileSync(
      path.join(tmp, "solid-clean", "CleanSolid.tsx"),
      `import { signal, type Readable } from "@loom-ui/solid";
export function CleanSolid({ label }: { label: Readable<string> }) {
  const draft = signal("");
  return (
    <div>
      <span>{label.get()}</span>
      <input use:bindValue={draft} />
    </div>
  );
}
`,
      "utf8"
    );

    // Mixed directory: one Solid file + one Loom file (using Loom <For> missing key)
    fs.writeFileSync(
      path.join(tmp, "mixed", "SolidPart.tsx"),
      `import { createSignal } from "solid-js";
export function SolidPart() {
  const [items] = createSignal(["a"]);
  return <ul>{items().map((x) => <li>{x}</li>)}</ul>;
}
`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmp, "mixed", "LoomPart.tsx"),
      `import { signal } from "@loom-ui/core";
import { For } from "@loom-ui/dom";
export function LoomPart() {
  const items = signal([1, 2]);
  return <For each={items.get()}>{(i) => <span>{i.get()}</span>}</For>;
}
`,
      "utf8"
    );

    // 1. `--framework solid` on bad file -> exit 1 + LOOM_SOLID_* diagnostics
    const badSolidRun = createMemoryIO(tmp);
    const badSolidCode = await runCli(
      ["check", path.join(tmp, "solid-bad"), "--framework", "solid", "--root", tmp, "--json"],
      badSolidRun.io
    );
    expect(badSolidCode).toBe(1);
    const badReport = JSON.parse(badSolidRun.stdout.join("\n")) as StaticCheckReport;
    expect(badReport.schemaVersion).toBe("1.0.0");
    expect(badReport.framework).toBe("solid");
    expect(badReport.summary.errors).toBe(1);
    expect(badReport.summary.warnings).toBe(1);
    expect(badReport.diagnostics.map((d) => d.code)).toEqual(
      expect.arrayContaining(["LOOM_SOLID_WRITE_IN_MEMO", "LOOM_SOLID_DESTRUCTURED_PROPS"])
    );

    // 2. `--framework solid` on clean file -> exit 0
    const cleanRun = createMemoryIO(tmp);
    const cleanCode = await runCli(
      ["check", path.join(tmp, "solid-clean"), "--framework", "solid", "--root", tmp, "--json"],
      cleanRun.io
    );
    expect(cleanCode).toBe(0);
    const cleanReport = JSON.parse(cleanRun.stdout.join("\n")) as StaticCheckReport;
    expect(cleanReport.framework).toBe("solid");
    expect(cleanReport.summary).toEqual({ errors: 0, warnings: 0, info: 0 });
    expect(cleanReport.bindings.length).toBeGreaterThanOrEqual(2);

    // 3. `--framework auto` on mixed directory -> runs Solid analyzer on SolidPart and Loom compiler on LoomPart!
    const autoRun = createMemoryIO(tmp);
    const autoCode = await runCli(
      ["check", path.join(tmp, "mixed"), "--framework", "auto", "--root", tmp, "--json"],
      autoRun.io
    );
    expect(autoCode).toBe(1); // LOOM_COMPILE_FOR_MISSING_KEY is an error
    const autoReport = JSON.parse(autoRun.stdout.join("\n")) as StaticCheckReport;
    expect(autoReport.schemaVersion).toBe("1.0.0");
    expect(autoReport.framework).toBe("auto");
    expect(autoReport.filesChecked).toBe(2);
    expect(autoReport.diagnostics.map((d) => d.code)).toEqual(
      expect.arrayContaining(["LOOM_SOLID_ARRAY_MAP_IN_JSX", "LOOM_COMPILE_FOR_MISSING_KEY"])
    );

    // 4. Invalid `--framework` value -> exit 1
    const invalidFwRun = createMemoryIO(tmp);
    const invalidFwCode = await runCli(
      ["check", path.join(tmp, "solid-clean"), "--framework", "react", "--json"],
      invalidFwRun.io
    );
    expect(invalidFwCode).toBe(1);
    expect(invalidFwRun.stderr.join("\n")).toContain("LOOM_INSPECT_INVALID_ARGS");
  });

  it("integrates CLI -> real HTTP server -> @loom-ui/solid/vite bridge -> connectSolidViteInspector end-to-end", async () => {
    const serverListeners = new Map<string, Set<(payload: unknown) => void>>();
    const browserListeners = new Map<string, Set<(payload: unknown) => void>>();

    const serverWs: SolidInspectWsLike = {
      clients: { size: 1 },
      on(event, listener) {
        let set = serverListeners.get(event);
        if (!set) {
          set = new Set();
          serverListeners.set(event, set);
        }
        set.add(listener);
      },
      off(event, listener) {
        serverListeners.get(event)?.delete(listener);
      },
      send(event, payload) {
        for (const cb of [...(browserListeners.get(event) ?? [])]) {
          cb(payload);
        }
      },
    };

    const browserHot: ViteHotContext = {
      on(event, cb) {
        let set = browserListeners.get(event);
        if (!set) {
          set = new Set();
          browserListeners.set(event, set);
        }
        set.add(cb);
      },
      off(event, cb) {
        browserListeners.get(event)?.delete(cb);
      },
      send(event, payload) {
        for (const cb of [...(serverListeners.get(event) ?? [])]) {
          cb(payload);
        }
      },
    };

    const bridge = createLoomSolidInspectBridge(serverWs, { timeoutMs: 2000 });
    const inspector = connectSolidViteInspector({ hot: browserHot, exposeGlobal: false });
    activeInspectors.push(inspector);

    let dispose!: DisposeFn;
    let qty!: ReturnType<typeof signal<number>>;
    createRoot((d) => {
      dispose = d;
      qty = signal(2, { name: "e2eSolidQty" });
      const subtotal = computed(() => qty.get() * 15, { name: "e2eSolidSubtotal" });
      effect(
        () => {
          subtotal.get();
        },
        { name: "e2eSolidEffect" }
      );
    });
    // Mutate after createRoot completes initial effect flush
    qty.set(4);

    const server = http.createServer((req, res) => {
      if (req.url?.startsWith("/__loom_inspect")) {
        bridge.middleware(req, res);
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    const url = await new Promise<string>((resolve, reject) => {
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => {
        activeServers.push(server);
        const addr = server.address() as { port: number };
        resolve(`http://127.0.0.1:${addr.port}`);
      });
    });

    try {
      const statusRun = createMemoryIO();
      expect(await runCli(["live", "--server", url, "status", "--json"], statusRun.io)).toBe(0);
      const status = JSON.parse(statusRun.stdout.join("\n")) as Record<string, unknown>;
      expect(status["bridge"]).toBe("vite-hmr");
      expect(status["connectedClients"]).toBe(1);

      const graphRun = createMemoryIO();
      expect(await runCli(["live", "--server", url, "graph", "--json"], graphRun.io)).toBe(0);
      const graph = JSON.parse(graphRun.stdout.join("\n")) as GraphSnapshot;
      expect(graph.nodes.some((n) => n.name === "e2eSolidQty")).toBe(true);

      const sliceRun = createMemoryIO();
      expect(
        await runCli(
          [
            "live",
            "--server",
            url,
            "slice",
            "--node",
            "e2eSolidSubtotal",
            "--direction",
            "both",
            "--depth",
            "1",
            "--json",
          ],
          sliceRun.io
        )
      ).toBe(0);
      const slice = JSON.parse(sliceRun.stdout.join("\n")) as CausalSliceReport;
      expect(slice.nodes.map((n) => n.name).sort()).toEqual([
        "e2eSolidEffect",
        "e2eSolidQty",
        "e2eSolidSubtotal",
      ]);

      const explainRun = createMemoryIO();
      expect(
        await runCli(
          ["live", "--server", url, "explain", "--node", "e2eSolidEffect", "--json"],
          explainRun.io
        )
      ).toBe(0);
      const explain = JSON.parse(explainRun.stdout.join("\n")) as ExplainReport;
      expect(explain.schemaVersion).toBe("1.0.0");
      expect(explain.origin.kind).toBe("signal-write");
      expect(explain.origin.nodeName).toBe("e2eSolidQty");

      const traceRun = createMemoryIO();
      expect(await runCli(["live", "--server", url, "trace", "--limit", "10", "--json"], traceRun.io)).toBe(0);
      const trace = JSON.parse(traceRun.stdout.join("\n")) as TraceReport;
      expect(trace.captureValues).toBe(false);
      expect(trace.events.length).toBeGreaterThan(0);

      const diagRun = createMemoryIO();
      expect(await runCli(["live", "--server", url, "diagnostics", "--json"], diagRun.io)).toBe(0);
      const diag = JSON.parse(diagRun.stdout.join("\n")) as DiagnosticsReport;
      expect(diag.schemaVersion).toBe("1.0.0");
    } finally {
      bridge.dispose();
      dispose();
    }
  });
});
