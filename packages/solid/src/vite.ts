import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin, ResolvedConfig, ViteDevServer } from "vite";
import { LOOM_SCHEMA_VERSION } from "@loom-ui/core";
import { analyzeSolidSource, formatSolidDiagnostic } from "./analyzer.js";

export type LoomSolidInspectCommand =
  | "status"
  | "graph"
  | "slice"
  | "explain"
  | "trace"
  | "diagnostics";

const VALID_INSPECT_COMMANDS = new Set<string>([
  "status",
  "graph",
  "slice",
  "explain",
  "trace",
  "diagnostics",
]);

export interface LoomSolidInspectRequestPayload {
  cmd: LoomSolidInspectCommand;
  params?: Record<string, unknown>;
}

export interface LoomSolidInspectWsRequest {
  id: string;
  cmd: Exclude<LoomSolidInspectCommand, "status">;
  params: Record<string, unknown>;
}

export interface LoomSolidInspectWsResponse {
  id: string;
  ok: boolean;
  data?: unknown;
  error?: string;
}

export interface LoomSolidInspectStatusData {
  schemaVersion: typeof LOOM_SCHEMA_VERSION;
  command: "status";
  bridge: "vite-hmr";
  dev: true;
  connectedClients: number;
  pendingRequests: number;
  timeoutMs: number;
}

export interface LoomSolidInspectBridgeSuccess<T = unknown> {
  schemaVersion: typeof LOOM_SCHEMA_VERSION;
  ok: true;
  data: T;
}

export interface LoomSolidInspectBridgeError {
  schemaVersion: typeof LOOM_SCHEMA_VERSION;
  ok: false;
  error: {
    code:
      | "LOOM_INSPECT_BAD_REQUEST"
      | "LOOM_INSPECT_METHOD_NOT_ALLOWED"
      | "LOOM_INSPECT_TIMEOUT"
      | "LOOM_INSPECT_CLIENT_ERROR";
    message: string;
  };
}

export type LoomSolidInspectBridgeResponse<T = unknown> =
  | LoomSolidInspectBridgeSuccess<T>
  | LoomSolidInspectBridgeError;

export interface LoomSolidVitePluginOptions {
  /** Override dev instrumentation mode. Defaults to Vite `command === "serve"`. */
  dev?: boolean;
  /** Emit source maps when dev instrumentation modifies code. Defaults to `true`. */
  sourceMaps?: boolean;
  /** File pattern to analyze/instrument. Defaults to `/\.[jt]sx$/`. */
  include?: RegExp;
  /** File pattern to skip. Defaults to `/node_modules/`. */
  exclude?: RegExp;
  /** Override root directory for deterministic `compilerId` paths. Defaults to Vite `config.root`. */
  rootDir?: string;
  /** Fail transform on `error`-severity `LOOM_SOLID_*` diagnostics. Defaults to `true`. */
  failOnError?: boolean;
  /** Timeout (ms) waiting for a connected browser client to answer `/__loom_inspect`. Default `5000`. */
  inspectTimeoutMs?: number;
  /** Enable `/__loom_inspect` dev middleware during `vite serve`. Defaults to `true` (always disabled in production builds). */
  inspectBridge?: boolean;
}

export interface SolidInspectWsLike {
  send(event: string, payload?: unknown): void;
  on(event: string, listener: (payload: unknown, client?: unknown) => void): void;
  off?: (event: string, listener: (payload: unknown, client?: unknown) => void) => void;
  clients?: { readonly size: number };
}

interface PendingInspectRequest {
  resolve: (response: LoomSolidInspectWsResponse) => void;
  timer: ReturnType<typeof setTimeout>;
}

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB
const DEFAULT_INSPECT_TIMEOUT_MS = 5000;
const MAX_INSPECT_TIMEOUT_MS = 30_000;

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: LoomSolidInspectBridgeResponse
): void {
  const payload = JSON.stringify(body);
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(new Error("Request body exceeded maximum allowed size."));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(
          new Error(
            `Invalid JSON request body: ${err instanceof Error ? err.message : String(err)}`
          )
        );
      }
    });

    req.on("error", (err) => {
      reject(err);
    });
  });
}

function parseQueryRequest(rawUrl: string | undefined): {
  cmd?: unknown;
  params: Record<string, unknown>;
} {
  const parsed = new URL(rawUrl ?? "/", "http://localhost");
  const cmd = parsed.searchParams.get("cmd") ?? undefined;
  const params: Record<string, unknown> = {};

  for (const [key, value] of parsed.searchParams.entries()) {
    if (key === "cmd") continue;
    if (value === "true") {
      params[key] = true;
    } else if (value === "false") {
      params[key] = false;
    } else if (/^-?\d+$/.test(value)) {
      params[key] = Number(value);
    } else {
      params[key] = value;
    }
  }
  return { cmd, params };
}

export interface LoomSolidInspectBridgeHandle {
  middleware: (req: IncomingMessage, res: ServerResponse) => void;
  dispose: () => void;
}

