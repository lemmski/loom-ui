import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";

const execFileAsync = promisify(execFile);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.resolve(rootDir, "examples/dist");
const cliPath = path.resolve(rootDir, "packages/inspect/dist/cli.js");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

async function startStaticDistServer(): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer((req, res) => {
    const reqPath = (req.url ?? "/").split("?")[0] ?? "/";
    const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
    const fullPath = path.resolve(distDir, rel);
    if (!fullPath.startsWith(distDir) || !fs.existsSync(fullPath)) {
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

test.describe("Production stripping & Live CLI-to-Browser inspection", () => {
  test("production build omits @loom-ui/inspect, __LOOM_INSPECT__, and DevBindingMeta, and all 3 examples run cleanly in Chromium", async ({
    page,
  }) => {
    const assetsDir = path.join(distDir, "assets");
    expect(fs.existsSync(assetsDir)).toBe(true);

    const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
    expect(jsFiles.length).toBeGreaterThanOrEqual(3);

    for (const file of jsFiles) {
      const content = fs.readFileSync(path.join(assetsDir, file), "utf8");
      expect(content).not.toMatch(/@loom-ui\/inspect/);
      expect(content).not.toMatch(/__LOOM_INSPECT__/);
      expect(content).not.toMatch(/connectViteInspector/);
      expect(content).not.toMatch(/attachInspector/);
      expect(content).not.toMatch(/loom:inspect:req/);
      expect(content).not.toMatch(/__LOOM_EXAMPLE_STATS__/);
      expect(content).not.toMatch(/staticDeps/);
      expect(content).not.toMatch(/c:(?:src|examples)\//);
    }

    const { server, url } = await startStaticDistServer();
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    try {
      // 1. Profile Editor in production
      await page.goto(`${url}/profile-editor.html`);
      await expect(page.getByTestId("summary-line")).toContainText("Ada Lovelace");
      await page.getByTestId("input-display-name").fill("Prod User");
      await expect(page.getByTestId("summary-line")).toContainText("Prod User");
      const hasInspectGlobal1 = await page.evaluate(
        () =>
          "__LOOM_INSPECT__" in window &&
          (window as unknown as Record<string, unknown>).__LOOM_INSPECT__ !== undefined
      );
      expect(hasInspectGlobal1).toBe(false);

      // 2. Keyed Data Grid in production
      await page.goto(`${url}/data-grid.html`);
      await expect(page.getByTestId("row-count-pill")).toHaveText("Rows: 8");
      await page.getByTestId("btn-add-row").click();
      await expect(page.getByTestId("row-count-pill")).toHaveText("Rows: 9");

      // 3. Async Search in production
      await page.goto(`${url}/async-search.html`);
      await expect(page.getByTestId("resource-status")).toHaveText("success");
      await expect(page.getByTestId("results-query-label")).toContainText("signal");

      expect(pageErrors).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("live loom-inspect CLI queries graph, slice, explain, and trace against live Chromium page via Vite dev bridge", async ({
    page,
  }) => {
    await page.goto("/profile-editor.html");
    await expect(page.getByTestId("summary-line")).toContainText("Ada Lovelace");

    // Wait for dev inspector to be attached on window.__LOOM_INSPECT__
    await expect
      .poll(() =>
        page.evaluate(() =>
          Boolean((window as unknown as Record<string, unknown>).__LOOM_INSPECT__)
        )
      )
      .toBe(true);

    // Trigger a live user interaction so trace & explain capture a real causal update chain!
    await page.getByTestId("input-display-name").fill("Ada Inspected");
    await expect(page.getByTestId("summary-line")).toContainText("Ada Inspected");

    const runCli = async (args: string[]) => {
      const { stdout } = await execFileAsync(process.execPath, [cliPath, ...args], {
        cwd: rootDir,
        timeout: 15_000,
      });
      return JSON.parse(stdout) as Record<string, unknown>;
    };

    const serverUrl = "http://127.0.0.1:4173";

    // 1. status
    const status = await runCli(["live", "--server", serverUrl, "status", "--json"]);
    expect(status.schemaVersion).toBe("1.0.0");
    expect(status.command).toBe("status");
    expect(Number(status.connectedClients)).toBeGreaterThanOrEqual(1);

    // 2. graph
    const graph = await runCli(["live", "--server", serverUrl, "graph", "--json"]);
    expect(graph.schemaVersion).toBe("1.0.0");
    const nodes = graph.nodes as Array<{ name?: string; kind: string; runtimeId: string }>;
    expect(nodes.some((n) => n.name === "displayName" && n.kind === "signal")).toBe(true);
    expect(nodes.some((n) => n.name === "summaryLine" && n.kind === "computed")).toBe(true);
    expect(nodes.some((n) => n.kind === "dom")).toBe(true);

    // 3. slice
    const slice = await runCli([
      "live",
      "--server",
      serverUrl,
      "slice",
      "--node",
      "summaryLine",
      "--direction",
      "upstream",
      "--depth",
      "3",
      "--json",
    ]);
    expect(slice.schemaVersion).toBe("1.0.0");
    const sliceNodes = slice.nodes as Array<{ name?: string }>;
    expect(sliceNodes.some((n) => n.name === "summaryLine")).toBe(true);
    expect(sliceNodes.some((n) => n.name === "displayName")).toBe(true);

    // 4. explain
    const explain = await runCli([
      "live",
      "--server",
      serverUrl,
      "explain",
      "--node",
      "summaryLine",
      "--json",
    ]);
    expect(explain.schemaVersion).toBe("1.0.0");
    expect(explain.command).toBe("explain");
    const chain = explain.chain as Array<{ kind: string; nodeName?: string }>;
    expect(chain.length).toBeGreaterThan(0);
    expect(chain.some((step) => step.nodeName === "displayName")).toBe(true);
    expect(chain.some((step) => step.nodeName === "summaryLine")).toBe(true);

    // 5. trace (privacy by default: raw values omitted!)
    const trace = await runCli([
      "live",
      "--server",
      serverUrl,
      "trace",
      "--limit",
      "25",
      "--json",
    ]);
    expect(trace.schemaVersion).toBe("1.0.0");
    expect(trace.captureValues).toBe(false);
    const traceEvents = trace.events as Array<Record<string, unknown>>;
    expect(traceEvents.length).toBeGreaterThan(0);
    // Raw string "Ada Inspected" must NOT appear in trace when captureValues is false
    expect(JSON.stringify(traceEvents)).not.toContain("Ada Inspected");
  });
});
