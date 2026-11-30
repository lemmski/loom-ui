// @vitest-environment happy-dom
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { LoomRuntimeError, signal, type Writable } from "@loom-ui/core";
import { mount, type LoomNode } from "@loom-ui/dom";
import {
  attachInspector,
  type LoomInspector,
  type StaticCheckReport,
} from "@loom-ui/inspect";
import { runCli, type CliIO } from "@loom-ui/inspect/cli";
import { loadCompiledTsxFile } from "../src/tsx-loader.js";

interface InvoicePreviewProps {
  subtotal: number;
  discountPercent: Writable<number>;
}
type InvoicePreviewComponent = (props: InvoicePreviewProps) => LoomNode;

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const evalsRoot = path.resolve(thisDir, "..");
const buggyPath = path.join(evalsRoot, "src", "debug-workflow", "buggy.tsx");
const fixedPath = path.join(evalsRoot, "src", "debug-workflow", "fixed.tsx");

let activeInspectors: LoomInspector[] = [];

afterEach(() => {
  for (const inspector of activeInspectors.reverse()) {
    inspector.detach();
  }
  activeInspectors = [];
});

async function runCheckJson(filePath: string): Promise<{ code: number; report: StaticCheckReport }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIO = {
    stdout(line) {
      stdout.push(line);
    },
    stderr(line) {
      stderr.push(line);
    },
    cwd: evalsRoot,
  };
  const code = await runCli(["check", filePath, "--root", evalsRoot, "--json"], io);
  expect(stderr).toEqual([]);
  return { code, report: JSON.parse(stdout.join("\n")) as StaticCheckReport };
}

