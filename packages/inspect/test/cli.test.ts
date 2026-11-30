import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { computed, effect, onCleanup, signal } from "@loom-ui/core";
import {
  attachInspector,
  LOOM_INSPECT_SCHEMA_VERSION,
  type CausalSliceReport,
  type DiagnosticsReport,
  type ExplainReport,
  type GraphSnapshot,
  type InspectRequest,
  type LoomInspector,
  type StaticCheckReport,
  type TraceReport,
} from "@loom-ui/inspect";
import { createLoomInspectBridge, type InspectWsLike } from "@loom-ui/compiler/vite";
import { connectViteInspector, type ViteHotContext } from "@loom-ui/inspect/browser";
import { normalizeInspectEndpoint, runCli, type CliIO } from "@loom-ui/inspect/cli";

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

function startBridgeServer(
  handler: (reqBody: InspectRequest) => { statusCode: number; body: unknown }
): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.url !== "/__loom_inspect") {
        res.statusCode = 404;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: false, error: { code: "NOT_FOUND", message: "Not found" } }));
        return;
      }

      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        try {
          const raw = Buffer.concat(chunks).toString("utf8");
          const parsed = (raw.length > 0 ? JSON.parse(raw) : {}) as InspectRequest;
          const result = handler(parsed);
          res.statusCode = result.statusCode;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(result.body));
        } catch (err) {
          res.statusCode = 500;
          res.setHeader("content-type", "application/json");
          res.end(
            JSON.stringify({
              schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
              ok: false,
              error: {
                code: "LOOM_INSPECT_SERVER_ERROR",
                message: err instanceof Error ? err.message : String(err),
              },
            })
          );
        }
      });
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      activeServers.push(server);
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind ephemeral port"));
        return;
      }
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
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

