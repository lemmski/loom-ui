/**
 * Offline static compiler/analyzer checker for `loom-inspect check`.
 *
 * Node-only module: uses `node:fs`, `node:path`, `@loom-ui/compiler`, and `@loom-ui/solid/analyzer`.
 * Never imported by the browser-safe `@loom-ui/inspect`, `@loom-ui/inspect/browser`, or
 * `@loom-ui/inspect/solid` entrypoints.
 */

import fs from "node:fs";
import path from "node:path";
import type { LoomDiagnostic } from "@loom-ui/core";
import {
  compileLoom,
  type CompiledBindingRecord,
  type CompiledTemplateRecord,
} from "@loom-ui/compiler";
import {
  analyzeSolidSource,
  type SolidAnalyzedNodeRecord,
} from "@loom-ui/solid/analyzer";
import {
  LOOM_INSPECT_SCHEMA_VERSION,
  type StaticCheckFramework,
  type StaticCheckReport,
} from "./schemas.js";

const IGNORED_DIRS = new Set(["node_modules", "dist", ".git"]);
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".jsx"]);

const SOLID_IMPORT_FROM_RE =
  /(?:^|[\r\n;])\s*(?:import|export)\s+[^;]*?\bfrom\s*["'](?:solid-js(?:\/[^"']*)?|@loom-ui\/solid(?:\/[^"']*)?)["']/;
const SOLID_SIDE_EFFECT_IMPORT_RE =
  /(?:^|[\r\n;])\s*import\s*["'](?:solid-js(?:\/[^"']*)?|@loom-ui\/solid(?:\/[^"']*)?)["']/;
const SOLID_DYNAMIC_IMPORT_RE =
  /\bimport\s*\(\s*["'](?:solid-js(?:\/[^"']*)?|@loom-ui\/solid(?:\/[^"']*)?)["']\s*\)/;

function stripCommentsForImportScan(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\\])\/\/[^\r\n]*/g, "$1");
}

/**
 * Inspects a source file's imports to classify it as `"solid"` (imports from
 * `solid-js` or `@loom-ui/solid`) or `"loom"` otherwise.
 */
export function detectFileFramework(source: string): "loom" | "solid" {
  const cleaned = stripCommentsForImportScan(source);
  if (
    SOLID_IMPORT_FROM_RE.test(cleaned) ||
    SOLID_SIDE_EFFECT_IMPORT_RE.test(cleaned) ||
    SOLID_DYNAMIC_IMPORT_RE.test(cleaned)
  ) {
    return "solid";
  }
  return "loom";
}

function isCheckableSourceFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".d.ts") || lower.endsWith(".d.mts") || lower.endsWith(".d.cts")) {
    return false;
  }
  return SOURCE_EXTENSIONS.has(path.extname(lower));
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

/**
 * Recursively discovers `.ts`, `.tsx`, and `.jsx` files under `inputPaths`,
 * skipping `node_modules`, `dist`, `.git`, and `.d.ts` declaration files.
 */
export function collectSourceFiles(inputPaths: readonly string[], cwd: string = process.cwd()): string[] {
  const discovered = new Set<string>();

  const walk = (targetPath: string, isExplicitFile: boolean): void => {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(targetPath);
    } catch {
      throw new Error(`Path not found: ${targetPath}`);
    }

    if (stat.isFile()) {
      if (isExplicitFile || isCheckableSourceFile(targetPath)) {
        discovered.add(path.resolve(targetPath));
      }
      return;
    }

    if (stat.isDirectory()) {
      const entries = fs.readdirSync(targetPath, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name)) {
            continue;
          }
          walk(path.join(targetPath, entry.name), false);
        } else if (entry.isFile()) {
          const full = path.join(targetPath, entry.name);
          if (isCheckableSourceFile(full)) {
            discovered.add(path.resolve(full));
          }
        }
      }
    }
  };

  for (const rawPath of inputPaths) {
    const resolved = path.isAbsolute(rawPath) ? rawPath : path.resolve(cwd, rawPath);
    walk(resolved, true);
  }

  return [...discovered].sort((a, b) => toPosix(a).localeCompare(toPosix(b)));
}

export interface StaticCheckOptions {
  rootDir?: string;
  cwd?: string;
  /**
   * Static checker mode:
   * - `"loom"` (default): runs `@loom-ui/compiler` on all files (100% backwards-compatible).
   * - `"solid"`: runs `analyzeSolidSource` from `@loom-ui/solid/analyzer` on all files.
   * - `"auto"`: inspects each file's imports (`solid-js` or `@loom-ui/solid` -> Solid analyzer; otherwise Loom compiler).
   */
  framework?: StaticCheckFramework;
}

/**
 * Runs offline static checking across all discovered files in `inputPaths`
 * and returns a versioned `StaticCheckReport` (`schemaVersion: "1.0.0"`).
 */
export function runStaticCheck(
  inputPaths: readonly string[],
  options?: StaticCheckOptions
): StaticCheckReport {
  const cwd = options?.cwd ?? process.cwd();
  const rootDir = options?.rootDir
    ? path.resolve(cwd, options.rootDir)
    : cwd;
  const framework: StaticCheckFramework = options?.framework ?? "loom";

  const files = collectSourceFiles(inputPaths, cwd);
  const diagnostics: LoomDiagnostic[] = [];
  const bindings: Array<CompiledBindingRecord | SolidAnalyzedNodeRecord> = [];
  const templates: CompiledTemplateRecord[] = [];

  for (const filePath of files) {
    const source = fs.readFileSync(filePath, "utf8");
    const targetFramework: "loom" | "solid" =
      framework === "auto" ? detectFileFramework(source) : framework;

    if (targetFramework === "solid") {
      const result = analyzeSolidSource(source, {
        filename: filePath,
        rootDir,
        instrument: false,
        sourceMaps: false,
      });
      diagnostics.push(...result.diagnostics);
      bindings.push(...result.bindings);
    } else {
      const result = compileLoom(source, {
        filename: filePath,
        rootDir,
        dev: true,
        sourceMaps: false,
      });
      diagnostics.push(...result.diagnostics);
      bindings.push(...result.bindings);
      templates.push(...result.templates);
    }
  }

  let errors = 0;
  let warnings = 0;
  let info = 0;
  for (const diag of diagnostics) {
    if (diag.severity === "error") errors += 1;
    else if (diag.severity === "warning") warnings += 1;
    else info += 1;
  }

  return {
    schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
    command: "check",
    framework,
    filesChecked: files.length,
    summary: { errors, warnings, info },
    diagnostics,
    bindings,
    templates,
  };
}
