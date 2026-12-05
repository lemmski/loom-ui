#!/usr/bin/env node
/**
 * `loom-inspect` CLI — Offline static compiler checking and live dev-server inspection.
 *
 * Commands:
 *   loom-inspect check <paths...> [--framework loom|solid|auto] [--json] [--root <dir>]
 *   loom-inspect live --server <url> status [--json]
 *   loom-inspect live --server <url> graph [--include-disposed] [--json]
 *   loom-inspect live --server <url> slice --node <id> [--direction upstream|downstream|both] [--depth <N>] [--json]
 *   loom-inspect live --server <url> explain --node <id> [--event <seq>] [--json]
 *   loom-inspect live --server <url> trace [--limit <N>] [--since <seq>] [--json]
 *   loom-inspect live --server <url> diagnostics [--json]
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LOOM_INSPECT_SCHEMA_VERSION,
  type CausalSliceReport,
  type DiagnosticsReport,
  type ExplainReport,
  type GraphSnapshot,
  type InspectCommand,
  type InspectorStatusReport,
  type InspectRequest,
  type SliceDirection,
  type StaticCheckFramework,
  type StaticCheckReport,
  type TraceReport,
} from "./schemas.js";
import { detectFileFramework, runStaticCheck } from "./static-check.js";

export interface CliIO {
  stdout(line: string): void;
  stderr(line: string): void;
  cwd?: string;
  fetchImpl?: typeof fetch;
}

const DEFAULT_IO: CliIO = {
  stdout(line: string): void {
    process.stdout.write(`${line}\n`);
  },
  stderr(line: string): void {
    process.stderr.write(`${line}\n`);
  },
};

const USAGE_TEXT = `loom-inspect (schemaVersion ${LOOM_INSPECT_SCHEMA_VERSION})

Usage:
  loom-inspect check <paths...> [--framework loom|solid|auto] [--json] [--root <dir>]
  loom-inspect live --server <url> status [--json]
  loom-inspect live --server <url> graph [--include-disposed] [--json]
  loom-inspect live --server <url> slice --node <id> [--direction upstream|downstream|both] [--depth <N>] [--json]
  loom-inspect live --server <url> explain --node <id> [--event <seq>] [--json]
  loom-inspect live --server <url> trace [--limit <N>] [--since <seq>] [--json]
  loom-inspect live --server <url> diagnostics [--json]`;

interface ParsedTokens {
  positionals: string[];
  flags: Map<string, string | boolean>;
}

const VALUE_FLAGS = new Set([
  "root",
  "framework",
  "server",
  "node",
  "direction",
  "depth",
  "event",
  "limit",
  "since",
  "since-seq",
]);

function parseTokens(argv: readonly string[]): ParsedTokens {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--") {
      for (let j = i + 1; j < argv.length; j++) {
        positionals.push(argv[j]!);
      }
      break;
    }

    if (token.startsWith("--")) {
      const body = token.slice(2);
      const eqIdx = body.indexOf("=");
      if (eqIdx !== -1) {
        const key = body.slice(0, eqIdx);
        const value = body.slice(eqIdx + 1);
        flags.set(key, value);
      } else if (VALUE_FLAGS.has(body)) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("--")) {
          throw new Error(`Flag --${body} requires a value.`);
        }
        flags.set(body, next);
        i += 1;
      } else {
        flags.set(body, true);
      }
      continue;
    }

    if (token === "-h") {
      flags.set("help", true);
      continue;
    }
    if (token === "-v") {
      flags.set("version", true);
      continue;
    }

    positionals.push(token);
  }

  return { positionals, flags };
}

function getStringFlag(flags: Map<string, string | boolean>, name: string): string | undefined {
  const val = flags.get(name);
  return typeof val === "string" ? val : undefined;
}

function getBooleanFlag(flags: Map<string, string | boolean>, name: string): boolean {
  const val = flags.get(name);
  if (val === true) return true;
  if (typeof val === "string") {
    return val === "true" || val === "1";
  }
  return false;
}

function parseIntFlag(
  flags: Map<string, string | boolean>,
  name: string,
  minValue: number
): number | undefined {
  const raw = getStringFlag(flags, name);
  if (raw === undefined) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < minValue) {
    throw new Error(`Flag --${name} must be an integer >= ${minValue}, received "${raw}".`);
  }
  return parsed;
}

export function normalizeInspectEndpoint(serverUrl: string): string {
  const trimmed = serverUrl.trim().replace(/\/+$/, "");
  if (trimmed.length === 0) {
    throw new Error("Flag --server must be a non-empty URL (e.g. http://localhost:5173).");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid --server URL: "${serverUrl}". Expected http://... or https://...`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported --server protocol "${parsed.protocol}". Expected http: or https:.`);
  }
  if (parsed.pathname.endsWith("/__loom_inspect")) {
    return parsed.toString();
  }
  const basePath = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = `${basePath}/__loom_inspect`;
  return parsed.toString();
}

export function formatStaticCheckHuman(report: StaticCheckReport): string {
  const lines: string[] = [];
  const fwPart = report.framework ? `, framework=${report.framework}` : "";
  lines.push(
    `Loom static check (schema ${report.schemaVersion}${fwPart}): checked ${report.filesChecked} file(s) — ${report.summary.errors} error(s), ${report.summary.warnings} warning(s), ${report.summary.info} info; ${report.bindings.length} binding(s), ${report.templates.length} template(s).`
  );
  for (const diag of report.diagnostics) {
    const loc = diag.location
      ? `${diag.location.file}:${diag.location.line}:${diag.location.column}`
      : "<unknown>";
    lines.push(`  [${diag.severity.toUpperCase()}] ${diag.code} at ${loc}: ${diag.message}`);
    if (diag.suggestion) {
      lines.push(`    Suggestion: ${diag.suggestion}`);
    }
  }
  return lines.join("\n");
}

function formatStatusHuman(data: Record<string, unknown>): string {
  const lines: string[] = [];
  lines.push(`Loom Inspector Status (schema ${String(data["schemaVersion"] ?? LOOM_INSPECT_SCHEMA_VERSION)})`);
  if (typeof data["bridge"] === "string") {
    lines.push(
      `  bridge: ${data["bridge"]}, dev: ${String(data["dev"] ?? true)}, connectedClients: ${String(data["connectedClients"] ?? 0)}, pendingRequests: ${String(data["pendingRequests"] ?? 0)}`
    );
  }
  if (typeof data["attached"] === "boolean") {
    lines.push(
      `  attached: ${data["attached"]}, captureValues: ${String(data["captureValues"])}, maxTraceEvents: ${String(data["maxTraceEvents"])}, totalEvents: ${String(data["totalEvents"])}, droppedEvents: ${String(data["droppedEvents"])}, diagnostics: ${String(data["diagnosticCount"])}`
    );
  }
  const stats = data["stats"] as Record<string, unknown> | undefined;
  if (stats && typeof stats === "object") {
    lines.push(
      `  stats: owners=${String(stats["activeOwners"] ?? 0)}, signals=${String(stats["activeSignals"] ?? 0)}, computeds=${String(stats["activeComputeds"] ?? 0)}, effects=${String(stats["activeEffects"] ?? 0)}, subscriptions=${String(stats["activeSubscriptions"] ?? 0)}, resources=${String(stats["activeResources"] ?? 0)}`
    );
  }
  return lines.join("\n");
}

function formatGraphHuman(report: GraphSnapshot): string {
  const lines: string[] = [];
  lines.push(
    `Loom Graph (schema ${report.schemaVersion}): ${report.nodes.length} node(s), ${report.edges.length} edge(s)`
  );
  lines.push(
    `  stats: owners=${report.stats.activeOwners}, signals=${report.stats.activeSignals}, computeds=${report.stats.activeComputeds}, effects=${report.stats.activeEffects}, subscriptions=${report.stats.activeSubscriptions}, resources=${report.stats.activeResources}`
  );
  for (const node of report.nodes) {
    const namePart = node.name ? ` "${node.name}"` : "";
    const cidPart = node.compilerId ? ` [${node.compilerId}]` : "";
    const statusPart = node.status !== "active" ? ` (${node.status})` : "";
    lines.push(`  - ${node.runtimeId} <${node.kind}>${namePart}${cidPart}${statusPart}`);
  }
  for (const edge of report.edges) {
    lines.push(`  * ${edge.from} --${edge.kind}--> ${edge.to}`);
  }
  return lines.join("\n");
}

function formatSliceHuman(report: CausalSliceReport): string {
  const lines: string[] = [];
  lines.push(
    `Loom Causal Slice (schema ${report.schemaVersion}): target="${report.target}" (resolved: ${report.resolvedTargets.join(", ") || "none"}), direction=${report.direction}, depth=${report.depth}`
  );
  lines.push(`  ${report.nodes.length} node(s), ${report.edges.length} edge(s)`);
  for (const node of report.nodes) {
    const namePart = node.name ? ` "${node.name}"` : "";
    const cidPart = node.compilerId ? ` [${node.compilerId}]` : "";
    lines.push(`  - ${node.runtimeId} <${node.kind}>${namePart}${cidPart}`);
  }
  for (const edge of report.edges) {
    lines.push(`  * ${edge.from} --${edge.kind}--> ${edge.to}`);
  }
  return lines.join("\n");
}

function formatExplainHuman(report: ExplainReport): string {
  const lines: string[] = [];
  lines.push(`Loom Explain (schema ${report.schemaVersion}): ${report.summary}`);
  lines.push(
    `  origin: [${report.origin.kind}] ${report.origin.label}${report.origin.eventSeq !== null ? ` (seq #${report.origin.eventSeq})` : ""}`
  );
  if (report.chain.length > 0) {
    lines.push(`  causal chain (${report.chain.length} step(s)):`);
    for (const step of report.chain) {
      const outcomePart = step.outcome ? ` [${step.outcome}]` : "";
      lines.push(`    #${step.seq} ${step.kind}${outcomePart}: ${step.detail}`);
    }
  }
  if (report.unknownReasons && report.unknownReasons.length > 0) {
    lines.push("  unknown reasons:");
    for (const reason of report.unknownReasons) {
      lines.push(`    - ${reason}`);
    }
  }
  return lines.join("\n");
}

function formatTraceHuman(report: TraceReport): string {
  const lines: string[] = [];
  lines.push(
    `Loom Trace (schema ${report.schemaVersion}): ${report.events.length} returned, ${report.totalEvents} total, ${report.droppedEvents} dropped (max=${report.maxTraceEvents}, captureValues=${report.captureValues})`
  );
  for (const ev of report.events) {
    const nodePart = ev.nodeId ? ` ${ev.nodeId}${ev.nodeName ? `(${ev.nodeName})` : ""}` : "";
    const valPart =
      ev.valuePreview !== undefined
        ? ` = ${ev.valuePreview}`
        : ev.valueType !== undefined
          ? ` (${ev.valueType})`
          : "";
    const cutoffPart = ev.earlyCutoff ? " [early-cutoff]" : "";
    lines.push(`  #${ev.seq} ${ev.kind}${nodePart}${valPart}${cutoffPart}`);
  }
  return lines.join("\n");
}

function formatDiagnosticsHuman(report: DiagnosticsReport): string {
  const lines: string[] = [];
  lines.push(
    `Loom Runtime Diagnostics (schema ${report.schemaVersion}): ${report.diagnostics.length} diagnostic(s)`
  );
  for (const diag of report.diagnostics) {
    lines.push(`  [${diag.severity.toUpperCase()}] ${diag.code}: ${diag.message}`);
    if (diag.suggestion) {
      lines.push(`    Suggestion: ${diag.suggestion}`);
    }
  }
  return lines.join("\n");
}

export function formatLiveReportHuman(cmd: InspectCommand, data: unknown): string {
  if (data === null || typeof data !== "object") {
    return String(data);
  }
  switch (cmd) {
    case "status":
      return formatStatusHuman(data as Record<string, unknown>);
    case "graph":
      return formatGraphHuman(data as GraphSnapshot);
    case "slice":
      return formatSliceHuman(data as CausalSliceReport);
    case "explain":
      return formatExplainHuman(data as ExplainReport);
    case "trace":
      return formatTraceHuman(data as TraceReport);
    case "diagnostics":
      return formatDiagnosticsHuman(data as DiagnosticsReport);
  }
}

function extractBridgeErrorMessage(payload: unknown, fallbackStatus?: number): { code: string; message: string } {
  if (payload !== null && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    const err = obj["error"];
    if (typeof err === "string" && err.length > 0) {
      return { code: "LOOM_INSPECT_BRIDGE_ERROR", message: err };
    }
    if (err !== null && typeof err === "object") {
      const errObj = err as Record<string, unknown>;
      const code = typeof errObj["code"] === "string" ? errObj["code"] : "LOOM_INSPECT_BRIDGE_ERROR";
      const message =
        typeof errObj["message"] === "string"
          ? errObj["message"]
          : JSON.stringify(errObj);
      return { code, message };
    }
  }
  return {
    code: "LOOM_INSPECT_HTTP_ERROR",
    message:
      fallbackStatus !== undefined
        ? `Inspect bridge returned HTTP ${fallbackStatus}.`
        : "Inspect bridge returned an unexpected error response.",
  };
}

function emitError(io: CliIO, asJson: boolean, code: string, message: string): void {
  if (asJson) {
    io.stderr(
      JSON.stringify(
        {
          schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
          ok: false,
          error: { code, message },
        },
        null,
        2
      )
    );
  } else {
    io.stderr(`Error [${code}]: ${message}`);
  }
}

async function executeLiveCommand(
  subcommand: string | undefined,
  flags: Map<string, string | boolean>,
  io: CliIO
): Promise<number> {
  const asJson = getBooleanFlag(flags, "json");
  const server = getStringFlag(flags, "server");

  if (!server) {
    emitError(
      io,
      asJson,
      "LOOM_INSPECT_MISSING_SERVER",
      "Missing required --server <url> option (e.g. loom-inspect live --server http://localhost:5173 status)."
    );
    return 1;
  }

  let endpoint: string;
  try {
    endpoint = normalizeInspectEndpoint(server);
  } catch (err) {
    emitError(
      io,
      asJson,
      "LOOM_INSPECT_INVALID_SERVER",
      err instanceof Error ? err.message : String(err)
    );
    return 1;
  }

  const validSubcommands = new Set<InspectCommand>([
    "status",
    "graph",
    "slice",
    "explain",
    "trace",
    "diagnostics",
  ]);
  if (!subcommand || !validSubcommands.has(subcommand as InspectCommand)) {
    emitError(
      io,
      asJson,
      "LOOM_INSPECT_INVALID_COMMAND",
      `Unknown live command "${subcommand ?? ""}". Expected one of: status, graph, slice, explain, trace, diagnostics.`
    );
    return 1;
  }

  const cmd = subcommand as InspectCommand;
  const params: Record<string, unknown> = {};

  try {
    switch (cmd) {
      case "status":
      case "diagnostics":
        break;

      case "graph": {
        if (getBooleanFlag(flags, "include-disposed")) {
          params["includeDisposed"] = true;
        }
        break;
      }

      case "slice": {
        const node = getStringFlag(flags, "node");
        if (!node) {
          throw new Error('The "slice" command requires --node <id>.');
        }
        params["node"] = node;
        const direction = getStringFlag(flags, "direction");
        if (direction !== undefined) {
          if (direction !== "upstream" && direction !== "downstream" && direction !== "both") {
            throw new Error(
              `Invalid --direction "${direction}". Expected "upstream", "downstream", or "both".`
            );
          }
          params["direction"] = direction satisfies SliceDirection;
        }
        const depth = parseIntFlag(flags, "depth", 0);
        if (depth !== undefined) {
          params["depth"] = depth;
        }
        if (getBooleanFlag(flags, "include-disposed")) {
          params["includeDisposed"] = true;
        }
        break;
      }

      case "explain": {
        const node = getStringFlag(flags, "node");
        if (!node) {
          throw new Error('The "explain" command requires --node <id>.');
        }
        params["node"] = node;
        const event = parseIntFlag(flags, "event", 1);
        if (event !== undefined) {
          params["event"] = event;
        }
        break;
      }

      case "trace": {
        const limit = parseIntFlag(flags, "limit", 0);
        if (limit !== undefined) {
          params["limit"] = limit;
        }
        const sinceSeq = parseIntFlag(flags, "since", 0) ?? parseIntFlag(flags, "since-seq", 0);
        if (sinceSeq !== undefined) {
          params["sinceSeq"] = sinceSeq;
        }
        break;
      }
    }
  } catch (err) {
    emitError(
      io,
      asJson,
      "LOOM_INSPECT_INVALID_ARGS",
      err instanceof Error ? err.message : String(err)
    );
    return 1;
  }

  const requestBody: InspectRequest = { cmd, params };
  const fetchFn = io.fetchImpl ?? globalThis.fetch;

  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(requestBody),
    });
  } catch (err) {
    const baseDetail = err instanceof Error ? err.message : String(err);
    const cause = err instanceof Error ? (err as { cause?: unknown }).cause : undefined;
    const causeDetail =
      cause instanceof Error
        ? cause.message
        : typeof cause === "string"
          ? cause
          : undefined;
    const detail = causeDetail && !baseDetail.includes(causeDetail)
      ? `${baseDetail} (${causeDetail})`
      : baseDetail;
    emitError(
      io,
      asJson,
      "LOOM_INSPECT_TRANSPORT_ERROR",
      `Failed to connect to Loom dev inspect bridge at ${endpoint}: ${detail}. Ensure your Vite dev server is running with loomPlugin() and a browser client is connected via @loom-ui/inspect/browser.`
    );
    return 1;
  }

  let parsedBody: unknown;
  try {
    const text = await response.text();
    parsedBody = text.length > 0 ? JSON.parse(text) : null;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    emitError(
      io,
      asJson,
      "LOOM_INSPECT_INVALID_RESPONSE",
      `Inspect bridge at ${endpoint} returned non-JSON response (HTTP ${response.status}): ${detail}`
    );
    return 1;
  }

  const bodyObj =
    parsedBody !== null && typeof parsedBody === "object"
      ? (parsedBody as Record<string, unknown>)
      : null;

  if (!response.ok || bodyObj?.["ok"] === false) {
    const { code, message } = extractBridgeErrorMessage(parsedBody, response.status);
    emitError(io, asJson, code, message);
    return 1;
  }

  // Unwrap Vite bridge envelope `{ schemaVersion, ok: true, data }` or accept direct report payload
  const data =
    bodyObj !== null && bodyObj["ok"] === true && "data" in bodyObj
      ? bodyObj["data"]
      : parsedBody;

  if (asJson) {
    io.stdout(JSON.stringify(data, null, 2));
  } else {
    io.stdout(formatLiveReportHuman(cmd, data));
  }
  return 0;
}

/**
 * Programmatic CLI entrypoint for `loom-inspect`. Returns process exit code (`0` or `1`).
 */