describe("Worked Debugging Workflow (`docs/diagnostics.md`)", () => {
  it("reproduces Bug A (LOOM_COMPILE_TOP_LEVEL_GET) & Bug B (LOOM_RUNTIME_WRITE_IN_COMPUTED) and verifies the repaired component via static check + live slice/explain/trace", async () => {
    // --- Step 1: Static check on buggy.tsx catches LOOM_COMPILE_TOP_LEVEL_GET ---
    const buggyCheck = await runCheckJson(buggyPath);
    expect(buggyCheck.code).toBe(0); // warnings exit 0; errors exit 1
    expect(buggyCheck.report.schemaVersion).toBe("1.0.0");
    expect(buggyCheck.report.command).toBe("check");
    expect(buggyCheck.report.summary).toEqual({ errors: 0, warnings: 1, info: 0 });
    expect(buggyCheck.report.diagnostics[0]?.code).toBe("LOOM_COMPILE_TOP_LEVEL_GET");
    expect(buggyCheck.report.diagnostics[0]?.location?.file).toBe("src/debug-workflow/buggy.tsx");
    expect(buggyCheck.report.diagnostics[0]?.location?.line).toBe(23);

    // --- Step 2: Live inspection on buggy.tsx captures LOOM_RUNTIME_WRITE_IN_COMPUTED ---
    const buggyInspector = attachInspector({ exposeGlobal: false });
    activeInspectors.push(buggyInspector);

    const buggyMod = loadCompiledTsxFile<{ BuggyInvoicePreview: InvoicePreviewComponent }>(
      buggyPath,
      { rootDir: evalsRoot }
    );
    const buggyContainer = document.createElement("div");
    const buggyDiscount = signal(10, { name: "discountPercent" });

    let mountErr: unknown = null;
    try {
      mount(
        () =>
          buggyMod.exports.BuggyInvoicePreview({
            subtotal: 200,
            discountPercent: buggyDiscount,
          }),
        buggyContainer
      );
    } catch (err) {
      mountErr = err;
    }

    expect(mountErr).toBeInstanceOf(LoomRuntimeError);
    expect((mountErr as LoomRuntimeError).code).toBe("LOOM_RUNTIME_WRITE_IN_COMPUTED");

    const buggyDiags = buggyInspector.diagnostics();
    expect(buggyDiags.schemaVersion).toBe("1.0.0");
    expect(buggyDiags.command).toBe("diagnostics");
    expect(buggyDiags.diagnostics.some((d) => d.code === "LOOM_RUNTIME_WRITE_IN_COMPUTED")).toBe(
      true
    );
    buggyInspector.detach();

    // --- Step 3: Static check on fixed.tsx reports 0 errors and 0 warnings ---
    const fixedCheck = await runCheckJson(fixedPath);
    expect(fixedCheck.code).toBe(0);
    expect(fixedCheck.report.summary).toEqual({ errors: 0, warnings: 0, info: 0 });
    expect(fixedCheck.report.diagnostics).toEqual([]);
    expect(fixedCheck.report.templates.length).toBeGreaterThanOrEqual(1);
    expect(fixedCheck.report.bindings.length).toBeGreaterThanOrEqual(4);

    // --- Step 4: Live inspection on fixed.tsx verifies causal slice, early cutoff, and DOM event explain ---
    const fixedInspector = attachInspector({ exposeGlobal: false, captureValues: false });
    activeInspectors.push(fixedInspector);

    const fixedMod = loadCompiledTsxFile<{ FixedInvoicePreview: InvoicePreviewComponent }>(
      fixedPath,
      { rootDir: evalsRoot }
    );
    const fixedContainer = document.createElement("div");
    document.body.appendChild(fixedContainer);
    const discountPercent = signal(10, { name: "discountPercent" });

    const dispose = mount(
      () =>
        fixedMod.exports.FixedInvoicePreview({
          subtotal: 200,
          discountPercent,
        }),
      fixedContainer
    );

    try {
      const tierBadge = fixedContainer.querySelector<HTMLElement>('[data-testid="tier-badge"]')!;
      const totalEl = fixedContainer.querySelector<HTMLElement>('[data-testid="final-total"]')!;
      const add5Btn = fixedContainer.querySelector<HTMLButtonElement>('[data-testid="add-5-btn"]')!;
      const add15Btn = fixedContainer.querySelector<HTMLButtonElement>(
        '[data-testid="add-15-btn"]'
      )!;

      expect(tierBadge.textContent).toBe("Standard");
      expect(totalEl.textContent).toBe("$180.00");

      // Click +5% (10% -> 15%): finalTotal updates ($170.00), discountTier stays "Standard" (early cutoff!)
      add5Btn.click();
      expect(totalEl.textContent).toBe("$170.00");
      expect(tierBadge.textContent).toBe("Standard");

      const cutoffExplain = fixedInspector.explain({ node: "discountTier" });
      expect(cutoffExplain.schemaVersion).toBe("1.0.0");
      expect(cutoffExplain.origin.kind).toBe("dom-event");
      expect(cutoffExplain.origin.eventName).toBe("click");
      expect(
        cutoffExplain.chain.some(
          (step) => step.nodeName === "discountTier" && step.outcome === "unchanged-cutoff"
        )
      ).toBe(true);

      // Click +15% (15% -> 30%): both finalTotal ($140.00) and tierBadge ("VIP") update!
      add15Btn.click();
      expect(totalEl.textContent).toBe("$140.00");
      expect(tierBadge.textContent).toBe("VIP");

      // Locate the DOM text binding for tierBadge by compilerId from fixedCheck
      const tierBinding = fixedCheck.report.bindings.find(
        (b) => b.staticDeps.includes("discountTier")
      );
      expect(tierBinding).toBeDefined();

      // Minimal upstream causal slice around the tier DOM binding
      const tierSlice = fixedInspector.slice({
        node: tierBinding!.compilerId,
        direction: "upstream",
        depth: 3,
      });
      expect(tierSlice.schemaVersion).toBe("1.0.0");
      expect(tierSlice.nodes.some((n) => n.name === "discountPercent")).toBe(true);
      expect(tierSlice.nodes.some((n) => n.name === "discountTier")).toBe(true);
      expect(tierSlice.nodes.some((n) => n.compilerId === tierBinding!.compilerId)).toBe(true);
      // Unrelated sibling computed `finalTotal` is NOT in tierBadge's upstream slice
      expect(tierSlice.nodes.some((n) => n.name === "finalTotal")).toBe(false);

      // Full causal explain on tierBadge DOM binding: click -> signal:write -> computed:eval -> effect:run -> dom:update
      const tierExplain = fixedInspector.explain({ node: tierBinding!.compilerId });
      expect(tierExplain.schemaVersion).toBe("1.0.0");
      expect(tierExplain.origin.kind).toBe("dom-event");
      expect(tierExplain.origin.eventName).toBe("click");
      expect(tierExplain.chain.some((s) => s.kind === "action")).toBe(true);
      expect(tierExplain.chain.some((s) => s.nodeName === "discountPercent")).toBe(true);
      expect(
        tierExplain.chain.some((s) => s.nodeName === "discountTier" && s.outcome === "changed")
      ).toBe(true);
      expect(tierExplain.chain.some((s) => s.kind === "dom:update")).toBe(true);

      // Privacy default verified: captureValues === false omits raw values like "VIP" or "$140.00"
      const trace = fixedInspector.trace({ limit: 15 });
      expect(trace.captureValues).toBe(false);
      expect(JSON.stringify(trace)).not.toContain("VIP");
      expect(JSON.stringify(trace)).not.toContain("$140.00");

      // Zero runtime diagnostics in fixed component
      expect(fixedInspector.diagnostics().diagnostics).toEqual([]);
    } finally {
      dispose();
      fixedContainer.remove();
    }
  });
});
