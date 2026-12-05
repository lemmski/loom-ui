// @vitest-environment happy-dom
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createEffect as solidCreateEffect,
  createMemo as solidCreateMemo,
  createSignal as solidCreateSignal,
} from "solid-js";
import {
  LoomRuntimeError,
  bindValue,
  computed,
  createRoot,
  effect,
  resource,
  signal,
  type DisposeFn,
} from "@loom-ui/solid";
import { hasSolidNativeDevHooks } from "@loom-ui/solid/internal";
import {
  attachSolidInspector,
  LOOM_INSPECT_SCHEMA_VERSION,
  type LoomInspector,
} from "@loom-ui/inspect/solid";
import { runCli, type CliIO } from "@loom-ui/inspect/cli";
import type { StaticCheckReport } from "@loom-ui/inspect";

const BUGGY_SOLID_TSX = `import { createEffect, createMemo, createSignal } from "solid-js";
import { computed, signal, type Readable } from "@loom-ui/solid";

interface OrderPanelProps {
  title: string;
  currency: Readable<string>;
  onNotify: () => void;
}

export function BuggyOrderPanel({ title, currency, onNotify }: OrderPanelProps) {
  const [discount, setDiscount] = createSignal(10);
  const [items] = createSignal([{ id: "a", name: "Widget" }]);
  const auditCount = signal(0);

  // Bug 2: top-level signal read outside JSX/memo/effect
  const initialDiscount = discount();

  // Bug 3: synchronous signal write inside createMemo
  const finalTotal = createMemo(() => {
    auditCount.update((n) => n + 1);
    return 200 * (1 - discount() / 100);
  });

  // Bug 4: non-writable computed passed to use:bindValue
  const totalLabel = computed(() => \`\${currency.get()}\${finalTotal().toFixed(2)}\`);

  // Bug 6: async function passed directly to createEffect
  createEffect(async () => {
    await Promise.resolve(discount());
  });

  return (
    <section>
      <h2>{title} ({initialDiscount}%)</h2>
      <input use:bindValue={totalLabel} />
      <ul>
        {/* Bug 5: array .map() in JSX instead of <For> */}
        {items().map((item) => <li>{item.name}</li>)}
      </ul>
      <button onClick={() => { setDiscount((d) => d + 5); onNotify(); }}>+5%</button>
    </section>
  );
}
`;

const FIXED_SOLID_TSX = `import { For, createMemo, createSignal } from "solid-js";
import { computed, resource, signal, type Readable, type Writable } from "@loom-ui/solid";

interface FixedOrderPanelProps {
  title: Readable<string>;
  currency: Readable<string>;
  discount: Writable<number>;
  onNotify: () => void;
}

export function FixedOrderPanel({ title, currency, discount, onNotify }: FixedOrderPanelProps) {
  const [items] = createSignal([{ id: "a", name: "Widget" }]);
  const couponDraft = signal("", { name: "couponDraft" });

  const finalTotal = createMemo(() => 200 * (1 - discount.get() / 100));
  const totalLabel = computed(
    () => \`\${currency.get()}\${finalTotal().toFixed(2)}\`,
    { name: "totalLabel" }
  );

  const quote = resource(
    () => discount.get(),
    async (pct) => ({ pct, approved: pct <= 35 }),
    { name: "quoteResource" }
  );

  return (
    <section>
      <h2>{title.get()} ({discount.get()}%)</h2>
      <p>{totalLabel.get()} ({quote.status.get()})</p>
      <input use:bindValue={couponDraft} />
      <ul>
        <For each={items()}>{(item) => <li>{item.name}</li>}</For>
      </ul>
      <button onClick={() => { discount.update((d) => d + 5); onNotify(); }}>+5%</button>
    </section>
  );
}
`;

const tempDirs: string[] = [];
const activeInspectors: LoomInspector[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function runCheckJson(
  filePath: string,
  rootDir: string,
  framework: "solid" | "auto"
): Promise<{ code: number; report: StaticCheckReport }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIO = {
    stdout(line) {
      stdout.push(line);
    },
    stderr(line) {
      stderr.push(line);
    },
    cwd: rootDir,
  };
  const code = await runCli(
    ["check", filePath, "--framework", framework, "--root", rootDir, "--json"],
    io
  );
  expect(stderr).toEqual([]);
  return { code, report: JSON.parse(stdout.join("\n")) as StaticCheckReport };
}