export async function runCli(argv: readonly string[], io: CliIO = DEFAULT_IO): Promise<number> {
  let parsed: ParsedTokens;
  try {
    parsed = parseTokens(argv);
  } catch (err) {
    emitError(
      io,
      argv.includes("--json"),
      "LOOM_INSPECT_INVALID_ARGS",
      err instanceof Error ? err.message : String(err)
    );
    return 1;
  }

  const { positionals, flags } = parsed;
  const asJson = getBooleanFlag(flags, "json");

  if (getBooleanFlag(flags, "version")) {
    io.stdout(LOOM_INSPECT_SCHEMA_VERSION);
    return 0;
  }

  if (getBooleanFlag(flags, "help") || positionals.length === 0) {
    io.stdout(USAGE_TEXT);
    return positionals.length === 0 && !getBooleanFlag(flags, "help") ? 1 : 0;
  }

  const topCommand = positionals[0];

  if (topCommand === "check") {
    const targetPaths = positionals.slice(1);
    if (targetPaths.length === 0) {
      emitError(
        io,
        asJson,
        "LOOM_INSPECT_MISSING_PATHS",
        "The \"check\" command requires one or more file or directory paths (e.g. loom-inspect check src --json)."
      );
      return 1;
    }

    const rootDir = getStringFlag(flags, "root");
    const rawFramework = getStringFlag(flags, "framework");
    let framework: StaticCheckFramework = "loom";
    if (rawFramework !== undefined) {
      if (rawFramework !== "loom" && rawFramework !== "solid" && rawFramework !== "auto") {
        emitError(
          io,
          asJson,
          "LOOM_INSPECT_INVALID_ARGS",
          `Invalid --framework "${rawFramework}". Expected "loom", "solid", or "auto".`
        );
        return 1;
      }
      framework = rawFramework;
    }

    try {
      const report = runStaticCheck(targetPaths, {
        framework,
        ...(rootDir !== undefined ? { rootDir } : {}),
        ...(io.cwd !== undefined ? { cwd: io.cwd } : {}),
      });
      if (asJson) {
        io.stdout(JSON.stringify(report, null, 2));
      } else {
        io.stdout(formatStaticCheckHuman(report));
      }
      return report.summary.errors > 0 ? 1 : 0;
    } catch (err) {
      emitError(
        io,
        asJson,
        "LOOM_INSPECT_CHECK_ERROR",
        err instanceof Error ? err.message : String(err)
      );
      return 1;
    }
  }

  if (topCommand === "live") {
    return executeLiveCommand(positionals[1], flags, io);
  }

  emitError(
    io,
    asJson,
    "LOOM_INSPECT_UNKNOWN_COMMAND",
    `Unknown command "${topCommand ?? ""}". Expected "check" or "live".\n\n${USAGE_TEXT}`
  );
  return 1;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const currentFile = fs.realpathSync(fileURLToPath(import.meta.url));
    const entryFile = fs.realpathSync(path.resolve(entry));
    if (process.platform === "win32") {
      return currentFile.toLowerCase() === entryFile.toLowerCase();
    }
    return currentFile === entryFile;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}

export {
  collectSourceFiles,
  detectFileFramework,
  runStaticCheck,
  type StaticCheckOptions,
} from "./static-check.js";
export type { InspectorStatusReport, StaticCheckFramework };
