import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import type { ResolvedConfig, ViteDevServer } from "vite";
import { LOOM_SCHEMA_VERSION } from "@loom-ui/core";
import {
  createLoomInspectBridge,
  loomPlugin,
  type InspectWsLike,
  type LoomInspectWsRequest,
} from "../src/vite.js";

function createMockWs() {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const sent: { event: string; payload: unknown }[] = [];
  const clients = new Set<object>();

  const ws: InspectWsLike & {
    sent: { event: string; payload: unknown }[];
    clients: Set<object>;
    emitFromClient: (event: string, payload: unknown) => void;
  } = {
    sent,
    clients,
    send(event: string, payload?: unknown) {
      sent.push({ event, payload });
    },
    on(event: string, listener: (payload: unknown) => void) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
    },
    off(event: string, listener: (payload: unknown) => void) {
      listeners.get(event)?.delete(listener);
    },
    emitFromClient(event: string, payload: unknown) {
      for (const fn of listeners.get(event) ?? []) {
        fn(payload);
      }
    },
  };
  return ws;
}

interface CapturedHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  json: <T = unknown>() => T;
}

function invokeMiddleware(
  middleware: (req: IncomingMessage, res: ServerResponse) => void,
  init: { method: string; url: string; body?: string }
): Promise<CapturedHttpResponse> {
  return new Promise((resolve) => {
    const reqStream = new Readable({
      read() {
        if (init.body !== undefined) {
          this.push(Buffer.from(init.body, "utf8"));
        }
        this.push(null);
      },
    }) as unknown as IncomingMessage;
    reqStream.method = init.method;
    reqStream.url = init.url;
    reqStream.headers = {};

    const headers: Record<string, string> = {};
    const chunks: string[] = [];

    const mockRes = {
      statusCode: 200,
      setHeader(name: string, value: string | number | readonly string[]) {
        headers[name.toLowerCase()] = Array.isArray(value)
          ? value.join(", ")
          : String(value);
      },
      end(chunk?: string | Buffer) {
        if (chunk !== undefined) {
          chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
        }
        const body = chunks.join("");
        resolve({
          status: mockRes.statusCode,
          headers,
          body,
          json: <T = unknown>() => JSON.parse(body) as T,
        });
      },
    } as unknown as ServerResponse;

    middleware(reqStream, mockRes);
  });
}