afterEach(() => {
  for (const inspector of activeInspectors.reverse()) {
    inspector.detach();
  }
  activeInspectors.length = 0;

  for (const dir of tempDirs.reverse()) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs.length = 0;
});

describe("Worked SolidJS Debugging Workflow (`docs/solid-tooling.md`)", () => {
  it("detects 6 real SolidJS defects statically (--framework solid & auto), captures buggy runtime errors, and verifies the repaired mixed SolidJS + @loom-ui/solid graph live", async () => {
    expect(hasSolidNativeDevHooks()).toBe(true);

    const tmp = createTempDir("loom-solid-workflow-");
    const srcDir = path.join(tmp, "src");
    fs.mkdirSync(srcDir, { recursive: true });

    const buggyPath = path.join(srcDir, "BuggyOrderPanel.tsx");
    const fixedPath = path.join(srcDir, "FixedOrderPanel.tsx");
    fs.writeFileSync(buggyPath, BUGGY_SOLID_TSX, "utf8");
    fs.writeFileSync(fixedPath, FIXED_SOLID_TSX, "utf8");

    // --- Step 1: Offline static check on BuggyOrderPanel.tsx (`--framework solid` AND `--framework auto`) ---
    const solidCheck = await runCheckJson(buggyPath, tmp, "solid");
    const autoCheck = await runCheckJson(buggyPath, tmp, "auto");

    for (const check of [solidCheck, autoCheck]) {
      expect(check.code).toBe(1);
      expect(check.report.schemaVersion).toBe(LOOM_INSPECT_SCHEMA_VERSION);
      expect(check.report.command).toBe("check");
      expect(check.report.filesChecked).toBe(1);
      expect(check.report.summary).toEqual({ errors: 2, warnings: 4, info: 0 });

      const codes = check.report.diagnostics.map((d) => d.code);
      expect(codes).toEqual(
        expect.arrayContaining([
          "LOOM_SOLID_DESTRUCTURED_PROPS",
          "LOOM_SOLID_TOP_LEVEL_READ",
          "LOOM_SOLID_WRITE_IN_MEMO",
          "LOOM_SOLID_NON_WRITABLE_BINDING",
          "LOOM_SOLID_ARRAY_MAP_IN_JSX",
          "LOOM_SOLID_ASYNC_EFFECT",
        ])
      );

      // Verify capability-aware destructuring: ONLY plain `title` flagged; `currency: Readable<string>` and `onNotify: () => void` allowed!
      const destructDiag = check.report.diagnostics.find(
        (d) => d.code === "LOOM_SOLID_DESTRUCTURED_PROPS"
      )!;
      expect(destructDiag.message).toContain("title");
      expect(destructDiag.message).not.toContain("currency");
      expect(destructDiag.message).not.toContain("onNotify");
      expect(destructDiag.location?.file).toBe("src/BuggyOrderPanel.tsx");
      expect(destructDiag.location?.line).toBe(10);

      for (const diag of check.report.diagnostics) {
        expect(diag.schemaVersion).toBe("1.0.0");
        expect(diag.phase).toBe("compile");
        expect(diag.location?.line).toBeGreaterThanOrEqual(1);
        expect(diag.location?.column).toBeGreaterThanOrEqual(1);
        expect(diag.suggestion.length).toBeGreaterThan(0);
      }

      expect(
        check.report.bindings.some((b) =>
          b.compilerId.startsWith("c:src/BuggyOrderPanel.tsx:BuggyOrderPanel:")
        )
      ).toBe(true);
    }

    // --- Step 2: Live runtime inspection on buggy patterns catches LOOM_RUNTIME_WRITE_IN_COMPUTED & LOOM_RUNTIME_READONLY_BINDING ---
    const buggyInspector = attachSolidInspector({ exposeGlobal: false, captureValues: false });
    activeInspectors.push(buggyInspector);

    let disposeBuggy!: DisposeFn;
    createRoot((dispose) => {
      disposeBuggy = dispose;
      const auditCount = signal(0, { name: "buggyAuditCount" });
      const discount = signal(10, { name: "buggyDiscount" });

      const badTotal = computed(
        () => {
          auditCount.update((n) => n + 1);
          return 200 * (1 - discount.get() / 100);
        },
        { name: "buggyFinalTotal" }
      );

      let writeErr: unknown = null;
      try {
        badTotal.get();
      } catch (err) {
        writeErr = err;
      }
      expect(writeErr).toBeInstanceOf(LoomRuntimeError);
      expect((writeErr as LoomRuntimeError).code).toBe("LOOM_RUNTIME_WRITE_IN_COMPUTED");

      const pureLabel = computed(() => `$${discount.get()}`, { name: "buggyTotalLabel" });
      const inputEl = document.createElement("input");
      let roErr: unknown = null;
      try {
        bindValue(inputEl, () => pureLabel as unknown as ReturnType<typeof signal<string>>);
      } catch (err) {
        roErr = err;
      }
      expect(roErr).toBeInstanceOf(LoomRuntimeError);
      expect((roErr as LoomRuntimeError).code).toBe("LOOM_RUNTIME_READONLY_BINDING");
    });

    const buggyDiags = buggyInspector.diagnostics();
    expect(buggyDiags.schemaVersion).toBe("1.0.0");
    expect(buggyDiags.command).toBe("diagnostics");
    expect(buggyDiags.diagnostics.map((d) => d.code)).toEqual(
      expect.arrayContaining([
        "LOOM_RUNTIME_WRITE_IN_COMPUTED",
        "LOOM_RUNTIME_READONLY_BINDING",
      ])
    );
    disposeBuggy();
    buggyInspector.detach();

    // --- Step 3: Post-repair static check on FixedOrderPanel.tsx reports 0 errors & 0 warnings ---
    const fixedSolidCheck = await runCheckJson(fixedPath, tmp, "solid");
    const fixedAutoCheck = await runCheckJson(fixedPath, tmp, "auto");
    for (const check of [fixedSolidCheck, fixedAutoCheck]) {
      expect(check.code).toBe(0);
      expect(check.report.summary).toEqual({ errors: 0, warnings: 0, info: 0 });
      expect(check.report.diagnostics).toEqual([]);
      expect(
        check.report.bindings.some(
          (b) =>
            b.compilerId === "c:src/FixedOrderPanel.tsx:FixedOrderPanel:computed:0" &&
            b.staticDeps.includes("currency")
        )
      ).toBe(true);
    }

    // --- Step 4: Post-repair live inspection across mixed @loom-ui/solid + vanilla solid-js graph ---
    const fixedInspector = attachSolidInspector({
      exposeGlobal: false,
      captureValues: false,
      maxTraceEvents: 250,
    });
    activeInspectors.push(fixedInspector);

    const SECRET_COUPON = "VIP-SECRET-COUPON-999";
    let disposeFixed!: DisposeFn;
    let setVanillaSubtotal!: (v: number) => void;
    let discountPercent!: ReturnType<typeof signal<number>>;
    let couponDraft!: ReturnType<typeof signal<string>>;
    let tierRuns = 0;
    let totalRuns = 0;
    let lastTotal = 0;
    let lastTier = "";

    createRoot(
      (dispose) => {
        disposeFixed = dispose;

        // Vanilla solid-js signal interoperating with @loom-ui/solid signals & computeds
        const [vanillaSubtotal, setSub] = solidCreateSignal(200, { name: "vanillaSubtotal" });
        setVanillaSubtotal = setSub;

        discountPercent = signal(10, {
          name: "discountPercent",
          compilerId: "c:src/FixedOrderPanel.tsx:FixedOrderPanel:signal:0",
        });
        couponDraft = signal("", {
          name: "couponDraft",
          compilerId: "c:src/FixedOrderPanel.tsx:FixedOrderPanel:signal:1",
        });

        // Vanilla solid-js memo deriving discountTier from @loom-ui/solid signal (exercises early cutoff!)
        const discountTier = solidCreateMemo(
          () => (discountPercent.get() >= 20 ? "VIP" : "Standard"),
          undefined,
          { name: "discountTier" }
        );

        // @loom-ui/solid computed combining vanilla solid-js signal + @loom-ui/solid signal
        const finalTotal = computed(
          () => vanillaSubtotal() * (1 - discountPercent.get() / 100),
          {
            name: "finalTotal",
            compilerId: "c:src/FixedOrderPanel.tsx:FixedOrderPanel:computed:0",
          }
        );

        // Unrelated sibling cluster (must be excluded from minimal upstream slice!)
        const unrelatedBanner = signal("Promo", { name: "unrelatedBanner" });
        effect(
          () => {
            unrelatedBanner.get();
          },
          { name: "unrelatedBannerEffect" }
        );

        // Async resource with cancellation
        const quote = resource(
          () => discountPercent.get(),
          async (pct) => ({ pct, approved: pct <= 35 }),
          { name: "quoteResource" }
        );

        // Vanilla solid-js effect observing vanilla memo
        solidCreateEffect(
          () => {
            lastTier = discountTier();
            tierRuns += 1;
          },
          undefined,
          { name: "tierEffect" }
        );

        // @loom-ui/solid effect observing finalTotal + quote status
        effect(
          () => {
            lastTotal = finalTotal.get();
            quote.status.get();
            totalRuns += 1;
          },
          { name: "totalEffect" }
        );
      },
      { name: "fixedOrderRoot" }
    );

    await Promise.resolve();
    await Promise.resolve();

    expect(lastTier).toBe("Standard");
    expect(lastTotal).toBe(180);
    expect(tierRuns).toBe(1);

    // 1. Update discountPercent 10 -> 15: finalTotal updates (170), discountTier cuts off ("Standard" -> "Standard")!
    discountPercent.set(15);
    expect(lastTotal).toBe(170);
    expect(lastTier).toBe("Standard");
    expect(tierRuns).toBe(1); // Early cutoff preserved!

    const cutoffExplain = fixedInspector.explain({ node: "discountTier" });
    expect(cutoffExplain.schemaVersion).toBe("1.0.0");
    expect(cutoffExplain.origin.kind).toBe("signal-write");
    expect(cutoffExplain.origin.nodeName).toBe("discountPercent");
    expect(
      cutoffExplain.chain.some(
        (step) => step.nodeName === "discountTier" && step.outcome === "unchanged-cutoff"
      )
    ).toBe(true);

    // 2. Update discountPercent 15 -> 30: discountTier flips to "VIP" and tierEffect re-runs!
    discountPercent.set(30);
    expect(lastTier).toBe("VIP");
    expect(tierRuns).toBe(2);

    const tierSlice = fixedInspector.slice({
      node: "tierEffect",
      direction: "upstream",
      depth: 2,
    });
    expect(tierSlice.schemaVersion).toBe("1.0.0");
    expect(tierSlice.nodes.map((n) => n.name).sort()).toEqual([
      "discountPercent",
      "discountTier",
      "tierEffect",
    ]);
    expect(tierSlice.nodes.some((n) => n.name === "unrelatedBanner")).toBe(false);
    expect(tierSlice.nodes.some((n) => n.name === "unrelatedBannerEffect")).toBe(false);

    const tierExplain = fixedInspector.explain({ node: "tierEffect" });
    expect(tierExplain.origin.kind).toBe("signal-write");
    expect(tierExplain.origin.nodeName).toBe("discountPercent");
    expect(
      tierExplain.chain.some((s) => s.nodeName === "discountTier" && s.outcome === "changed")
    ).toBe(true);

    // 3. Mutate vanilla solid-js signal `vanillaSubtotal` (200 -> 250): propagates through @loom-ui/solid `finalTotal` -> `totalEffect`!
    const totalRunsBefore = totalRuns;
    setVanillaSubtotal(250);
    expect(lastTotal).toBe(175);
    expect(totalRuns).toBe(totalRunsBefore + 1);

    const vanillaExplain = fixedInspector.explain({ node: "totalEffect" });
    expect(vanillaExplain.origin.kind).toBe("signal-write");
    expect(vanillaExplain.origin.nodeName).toBe("vanillaSubtotal");
    expect(vanillaExplain.chain.some((s) => s.nodeName === "finalTotal")).toBe(true);

    // 4. Privacy default check: raw coupon value & "VIP" NEVER appear in graph/slice/explain/trace!
    couponDraft.set(SECRET_COUPON);
    const graph = fixedInspector.graph();
    const trace = fixedInspector.trace({ limit: 30 });
    expect(trace.captureValues).toBe(false);

    const serialized = JSON.stringify({
      graph,
      slice: tierSlice,
      explain: [cutoffExplain, tierExplain, vanillaExplain],
      trace,
    });
    expect(serialized).not.toContain(SECRET_COUPON);
    expect(serialized).not.toContain("VIP");

    // 5. Zero runtime diagnostics on repaired workflow
    expect(fixedInspector.diagnostics().diagnostics).toEqual([]);

    disposeFixed();
  });
});
