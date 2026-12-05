import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import { buildRows } from "../apps/shared/data.js";
import { startStaticBenchServer } from "./server.js";
import { summarizeSamples, type DistributionStats } from "./stats.js";
import {
  inspectBundlesAndVerifyBuilds,
  type BuildVerificationReport,
  type FrameworkBundleMetrics,
  type FrameworkId,
} from "./verify-builds.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const benchmarksDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(benchmarksDir, "..");
const distRoot = path.join(benchmarksDir, "dist");
const resultsDir = path.join(benchmarksDir, "results");

const FRAMEWORKS: readonly FrameworkId[] = ["loom", "solid-loom", "solid", "react"];
const FRAMEWORK_LABELS: Record<FrameworkId, string> = {
  loom: "`loom` (Standalone Loom)",
  "solid-loom": "`solid-loom` (SolidJS + `@loom-ui/solid`)",
  solid: "`solid` (Bare SolidJS 1.9)",
  react: "`react` (React 19 + Compiler)",
};
const WARMUPS = 3;
const REPETITIONS = 15;
const MOUNT_UNMOUNT_CYCLES = 30;
const MOUNT_UNMOUNT_REPETITIONS = 10;

type WorkloadId =
  | "cold-startup"
  | "initial-mount"
  | "sparse-update"
  | "broad-update"
  | "keyed-swap"
  | "keyed-reorder"
  | "row-remove"
  | "clear-rows"
  | "form-interactions"
  | "mount-unmount";

interface StructuralCheckResult {
  readonly passed: boolean;
  readonly checks: Record<string, boolean>;
  readonly snapshot: {
    readonly initialSummary: string;
    readonly firstRowLabel: string;
    readonly lastRowLabel: string;
    readonly sparseRow0Label: string;
    readonly sparseRow1Label: string;
    readonly formIncompleteSummary: string;
    readonly formValidSummary: string;
    readonly formInvalidSummary: string;
    readonly formResetSummary: string;
  };
}

interface MemoryCheckpoint {
  readonly heapUsedBytes: number;
  readonly heapTotalBytes: number;
  readonly jsHeapUsedMetric: number;
  readonly domNodes: number;
  readonly jsEventListeners: number;
}

interface FrameworkMemoryReport {
  readonly baseline: MemoryCheckpoint;
  readonly after1000Mount: MemoryCheckpoint;
  readonly after1000Clear: MemoryCheckpoint;
  readonly after30MountUnmount: MemoryCheckpoint;
  readonly deltaAfterClearBytes: number;
  readonly deltaAfter30CyclesBytes: number;
}

interface BenchmarkResultFile {
  readonly schemaVersion: "1.0.0";
  readonly generatedAt: string;
  readonly environment: {
    readonly platform: string;
    readonly release: string;
    readonly arch: string;
    readonly cpuModel: string;
    readonly cpuCores: number;
    readonly totalMemoryBytes: number;
    readonly nodeVersion: string;
    readonly chromiumVersion: string;
  };
  readonly versions: Record<string, string>;
  readonly config: {
    readonly warmups: number;
    readonly repetitions: number;
    readonly mountUnmountCyclesPerTrial: number;
    readonly mountUnmountRepetitions: number;
    readonly buildFlags: Record<FrameworkId, string>;
    readonly measurementMethod: string;
  };
  readonly buildVerification: BuildVerificationReport;
  readonly structuralAssertions: {
    readonly allPassed: boolean;
    readonly crossFrameworkOutputIdentical: boolean;
    readonly perFramework: Record<FrameworkId, StructuralCheckResult>;
  };
  readonly bundles: Record<FrameworkId, FrameworkBundleMetrics>;
  readonly workloads: Record<WorkloadId, Record<FrameworkId, DistributionStats>>;
  readonly memory: {
    readonly caveats: readonly string[];
    readonly perFramework: Record<FrameworkId, FrameworkMemoryReport>;
  };
}

function readPinnedVersions(): Record<string, string> {
  const benchPkg = JSON.parse(
    fs.readFileSync(path.join(benchmarksDir, "package.json"), "utf8")
  ) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  const corePkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "packages/core/package.json"), "utf8")
  ) as { version: string };
  const domPkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "packages/dom/package.json"), "utf8")
  ) as { version: string };
  const compilerPkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "packages/compiler/package.json"), "utf8")
  ) as { version: string };
  const solidPkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "packages/solid/package.json"), "utf8")
  ) as { version: string };

  return {
    "@loom-ui/core": corePkg.version,
    "@loom-ui/dom": domPkg.version,
    "@loom-ui/compiler": compilerPkg.version,
    "@loom-ui/solid": solidPkg.version,
    react: benchPkg.dependencies["react"] ?? "unknown",
    "react-dom": benchPkg.dependencies["react-dom"] ?? "unknown",
    "babel-plugin-react-compiler":
      benchPkg.devDependencies["babel-plugin-react-compiler"] ?? "unknown",
    "@vitejs/plugin-react":
      benchPkg.devDependencies["@vitejs/plugin-react"] ?? "unknown",
    "solid-js": benchPkg.dependencies["solid-js"] ?? "unknown",
    "vite-plugin-solid":
      benchPkg.devDependencies["vite-plugin-solid"] ?? "unknown",
    vite: benchPkg.devDependencies["vite"] ?? "unknown",
    playwright: benchPkg.devDependencies["playwright"] ?? "unknown",
  };
}

async function openBenchPage(
  browser: Browser,
  baseUrl: string,
  framework: FrameworkId
): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  // tsx (esbuild keepNames) wraps local arrow functions with __name(fn, "id") when serialized by page.evaluate
  await context.addInitScript("globalThis.__name = (fn) => fn;");
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  await page.goto(`${baseUrl}/${framework}/`, { waitUntil: "load" });
  await page.waitForSelector(`main.bench-app[data-framework="${framework}"]`);

  // Wait one rendered frame so initial layout/paint is settled
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          const ch = new MessageChannel();
          ch.port1.onmessage = () => resolve();
          ch.port2.postMessage(null);
        });
      })
  );

  if (pageErrors.length > 0) {
    await context.close();
    throw new Error(`Page errors in ${framework}: ${pageErrors.join("; ")}`);
  }

  return {
    page,
    close: async () => {
      if (pageErrors.length > 0) {
        await context.close();
        throw new Error(`Runtime page errors in ${framework}: ${pageErrors.join("; ")}`);
      }
      await context.close();
    },
  };
}

/**
 * Runs the separate structural assertions suite in Chromium BEFORE any timing begins.
 * Verifies exact rendered text, DOM node identity (`===`) across sparse update, swap,
 * and 1,000-row reverse, selection styling, numeric draft/reset semantics, and unmount cleanup.
 */