describe("@loom-ui/compiler/vite — Vite plugin & /__loom_inspect bridge", () => {
  it("sets enforce: 'pre', injects __LOOM_DEV__ per command, and compiles dev vs prod TSX", () => {
    const plugin = loomPlugin();
    expect(plugin.name).toBe("loom-ui");
    expect(plugin.enforce).toBe("pre");

    const configFn = plugin.config as (
      cfg: unknown,
      env: { command: "serve" | "build"; mode: string }
    ) => { define?: Record<string, string> };

    const serveCfg = configFn({}, { command: "serve", mode: "development" });
    expect(serveCfg.define?.__LOOM_DEV__).toBe("true");

    const buildCfg = configFn({}, { command: "build", mode: "production" });
    expect(buildCfg.define?.__LOOM_DEV__).toBe("false");

    const configResolved = plugin.configResolved as unknown as (
      cfg: ResolvedConfig
    ) => void;
    const transformFn = plugin.transform as unknown as (
      this: { warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> },
      code: string,
      id: string
    ) => { code: string; map: unknown } | null;

    const sample = `export function App(props: { n: { get(): number } }) { return <span>{\`#\${props.n.get()}\`}</span>; }`;
    const ctx = { warn: vi.fn(), error: vi.fn() };

    // Serve mode -> dev metadata included
    configResolved({ command: "serve", root: "/app" } as ResolvedConfig);
    expect(transformFn.call(ctx, "export const x = 1;", "/app/src/a.ts")).toBeNull();
    expect(
      transformFn.call(ctx, sample, "/app/node_modules/pkg/App.tsx")
    ).toBeNull();
    expect(transformFn.call(ctx, sample, "\0virtual.tsx")).toBeNull();

    const devOut = transformFn.call(ctx, sample, "/app/src/App.tsx?t=12345");
    expect(devOut).not.toBeNull();
    expect(devOut!.code).toContain("compilerId:");
    expect(devOut!.map).toBeTruthy();

    // Build mode -> zero dev metadata
    configResolved({ command: "build", root: "/app" } as ResolvedConfig);
    const prodOut = transformFn.call(ctx, sample, "/app/src/App.tsx");
    expect(prodOut).not.toBeNull();
    expect(prodOut!.code).not.toContain("compilerId");
    expect(prodOut!.code).not.toContain("staticDeps");
  });

  it("surfaces compile warnings via this.warn and compile errors via this.error", () => {
    const plugin = loomPlugin();
    const configResolved = plugin.configResolved as unknown as (
      cfg: ResolvedConfig
    ) => void;
    const transformFn = plugin.transform as unknown as (
      this: { warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> },
      code: string,
      id: string
    ) => unknown;

    configResolved({ command: "serve", root: "/app" } as ResolvedConfig);

    // Warning: LOOM_COMPILE_TOP_LEVEL_GET
    const warnCtx = { warn: vi.fn(), error: vi.fn() };
    transformFn.call(
      warnCtx,
      `export function Bad(props: { n: { get(): number } }) { const x = props.n.get(); return <div>{x}</div>; }`,
      "/app/src/Bad.tsx"
    );
    expect(warnCtx.warn).toHaveBeenCalledTimes(1);
    expect(String(warnCtx.warn.mock.calls[0]?.[0])).toContain(
      "LOOM_COMPILE_TOP_LEVEL_GET"
    );
    expect(warnCtx.error).not.toHaveBeenCalled();

    // Error: LOOM_COMPILE_RAW_HTML_FORBIDDEN
    const errCtx = {
      warn: vi.fn(),
      error: vi.fn((msg: string) => {
        throw new Error(msg);
      }),
    };
    expect(() =>
      transformFn.call(
        errCtx,
        `export const X = () => <div innerHTML={"<b>hi</b>"} />;`,
        "/app/src/X.tsx"
      )
    ).toThrow(/LOOM_COMPILE_RAW_HTML_FORBIDDEN/);
  });

  it("only registers /__loom_inspect middleware in dev serve mode (never in build mode)", () => {
    const plugin = loomPlugin();
    const configResolved = plugin.configResolved as unknown as (
      cfg: ResolvedConfig
    ) => void;
    const configureServer = plugin.configureServer as unknown as (
      srv: ViteDevServer
    ) => void;

    const useBuild = vi.fn();
    configResolved({ command: "build", root: "/app" } as ResolvedConfig);
    configureServer({
      ws: createMockWs(),
      middlewares: { use: useBuild },
      httpServer: null,
    } as unknown as ViteDevServer);
    expect(useBuild).not.toHaveBeenCalled();

    const useServe = vi.fn();
    configResolved({ command: "serve", root: "/app" } as ResolvedConfig);
    configureServer({
      ws: createMockWs(),
      middlewares: { use: useServe },
      httpServer: null,
    } as unknown as ViteDevServer);
    expect(useServe).toHaveBeenCalledTimes(1);
    expect(useServe.mock.calls[0]?.[0]).toBe("/__loom_inspect");
  });

  it("handles /__loom_inspect status, HMR round-trip queries, client errors, timeouts, and bad requests", async () => {
    const ws = createMockWs();
    ws.clients.add({ id: "client-1" });
    const bridge = createLoomInspectBridge(ws, { timeoutMs: 80 });

    try {
      // 1. GET status
      const statusGet = await invokeMiddleware(bridge.middleware, {
        method: "GET",
        url: "/?cmd=status",
      });
      expect(statusGet.status).toBe(200);
      expect(statusGet.headers["content-type"]).toContain("application/json");
      const statusJson = statusGet.json<{
        schemaVersion: string;
        ok: boolean;
        data: { command: string; connectedClients: number; bridge: string };
      }>();
      expect(statusJson.schemaVersion).toBe(LOOM_SCHEMA_VERSION);
      expect(statusJson.ok).toBe(true);
      expect(statusJson.data.command).toBe("status");
      expect(statusJson.data.connectedClients).toBe(1);
      expect(statusJson.data.bridge).toBe("vite-hmr");

      // 2. POST runtime query (`slice`) bridged via HMR WebSocket
      const slicePromise = invokeMiddleware(bridge.middleware, {
        method: "POST",
        url: "/",
        body: JSON.stringify({
          cmd: "slice",
          params: { node: "sig#1", direction: "downstream", depth: 2 },
        }),
      });

      await new Promise((r) => setTimeout(r, 10));
      expect(ws.sent).toHaveLength(1);
      expect(ws.sent[0]?.event).toBe("loom:inspect:req");
      const reqPayload = ws.sent[0]?.payload as LoomInspectWsRequest;
      expect(reqPayload.cmd).toBe("slice");
      expect(reqPayload.params).toEqual({
        node: "sig#1",
        direction: "downstream",
        depth: 2,
      });

      // Mismatched ID must be ignored
      ws.emitFromClient("loom:inspect:res", {
        id: "wrong-id",
        ok: true,
        data: { wrong: true },
      });

      // Matching ID resolves HTTP response
      ws.emitFromClient("loom:inspect:res", {
        id: reqPayload.id,
        ok: true,
        data: {
          schemaVersion: "1.0.0",
          command: "slice",
          nodes: [{ runtimeId: "sig#1" }],
          edges: [],
        },
      });

      const sliceRes = await slicePromise;
      expect(sliceRes.status).toBe(200);
      const sliceJson = sliceRes.json<{
        schemaVersion: string;
        ok: boolean;
        data: { command: string; nodes: { runtimeId: string }[] };
      }>();
      expect(sliceJson.schemaVersion).toBe(LOOM_SCHEMA_VERSION);
      expect(sliceJson.ok).toBe(true);
      expect(sliceJson.data.command).toBe("slice");
      expect(sliceJson.data.nodes[0]?.runtimeId).toBe("sig#1");

      // 3. Browser client error -> HTTP 500 structured JSON
      const errPromise = invokeMiddleware(bridge.middleware, {
        method: "POST",
        url: "/",
        body: JSON.stringify({ cmd: "explain", params: { node: "missing#9" } }),
      });
      await new Promise((r) => setTimeout(r, 10));
      const errReq = ws.sent[1]?.payload as LoomInspectWsRequest;
      ws.emitFromClient("loom:inspect:res", {
        id: errReq.id,
        ok: false,
        error: "Node 'missing#9' not found",
      });
      const errRes = await errPromise;
      expect(errRes.status).toBe(500);
      const errJson = errRes.json<{
        schemaVersion: string;
        ok: boolean;
        error: { code: string; message: string };
      }>();
      expect(errJson.schemaVersion).toBe(LOOM_SCHEMA_VERSION);
      expect(errJson.ok).toBe(false);
      expect(errJson.error.code).toBe("LOOM_INSPECT_CLIENT_ERROR");
      expect(errJson.error.message).toContain("missing#9");

      // 4. Timeout when no client answers -> HTTP 504 structured JSON
      const timeoutRes = await invokeMiddleware(bridge.middleware, {
        method: "POST",
        url: "/",
        body: JSON.stringify({ cmd: "graph" }),
      });
      expect(timeoutRes.status).toBe(504);
      const timeoutJson = timeoutRes.json<{
        schemaVersion: string;
        ok: boolean;
        error: { code: string; message: string };
      }>();
      expect(timeoutJson.schemaVersion).toBe(LOOM_SCHEMA_VERSION);
      expect(timeoutJson.ok).toBe(false);
      expect(timeoutJson.error.code).toBe("LOOM_INSPECT_TIMEOUT");

      // 5. Invalid JSON, invalid command, OPTIONS 204, and invalid method 405
      const badJsonRes = await invokeMiddleware(bridge.middleware, {
        method: "POST",
        url: "/",
        body: "{bad json",
      });
      expect(badJsonRes.status).toBe(400);

      const badCmdRes = await invokeMiddleware(bridge.middleware, {
        method: "POST",
        url: "/",
        body: JSON.stringify({ cmd: "drop_tables" }),
      });
      expect(badCmdRes.status).toBe(400);

      const optRes = await invokeMiddleware(bridge.middleware, {
        method: "OPTIONS",
        url: "/",
      });
      expect(optRes.status).toBe(204);

      const badMethodRes = await invokeMiddleware(bridge.middleware, {
        method: "DELETE",
        url: "/",
      });
      expect(badMethodRes.status).toBe(405);
    } finally {
      bridge.dispose();
    }
  });
});