describe("@loom-ui/inspect/cli — static check & live HTTP bridge", () => {
  it("normalizes --server URLs accurately and rejects invalid URLs", () => {
    expect(normalizeInspectEndpoint("http://localhost:5173")).toBe(
      "http://localhost:5173/__loom_inspect"
    );
    expect(normalizeInspectEndpoint("http://localhost:5173/")).toBe(
      "http://localhost:5173/__loom_inspect"
    );
    expect(normalizeInspectEndpoint("http://localhost:5173/__loom_inspect")).toBe(
      "http://localhost:5173/__loom_inspect"
    );
    expect(() => normalizeInspectEndpoint("not-a-url")).toThrow(/Invalid --server URL/);
    expect(() => normalizeInspectEndpoint("ftp://localhost:21")).toThrow(/Unsupported --server/);
  });

  it("runs `loom-inspect check` on clean fixtures, skipping node_modules and dist, with exit code 0", async () => {
    const tmp = createTempDir("loom-check-clean-");
    fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "node_modules", "bad-pkg"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "dist"), { recursive: true });

    fs.writeFileSync(
      path.join(tmp, "src", "Counter.tsx"),
      `import { signal } from "@loom-ui/core";
export function Counter() {
  const count = signal(0);
  return <button onClick={() => count.update((n) => n + 1)}>{count.get()}</button>;
}
`,
      "utf8"
    );

    // Deliberately invalid TSX inside node_modules and dist — MUST be skipped!
    fs.writeFileSync(
      path.join(tmp, "node_modules", "bad-pkg", "Broken.tsx"),
      `export function Broken() { return <div innerHTML="bad" />; }\n`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmp, "dist", "Compiled.tsx"),
      `export function Compiled() { return <div innerHTML="bad" />; }\n`,
      "utf8"
    );

    const jsonRun = createMemoryIO(tmp);
    const exitCode = await runCli(["check", tmp, "--root", tmp, "--json"], jsonRun.io);
    expect(exitCode).toBe(0);
    expect(jsonRun.stderr).toEqual([]);

    const report = JSON.parse(jsonRun.stdout.join("\n")) as StaticCheckReport;
    expect(report.schemaVersion).toBe("1.0.0");
    expect(report.command).toBe("check");
    expect(report.filesChecked).toBe(1);
    expect(report.summary).toEqual({ errors: 0, warnings: 0, info: 0 });
    expect(report.diagnostics).toEqual([]);
    expect(report.templates.length).toBeGreaterThanOrEqual(1);
    expect(report.bindings.length).toBeGreaterThanOrEqual(1);

    // Human-readable mode
    const humanRun = createMemoryIO(tmp);
    const humanCode = await runCli(["check", "src", "--root", tmp], humanRun.io);
    expect(humanCode).toBe(0);
    expect(humanRun.stdout.join("\n")).toContain("checked 1 file(s)");
  });

  it("runs `loom-inspect check` on error & warning fixtures with structured diagnostics and exact exit codes", async () => {
    const tmp = createTempDir("loom-check-errors-");
    fs.mkdirSync(path.join(tmp, "errors"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "warnings"), { recursive: true });

    fs.writeFileSync(
      path.join(tmp, "errors", "Bad.tsx"),
      `import { signal } from "@loom-ui/core";
import { For } from "@loom-ui/dom";
export function Bad() {
  const items = signal([1, 2]);
  const props = { id: "x" };
  return (
    <div {...props} innerHTML="unsafe">
      <For each={items.get()}>{(item) => <span>{item.get()}</span>}</For>
    </div>
  );
}
`,
      "utf8"
    );

    fs.writeFileSync(
      path.join(tmp, "warnings", "WarnOnly.tsx"),
      `import type { Readable } from "@loom-ui/core";
export function WarnOnly(props: { count: Readable<number> }) {
  const snap = props.count.get();
  return <div>{snap}</div>;
}
`,
      "utf8"
    );

    // Error fixture -> exit code 1 + structured schemaVersion 1.0.0 diagnostics
    const errRun = createMemoryIO(tmp);
    const errCode = await runCli(["check", path.join(tmp, "errors"), "--root", tmp, "--json"], errRun.io);
    expect(errCode).toBe(1);

    const errReport = JSON.parse(errRun.stdout.join("\n")) as StaticCheckReport;
    expect(errReport.schemaVersion).toBe("1.0.0");
    expect(errReport.command).toBe("check");
    expect(errReport.filesChecked).toBe(1);
    expect(errReport.summary.errors).toBeGreaterThanOrEqual(3);
    const diagCodes = errReport.diagnostics.map((d) => d.code);
    expect(diagCodes).toEqual(
      expect.arrayContaining([
        "LOOM_COMPILE_UNSUPPORTED_SPREAD",
        "LOOM_COMPILE_RAW_HTML_FORBIDDEN",
        "LOOM_COMPILE_FOR_MISSING_KEY",
      ])
    );
    for (const diag of errReport.diagnostics) {
      expect(diag.schemaVersion).toBe("1.0.0");
      expect(diag.phase).toBe("compile");
      expect(diag.suggestion.length).toBeGreaterThan(0);
    }

    // Warning-only fixture -> exit code 0 (only errors cause exit code 1)
    const warnRun = createMemoryIO(tmp);
    const warnCode = await runCli(["check", path.join(tmp, "warnings"), "--root", tmp, "--json"], warnRun.io);
    expect(warnCode).toBe(0);
    const warnReport = JSON.parse(warnRun.stdout.join("\n")) as StaticCheckReport;
    expect(warnReport.summary.errors).toBe(0);
    expect(warnReport.summary.warnings).toBeGreaterThanOrEqual(1);
    expect(warnReport.diagnostics.some((d) => d.code === "LOOM_COMPILE_TOP_LEVEL_GET")).toBe(true);

    // Non-existent path -> exit code 1 with clear error
    const missingRun = createMemoryIO(tmp);
    const missingCode = await runCli(["check", path.join(tmp, "nope")], missingRun.io);
    expect(missingCode).toBe(1);
    expect(missingRun.stderr.join("\n")).toContain("Path not found");
  });

  it("communicates end-to-end with a real local HTTP /__loom_inspect bridge for all live commands", async () => {
    const inspector = attachInspector({ exposeGlobal: false });
    activeInspectors.push(inspector);

    const count = signal(1, { name: "liveCount" });
    const doubled = computed(() => count.get() * 2, { name: "liveDoubled" });
    const stop = effect(
      () => {
        doubled.get();
      },
      { name: "liveEffect" }
    );

    count.set(5);
    onCleanup(() => {}); // records LOOM_RUNTIME_NO_OWNER

    const { url } = await startBridgeServer((reqBody) => {
      if (reqBody.cmd === "status") {
        // Mirror the Vite bridge status envelope from @loom-ui/compiler/vite
        return {
          statusCode: 200,
          body: {
            schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
            ok: true,
            data: {
              ...inspector.status(),
              bridge: "vite-hmr",
              dev: true,
              connectedClients: 1,
              pendingRequests: 0,
              timeoutMs: 5000,
            },
          },
        };
      }
      try {
        const data = inspector.handleRequest(reqBody);
        return {
          statusCode: 200,
          body: {
            schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
            ok: true,
            data,
          },
        };
      } catch (err) {
        return {
          statusCode: 400,
          body: {
            schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
            ok: false,
            error: {
              code: "LOOM_INSPECT_BAD_REQUEST",
              message: err instanceof Error ? err.message : String(err),
            },
          },
        };
      }
    });

    // 1. status --json & human
    const statusJson = createMemoryIO();
    expect(await runCli(["live", "--server", url, "status", "--json"], statusJson.io)).toBe(0);
    const statusData = JSON.parse(statusJson.stdout.join("\n")) as Record<string, unknown>;
    expect(statusData["schemaVersion"]).toBe("1.0.0");
    expect(statusData["command"]).toBe("status");
    expect(statusData["bridge"]).toBe("vite-hmr");
    expect(statusData["connectedClients"]).toBe(1);

    const statusHuman = createMemoryIO();
    expect(await runCli(["live", "--server", url, "status"], statusHuman.io)).toBe(0);
    expect(statusHuman.stdout.join("\n")).toContain("vite-hmr");

    // 2. graph --json & --include-disposed
    const graphJson = createMemoryIO();
    expect(await runCli(["live", "--server", url, "graph", "--json"], graphJson.io)).toBe(0);
    const graphData = JSON.parse(graphJson.stdout.join("\n")) as GraphSnapshot;
    expect(graphData.schemaVersion).toBe("1.0.0");
    expect(graphData.command).toBe("graph");
    expect(graphData.nodes.some((n) => n.name === "liveCount")).toBe(true);
    expect(graphData.nodes.some((n) => n.name === "liveDoubled")).toBe(true);
    expect(graphData.nodes.some((n) => n.name === "liveEffect")).toBe(true);

    // 3. slice --node liveEffect --direction upstream --depth 2 --json
    const sliceJson = createMemoryIO();
    expect(
      await runCli(
        [
          "live",
          "--server",
          url,
          "slice",
          "--node",
          "liveEffect",
          "--direction",
          "upstream",
          "--depth",
          "2",
          "--json",
        ],
        sliceJson.io
      )
    ).toBe(0);
    const sliceData = JSON.parse(sliceJson.stdout.join("\n")) as CausalSliceReport;
    expect(sliceData.schemaVersion).toBe("1.0.0");
    expect(sliceData.command).toBe("slice");
    expect(sliceData.direction).toBe("upstream");
    expect(sliceData.depth).toBe(2);
    expect(sliceData.nodes.map((n) => n.name).sort()).toEqual([
      "liveCount",
      "liveDoubled",
      "liveEffect",
    ]);

    // 4. explain --node liveEffect --json & human
    const explainJson = createMemoryIO();
    expect(
      await runCli(["live", "--server", url, "explain", "--node", "liveEffect", "--json"], explainJson.io)
    ).toBe(0);
    const explainData = JSON.parse(explainJson.stdout.join("\n")) as ExplainReport;
    expect(explainData.schemaVersion).toBe("1.0.0");
    expect(explainData.command).toBe("explain");
    expect(explainData.origin.kind).toBe("signal-write");
    expect(explainData.origin.nodeName).toBe("liveCount");
    expect(explainData.chain.length).toBeGreaterThanOrEqual(3);

    const explainHuman = createMemoryIO();
    expect(
      await runCli(["live", "--server", url, "explain", "--node", "liveEffect"], explainHuman.io)
    ).toBe(0);
    expect(explainHuman.stdout.join("\n")).toContain("liveCount");

    // 5. trace --limit 5 --since 1 --json
    const traceJson = createMemoryIO();
    expect(
      await runCli(["live", "--server", url, "trace", "--limit", "5", "--since", "1", "--json"], traceJson.io)
    ).toBe(0);
    const traceData = JSON.parse(traceJson.stdout.join("\n")) as TraceReport;
    expect(traceData.schemaVersion).toBe("1.0.0");
    expect(traceData.command).toBe("trace");
    expect(traceData.captureValues).toBe(false);
    expect(traceData.events.length).toBeLessThanOrEqual(5);
    expect(traceData.events.every((e) => e.seq > 1)).toBe(true);

    // 6. diagnostics --json
    const diagJson = createMemoryIO();
    expect(await runCli(["live", "--server", url, "diagnostics", "--json"], diagJson.io)).toBe(0);
    const diagData = JSON.parse(diagJson.stdout.join("\n")) as DiagnosticsReport;
    expect(diagData.schemaVersion).toBe("1.0.0");
    expect(diagData.command).toBe("diagnostics");
    expect(diagData.diagnostics.some((d) => d.code === "LOOM_RUNTIME_NO_OWNER")).toBe(true);

    stop();
  });

  it("returns non-zero exit codes with helpful messages on bridge timeouts, transport errors, and bad flags", async () => {
    // 1. Bridge timeout (HTTP 504)
    const { url: timeoutUrl } = await startBridgeServer(() => ({
      statusCode: 504,
      body: {
        schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
        ok: false,
        error: {
          code: "LOOM_INSPECT_TIMEOUT",
          message: "No connected browser inspector responded within 5000ms.",
        },
      },
    }));

    const timeoutRun = createMemoryIO();
    expect(await runCli(["live", "--server", timeoutUrl, "graph"], timeoutRun.io)).toBe(1);
    expect(timeoutRun.stderr.join("\n")).toContain("LOOM_INSPECT_TIMEOUT");
    expect(timeoutRun.stderr.join("\n")).toContain("No connected browser inspector");

    // 2. Unreachable server (bind ephemeral port and close immediately)
    const deadServer = http.createServer();
    await new Promise<void>((resolve) => deadServer.listen(0, "127.0.0.1", () => resolve()));
    const deadPort = (deadServer.address() as { port: number }).port;
    await new Promise<void>((resolve) => deadServer.close(() => resolve()));

    const connErr = createMemoryIO();
    expect(
      await runCli(["live", "--server", `http://127.0.0.1:${deadPort}`, "status"], connErr.io)
    ).toBe(1);
    expect(connErr.stderr.join("\n")).toContain("Failed to connect to Loom dev inspect bridge");

    // 3. Missing required flags
    const noServer = createMemoryIO();
    expect(await runCli(["live", "status"], noServer.io)).toBe(1);
    expect(noServer.stderr.join("\n")).toContain("--server");

    const noNode = createMemoryIO();
    expect(await runCli(["live", "--server", timeoutUrl, "slice"], noNode.io)).toBe(1);
    expect(noNode.stderr.join("\n")).toContain("--node");
  });

  it("executes the built CLI bin (`dist/cli.js`) end-to-end when built", () => {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    const cliDistPath = path.resolve(thisDir, "../dist/cli.js");
    if (!fs.existsSync(cliDistPath)) {
      // Built in `npm --workspace=@loom-ui/inspect run build`; skip only if running tests pre-build
      return;
    }

    const tmp = createTempDir("loom-cli-bin-");
    const file = path.join(tmp, "Hello.tsx");
    fs.writeFileSync(
      file,
      `export function Hello() { return <div>Hello Loom</div>; }\n`,
      "utf8"
    );

    const out = execFileSync(process.execPath, [cliDistPath, "check", file, "--root", tmp, "--json"], {
      encoding: "utf8",
    });
    const parsed = JSON.parse(out) as StaticCheckReport;
    expect(parsed.schemaVersion).toBe("1.0.0");
    expect(parsed.command).toBe("check");
    expect(parsed.filesChecked).toBe(1);
    expect(parsed.summary.errors).toBe(0);
  });

  it("integrates CLI -> real HTTP server -> @loom-ui/compiler/vite bridge -> connectViteInspector end-to-end", async () => {
    // Wire an in-memory HMR bus connecting server ws <-> browser hot
    const serverListeners = new Map<string, Set<(payload: unknown) => void>>();
    const browserListeners = new Map<string, Set<(payload: unknown) => void>>();

    const serverWs: InspectWsLike = {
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

    const bridge = createLoomInspectBridge(serverWs, { timeoutMs: 2000 });
    const inspector = connectViteInspector({ hot: browserHot, exposeGlobal: false });
    activeInspectors.push(inspector);

    const price = signal(10, { name: "bridgePrice" });
    const total = computed(() => price.get() * 3, { name: "bridgeTotal" });
    const stop = effect(
      () => {
        total.get();
      },
      { name: "bridgeEffect" }
    );
    price.set(25);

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

      const explainRun = createMemoryIO();
      expect(
        await runCli(
          ["live", "--server", url, "explain", "--node", "bridgeEffect", "--json"],
          explainRun.io
        )
      ).toBe(0);
      const explain = JSON.parse(explainRun.stdout.join("\n")) as ExplainReport;
      expect(explain.schemaVersion).toBe("1.0.0");
      expect(explain.origin.kind).toBe("signal-write");
      expect(explain.origin.nodeName).toBe("bridgePrice");

      const sliceRun = createMemoryIO();
      expect(
        await runCli(
          [
            "live",
            "--server",
            url,
            "slice",
            "--node",
            "bridgeTotal",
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
        "bridgeEffect",
        "bridgePrice",
        "bridgeTotal",
      ]);
    } finally {
      bridge.dispose();
      stop();
    }
  });
});