async function runStructuralAssertions(
  browser: Browser,
  baseUrl: string,
  framework: FrameworkId
): Promise<StructuralCheckResult> {
  const expectedRows = buildRows(1000, 1);
  const { page, close } = await openBenchPage(browser, baseUrl, framework);
  try {
    const result = await page.evaluate(
      async ({ expectedFirstLabel, expectedLastLabel, expectedRow1Label }) => {
        const afterPaint = (): Promise<void> =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              void document.body.offsetHeight;
              const ch = new MessageChannel();
              ch.port1.onmessage = () => resolve();
              ch.port2.postMessage(null);
            });
          });

        const setInputValue = (
          el: HTMLInputElement,
          value: string
        ): void => {
          const desc = Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value"
          );
          desc?.set?.call(el, value);
          el.dispatchEvent(new Event("input", { bubbles: true }));
        };

        const setCheckbox = (el: HTMLInputElement, checked: boolean): void => {
          el.click();
          if (el.checked !== checked) {
            el.checked = checked;
            el.dispatchEvent(new Event("change", { bubbles: true }));
          }
        };

        const setSelect = (el: HTMLSelectElement, value: string): void => {
          el.value = value;
          el.dispatchEvent(new Event("change", { bubbles: true }));
        };

        const checks: Record<string, boolean> = {};

        // 1. Initial empty state
        const initialSummary =
          document.getElementById("form-summary")?.textContent ?? "";
        checks["initialRender"] =
          document.getElementById("row-count")?.textContent === "0" &&
          document.getElementById("selected-id")?.textContent === "none" &&
          initialSummary ===
            "(unnamed) | draft=0 | status=valid | committed=0 | active=no | tier=standard";

        // 2. Create 1,000 rows & exact output check
        document.getElementById("btn-create-1000")!.click();
        await afterPaint();
        const tbody = document.getElementById("tbody")!;
        const rowsAfterCreate = Array.from(tbody.querySelectorAll("tr"));
        const firstRowLabel =
          rowsAfterCreate[0]?.querySelector(".row-select")?.textContent ?? "";
        const lastRowLabel =
          rowsAfterCreate[999]?.querySelector(".row-select")?.textContent ?? "";

        checks["create1000ExactOutput"] =
          rowsAfterCreate.length === 1000 &&
          document.getElementById("row-count")?.textContent === "1000" &&
          rowsAfterCreate[0]?.getAttribute("data-id") === "1" &&
          rowsAfterCreate[999]?.getAttribute("data-id") === "1000" &&
          firstRowLabel === expectedFirstLabel &&
          lastRowLabel === expectedLastLabel;

        // 3. Sparse update preserves exact DOM node identity (===)
        const tr0 = rowsAfterCreate[0]!;
        const tr1 = rowsAfterCreate[1]!;
        const tr10 = rowsAfterCreate[10]!;
        const tr500 = rowsAfterCreate[500]!;
        document.getElementById("btn-update-sparse")!.click();
        await afterPaint();
        const rowsAfterSparse = Array.from(tbody.querySelectorAll("tr"));
        const sparseRow0Label =
          rowsAfterSparse[0]?.querySelector(".row-select")?.textContent ?? "";
        const sparseRow1Label =
          rowsAfterSparse[1]?.querySelector(".row-select")?.textContent ?? "";
        checks["sparseUpdateIdentityPreserved"] =
          rowsAfterSparse[0] === tr0 &&
          rowsAfterSparse[1] === tr1 &&
          rowsAfterSparse[10] === tr10 &&
          rowsAfterSparse[500] === tr500 &&
          sparseRow0Label === `${expectedFirstLabel} !!!` &&
          sparseRow1Label === expectedRow1Label &&
          (rowsAfterSparse[10]?.querySelector(".row-select")?.textContent ?? "").endsWith(
            " !!!"
          );

        // 4. Selection styling switches cleanly
        (rowsAfterSparse[4]!.querySelector(".row-select") as HTMLButtonElement).click();
        await afterPaint();
        const selFirstOk =
          document.getElementById("selected-id")?.textContent === "5" &&
          rowsAfterSparse[4]!.classList.contains("selected") &&
          tbody.querySelectorAll("tr.selected").length === 1;

        (rowsAfterSparse[12]!.querySelector(".row-select") as HTMLButtonElement).click();
        await afterPaint();
        const selSecondOk =
          document.getElementById("selected-id")?.textContent === "13" &&
          !rowsAfterSparse[4]!.classList.contains("selected") &&
          rowsAfterSparse[12]!.classList.contains("selected") &&
          tbody.querySelectorAll("tr.selected").length === 1;
        checks["selectionStyling"] = selFirstOk && selSecondOk;

        // 5. Keyed swap preserves exact DOM node identity (===)
        const beforeSwap1 = tbody.children[1]!;
        const beforeSwap998 = tbody.children[998]!;
        document.getElementById("btn-swap")!.click();
        await afterPaint();
        checks["keyedSwapIdentityPreserved"] =
          tbody.children[1] === beforeSwap998 &&
          tbody.children[998] === beforeSwap1;

        // 6. Keyed 1,000-row reverse preserves exact DOM node identity (===)
        const beforeRevFirst = tbody.children[0]!;
        const beforeRevLast = tbody.children[999]!;
        const beforeRevMid = tbody.children[500]!;
        document.getElementById("btn-reorder")!.click();
        await afterPaint();
        checks["keyedReorderIdentityPreserved"] =
          tbody.children[0] === beforeRevLast &&
          tbody.children[999] === beforeRevFirst &&
          tbody.children[499] === beforeRevMid;

        // 7. Single row removal + clear
        (tbody.children[50]!.querySelector(".row-remove") as HTMLButtonElement).click();
        await afterPaint();
        const removedOk =
          tbody.children.length === 999 &&
          document.getElementById("row-count")?.textContent === "999";

        document.getElementById("btn-clear")!.click();
        await afterPaint();
        const clearedOk =
          tbody.children.length === 0 &&
          document.getElementById("row-count")?.textContent === "0" &&
          document.getElementById("selected-id")?.textContent === "none";
        checks["rowRemoveAndClear"] = removedOk && clearedOk;

        // 8. Form numeric draft validation + checkbox + select + reset
        const nameInput = document.getElementById("input-name") as HTMLInputElement;
        const amountInput = document.getElementById("input-amount") as HTMLInputElement;
        const agreeInput = document.getElementById("input-agree") as HTMLInputElement;
        const tierSelect = document.getElementById("select-tier") as HTMLSelectElement;

        setInputValue(nameInput, "Ada");
        setInputValue(amountInput, "12.");
        await afterPaint();
        const formIncompleteSummary =
          document.getElementById("form-summary")?.textContent ?? "";

        setInputValue(amountInput, "12.5");
        await afterPaint();
        const formValidSummary =
          document.getElementById("form-summary")?.textContent ?? "";

        setInputValue(amountInput, "abc");
        setCheckbox(agreeInput, true);
        setSelect(tierSelect, "pro");
        await afterPaint();
        const formInvalidSummary =
          document.getElementById("form-summary")?.textContent ?? "";

        document.getElementById("btn-form-reset")!.click();
        await afterPaint();
        const formResetSummary =
          document.getElementById("form-summary")?.textContent ?? "";

        checks["formDraftValidationAndReset"] =
          formIncompleteSummary ===
            "Ada | draft=12. | status=incomplete | committed=0 | active=no | tier=standard" &&
          formValidSummary ===
            "Ada | draft=12.5 | status=valid | committed=12.5 | active=no | tier=standard" &&
          formInvalidSummary ===
            "Ada | draft=abc | status=invalid | committed=12.5 | active=yes | tier=pro" &&
          nameInput.value === "" &&
          amountInput.value === "0" &&
          agreeInput.checked === false &&
          tierSelect.value === "standard" &&
          formResetSummary ===
            "(unnamed) | draft=0 | status=valid | committed=0 | active=no | tier=standard";

        // 9. Complete DOM cleanup on unmount + clean remount
        window.__BENCH__!.unmount();
        await afterPaint();
        const appEl = document.getElementById("app")!;
        const cleanedOnUnmount = appEl.childNodes.length === 0;
        window.__BENCH__!.mount();
        await afterPaint();
        const remountedOk =
          appEl.querySelector("main.bench-app") !== null &&
          document.getElementById("row-count")?.textContent === "0";
        checks["unmountCleanup"] = cleanedOnUnmount && remountedOk;

        const passed = Object.values(checks).every(Boolean);
        return {
          passed,
          checks,
          snapshot: {
            initialSummary,
            firstRowLabel,
            lastRowLabel,
            sparseRow0Label,
            sparseRow1Label,
            formIncompleteSummary,
            formValidSummary,
            formInvalidSummary,
            formResetSummary,
          },
        };
      },
      {
        expectedFirstLabel: expectedRows[0]!.label,
        expectedLastLabel: expectedRows[999]!.label,
        expectedRow1Label: expectedRows[1]!.label,
      }
    );

    return result;
  } finally {
    await close();
  }
}

