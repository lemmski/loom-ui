import path from "node:path";
import type * as t from "@babel/types";
import {
  LOOM_SCHEMA_VERSION,
  type DiagnosticSeverity,
  type LoomCompileCode,
  type LoomDiagnostic,
  type SourceLocation,
} from "@loom-ui/core";

/**
 * Computes a deterministic POSIX-style path relative to `rootDir` when available,
 * used in `compilerId`s and diagnostic locations.
 */
export function toPosixRelativePath(filename: string, rootDir?: string): string {
  let result: string;
  if (rootDir) {
    const resolvedRoot = path.resolve(rootDir);
    const resolvedFile = path.isAbsolute(filename)
      ? path.resolve(filename)
      : path.resolve(resolvedRoot, filename);
    const rel = path.relative(resolvedRoot, resolvedFile);
    result = rel || path.basename(resolvedFile);
  } else {
    result = filename;
  }
  const posix = result.replace(/\\/g, "/").replace(/^\.\//, "");
  return posix || "<anonymous>";
}

/**
 * Converts a Babel AST `SourceLocation` (1-based line, 0-based column) into
 * Loom's canonical 1-based line & 1-based column `SourceLocation`.
 */
export function toSourceLocation(
  file: string,
  loc: t.SourceLocation | null | undefined
): SourceLocation {
  if (!loc) {
    return { file, line: 1, column: 1 };
  }
  return {
    file,
    line: loc.start.line,
    column: loc.start.column + 1,
    endLine: loc.end.line,
    endColumn: loc.end.column + 1,
  };
}

export function createCompileDiagnostic(
  code: LoomCompileCode,
  severity: DiagnosticSeverity,
  message: string,
  suggestion: string,
  options?: {
    location?: SourceLocation;
    relatedIds?: string[];
    details?: Record<string, unknown>;
  }
): LoomDiagnostic {
  const diag: LoomDiagnostic = {
    schemaVersion: LOOM_SCHEMA_VERSION,
    code,
    severity,
    phase: "compile",
    message,
    relatedIds: options?.relatedIds ? [...options.relatedIds] : [],
    suggestion,
  };
  if (options?.location !== undefined) {
    diag.location = options.location;
  }
  if (options?.details !== undefined) {
    diag.details = options.details;
  }
  return diag;
}

export function formatDiagnostic(diag: LoomDiagnostic): string {
  const loc = diag.location
    ? ` (${diag.location.file}:${diag.location.line}:${diag.location.column})`
    : "";
  return `[${diag.code}] ${diag.message}${loc}\nSuggestion: ${diag.suggestion}`;
}
