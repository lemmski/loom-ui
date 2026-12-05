import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

const execFileAsync = promisify(execFile);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const solidExamplesDir = path.resolve(rootDir, "examples-solid");
const solidDistDir = path.resolve(solidExamplesDir, "dist");
const cliPath = path.resolve(rootDir, "packages/inspect/dist/cli.js");

interface SolidStatsSnapshot {
  activeOwners: number;
  activeSignals: number;
  activeComputeds: number;
  activeEffects: number;
  activeSubscriptions: number;
  activeResources: number;
  activeBindings: number;
  activeListeners: number;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function parseStatCount(text: string | null): number {
  const match = text?.match(/(\d+)/);
  return match ? Number(match[1]) : -1;
}

async function startStaticDistServer(
  dir: string
): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer((req, res) => {
    const reqPath = (req.url ?? "/").split("?")[0] ?? "/";
    const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
    const fullPath = path.resolve(dir, rel);
    if (!fullPath.startsWith(dir) || !fs.existsSync(fullPath)) {
      res.statusCode = 404;
      res.end("Not found");
      return;
    }
    const ext = path.extname(fullPath);
    res.setHeader("Content-Type", MIME_TYPES[ext] ?? "application/octet-stream");
    fs.createReadStream(fullPath).pipe(res);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind static production server");
  }
  return { server, url: `http://127.0.0.1:${addr.port}` };
}

test.describe("SolidJS 1.9 Tooling Layer Workbench (real Chromium)", () => {
  let viteServer: ViteDevServer | null = null;
  let devUrl = "";

  test.beforeAll(async () => {
    viteServer = await createServer({
      configFile: path.resolve(solidExamplesDir, "vite.config.ts"),
      server: {
        host: "127.0.0.1",
        port: 4174,
        strictPort: false,
      },
      logLevel: "silent",
    });
    await viteServer.listen();
    const addr = viteServer.httpServer?.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to resolve examples-solid Vite dev server address");
    }
    devUrl = `http://127.0.0.1:${addr.port}`;
  });

  test.afterAll(async () => {
    if (viteServer !== null) {
      await viteServer.close();
      viteServer = null;
    }
  });

  test("Profile Editor: targeted updates, normalizing binding, numeric draft, resets, caret clamping, CDP IME, XSS & rawHtml, and <Show> zero-leak disposal", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto(devUrl);
    await expect(page.getByTestId("summary-line")).toContainText("Ada Lovelace");

    // Capture unrelated DOM node references before editing
    await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      w.__solidStatic = document.querySelector('[data-testid="static-unrelated-card"]');
      w.__solidBioPreview = document.querySelector('[data-testid="bio-preview"]');
      w.__solidRoleSelect = document.querySelector('[data-testid="select-role"]');
    });

    // 1. Targeted update preserves unrelated DOM node identity (===)
    const nameInput = page.getByTestId("input-display-name");
    await nameInput.fill("Katherine Johnson");
    await expect(page.getByTestId("summary-line")).toContainText("Katherine Johnson");
    await expect(page.getByTestId("dirty-badge")).toHaveText("Unsaved changes");