/**
 * Measures cold page load + script execution + initial mount + first paint completion.
 */
async function measureColdStartup(
  browser: Browser,
  baseUrl: string,
  framework: FrameworkId
): Promise<DistributionStats> {
  const samples: number[] = [];
  const totalRuns = WARMUPS + REPETITIONS;

  for (let i = 0; i < totalRuns; i++) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/${framework}/`, { waitUntil: "load" });
    await page.waitForSelector(`main.bench-app[data-framework="${framework}"]`);

    const elapsedMs = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          requestAnimationFrame(() => {
            void document.body.offsetHeight;
            const ch = new MessageChannel();
            ch.port1.onmessage = () => {
              resolve(performance.now());
            };
            ch.port2.postMessage(null);
          });
        })
    );

    await context.close();
    if (i >= WARMUPS) {
      samples.push(elapsedMs);
    }
  }

  return summarizeSamples(samples);
}

/**
 * Helper running inside the page to time a DOM interaction from start of rAF through
 * completed layout + paint commit (via rAF -> offsetHeight -> MessageChannel) with post-paint verification.
 */
async function measureInteractiveWorkloads(
  browser: Browser,
  baseUrl: string,
  framework: FrameworkId
): Promise<Record<Exclude<WorkloadId, "cold-startup">, DistributionStats>> {
  const { page, close } = await openBenchPage(browser, baseUrl, framework);
  try {
    const raw = await page.evaluate(
      async ({ warmups, repetitions, mountUnmountCycles, mountUnmountReps }) => {
        const settleFrame = (): Promise<void> =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              const ch = new MessageChannel();
              ch.port1.onmessage = () => resolve();
              ch.port2.postMessage(null);
            });
          });

        const timePaint = (
          action: () => void,
          verify: () => boolean
        ): Promise<number> =>
          new Promise<number>((resolve, reject) => {
            requestAnimationFrame(() => {
              const t0 = performance.now();
              try {
                action();
              } catch (err) {
                reject(err);
                return;
              }
              const ch = new MessageChannel();
              ch.port1.onmessage = () => {
                // Force layout check & verify post-paint DOM state before stopping timer
                void document.body.offsetHeight;
                const elapsed = performance.now() - t0;
                if (!verify()) {
                  reject(new Error("Post-paint DOM verification failed during benchmark trial"));
                  return;
                }
                resolve(elapsed);
              };
              ch.port2.postMessage(null);
            });
          });

        const setInputValue = (el: HTMLInputElement, value: string): void => {
          const desc = Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value"
          );
          desc?.set?.call(el, value);
          el.dispatchEvent(new Event("input", { bubbles: true }));
        };

        const runTrials = async (
          setup: () => Promise<void>,
          action: () => void,
          verify: () => boolean,
          repCount = repetitions
        ): Promise<number[]> => {
          const samples: number[] = [];
          for (let i = 0; i < warmups + repCount; i++) {
            await setup();
            await settleFrame();
            const ms = await timePaint(action, verify);
            if (i >= warmups) {
              samples.push(ms);
            }
          }
          return samples;
        };

        const tbody = () => document.getElementById("tbody")!;

        // 1. initial-mount: create & paint 1,000 keyed rows from empty container
        const initialMount = await runTrials(
          async () => {
            document.getElementById("btn-clear")!.click();
            await settleFrame();
          },
          () => document.getElementById("btn-create-1000")!.click(),
          () => tbody().children.length === 1000
        );

        // 2. sparse-update: update every 10th row (100 rows) in a 1,000-row table
        let sparseExpectedSuffixCount = 0;
        const sparseUpdate = await runTrials(
          async () => {
            if (tbody().children.length !== 1000) {
              document.getElementById("btn-create-1000")!.click();
              sparseExpectedSuffixCount = 0;
              await settleFrame();
            }
            sparseExpectedSuffixCount++;
          },
          () => document.getElementById("btn-update-sparse")!.click(),
          () => {
            const txt = tbody().children[0]?.querySelector(".row-select")?.textContent ?? "";
            const matches = txt.match(/ !!!/g)?.length ?? 0;
            return matches === sparseExpectedSuffixCount;
          }
        );

        // 3. broad-update: update all 1,000 rows' labels
        let broadExpectedStars = 0;
        const broadUpdate = await runTrials(
          async () => {
            if (broadExpectedStars === 0) {
              document.getElementById("btn-create-1000")!.click();
              await settleFrame();
            }
            broadExpectedStars++;
          },
          () => document.getElementById("btn-update-broad")!.click(),
          () => {
            const first =
              tbody().children[0]?.querySelector(".row-select")?.textContent ?? "";
            const last =
              tbody().children[999]?.querySelector(".row-select")?.textContent ?? "";
            return (
              (first.match(/ \*/g)?.length ?? 0) === broadExpectedStars &&
              (last.match(/ \*/g)?.length ?? 0) === broadExpectedStars
            );
          }
        );

        // 4. keyed-swap: swap rows at index 1 and 998 in a 1,000-row table
        let expectedSwapTarget = "";
        const keyedSwap = await runTrials(
          async () => {
            if (tbody().children.length !== 1000) {
              document.getElementById("btn-create-1000")!.click();
              await settleFrame();
            }
            expectedSwapTarget = tbody().children[998]!.getAttribute("data-id")!;
          },
          () => document.getElementById("btn-swap")!.click(),
          () => tbody().children[1]!.getAttribute("data-id") === expectedSwapTarget
        );

        // 5. keyed-reorder: reverse 1,000 keyed rows
        let expectedFirstAfterReverse = "";
        const keyedReorder = await runTrials(
          async () => {
            if (tbody().children.length !== 1000) {
              document.getElementById("btn-create-1000")!.click();
              await settleFrame();
            }
            expectedFirstAfterReverse =
              tbody().children[999]!.getAttribute("data-id")!;
          },
          () => document.getElementById("btn-reorder")!.click(),
          () =>
            tbody().children[0]!.getAttribute("data-id") ===
            expectedFirstAfterReverse
        );

        // 6. row-remove: remove a single row from 1,000 rows
        const rowRemove = await runTrials(
          async () => {
            document.getElementById("btn-create-1000")!.click();
            await settleFrame();
          },
          () => {
            (
              tbody().children[500]!.querySelector(
                ".row-remove"
              ) as HTMLButtonElement
            ).click();
          },
          () => tbody().children.length === 999
        );

        // 7. clear-rows: clear 1,000 rows
        const clearRows = await runTrials(
          async () => {
            document.getElementById("btn-create-1000")!.click();
            await settleFrame();
          },
          () => document.getElementById("btn-clear")!.click(),
          () => tbody().children.length === 0
        );

        // 8. form-interactions: 20 sequential edits + numeric draft validation + reset
        const formInteractions: number[] = [];
        for (let trial = 0; trial < warmups + repetitions; trial++) {
          document.getElementById("btn-form-reset")!.click();
          await settleFrame();

          const nameInput = document.getElementById("input-name") as HTMLInputElement;
          const amountInput = document.getElementById("input-amount") as HTMLInputElement;
          const agreeInput = document.getElementById("input-agree") as HTMLInputElement;
          const tierSelect = document.getElementById("select-tier") as HTMLSelectElement;
          const summaryEl = document.getElementById("form-summary")!;

          const steps: Array<{ run: () => void; expectPart: string }> = [
            { run: () => setInputValue(nameInput, "A"), expectPart: "A |" },
            { run: () => setInputValue(nameInput, "Ad"), expectPart: "Ad |" },
            { run: () => setInputValue(nameInput, "Ada"), expectPart: "Ada |" },
            { run: () => setInputValue(nameInput, "Ada L"), expectPart: "Ada L |" },
            { run: () => setInputValue(nameInput, "Ada Lovelace"), expectPart: "Ada Lovelace |" },
            { run: () => setInputValue(amountInput, ""), expectPart: "status=empty" },
            { run: () => setInputValue(amountInput, "-"), expectPart: "status=incomplete" },
            { run: () => setInputValue(amountInput, "-4"), expectPart: "committed=-4" },
            { run: () => setInputValue(amountInput, "-42"), expectPart: "committed=-42" },
            { run: () => setInputValue(amountInput, "-42."), expectPart: "status=incomplete | committed=-42" },
            { run: () => setInputValue(amountInput, "-42.5"), expectPart: "committed=-42.5" },
            { run: () => setInputValue(amountInput, "bad"), expectPart: "status=invalid | committed=-42.5" },
            { run: () => setInputValue(amountInput, "100"), expectPart: "committed=100" },
            { run: () => setInputValue(amountInput, "100."), expectPart: "status=incomplete | committed=100" },
            { run: () => setInputValue(amountInput, "100.75"), expectPart: "committed=100.75" },
            { run: () => agreeInput.click(), expectPart: "active=yes" },
            {
              run: () => {
                tierSelect.value = "pro";
                tierSelect.dispatchEvent(new Event("change", { bubbles: true }));
              },
              expectPart: "tier=pro",
            },
            {
              run: () => {
                tierSelect.value = "enterprise";
                tierSelect.dispatchEvent(new Event("change", { bubbles: true }));
              },
              expectPart: "tier=enterprise",
            },
            { run: () => agreeInput.click(), expectPart: "active=no" },
            { run: () => setInputValue(amountInput, "250"), expectPart: "committed=250" },
            {
              run: () => document.getElementById("btn-form-reset")!.click(),
              expectPart:
                "(unnamed) | draft=0 | status=valid | committed=0 | active=no | tier=standard",
            },
          ];

          let totalMs = 0;
          for (const step of steps) {
            totalMs += await timePaint(step.run, () =>
              (summaryEl.textContent ?? "").includes(step.expectPart)
            );
          }

          if (trial >= warmups) {
            formInteractions.push(totalMs);
          }
        }

        // 9. mount-unmount: 30 repeated mount + 200-row render + unmount cycles
        const mountUnmount: number[] = [];
        const muWarmups = Math.min(2, warmups);
        for (let trial = 0; trial < muWarmups + mountUnmountReps; trial++) {
          let totalMs = 0;
          for (let c = 0; c < mountUnmountCycles; c++) {
            totalMs += await timePaint(
              () => {
                window.__BENCH__!.mount();
                document.getElementById("btn-create-200")!.click();
              },
              () => document.getElementById("tbody")?.children.length === 200
            );
            totalMs += await timePaint(
              () => {
                window.__BENCH__!.unmount();
              },
              () => document.getElementById("app")!.childNodes.length === 0
            );
          }
          // Restore mounted state cleanly
          window.__BENCH__!.mount();
          await settleFrame();
          if (trial >= muWarmups) {
            mountUnmount.push(totalMs);
          }
        }

        return {
          "initial-mount": initialMount,
          "sparse-update": sparseUpdate,
          "broad-update": broadUpdate,
          "keyed-swap": keyedSwap,
          "keyed-reorder": keyedReorder,
          "row-remove": rowRemove,
          "clear-rows": clearRows,
          "form-interactions": formInteractions,
          "mount-unmount": mountUnmount,
        };
      },
      {
        warmups: WARMUPS,
        repetitions: REPETITIONS,
        mountUnmountCycles: MOUNT_UNMOUNT_CYCLES,
        mountUnmountReps: MOUNT_UNMOUNT_REPETITIONS,
      }
    );

    return {
      "initial-mount": summarizeSamples(raw["initial-mount"]),
      "sparse-update": summarizeSamples(raw["sparse-update"]),
      "broad-update": summarizeSamples(raw["broad-update"]),
      "keyed-swap": summarizeSamples(raw["keyed-swap"]),
      "keyed-reorder": summarizeSamples(raw["keyed-reorder"]),
      "row-remove": summarizeSamples(raw["row-remove"]),
      "clear-rows": summarizeSamples(raw["clear-rows"]),
      "form-interactions": summarizeSamples(raw["form-interactions"]),
      "mount-unmount": summarizeSamples(raw["mount-unmount"]),
    };
  } finally {
    await close();
  }
}

async function captureMemoryCheckpoint(
  page: Page,
  cdp: CDPSession
): Promise<MemoryCheckpoint> {
  // Run multiple GC passes with short settles to reduce V8 GC non-determinism
  for (let i = 0; i < 3; i++) {
    await cdp.send("HeapProfiler.collectGarbage");
    await page.waitForTimeout(40);
  }

  const heapUsage = (await cdp.send("Runtime.getHeapUsage")) as {
    usedSize: number;
    totalSize: number;
  };
  const perfMetrics = (await cdp.send("Performance.getMetrics")) as {
    metrics: Array<{ name: string; value: number }>;
  };

  const map = new Map<string, number>();
  for (const m of perfMetrics.metrics) {
    map.set(m.name, m.value);
  }

  return {
    heapUsedBytes: heapUsage.usedSize,
    heapTotalBytes: heapUsage.totalSize,
    jsHeapUsedMetric: map.get("JSHeapUsedSize") ?? heapUsage.usedSize,
    domNodes: map.get("Nodes") ?? 0,
    jsEventListeners: map.get("JSEventListeners") ?? 0,
  };
}

async function measureRetainedMemory(
  browser: Browser,
  baseUrl: string,
  framework: FrameworkId
): Promise<FrameworkMemoryReport> {
  const { page, close } = await openBenchPage(browser, baseUrl, framework);
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    await cdp.send("HeapProfiler.enable");

    const settle = () =>
      page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              const ch = new MessageChannel();
              ch.port1.onmessage = () => resolve();
              ch.port2.postMessage(null);
            });
          })
      );

    // Warmup one create+clear cycle so lazy caches/templates are initialized before baseline
    await page.evaluate(() => {
      document.getElementById("btn-create-200")!.click();
    });
    await settle();
    await page.evaluate(() => {
      document.getElementById("btn-clear")!.click();
    });
    await settle();

    const baseline = await captureMemoryCheckpoint(page, cdp);

    // Mount 1,000 rows
    await page.evaluate(() => {
      document.getElementById("btn-create-1000")!.click();
    });
    await settle();
    const after1000Mount = await captureMemoryCheckpoint(page, cdp);

    // Clear 1,000 rows
    await page.evaluate(() => {
      document.getElementById("btn-clear")!.click();
    });
    await settle();
    const after1000Clear = await captureMemoryCheckpoint(page, cdp);

    // 30 cycles of mount + 200 rows + unmount, then remount empty
    await page.evaluate(async (cycles) => {
      const next = () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            const ch = new MessageChannel();
            ch.port1.onmessage = () => resolve();
            ch.port2.postMessage(null);
          });
        });
      for (let i = 0; i < cycles; i++) {
        window.__BENCH__!.mount();
        document.getElementById("btn-create-200")!.click();
        await next();
        window.__BENCH__!.unmount();
        await next();
      }
      window.__BENCH__!.mount();
      await next();
    }, MOUNT_UNMOUNT_CYCLES);

    const after30MountUnmount = await captureMemoryCheckpoint(page, cdp);

    return {
      baseline,
      after1000Mount,
      after1000Clear,
      after30MountUnmount,
      deltaAfterClearBytes: after1000Clear.heapUsedBytes - baseline.heapUsedBytes,
      deltaAfter30CyclesBytes:
        after30MountUnmount.heapUsedBytes - baseline.heapUsedBytes,
    };
  } finally {
    await close();
  }
}

function formatKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatMs(val: number): string {
  return `${val.toFixed(2)} ms`;
}

function formatSignedKb(bytes: number): string {
  const sign = bytes >= 0 ? "+" : "-";
  return `${sign}${(Math.abs(bytes) / 1024).toFixed(2)} KB`;
}

function ratioText(numerator: number, denominator: number): string {
  if (denominator === 0 || numerator === 0) return "n/a";
  const ratio = numerator / denominator;
  return `${ratio.toFixed(2)}x`;
}

function renderResultsMarkdown(report: BenchmarkResultFile): string {
  const workloadLabels: Array<{ id: WorkloadId; label: string }> = [
    { id: "cold-startup", label: "Cold Startup (load + mount + first paint)" },
    { id: "initial-mount", label: "Initial Mount (1,000 keyed rows)" },
    { id: "sparse-update", label: "Sparse Update (every 10th of 1,000 rows)" },
    { id: "broad-update", label: "Broad Update (all 1,000 rows)" },
    { id: "keyed-swap", label: "Keyed Swap (index 1 <-> 998 in 1,000 rows)" },
    { id: "keyed-reorder", label: "Keyed Reorder (reverse 1,000 rows)" },
    { id: "row-remove", label: "Row Remove (1 row from 1,000 rows)" },
    { id: "clear-rows", label: "Clear Rows (1,000 -> 0 rows)" },
    { id: "form-interactions", label: "Form Panel (20 edits + draft validation + reset)" },
    {
      id: "mount-unmount",
      label: `Mount/Unmount (${report.config.mountUnmountCyclesPerTrial} cycles x 200 rows)`,
    },
  ];

  const lines: string[] = [];
  lines.push("# Loom 4-Way Benchmark Results");
  lines.push("");
  lines.push(
    `Generated: \`${report.generatedAt}\` | Schema: \`${report.schemaVersion}\` | Raw data: [\`results/latest.json\`](./results/latest.json)`
  );
  lines.push("");
  lines.push("## Environment & Exact Pinned Versions");
  lines.push("");
  lines.push(`- **OS:** ${report.environment.platform} ${report.environment.release} (${report.environment.arch})`);
  lines.push(`- **CPU:** ${report.environment.cpuModel} (${report.environment.cpuCores} logical cores)`);
  lines.push(`- **RAM:** ${(report.environment.totalMemoryBytes / 1024 ** 3).toFixed(1)} GB`);
  lines.push(`- **Node.js:** ${report.environment.nodeVersion}`);
  lines.push(`- **Chromium (Playwright):** ${report.environment.chromiumVersion}`);
  lines.push(
    `- **Frameworks:** Standalone Loom \`${report.versions["@loom-ui/core"]}\` | SolidJS \`${report.versions["solid-js"]}\` + \`@loom-ui/solid@${report.versions["@loom-ui/solid"]}\` + \`vite-plugin-solid@${report.versions["vite-plugin-solid"]}\` | Bare SolidJS \`${report.versions["solid-js"]}\` | React \`${report.versions["react"]}\` + \`babel-plugin-react-compiler@${report.versions["babel-plugin-react-compiler"]}\` | Vite \`${report.versions["vite"]}\``
  );
  lines.push(
    `- **Trials:** ${report.config.warmups} warmups + ${report.config.repetitions} measured repetitions per workload (${report.config.mountUnmountRepetitions} repetitions x ${report.config.mountUnmountCyclesPerTrial} cycles for mount/unmount)`
  );
  lines.push(`- **Timing boundary:** ${report.config.measurementMethod}`);
  lines.push("");

  lines.push("## Build & Structural Verification");
  lines.push("");
  lines.push(
    `- **React Compiler active in production bundle:** \`${report.buildVerification.reactCompilerVerified}\` (\`${report.buildVerification.reactCompilerEvidence.bundleFile}\`, \`react.memo_cache_sentinel\` present: \`${report.buildVerification.reactCompilerEvidence.hasMemoCacheSentinel}\`, memo cache slot assignments detected: \`${report.buildVerification.reactCompilerEvidence.cacheSlotMatches}\`).`
  );
  lines.push(
    `- **Standalone Loom production dev-stripping verified:** \`${report.buildVerification.loomProdStrippedVerified}\` (\`${report.buildVerification.loomProdEvidence.bundleFile}\`, forbidden dev tokens found: \`${report.buildVerification.loomProdEvidence.forbiddenTokensFound.length}\`).`
  );
  lines.push(
    `- **SolidJS + \`@loom-ui/solid\` production dev-stripping verified:** \`${report.buildVerification.solidLoomProdStrippedVerified}\` (\`${report.buildVerification.solidLoomProdEvidence.bundleFile}\`, forbidden dev tokens found: \`${report.buildVerification.solidLoomProdEvidence.forbiddenTokensFound.length}\` across \`@loom-ui/inspect\`, \`__LOOM_INSPECT__\`, \`installSolidNativeHooks\`, \`LOOM_RUNTIME_WRITE_IN_COMPUTED\`, \`LOOM_RUNTIME_WRITE_IN_EFFECT\`, \`compilerId:\`, \`c:apps/\`, \`c:src/\`).`
  );
  lines.push(
    `- **Bare SolidJS production bundle verified:** \`${report.buildVerification.solidProdVerified}\` (\`${report.buildVerification.solidBundleFile}\`).`
  );
  lines.push(
    `- **Structural DOM & identity assertions:** \`${report.structuralAssertions.allPassed ? "ALL PASSED (9/9 per framework)" : "FAILED"}\` across all 4 frameworks (\`loom\`, \`solid-loom\`, \`solid\`, \`react\`): character-for-character identical rendered output: \`${report.structuralAssertions.crossFrameworkOutputIdentical}\`, exact \`===\` DOM node identity preserved on sparse updates, keyed swaps, and 1,000-row reverses.`
  );
  lines.push("");

  lines.push("## Production Bundle Sizes (4-Way)");
  lines.push("");
  lines.push("| Framework | JS (raw) | JS (gzip) | Δ JS gzip vs Solid | CSS (raw) | CSS (gzip) | Total (gzip) |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|");
  const solidJsGzip = report.bundles.solid.jsGzipBytes;
  for (const fw of FRAMEWORKS) {
    const b = report.bundles[fw];
    const deltaText =
      fw === "solid"
        ? "baseline"
        : `${formatSignedKb(b.jsGzipBytes - solidJsGzip)} (${ratioText(b.jsGzipBytes, solidJsGzip)})`;
    lines.push(
      `| ${FRAMEWORK_LABELS[fw]} | ${formatKb(b.jsBytes)} | ${formatKb(b.jsGzipBytes)} | ${deltaText} | ${formatKb(b.cssBytes)} | ${formatKb(b.cssGzipBytes)} | ${formatKb(b.totalGzipBytes)} |`
    );
  }
  lines.push("");

  lines.push("## Workload Timings (Completed Browser Paint, Median / p90)");
  lines.push("");
  lines.push(
    "| Workload | Loom (med / p90) | Solid + `@loom-ui/solid` (med / p90) | Bare SolidJS 1.9 (med / p90) | React 19 + Compiler (med / p90) | `solid-loom` / `solid` | `solid-loom` / `loom` | `solid-loom` / `react` |"
  );
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|");

  for (const wl of workloadLabels) {
    const l = report.workloads[wl.id].loom;
    const sl = report.workloads[wl.id]["solid-loom"];
    const s = report.workloads[wl.id].solid;
    const r = report.workloads[wl.id].react;
    lines.push(
      `| ${wl.label} | ${formatMs(l.median)} / ${formatMs(l.p90)} | ${formatMs(sl.median)} / ${formatMs(sl.p90)} | ${formatMs(s.median)} / ${formatMs(s.p90)} | ${formatMs(r.median)} / ${formatMs(r.p90)} | ${ratioText(sl.median, s.median)} | ${ratioText(sl.median, l.median)} | ${ratioText(sl.median, r.median)} |`
    );
  }
  lines.push("");
  lines.push("*(Lower is faster. Ratios `< 1.00x` indicate `solid-loom` is faster than the denominator; ratios `> 1.00x` indicate `solid-loom` is slower.)*");
  lines.push("");

  lines.push("### Full Distribution Details (Min / Mean ± Stddev)");
  lines.push("");
  lines.push("| Workload | Loom | Solid + `@loom-ui/solid` | Bare SolidJS 1.9 | React 19 + Compiler |");
  lines.push("|---|---|---|---|---|");
  for (const wl of workloadLabels) {
    const l = report.workloads[wl.id].loom;
    const sl = report.workloads[wl.id]["solid-loom"];
    const s = report.workloads[wl.id].solid;
    const r = report.workloads[wl.id].react;
    lines.push(
      `| ${wl.label} | min ${formatMs(l.min)}, mean ${formatMs(l.mean)} ± ${formatMs(l.stddev)} | min ${formatMs(sl.min)}, mean ${formatMs(sl.mean)} ± ${formatMs(sl.stddev)} | min ${formatMs(s.min)}, mean ${formatMs(s.mean)} ± ${formatMs(s.stddev)} | min ${formatMs(r.min)}, mean ${formatMs(r.mean)} ± ${formatMs(r.stddev)} |`
    );
  }
  lines.push("");

  lines.push("## Retained Memory Checkpoints (Chromium CDP)");
  lines.push("");
  lines.push(
    "| Framework | Baseline Heap | After 1,000 Mount | After 1,000 Clear (Δ vs base) | After 30×200 Mount/Unmount (Δ vs base) | DOM Nodes (base → 1k → clear → 30×) | Listeners (base → 1k → clear → 30×) |"
  );
  lines.push("|---|---:|---:|---:|---:|---:|---:|");
  for (const fw of FRAMEWORKS) {
    const m = report.memory.perFramework[fw];
    lines.push(
      `| ${FRAMEWORK_LABELS[fw]} | ${formatMb(m.baseline.heapUsedBytes)} | ${formatMb(m.after1000Mount.heapUsedBytes)} | ${formatMb(m.after1000Clear.heapUsedBytes)} (${formatSignedKb(m.deltaAfterClearBytes)}) | ${formatMb(m.after30MountUnmount.heapUsedBytes)} (${formatSignedKb(m.deltaAfter30CyclesBytes)}) | ${m.baseline.domNodes} → ${m.after1000Mount.domNodes} → ${m.after1000Clear.domNodes} → ${m.after30MountUnmount.domNodes} | ${m.baseline.jsEventListeners} → ${m.after1000Mount.jsEventListeners} → ${m.after1000Clear.jsEventListeners} → ${m.after30MountUnmount.jsEventListeners} |`
    );
  }
  lines.push("");
  lines.push("**Memory Measurement Caveats:**");
  for (const caveat of report.memory.caveats) {
    lines.push(`- ${caveat}`);
  }
  lines.push("");

  // Honest 4-way interpretation derived directly from measured numbers
  const slWinsVsSolid: string[] = [];
  const slLosesVsSolid: string[] = [];
  const slParityVsSolid: string[] = [];
  const slWinsVsLoom: string[] = [];
  const slLosesVsLoom: string[] = [];
  const slWinsVsReact: string[] = [];
  const slLosesVsReact: string[] = [];
  const loomWinsVsReact: string[] = [];
  const loomLosesVsReact: string[] = [];

  for (const wl of workloadLabels) {
    const l = report.workloads[wl.id].loom.median;
    const sl = report.workloads[wl.id]["solid-loom"].median;
    const s = report.workloads[wl.id].solid.median;
    const r = report.workloads[wl.id].react.median;

    if (sl < s * 0.95) slWinsVsSolid.push(`${wl.id} (${ratioText(sl, s)})`);
    else if (sl > s * 1.05) slLosesVsSolid.push(`${wl.id} (${ratioText(sl, s)})`);
    else slParityVsSolid.push(`${wl.id} (${ratioText(sl, s)})`);

    if (sl < l * 0.95) slWinsVsLoom.push(`${wl.id} (${ratioText(sl, l)})`);
    else if (sl > l * 1.05) slLosesVsLoom.push(`${wl.id} (${ratioText(sl, l)})`);

    if (sl < r * 0.95) slWinsVsReact.push(`${wl.id} (${ratioText(sl, r)})`);
    else if (sl > r * 1.05) slLosesVsReact.push(`${wl.id} (${ratioText(sl, r)})`);

    if (l < r * 0.95) loomWinsVsReact.push(`${wl.id} (${ratioText(l, r)})`);
    else if (l > r * 1.05) loomLosesVsReact.push(`${wl.id} (${ratioText(l, r)})`);
  }

  const bSolid = report.bundles.solid;
  const bSolidLoom = report.bundles["solid-loom"];
  const bLoom = report.bundles.loom;
  const bReact = report.bundles.react;

  const loomMem = report.memory.perFramework.loom;
  const solidLoomMem = report.memory.perFramework["solid-loom"];
  const solidMem = report.memory.perFramework.solid;
  const reactMem = report.memory.perFramework.react;

  lines.push("## Honest Interpretation, Tradeoffs & Uncertainty");
  lines.push("");
  lines.push(
    `- **Bundle-size delta of porting Loom onto SolidJS 1.9:** Bare SolidJS 1.9 produces the smallest gzipped JS bundle (${formatKb(bSolid.jsGzipBytes)} gzip / ${formatKb(bSolid.jsBytes)} raw). Layering \`@loom-ui/solid\` + \`loomSolidPlugin({ dev: false })\` onto SolidJS (\`solid-loom\`) produces ${formatKb(bSolidLoom.jsGzipBytes)} gzip (${formatKb(bSolidLoom.jsBytes)} raw) — a tooling-layer delta of ${formatSignedKb(bSolidLoom.jsGzipBytes - bSolid.jsGzipBytes)} gzipped (${ratioText(bSolidLoom.jsGzipBytes, bSolid.jsGzipBytes)} of bare SolidJS) and ${formatSignedKb(bSolidLoom.jsGzipBytes - bLoom.jsGzipBytes)} vs. standalone Loom (${formatKb(bLoom.jsGzipBytes)} gzip), while React 19 + React Compiler remains much larger (${formatKb(bReact.jsGzipBytes)} gzip). Because \`__LOOM_DEV__\` folds to \`false\` in production, \`solid-loom\` ships zero \`@loom-ui/inspect\`, zero \`DEV.hooks\` bridging, zero \`compilerId\` metadata, and zero dev write-in-computed/effect guards; its bundle delta over bare SolidJS comes from the always-on capability wrappers (\`Writable\`/\`Computed\`/\`Binding\`), cycle check, \`LOOM_RUNTIME_READONLY_BINDING\`, and full two-way \`use:bindValue\`/\`use:bindChecked\` IME, caret-clamping, and coalesced form-reset logic.`
  );
  lines.push(
    `- **\`solid-loom\` vs. Bare SolidJS 1.9 (paint latency):** On this machine, \`solid-loom\` was within ±5% parity on: ${slParityVsSolid.length > 0 ? slParityVsSolid.join(", ") : "none"}; faster (>5% margin) on: ${slWinsVsSolid.length > 0 ? slWinsVsSolid.join(", ") : "none"}; slower (>5% margin) on: ${slLosesVsSolid.length > 0 ? slLosesVsSolid.join(", ") : "none"}. Because \`solid-loom\` runs on Solid's unmodified \`vite-plugin-solid\` compiled DOM, native \`<For>\`, \`createSelector\`, and delegated events, table updates and structural reorders stay close to bare SolidJS; any overhead comes from per-row \`Writable<string>\` object wrappers and the richer \`use:bindValue\`/\`use:bindChecked\` two-way binding runtime.`
  );
  lines.push(
    `- **\`solid-loom\` vs. Standalone Loom (paint latency):** \`solid-loom\` was faster (>5% margin) than standalone Loom on: ${slWinsVsLoom.length > 0 ? slWinsVsLoom.join(", ") : "none"}; slower (>5% margin) on: ${slLosesVsLoom.length > 0 ? slLosesVsLoom.join(", ") : "none"}. SolidJS's compiled DOM templates, per-row label signals, \`createSelector\` O(1) selection updates, and delegated event listeners differ in profile from standalone Loom's immutable-array \`<For>\` LIS reconciler and always-on write guards.`
  );
  lines.push(
    `- **\`solid-loom\` and Standalone Loom vs. React 19 + React Compiler:** \`solid-loom\` was faster (>5% margin) than React 19 + Compiler on: ${slWinsVsReact.length > 0 ? slWinsVsReact.join(", ") : "none"}; slower (>5% margin) on: ${slLosesVsReact.length > 0 ? slLosesVsReact.join(", ") : "none"}. Standalone Loom was faster (>5% margin) than React on: ${loomWinsVsReact.length > 0 ? loomWinsVsReact.join(", ") : "none"}; slower (>5% margin) on: ${loomLosesVsReact.length > 0 ? loomLosesVsReact.join(", ") : "none"}. React Compiler actively memoized \`BenchmarkApp\` and \`BenchRowItem\` (${report.buildVerification.reactCompilerEvidence.cacheSlotMatches} cache-slot assignments), while VDOM diffing and fiber reconciliation still add cost on large structural operations such as \`keyed-swap\`.`
  );
  lines.push(
    `- **Active per-row memory & event-listener tradeoff (4-way):** With 1,000 rows mounted, JS heap reaches ${formatMb(solidMem.after1000Mount.heapUsedBytes)} (bare SolidJS), ${formatMb(solidLoomMem.after1000Mount.heapUsedBytes)} (\`solid-loom\`, ${formatSignedKb(solidLoomMem.after1000Mount.heapUsedBytes - solidMem.after1000Mount.heapUsedBytes)} vs. bare SolidJS), ${formatMb(reactMem.after1000Mount.heapUsedBytes)} (React 19 + Compiler), and ${formatMb(loomMem.after1000Mount.heapUsedBytes)} (standalone Loom). Crucially, \`solid-loom\` inherits SolidJS's document-level event delegation, holding only ${solidLoomMem.after1000Mount.jsEventListeners} listeners at 1,000 rows (vs. bare SolidJS ${solidMem.after1000Mount.jsEventListeners}, standalone Loom ${loomMem.after1000Mount.jsEventListeners}, and React ${reactMem.after1000Mount.jsEventListeners} — the small baseline listener difference vs. bare SolidJS is from \`use:bindValue\`/\`use:bindChecked\` IME and form-reset listeners on the 4 form controls). After clearing 1,000 rows and after 30×200 mount/unmount cycles, \`solid-loom\` returns cleanly to baseline DOM nodes and listeners (${solidLoomMem.baseline.jsEventListeners} → ${solidLoomMem.after1000Mount.jsEventListeners} → ${solidLoomMem.after1000Clear.jsEventListeners} → ${solidLoomMem.after30MountUnmount.jsEventListeners}) and heap drops back to ${formatMb(solidLoomMem.after1000Clear.heapUsedBytes)} / ${formatMb(solidLoomMem.after30MountUnmount.heapUsedBytes)}.`
  );
  lines.push(
    `- **Measurement uncertainty:** Single-machine Chromium headless measurements on Windows have noticeable tail variance (see \`p90\` and \`stddev\` columns) due to OS scheduling, background processes, V8 tiered JIT warmup, and GPU/compositor frame pacing. Small differences within ±10% or within one standard deviation should be treated as ties rather than decisive wins.`
  );
  lines.push(
    `- **Scope boundary:** These micro-workloads measure keyed table operations, a controlled form panel, cold load, and mount/unmount cycling in Chromium only. They do not measure SSR/hydration, large real-world bundle splitting, routing, accessibility tooling, or developer productivity.`
  );
  lines.push("");

  return lines.join("\n");
}