/**
 * Creates the dev-only `/__loom_inspect` Connect/HTTP middleware bridging
 * HTTP JSON queries to connected SolidJS browser clients over Vite's HMR WebSocket
 * (`loom:inspect:req` / `loom:inspect:res`).
 */
export function createLoomSolidInspectBridge(
  ws: SolidInspectWsLike,
  options?: { timeoutMs?: number }
): LoomSolidInspectBridgeHandle {
  const defaultTimeoutMs =
    options?.timeoutMs && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_INSPECT_TIMEOUT_MS;

  let reqSeq = 0;
  const pending = new Map<string, PendingInspectRequest>();

  const onWsResponse = (rawPayload: unknown): void => {
    if (!rawPayload || typeof rawPayload !== "object") {
      return;
    }
    const payload = rawPayload as Partial<LoomSolidInspectWsResponse>;
    if (typeof payload.id !== "string") {
      return;
    }
    const entry = pending.get(payload.id);
    if (!entry) {
      return;
    }
    clearTimeout(entry.timer);
    pending.delete(payload.id);
    entry.resolve({
      id: payload.id,
      ok: Boolean(payload.ok),
      ...(payload.data !== undefined ? { data: payload.data } : {}),
      ...(payload.error !== undefined ? { error: String(payload.error) } : {}),
    });
  };

  ws.on("loom:inspect:res", onWsResponse);

  const dispose = (): void => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
    }
    ws.off?.("loom:inspect:res", onWsResponse);
  };

  const handleRequest = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    const method = (req.method ?? "GET").toUpperCase();

    if (method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (method !== "GET" && method !== "POST") {
      sendJson(res, 405, {
        schemaVersion: LOOM_SCHEMA_VERSION,
        ok: false,
        error: {
          code: "LOOM_INSPECT_METHOD_NOT_ALLOWED",
          message: `Method '${method}' is not allowed on /__loom_inspect; use GET or POST.`,
        },
      });
      return;
    }

    let cmd: unknown;
    let params: Record<string, unknown> = {};

    if (method === "GET") {
      const parsed = parseQueryRequest(req.url);
      cmd = parsed.cmd;
      params = parsed.params;
    } else {
      try {
        const body = await readJsonBody(req);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          sendJson(res, 400, {
            schemaVersion: LOOM_SCHEMA_VERSION,
            ok: false,
            error: {
              code: "LOOM_INSPECT_BAD_REQUEST",
              message: "Request body must be a JSON object with a 'cmd' field.",
            },
          });
          return;
        }
        const record = body as Record<string, unknown>;
        cmd = record.cmd;
        if (
          record.params !== undefined &&
          record.params !== null &&
          typeof record.params === "object" &&
          !Array.isArray(record.params)
        ) {
          params = record.params as Record<string, unknown>;
        }
      } catch (err) {
        sendJson(res, 400, {
          schemaVersion: LOOM_SCHEMA_VERSION,
          ok: false,
          error: {
            code: "LOOM_INSPECT_BAD_REQUEST",
            message: err instanceof Error ? err.message : String(err),
          },
        });
        return;
      }
    }

    if (typeof cmd !== "string" || !VALID_INSPECT_COMMANDS.has(cmd)) {
      sendJson(res, 400, {
        schemaVersion: LOOM_SCHEMA_VERSION,
        ok: false,
        error: {
          code: "LOOM_INSPECT_BAD_REQUEST",
          message: `Invalid or missing inspect command '${String(cmd ?? "")}'. Expected one of: status, graph, slice, explain, trace, diagnostics.`,
        },
      });
      return;
    }

    const inspectCmd = cmd as LoomSolidInspectCommand;

    if (inspectCmd === "status") {
      const statusData: LoomSolidInspectStatusData = {
        schemaVersion: LOOM_SCHEMA_VERSION,
        command: "status",
        bridge: "vite-hmr",
        dev: true,
        connectedClients: ws.clients?.size ?? 0,
        pendingRequests: pending.size,
        timeoutMs: defaultTimeoutMs,
      };
      sendJson(res, 200, {
        schemaVersion: LOOM_SCHEMA_VERSION,
        ok: true,
        data: statusData,
      });
      return;
    }

    const requestedTimeout =
      typeof params.timeoutMs === "number" &&
      Number.isFinite(params.timeoutMs) &&
      params.timeoutMs > 0
        ? Math.min(params.timeoutMs, MAX_INSPECT_TIMEOUT_MS)
        : defaultTimeoutMs;

    const id = `loom_inspect_${++reqSeq}_${Date.now()}`;

    const wsResponse = await new Promise<LoomSolidInspectWsResponse | null>((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve(null);
      }, requestedTimeout);

      pending.set(id, { resolve, timer });

      const wsReq: LoomSolidInspectWsRequest = {
        id,
        cmd: inspectCmd,
        params,
      };
      ws.send("loom:inspect:req", wsReq);
    });

    if (wsResponse === null) {
      sendJson(res, 504, {
        schemaVersion: LOOM_SCHEMA_VERSION,
        ok: false,
        error: {
          code: "LOOM_INSPECT_TIMEOUT",
          message: `No connected Solid browser client responded to '${inspectCmd}' within ${requestedTimeout}ms (connected HMR clients: ${ws.clients?.size ?? 0}). Ensure the app is open in a browser with connectSolidViteInspector({ hot: import.meta.hot }) attached.`,
        },
      });
      return;
    }

    if (!wsResponse.ok) {
      sendJson(res, 500, {
        schemaVersion: LOOM_SCHEMA_VERSION,
        ok: false,
        error: {
          code: "LOOM_INSPECT_CLIENT_ERROR",
          message:
            wsResponse.error ??
            `Browser inspector failed while handling '${inspectCmd}'.`,
        },
      });
      return;
    }

    sendJson(res, 200, {
      schemaVersion: LOOM_SCHEMA_VERSION,
      ok: true,
      data: wsResponse.data,
    });
  };

  const middleware = (req: IncomingMessage, res: ServerResponse): void => {
    void handleRequest(req, res);
  };

  return { middleware, dispose };
}

