import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import type { ResolvedConfig, ViteDevServer } from "vite";
import { LOOM_SCHEMA_VERSION } from "@loom-ui/core";
import {
  createLoomSolidInspectBridge,
  loomSolidPlugin,
  type LoomSolidInspectWsRequest,
  type SolidInspectWsLike,
} from "../src/vite.js";

function createMockWs() {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const sent: { event: string; payload: unknown }[] = [];
  const clients = new Set<object>();

  const ws: SolidInspectWsLike & {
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

describe("@loom-ui/solid/vite — loomSolidPlugin & /__loom_inspect bridge", () => {
  it("sets enforce: 'pre', injects __LOOM_DEV__ per command, instruments dev, and returns null in prod", () => {
    const plugin = loomSolidPlugin();
    expect(plugin.name).toBe("loom-solid");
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

    const sample = `
      import { signal, computed } from "@loom-ui/solid";
      export function Counter() {
        const count = signal(0);
        const doubled = computed(() => count.get() * 2);
        return <button onClick={() => count.update(n => n + 1)}>{doubled.get()}</button>;
      }
    `;
    const ctx = { warn: vi.fn(), error: vi.fn() };

    // Serve mode -> injects dev metadata + source map, leaves JSX intact for vite-plugin-solid
    configResolved({ command: "serve", root: "/app" } as ResolvedConfig);
    expect(transformFn.call(ctx, "export const x = 1;", "/app/src/a.ts")).toBeNull();
    expect(transformFn.call(ctx, sample, "/app/node_modules/pkg/App.tsx")).toBeNull();
    expect(transformFn.call(ctx, sample, "\0virtual.tsx")).toBeNull();

    const devOut = transformFn.call(ctx, sample, "/app/src/Counter.tsx?t=999");
    expect(devOut).not.toBeNull();
    expect(devOut!.code).toContain("compilerId:");
    expect(devOut!.code).toContain("c:src/Counter.tsx:Counter:signal:0");
    expect(devOut!.code).toContain("<button onClick=");
    expect(devOut!.code).not.toContain("@loom-ui/inspect");
    expect(devOut!.map).toBeTruthy();

    // Production mode -> ZERO code injection (returns null!)
    configResolved({ command: "build", root: "/app" } as ResolvedConfig);
    const prodOut = transformFn.call(ctx, sample, "/app/src/Counter.tsx");
    expect(prodOut).toBeNull();

    // Explicit `dev: false` option also returns null even under serve
    const prodForced = loomSolidPlugin({ dev: false });
    const forcedConfig = prodForced.config as typeof configFn;
    expect(forcedConfig({}, { command: "serve", mode: "development" }).define?.__LOOM_DEV__).toBe(
      "false"
    );
    (prodForced.configResolved as unknown as (cfg: ResolvedConfig) => void)({
      command: "serve",
      root: "/app",
    } as ResolvedConfig);
    expect(
      (prodForced.transform as unknown as typeof transformFn).call(
        ctx,
        sample,
        "/app/src/Counter.tsx"
      )
    ).toBeNull();
  });

  it("surfaces warnings via this.warn and errors via this.error (respecting failOnError)", () => {
    const plugin = loomSolidPlugin();
    const configResolved = plugin.configResolved as unknown as (
      cfg: ResolvedConfig
    ) => void;
    const transformFn = plugin.transform as unknown as (
      this: { warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> },
      code: string,
      id: string
    ) => unknown;

    configResolved({ command: "serve", root: "/app" } as ResolvedConfig);

    // Warning: LOOM_SOLID_DESTRUCTURED_PROPS
    const warnCtx = { warn: vi.fn(), error: vi.fn() };
    transformFn.call(
      warnCtx,
      `export function Card({ title }: { title: string }) { return <div>{title}</div>; }`,
      "/app/src/Card.tsx"
    );
    expect(warnCtx.warn).toHaveBeenCalledTimes(1);
    expect(String(warnCtx.warn.mock.calls[0]?.[0])).toContain(
      "LOOM_SOLID_DESTRUCTURED_PROPS"
    );
    expect(warnCtx.error).not.toHaveBeenCalled();

    // Error: LOOM_SOLID_RAW_HTML_FORBIDDEN (default failOnError: true)
    const errCtx = {
      warn: vi.fn(),
      error: vi.fn((msg: string) => {
        throw new Error(msg);
      }),
    };
    expect(() =>
      transformFn.call(
        errCtx,
        `export const Bad = () => <div innerHTML={"<b>hi</b>"} />;`,
        "/app/src/Bad.tsx"
      )
    ).toThrow(/LOOM_SOLID_RAW_HTML_FORBIDDEN/);

    // With failOnError: false, error is surfaced via warn instead of throwing
    const softPlugin = loomSolidPlugin({ failOnError: false });
    (softPlugin.configResolved as unknown as (cfg: ResolvedConfig) => void)({
      command: "serve",
      root: "/app",
    } as ResolvedConfig);
    const softCtx = { warn: vi.fn(), error: vi.fn() };
    (softPlugin.transform as unknown as typeof transformFn).call(
      softCtx,
      `export const Bad = () => <div innerHTML={"<b>hi</b>"} />;`,
      "/app/src/Bad.tsx"
    );
    expect(softCtx.error).not.toHaveBeenCalled();
    expect(softCtx.warn).toHaveBeenCalledTimes(1);
    expect(String(softCtx.warn.mock.calls[0]?.[0])).toContain(
      "LOOM_SOLID_RAW_HTML_FORBIDDEN"
    );
  });

  it("registers /__loom_inspect middleware ONLY in serve mode (never in build mode)", () => {
    const plugin = loomSolidPlugin();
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

    // Explicit `dev: false` must also never mount `/__loom_inspect` even during `serve`
    const prodDevFalsePlugin = loomSolidPlugin({ dev: false });
    const useDevFalse = vi.fn();
    (prodDevFalsePlugin.configResolved as unknown as (cfg: ResolvedConfig) => void)({
      command: "serve",
      root: "/app",
    } as ResolvedConfig);
    (prodDevFalsePlugin.configureServer as unknown as (srv: ViteDevServer) => void)({
      ws: createMockWs(),
      middlewares: { use: useDevFalse },
      httpServer: null,
    } as unknown as ViteDevServer);
    expect(useDevFalse).not.toHaveBeenCalled();
  });

  it("handles /__loom_inspect status, HMR round-trip queries, client errors, timeouts, and bad requests", async () => {
    const ws = createMockWs();
    ws.clients.add({ id: "solid-client-1" });
    const bridge = createLoomSolidInspectBridge(ws, { timeoutMs: 80 });

    try {
      // 1. GET status
      const statusGet = await invokeMiddleware(bridge.middleware, {
        method: "GET",
        url: "/?cmd=status",
      });
      expect(statusGet.status).toBe(200);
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

      // 2. POST query (`graph`, `slice`, `explain`, `trace`, `diagnostics`) over HMR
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
      const reqPayload = ws.sent[0]?.payload as LoomSolidInspectWsRequest;
      expect(reqPayload.cmd).toBe("slice");

      // Matching response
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
        ok: boolean;
        data: { command: string; nodes: { runtimeId: string }[] };
      }>();
      expect(sliceJson.ok).toBe(true);
      expect(sliceJson.data.nodes[0]?.runtimeId).toBe("sig#1");

      // 3. Client error -> HTTP 500
      const errPromise = invokeMiddleware(bridge.middleware, {
        method: "POST",
        url: "/",
        body: JSON.stringify({ cmd: "explain", params: { node: "missing#1" } }),
      });
      await new Promise((r) => setTimeout(r, 10));
      const errReq = ws.sent[1]?.payload as LoomSolidInspectWsRequest;
      ws.emitFromClient("loom:inspect:res", {
        id: errReq.id,
        ok: false,
        error: "Node not found",
      });
      const errRes = await errPromise;
      expect(errRes.status).toBe(500);
      expect(errRes.json<{ error: { code: string } }>().error.code).toBe(
        "LOOM_INSPECT_CLIENT_ERROR"
      );

      // 4. Timeout -> HTTP 504
      const timeoutRes = await invokeMiddleware(bridge.middleware, {
        method: "POST",
        url: "/",
        body: JSON.stringify({ cmd: "diagnostics" }),
      });
      expect(timeoutRes.status).toBe(504);
      expect(timeoutRes.json<{ error: { code: string } }>().error.code).toBe(
        "LOOM_INSPECT_TIMEOUT"
      );

      // 5. Bad JSON / bad cmd / OPTIONS / unsupported method
      expect(
        (
          await invokeMiddleware(bridge.middleware, {
            method: "POST",
            url: "/",
            body: "{not-json",
          })
        ).status
      ).toBe(400);
      expect(
        (
          await invokeMiddleware(bridge.middleware, {
            method: "POST",
            url: "/",
            body: JSON.stringify({ cmd: "invalid" }),
          })
        ).status
      ).toBe(400);
      expect(
        (await invokeMiddleware(bridge.middleware, { method: "OPTIONS", url: "/" })).status
      ).toBe(204);
      expect(
        (await invokeMiddleware(bridge.middleware, { method: "PUT", url: "/" })).status
      ).toBe(405);
    } finally {
      bridge.dispose();
    }
  });
});