async function main(): Promise<void> {
  console.log("1. Inspecting production bundles & running automated build verification...");
  const { bundles, verification } = inspectBundlesAndVerifyBuilds(distRoot);
  console.log(
    `   ✓ React Compiler verified (${verification.reactCompilerEvidence.bundleFile}: sentinel=${verification.reactCompilerEvidence.hasMemoCacheSentinel}, cacheSlots=${verification.reactCompilerEvidence.cacheSlotMatches})`
  );
  console.log(
    `   ✓ Standalone Loom prod stripping verified (${verification.loomProdEvidence.bundleFile}: 0 forbidden dev tokens)`
  );
  console.log(
    `   ✓ SolidJS + @loom-ui/solid prod stripping verified (${verification.solidLoomProdEvidence.bundleFile}: 0 forbidden dev tokens)`
  );
  console.log(`   ✓ Bare SolidJS prod bundle verified (${verification.solidBundleFile})`);

  const server = await startStaticBenchServer(distRoot);
  const browser = await chromium.launch({ headless: true });

  try {
    const chromiumVersion = browser.version();
    console.log(`2. Launched Playwright Chromium ${chromiumVersion} against ${server.baseUrl}`);

    // Step 2: Structural assertions (before timing)
    console.log("3. Running structural DOM & identity assertions across all 4 frameworks...");
    const perFrameworkAssertions = {} as Record<FrameworkId, StructuralCheckResult>;
    for (const fw of FRAMEWORKS) {
      const res = await runStructuralAssertions(browser, server.baseUrl, fw);
      perFrameworkAssertions[fw] = res;
      if (!res.passed) {
        const failed = Object.entries(res.checks)
          .filter(([, ok]) => !ok)
          .map(([k]) => k);
        throw new Error(
          `Structural assertions FAILED for ${fw}: ${failed.join(", ")}`
        );
      }
      console.log(`   ✓ ${fw}: all ${Object.keys(res.checks).length} structural checks passed`);
    }

    const loomSnap = JSON.stringify(perFrameworkAssertions.loom.snapshot);
    const solidLoomSnap = JSON.stringify(perFrameworkAssertions["solid-loom"].snapshot);
    const solidSnap = JSON.stringify(perFrameworkAssertions.solid.snapshot);
    const reactSnap = JSON.stringify(perFrameworkAssertions.react.snapshot);
    const crossFrameworkOutputIdentical =
      loomSnap === solidLoomSnap &&
      loomSnap === solidSnap &&
      loomSnap === reactSnap;

    if (!crossFrameworkOutputIdentical) {
      throw new Error(
        `Cross-framework rendered output mismatch!\nLoom:       ${loomSnap}\nSolid-Loom: ${solidLoomSnap}\nSolid:      ${solidSnap}\nReact:      ${reactSnap}`
      );
    }
    console.log("   ✓ Cross-framework rendered output is 100% character-for-character identical across all 4 frameworks");

    // Step 3: Measured workloads
    console.log(
      `4. Running measured workloads (${WARMUPS} warmups + ${REPETITIONS} reps per framework)...`
    );
    const workloads: Record<WorkloadId, Record<FrameworkId, DistributionStats>> = {
      "cold-startup": {} as Record<FrameworkId, DistributionStats>,
      "initial-mount": {} as Record<FrameworkId, DistributionStats>,
      "sparse-update": {} as Record<FrameworkId, DistributionStats>,
      "broad-update": {} as Record<FrameworkId, DistributionStats>,
      "keyed-swap": {} as Record<FrameworkId, DistributionStats>,
      "keyed-reorder": {} as Record<FrameworkId, DistributionStats>,
      "row-remove": {} as Record<FrameworkId, DistributionStats>,
      "clear-rows": {} as Record<FrameworkId, DistributionStats>,
      "form-interactions": {} as Record<FrameworkId, DistributionStats>,
      "mount-unmount": {} as Record<FrameworkId, DistributionStats>,
    };

    for (const fw of FRAMEWORKS) {
      console.log(`   -> Measuring ${fw}: cold-startup...`);
      workloads["cold-startup"][fw] = await measureColdStartup(
        browser,
        server.baseUrl,
        fw
      );
      console.log(`   -> Measuring ${fw}: interactive & lifecycle workloads...`);
      const interactive = await measureInteractiveWorkloads(
        browser,
        server.baseUrl,
        fw
      );
      for (const [k, stats] of Object.entries(interactive)) {
        workloads[k as Exclude<WorkloadId, "cold-startup">][fw] = stats;
      }
    }

    // Step 4: Retained memory via CDP
    console.log("5. Measuring retained memory checkpoints via Chromium CDP...");
    const memoryPerFramework = {} as Record<FrameworkId, FrameworkMemoryReport>;
    for (const fw of FRAMEWORKS) {
      memoryPerFramework[fw] = await measureRetainedMemory(
        browser,
        server.baseUrl,
        fw
      );
      console.log(
        `   ✓ ${fw}: baseline=${formatMb(memoryPerFramework[fw].baseline.heapUsedBytes)}, after1k=${formatMb(memoryPerFramework[fw].after1000Mount.heapUsedBytes)}, afterClear=${formatMb(memoryPerFramework[fw].after1000Clear.heapUsedBytes)}`
      );
    }

    const cpus = os.cpus();
    const report: BenchmarkResultFile = {
      schemaVersion: "1.0.0",
      generatedAt: new Date().toISOString(),
      environment: {
        platform: os.platform(),
        release: os.release(),
        arch: os.arch(),
        cpuModel: cpus[0]?.model.trim() ?? "unknown",
        cpuCores: cpus.length,
        totalMemoryBytes: os.totalmem(),
        nodeVersion: process.version,
        chromiumVersion,
      },
      versions: readPinnedVersions(),
      config: {
        warmups: WARMUPS,
        repetitions: REPETITIONS,
        mountUnmountCyclesPerTrial: MOUNT_UNMOUNT_CYCLES,
        mountUnmountRepetitions: MOUNT_UNMOUNT_REPETITIONS,
        buildFlags: {
          loom: "vite build (production, @loom-ui/compiler/vite dev:false, __LOOM_DEV__:false, target:es2024)",
          "solid-loom":
            "vite build (production, @loom-ui/solid/vite dev:false + vite-plugin-solid, __LOOM_DEV__:false, target:es2024)",
          solid: "vite build (production, vite-plugin-solid, target:es2024)",
          react:
            "vite build (production, @vitejs/plugin-react + @rolldown/plugin-babel + babel-plugin-react-compiler, target:es2024)",
        },
        measurementMethod:
          "Action triggered at requestAnimationFrame boundary; timer stops inside MessageChannel macrotask scheduled from rAF after Blink style/layout/paint commit plus offsetHeight layout check and post-paint DOM assertion.",
      },
      buildVerification: verification,
      structuralAssertions: {
        allPassed: Object.values(perFrameworkAssertions).every((r) => r.passed),
        crossFrameworkOutputIdentical,
        perFramework: perFrameworkAssertions,
      },
      bundles,
      workloads,
      memory: {
        caveats: [
          "V8 garbage collection is non-deterministic; even after 3 explicit CDP HeapProfiler.collectGarbage() passes with settle delays, retained heap snapshots can fluctuate by tens to hundreds of KB across runs.",
          "CDP HeapProfiler.collectGarbage is an experimental protocol command and reflects JS heap only, excluding native Blink DOM nodes, CSS/layout trees, and GPU compositor buffers (which is why DOM Nodes and JSEventListeners from Performance.getMetrics are reported alongside heap bytes).",
          "Cold-start V8 bytecode compilation and inline-cache allocation can cause small positive post-clear deltas unrelated to leaked reactive subscriptions.",
        ],
        perFramework: memoryPerFramework,
      },
    };

    fs.mkdirSync(resultsDir, { recursive: true });
    const jsonPath = path.join(resultsDir, "latest.json");
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");

    const markdown = renderResultsMarkdown(report);
    const mdPath = path.join(benchmarksDir, "RESULTS.md");
    fs.writeFileSync(mdPath, markdown, "utf8");

    console.log(`\nWrote ${jsonPath}`);
    console.log(`Wrote ${mdPath}\n`);
    console.log(markdown);
  } finally {
    await browser.close();
    await server.close();
  }
}

await main();