/**
 * Vite plugin for `@loom-ui/solid`.
 *
 * - Runs with `enforce: "pre"` BEFORE `vite-plugin-solid` so Solid's own JSX-to-DOM
 *   compiler handles JSX lowering untouched.
 * - Surfaces `LOOM_SOLID_*` static diagnostics (errors via `this.error` when `failOnError !== false`,
 *   warnings via `this.warn`).
 * - Injects `define: { __LOOM_DEV__ }` automatically (`command === "serve"` by default).
 * - In dev mode, optionally injects deterministic dev metadata (`compilerId`, `location`, `name`)
 *   into `@loom-ui/solid` primitive calls and registers `/__loom_inspect` HTTP<->HMR bridge.
 * - In production mode (`dev === false`), returns `null` from `transform` (ZERO code injection,
 *   ZERO `@loom-ui/inspect` imports, and NO `/__loom_inspect` middleware).
 */
export function loomSolidPlugin(options: LoomSolidVitePluginOptions = {}): Plugin {
  const include = options.include ?? /\.[jt]sx$/;
  const exclude = options.exclude ?? /node_modules/;
  const sourceMaps = options.sourceMaps !== false;
  const failOnError = options.failOnError !== false;

  let command: "serve" | "build" = "serve";
  let isDev = options.dev ?? true;
  let rootDir: string | undefined = options.rootDir;

  return {
    name: "loom-solid",
    enforce: "pre",

    config(_userConfig, env) {
      const resolvedDev = options.dev ?? env.command === "serve";
      return {
        define: {
          __LOOM_DEV__: JSON.stringify(resolvedDev),
        },
      };
    },

    configResolved(config: ResolvedConfig) {
      command = config.command;
      isDev = options.dev ?? command === "serve";
      rootDir = options.rootDir ?? config.root;
    },

    transform(code, id) {
      const cleanId = id.split("?")[0] ?? id;
      if (cleanId.startsWith("\0")) {
        return null;
      }
      if (exclude.test(cleanId) || !include.test(cleanId)) {
        return null;
      }

      const result = analyzeSolidSource(code, {
        filename: cleanId,
        ...(rootDir !== undefined ? { rootDir } : {}),
        instrument: isDev,
        sourceMaps,
      });

      const errors = result.diagnostics.filter((d) => d.severity === "error");
      const warnings = result.diagnostics.filter((d) => d.severity === "warning");

      for (const warn of warnings) {
        this.warn(
          formatSolidDiagnostic(warn),
          warn.location
            ? { line: warn.location.line, column: warn.location.column - 1 }
            : undefined
        );
      }

      if (errors.length > 0) {
        if (failOnError) {
          const primary = errors[0]!;
          const combinedMessage = errors.map(formatSolidDiagnostic).join("\n\n");
          this.error(
            combinedMessage,
            primary.location
              ? { line: primary.location.line, column: primary.location.column - 1 }
              : undefined
          );
        } else {
          for (const err of errors) {
            this.warn(
              formatSolidDiagnostic(err),
              err.location
                ? { line: err.location.line, column: err.location.column - 1 }
                : undefined
            );
          }
        }
      }

      // Production mode: NEVER inject or rewrite code
      if (!isDev) {
        return null;
      }

      // Dev mode: only return transformed output when metadata was actually injected
      if (result.code === code && result.map === null) {
        return null;
      }

      return {
        code: result.code,
        map: result.map as never,
      };
    },

    configureServer(server: ViteDevServer) {
      // Strictly dev-only: never register in production builds, when dev === false, or when disabled
      if (!isDev || command !== "serve" || options.inspectBridge === false) {
        return;
      }

      const bridge = createLoomSolidInspectBridge(
        server.ws as unknown as SolidInspectWsLike,
        {
          ...(options.inspectTimeoutMs !== undefined
            ? { timeoutMs: options.inspectTimeoutMs }
            : {}),
        }
      );

      server.middlewares.use("/__loom_inspect", bridge.middleware);
      server.httpServer?.once("close", () => {
        bridge.dispose();
      });
    },
  };
}

export default loomSolidPlugin;