    const identityPreserved = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return (
        w.__solidStatic === document.querySelector('[data-testid="static-unrelated-card"]') &&
        w.__solidBioPreview === document.querySelector('[data-testid="bio-preview"]') &&
        w.__solidRoleSelect === document.querySelector('[data-testid="select-role"]')
      );
    });
    expect(identityPreserved).toBe(true);

    // 2. Normalizing binding() normalizes handle & reconciles rejected characters
    const handleInput = page.getByTestId("input-handle");
    await handleInput.fill("  KJ_Orbital!! ");
    await expect(handleInput).toHaveValue("@kj_orbital");
    await expect(page.getByTestId("summary-line")).toContainText("@kj_orbital");

    await handleInput.click();
    await handleInput.press("$");
    await expect(handleInput).toHaveValue("@kj_orbital");

    // 3. XSS escaping in bio text + branded rawHtml in badge preview
    const bioInput = page.getByTestId("input-bio");
    const xssPayload = `<script>window.__SOLID_XSS=1</script><img src="x" onerror="window.__SOLID_XSS=2">`;
    await bioInput.fill(xssPayload);
    await expect(page.getByTestId("bio-preview")).toHaveText(xssPayload);

    const xssAndRawCheck = await page.evaluate(() => {
      const bioEl = document.querySelector('[data-testid="bio-preview"]')!;
      const rawEl = document.querySelector('[data-testid="raw-html-preview"]')!;
      return {
        bioScripts: bioEl.querySelectorAll("script").length,
        bioImgs: bioEl.querySelectorAll("img").length,
        xssVar: (window as unknown as Record<string, unknown>).__SOLID_XSS ?? null,
        rawHasStrong: rawEl.querySelector("strong")?.textContent ?? null,
      };
    });
    expect(xssAndRawCheck).toEqual({
      bioScripts: 0,
      bioImgs: 0,
      xssVar: null,
      rawHasStrong: "Katherine Johnson",
    });

    // 4. Select & Checkbox bindings
    await page.getByTestId("select-role").selectOption("researcher");
    await expect(page.getByTestId("summary-line")).toContainText("Systems Researcher");

    const alertsCheckbox = page.getByTestId("checkbox-alerts");
    await alertsCheckbox.uncheck();
    await expect(page.getByTestId("alerts-pill")).toHaveText("Alerts: Off");

    // 5. Numeric draft preserves intermediate "", "-", ".", "-.", "12." without fighting user
    const rateInput = page.getByTestId("input-hourly-rate");
    for (const draft of ["", "-", ".", "-.", "12."]) {
      await rateInput.fill(draft);
      await expect(rateInput).toHaveValue(draft);
      await expect(page.getByTestId("draft-pill")).toHaveText(`Draft: "${draft}"`);
      await expect(page.getByTestId("committed-rate-pill")).toHaveText("$125/hr");
      await expect(page.getByTestId("btn-submit")).toBeDisabled();
    }

    await rateInput.fill("185.5");
    await rateInput.blur();
    await expect(page.getByTestId("committed-rate-pill")).toHaveText("$185.5/hr");
    await expect(page.getByTestId("btn-submit")).toBeEnabled();

    await page.getByTestId("btn-submit").click();
    const payload = JSON.parse(
      (await page.getByTestId("committed-payload").textContent()) ?? "{}"
    ) as Record<string, unknown>;
    expect(payload.displayName).toBe("Katherine Johnson");
    expect(payload.handle).toBe("@kj_orbital");
    expect(payload.role).toBe("researcher");
    expect(payload.emailAlerts).toBe(false);
    expect(payload.hourlyRate).toBe(185.5);

    // 6. Native <button type="reset"> coalesces all controls back to HTML defaults
    await page.getByTestId("btn-native-reset").click();
    await expect(nameInput).toHaveValue("Ada Lovelace");
    await expect(handleInput).toHaveValue("@ada_lovelace");
    await expect(page.getByTestId("select-role")).toHaveValue("engineer");
    await expect(alertsCheckbox).toBeChecked();
    await expect(rateInput).toHaveValue("125");
    await expect(page.getByTestId("summary-line")).toContainText(
      "Ada Lovelace (@ada_lovelace) · Staff Engineer"
    );
    await expect(page.getByTestId("dirty-badge")).toHaveText("Clean");

    // 7. Programmatic reset clears committed payload and restores signals
    await nameInput.fill("Temporary");
    await page.getByTestId("btn-programmatic-reset").click();
    await expect(nameInput).toHaveValue("Ada Lovelace");
    await expect(page.getByTestId("no-submit-yet")).toBeVisible();

    // 8. Focused caret preservation & clamping across external updates
    await nameInput.click();
    await nameInput.evaluate((el: HTMLInputElement) => {
      el.focus();
      el.setSelectionRange(2, 6);
    });
    await page.getByTestId("btn-external-update").click();
    await expect(nameInput).toHaveValue("Grace Hopper");
    expect(
      await nameInput.evaluate((el: HTMLInputElement) => ({
        focused: document.activeElement === el,
        start: el.selectionStart,
        end: el.selectionEnd,
      }))
    ).toEqual({ focused: true, start: 2, end: 6 });

    await page.getByTestId("btn-external-short").click();
    await expect(nameInput).toHaveValue("Ada");
    expect(
      await nameInput.evaluate((el: HTMLInputElement) => ({
        focused: document.activeElement === el,
        start: el.selectionStart,
        end: el.selectionEnd,
      }))
    ).toEqual({ focused: true, start: 2, end: 3 });

    // 9. Chromium CDP IME composition: preedit deferred until insertText commits
    await nameInput.fill("Solid ");
    await nameInput.evaluate((el: HTMLInputElement) => {
      el.focus();
      el.setSelectionRange(6, 6);
    });
    await expect(page.getByTestId("summary-line")).toContainText("Solid ");

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", {
      text: "にほん",
      selectionStart: 3,
      selectionEnd: 3,
    });
    await expect(nameInput).toHaveValue("Solid にほん");
    expect(await page.getByTestId("summary-line").textContent()).not.toContain("にほん");

    await cdp.send("Input.insertText", { text: "日本" });
    await expect(nameInput).toHaveValue("Solid 日本");
    await expect(page.getByTestId("summary-line")).toContainText("Solid 日本");
    await cdp.detach();

    // 10. Conditional <Show> advanced panel disposes owned effect/binding/listener cleanly
    const readStats = () =>
      page.evaluate(() => {
        const fn = (window as unknown as { __LOOM_SOLID_EXAMPLE_STATS__?: () => SolidStatsSnapshot })
          .__LOOM_SOLID_EXAMPLE_STATS__;
        if (!fn) throw new Error("Dev stats hook missing");
        return fn();
      });

    const baseline = await readStats();
    const advToggle = page.getByTestId("checkbox-advanced");
    for (let i = 0; i < 5; i++) {
      await advToggle.check();
      await expect(page.getByTestId("advanced-panel")).toBeVisible();
      await page.getByTestId("advanced-ping-btn").click();
      const whileOpen = await readStats();
      expect(whileOpen.activeEffects).toBeGreaterThan(baseline.activeEffects);
      expect(whileOpen.activeBindings).toBeGreaterThan(baseline.activeBindings);
      expect(whileOpen.activeListeners).toBeGreaterThan(baseline.activeListeners);

      await advToggle.uncheck();
      await expect(page.getByTestId("advanced-panel")).toHaveCount(0);
    }

    const after = await readStats();
    expect(after.activeEffects).toBe(baseline.activeEffects);
    expect(after.activeBindings).toBe(baseline.activeBindings);
    expect(after.activeListeners).toBe(baseline.activeListeners);
    expect(after.activeSubscriptions).toBe(baseline.activeSubscriptions);
    expect(errors).toEqual([]);
  });

  test("Keyed Data Grid: preserves <tr>/<input> DOM identity, owned local note & focus across swap/sort, and zero-leak disposal", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto(devUrl);
    await expect(page.getByTestId("row-count-pill")).toHaveText("Rows: 6");

    const row1Note = page.getByTestId("row-note-1");
    await row1Note.fill("pinned-solid-note");
    await row1Note.evaluate((el: HTMLInputElement) => {
      el.focus();
      el.setSelectionRange(6, 6);
    });

    await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      w.__solidRow1Tr = document.querySelector('[data-testid="grid-row-1"]');
      w.__solidRow1Input = document.querySelector('[data-testid="row-note-1"]');
      w.__solidRow4Tr = document.querySelector('[data-testid="grid-row-4"]');
    });

    // Swap First & Last moves Row #1 from pos 1 to pos 6 while preserving exact DOM & focus!
    await page.getByTestId("btn-swap-ends").click();
    await expect(page.getByTestId("row-pos-1")).toHaveText("6");
    await expect(page.getByTestId("row-pos-6")).toHaveText("1");

    const afterSwap = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      const tr1 = document.querySelector('[data-testid="grid-row-1"]');
      const inp1 = document.querySelector('[data-testid="row-note-1"]') as HTMLInputElement;
      const tr4 = document.querySelector('[data-testid="grid-row-4"]');
      return {
        sameTr: tr1 === w.__solidRow1Tr,
        sameInput: inp1 === w.__solidRow1Input,
        sameUnrelatedTr: tr4 === w.__solidRow4Tr,
        noteValue: inp1.value,
        stillFocused: document.activeElement === inp1,
      };
    });
    expect(afterSwap).toEqual({
      sameTr: true,
      sameInput: true,
      sameUnrelatedTr: true,
      noteValue: "pinned-solid-note",
      stillFocused: true,
    });

    // Sort Score + Sort Name preserve exact DOM identity, note, and active keyboard focus
    await page.getByTestId("btn-sort-score").click();
    await page.getByTestId("btn-sort-name").click();
    const afterSort = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      const tr1 = document.querySelector('[data-testid="grid-row-1"]');
      const inp1 = document.querySelector('[data-testid="row-note-1"]') as HTMLInputElement;
      return {
        sameTr: tr1 === w.__solidRow1Tr,
        sameInput: inp1 === w.__solidRow1Input,
        noteValue: inp1.value,
        stillFocused: document.activeElement === inp1,
      };
    });
    expect(afterSort).toEqual({
      sameTr: true,
      sameInput: true,
      noteValue: "pinned-solid-note",
      stillFocused: true,
    });

    // Sparse update updates score/rev in place without recreating <tr>
    await page.getByTestId("btn-sparse-update").click();
    await expect(page.getByTestId("row-rev-1")).toHaveText("v2");
    expect(
      await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        return document.querySelector('[data-testid="grid-row-4"]') === w.__solidRow4Tr;
      })
    ).toBe(true);

    // Selection + zero-leak disposal across mount/unmount/clear cycles
    await page.getByTestId("btn-select-2").click();
    await expect(page.getByTestId("detail-summary")).toContainText("Grace Hopper");

    const readStats = () =>
      page.evaluate(() => {
        const fn = (window as unknown as { __LOOM_SOLID_EXAMPLE_STATS__?: () => SolidStatsSnapshot })
          .__LOOM_SOLID_EXAMPLE_STATS__;
        if (!fn) throw new Error("Dev stats hook missing");
        return fn();
      });

    await page.getByTestId("btn-toggle-grid").click();
    await expect(page.getByTestId("grid-unmounted")).toBeVisible();
    const unmountedBaseline = await readStats();

    for (let i = 0; i < 3; i++) {
      await page.getByTestId("btn-toggle-grid").click();
      await expect(page.getByTestId("grid-workspace")).toBeVisible();
      await page.getByTestId("btn-add-10").click();
      await expect(page.getByTestId("row-count-pill")).toContainText("Rows:");
      await page.getByTestId("btn-clear-all").click();
      await expect(page.getByTestId("grid-empty-row")).toBeVisible();
      await page.getByTestId("btn-reset-rows").click();
      await expect(page.getByTestId("row-count-pill")).toHaveText("Rows: 6");
      await page.getByTestId("btn-toggle-grid").click();
      await expect(page.getByTestId("grid-unmounted")).toBeVisible();
    }

    const finalStats = await readStats();
    expect(finalStats.activeEffects).toBe(unmountedBaseline.activeEffects);
    expect(finalStats.activeBindings).toBe(unmountedBaseline.activeBindings);
    expect(finalStats.activeListeners).toBe(unmountedBaseline.activeListeners);
    expect(finalStats.activeSubscriptions).toBe(unmountedBaseline.activeSubscriptions);
    expect(errors).toEqual([]);
  });

  test("Async Search: rejects stale success & stale error, honors retainPreviousData, and prevents post-disposal commits mid-flight", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto(devUrl);
    await expect(page.getByTestId("resource-status")).toHaveText("success");
    await expect(page.getByTestId("results-query-label")).toContainText("solid");

    // 1. Out-of-order stale SUCCESS race
    const settledBefore1 = parseStatCount(await page.getByTestId("stat-settled").textContent());
    const abortedBefore1 = parseStatCount(await page.getByTestId("stat-aborted").textContent());

    await page.getByTestId("btn-race-stale-success").click();
    await expect(page.getByTestId("results-query-label")).toContainText("fresh-fast-winner");
    await expect(page.getByTestId("resource-status")).toHaveText("success");

    await expect
      .poll(async () => parseStatCount(await page.getByTestId("stat-settled").textContent()))
      .toBeGreaterThanOrEqual(settledBefore1 + 2);

    await expect(page.getByTestId("results-query-label")).toContainText("fresh-fast-winner");
    await expect(page.getByTestId("resource-status")).toHaveText("success");
    expect(parseStatCount(await page.getByTestId("stat-aborted").textContent())).toBeGreaterThan(
      abortedBefore1
    );

    // 2. Out-of-order stale ERROR race
    const settledBefore2 = parseStatCount(await page.getByTestId("stat-settled").textContent());
    const abortedBefore2 = parseStatCount(await page.getByTestId("stat-aborted").textContent());

    await page.getByTestId("btn-race-stale-error").click();
    await expect(page.getByTestId("results-query-label")).toContainText("fresh-after-error");
    await expect(page.getByTestId("resource-status")).toHaveText("success");

    await expect
      .poll(async () => parseStatCount(await page.getByTestId("stat-settled").textContent()))
      .toBeGreaterThanOrEqual(settledBefore2 + 2);

    await expect(page.getByTestId("resource-status")).toHaveText("success");
    await expect(page.getByTestId("error-banner")).toHaveCount(0);
    await expect(page.getByTestId("results-query-label")).toContainText("fresh-after-error");
    expect(parseStatCount(await page.getByTestId("stat-aborted").textContent())).toBeGreaterThan(
      abortedBefore2
    );

    // 3. retainPreviousData true vs false
    await page.getByTestId("input-delay").fill("240");
    await page.getByTestId("input-query").fill("binding");
    await expect(page.getByTestId("resource-status")).toHaveText("pending");
    await expect(page.getByTestId("stale-banner")).toBeVisible();
    await expect(page.getByTestId("results-container")).toBeVisible();
    await expect(page.getByTestId("resource-status")).toHaveText("success");

    await page.getByTestId("checkbox-retain").uncheck();
    await expect(page.getByTestId("retain-mode-pill")).toHaveText("retainPreviousData: false");
    await expect(page.getByTestId("resource-status")).toHaveText("success");

    await page.getByTestId("input-query").fill("resource");
    await expect(page.getByTestId("resource-status")).toHaveText("pending");
    await expect(page.getByTestId("loading-empty-state")).toBeVisible();
    await expect(page.getByTestId("results-container")).toHaveCount(0);
    await expect(page.getByTestId("resource-status")).toHaveText("success");

    // 4. Mid-flight unmount (unmasked!) -> ZERO post-disposal UI commits and activeResources === 0
    const settledBeforeUnmount = parseStatCount(
      await page.getByTestId("stat-settled").textContent()
    );
    const abortsBeforeUnmount = parseStatCount(
      await page.getByTestId("stat-aborted").textContent()
    );

    await page.getByTestId("btn-start-slow").click();
    await expect(page.getByTestId("resource-status")).toHaveText("pending");

    await page.getByTestId("btn-toggle-widget").click();
    await expect(page.getByTestId("widget-unmounted")).toBeVisible();

    // Let microtask from unmount-time pending commit flush before recording baseline
    await page.waitForTimeout(20);
    const commitsAtUnmount = parseStatCount(await page.getByTestId("stat-commits").textContent());

    await expect
      .poll(async () => parseStatCount(await page.getByTestId("stat-settled").textContent()))
      .toBeGreaterThan(settledBeforeUnmount);
    await page.waitForTimeout(50);

    const commitsAfterLateResolve = parseStatCount(
      await page.getByTestId("stat-commits").textContent()
    );
    expect(commitsAfterLateResolve).toBe(commitsAtUnmount);
    expect(parseStatCount(await page.getByTestId("stat-aborted").textContent())).toBeGreaterThan(
      abortsBeforeUnmount
    );

    const stats = await page.evaluate(() => {
      const fn = (window as unknown as { __LOOM_SOLID_EXAMPLE_STATS__?: () => SolidStatsSnapshot })
        .__LOOM_SOLID_EXAMPLE_STATS__;
      return fn ? fn() : null;
    });
    expect(stats?.activeResources).toBe(0);
    expect(errors).toEqual([]);
  });

  test("Live CLI-to-SolidJS-Browser Inspection: captures BOTH @loom-ui/solid AND vanilla solid-js DEV.hooks nodes with privacy-by-default", async ({
    page,
  }) => {
    await page.goto(devUrl);
    await expect(page.getByTestId("summary-line")).toContainText("Ada Lovelace");

    await expect
      .poll(() =>
        page.evaluate(() =>
          Boolean((window as unknown as Record<string, unknown>).__LOOM_INSPECT__)
        )
      )
      .toBe(true);

    // Trigger interactions in BOTH @loom-ui/solid AND vanilla solid-js panels!
    await page.getByTestId("input-display-name").fill("Ada Solid Inspected");
    await expect(page.getByTestId("summary-line")).toContainText("Ada Solid Inspected");

    await page.getByTestId("btn-vanilla-inc").click();
    await expect(page.getByTestId("vanilla-count")).toHaveText("5");
    await expect(page.getByTestId("vanilla-product")).toHaveText("10");
    await expect(page.getByTestId("vanilla-parity")).toHaveText("even");

    const runCli = async (args: string[]) => {
      const { stdout } = await execFileAsync(process.execPath, [cliPath, ...args], {
        cwd: rootDir,
        timeout: 15_000,
      });
      return JSON.parse(stdout) as Record<string, unknown>;
    };

    // 1. status
    const status = await runCli(["live", "--server", devUrl, "status", "--json"]);
    expect(status.schemaVersion).toBe("1.0.0");
    expect(status.command).toBe("status");
    expect(Number(status.connectedClients)).toBeGreaterThanOrEqual(1);

    // 2. graph — contains BOTH @loom-ui/solid AND vanilla solid-js nodes!
    const graph = await runCli(["live", "--server", devUrl, "graph", "--json"]);
    expect(graph.schemaVersion).toBe("1.0.0");
    const nodes = graph.nodes as Array<{ name?: string; kind: string; runtimeId: string }>;
    expect(nodes.some((n) => n.name === "displayName" && n.kind === "signal")).toBe(true);
    expect(nodes.some((n) => n.name === "summaryLine" && n.kind === "computed")).toBe(true);
    expect(nodes.some((n) => n.kind === "dom")).toBe(true);
    // Vanilla solid-js nodes captured via DEV.hooks!
    expect(nodes.some((n) => n.name === "vanillaCount" && n.kind === "signal")).toBe(true);
    expect(nodes.some((n) => n.name === "vanillaProduct" && n.kind === "computed")).toBe(true);
    expect(nodes.some((n) => n.name === "vanillaParity" && n.kind === "computed")).toBe(true);
    expect(nodes.some((n) => n.name === "vanillaEffect" && n.kind === "effect")).toBe(true);

    // 3. slice — minimal upstream subgraphs for BOTH wrapped & vanilla nodes
    const loomSlice = await runCli([
      "live",
      "--server",
      devUrl,
      "slice",
      "--node",
      "summaryLine",
      "--direction",
      "upstream",
      "--depth",
      "3",
      "--json",
    ]);
    expect(loomSlice.schemaVersion).toBe("1.0.0");
    const loomSliceNames = (loomSlice.nodes as Array<{ name?: string }>).map((n) => n.name);
    expect(loomSliceNames).toContain("summaryLine");
    expect(loomSliceNames).toContain("displayName");
    expect(loomSliceNames).not.toContain("vanillaCount");

    const vanillaSlice = await runCli([
      "live",
      "--server",
      devUrl,
      "slice",
      "--node",
      "vanillaProduct",
      "--direction",
      "upstream",
      "--depth",
      "2",
      "--json",
    ]);
    expect(vanillaSlice.schemaVersion).toBe("1.0.0");
    const vanillaSliceNames = (vanillaSlice.nodes as Array<{ name?: string }>).map((n) => n.name);
    expect(vanillaSliceNames).toContain("vanillaProduct");
    expect(vanillaSliceNames).toContain("vanillaCount");
    expect(vanillaSliceNames).toContain("vanillaStep");
    expect(vanillaSliceNames).not.toContain("displayName");

    // 4. explain — causal chains for BOTH @loom-ui/solid and vanilla solid-js!
    const explainLoom = await runCli([
      "live",
      "--server",
      devUrl,
      "explain",
      "--node",
      "summaryLine",
      "--json",
    ]);
    expect(explainLoom.schemaVersion).toBe("1.0.0");
    const loomChain = explainLoom.chain as Array<{ nodeName?: string }>;
    expect(loomChain.some((s) => s.nodeName === "displayName")).toBe(true);
    expect(loomChain.some((s) => s.nodeName === "summaryLine")).toBe(true);

    const explainVanilla = await runCli([
      "live",
      "--server",
      devUrl,
      "explain",
      "--node",
      "vanillaProduct",
      "--json",
    ]);
    expect(explainVanilla.schemaVersion).toBe("1.0.0");
    const vanillaChain = explainVanilla.chain as Array<{ nodeName?: string }>;
    expect(vanillaChain.some((s) => s.nodeName === "vanillaCount")).toBe(true);
    expect(vanillaChain.some((s) => s.nodeName === "vanillaProduct")).toBe(true);

    // 5. trace — privacy by default (captureValues: false omits raw user values!)
    const trace = await runCli([
      "live",
      "--server",
      devUrl,
      "trace",
      "--limit",
      "40",
      "--json",
    ]);
    expect(trace.schemaVersion).toBe("1.0.0");
    expect(trace.captureValues).toBe(false);
    const traceEvents = trace.events as Array<Record<string, unknown>>;
    expect(traceEvents.length).toBeGreaterThan(0);
    expect(JSON.stringify(traceEvents)).not.toContain("Ada Solid Inspected");
  });

  test("Static check (--framework auto) passes with 0 diagnostics, and production SolidJS build strips dev/inspect code cleanly", async ({
    page,
  }) => {
    // 1. Static check CLI against examples-solid/src
    const { stdout } = await execFileAsync(
      process.execPath,
      [cliPath, "check", "examples-solid/src", "--framework", "auto", "--json"],
      { cwd: rootDir, timeout: 15_000 }
    );
    const checkReport = JSON.parse(stdout) as {
      schemaVersion: string;
      summary: { errors: number; warnings: number };
      filesChecked: number;
    };
    expect(checkReport.schemaVersion).toBe("1.0.0");
    expect(checkReport.filesChecked).toBeGreaterThanOrEqual(7);
    expect(checkReport.summary.errors).toBe(0);
    expect(checkReport.summary.warnings).toBe(0);

    // 2. Production bundle audit
    const assetsDir = path.join(solidDistDir, "assets");
    expect(fs.existsSync(assetsDir)).toBe(true);
    const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
    expect(jsFiles.length).toBeGreaterThanOrEqual(1);

    for (const file of jsFiles) {
      const content = fs.readFileSync(path.join(assetsDir, file), "utf8");
      expect(content).not.toMatch(/@loom-ui\/inspect/);
      expect(content).not.toMatch(/__LOOM_INSPECT__/);
      expect(content).not.toMatch(/installSolidNativeHooks/);
      expect(content).not.toMatch(/LOOM_RUNTIME_WRITE_IN_COMPUTED/);
      expect(content).not.toMatch(/LOOM_RUNTIME_WRITE_IN_EFFECT/);
      expect(content).not.toMatch(/compilerId/);
      expect(content).not.toMatch(/__LOOM_SOLID_EXAMPLE_STATS__/);
      expect(content).not.toMatch(/connectSolidViteInspector/);
      expect(content).not.toMatch(/loom:inspect:req/);
    }

    // 3. Serve & run production SolidJS bundle in real Chromium
    const { server, url } = await startStaticDistServer(solidDistDir);
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    try {
      await page.goto(url);
      await expect(page.getByTestId("summary-line")).toContainText("Ada Lovelace");

      await page.getByTestId("input-display-name").fill("Prod Solid User");
      await expect(page.getByTestId("summary-line")).toContainText("Prod Solid User");

      await page.getByTestId("btn-add-row").click();
      await expect(page.getByTestId("row-count-pill")).toHaveText("Rows: 7");

      await expect(page.getByTestId("resource-status")).toHaveText("success");

      await page.getByTestId("btn-vanilla-inc").click();
      await expect(page.getByTestId("vanilla-product")).toHaveText("10");

      const hasInspectGlobal = await page.evaluate(
        () =>
          "__LOOM_INSPECT__" in window &&
          (window as unknown as Record<string, unknown>).__LOOM_INSPECT__ !== undefined
      );
      expect(hasInspectGlobal).toBe(false);
      expect(pageErrors).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
