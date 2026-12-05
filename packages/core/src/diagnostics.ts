import type { DisposeFn } from "./types.js";

export const LOOM_SCHEMA_VERSION = "1.0.0" as const;

export type DiagnosticSeverity = "error" | "warning" | "info";
export type DiagnosticPhase = "compile" | "runtime";

export interface SourceLocation {
  file: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
}

export type LoomCompileCode =
  | "LOOM_COMPILE_PARSE_ERROR"
  | "LOOM_COMPILE_UNSUPPORTED_SPREAD"
  | "LOOM_COMPILE_RAW_HTML_FORBIDDEN"
  | "LOOM_COMPILE_FOR_MISSING_KEY"
  | "LOOM_COMPILE_INVALID_BINDING_TARGET"
  | "LOOM_COMPILE_CONFLICTING_BINDING"
  | "LOOM_COMPILE_NON_WRITABLE_BINDING"
  | "LOOM_COMPILE_TOP_LEVEL_GET"
  | "LOOM_COMPILE_UNSUPPORTED_SYNTAX";

export type LoomSolidCompileCode =
  | "LOOM_SOLID_PARSE_ERROR"
  | "LOOM_SOLID_DESTRUCTURED_PROPS"
  | "LOOM_SOLID_TOP_LEVEL_READ"
  | "LOOM_SOLID_RAW_HTML_FORBIDDEN"
  | "LOOM_SOLID_ARRAY_MAP_IN_JSX"
  | "LOOM_SOLID_WRITE_IN_MEMO"
  | "LOOM_SOLID_ASYNC_EFFECT"
  | "LOOM_SOLID_INVALID_BINDING_TARGET"
  | "LOOM_SOLID_CONFLICTING_BINDING"
  | "LOOM_SOLID_NON_WRITABLE_BINDING";

export type LoomRuntimeCode =
  | "LOOM_RUNTIME_WRITE_IN_COMPUTED"
  | "LOOM_RUNTIME_WRITE_IN_EFFECT"
  | "LOOM_RUNTIME_CYCLE"
  | "LOOM_RUNTIME_READONLY_BINDING"
  | "LOOM_RUNTIME_DUPLICATE_KEY"
  | "LOOM_RUNTIME_NO_OWNER"
  | "LOOM_RUNTIME_DISPOSED_OWNER"
  | "LOOM_RUNTIME_ASYNC_BATCH"
  | "LOOM_RUNTIME_EFFECT_ERROR"
  | "LOOM_RUNTIME_CLEANUP_ERROR";

export type LoomDiagnosticCode = LoomCompileCode | LoomSolidCompileCode | LoomRuntimeCode;

export interface LoomDiagnostic {
  schemaVersion: typeof LOOM_SCHEMA_VERSION;
  code: LoomDiagnosticCode;
  severity: DiagnosticSeverity;
  phase: DiagnosticPhase;
  message: string;
  location?: SourceLocation;
  relatedIds: string[];
  suggestion: string;
  details?: Record<string, unknown>;
}

export class LoomRuntimeError extends Error {
  override readonly name = "LoomRuntimeError";
  readonly code: LoomRuntimeCode;
  readonly diagnostic: LoomDiagnostic;

  constructor(diagnostic: LoomDiagnostic, options?: { cause?: unknown }) {
    super(`[${diagnostic.code}] ${diagnostic.message}`, options);
    this.code = diagnostic.code as LoomRuntimeCode;
    this.diagnostic = diagnostic;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export type RuntimeDiagnosticListener = (diagnostic: LoomDiagnostic) => void;

const diagnosticListeners = new Set<RuntimeDiagnosticListener>();
let devDiagnosticSink: RuntimeDiagnosticListener | null = null;

export function setDevDiagnosticSink(sink: RuntimeDiagnosticListener | null): void {
  devDiagnosticSink = sink;
}

export function onRuntimeDiagnostic(listener: RuntimeDiagnosticListener): DisposeFn {
  diagnosticListeners.add(listener);
  return () => {
    diagnosticListeners.delete(listener);
  };
}

export interface CreateDiagnosticOptions {
  location?: SourceLocation;
  relatedIds?: string[];
  details?: Record<string, unknown>;
}

export function createDiagnostic(
  code: LoomDiagnosticCode,
  severity: DiagnosticSeverity,
  phase: DiagnosticPhase,
  message: string,
  suggestion: string,
  options?: CreateDiagnosticOptions
): LoomDiagnostic {
  const diagnostic: LoomDiagnostic = {
    schemaVersion: LOOM_SCHEMA_VERSION,
    code,
    severity,
    phase,
    message,
    relatedIds: options?.relatedIds ? [...options.relatedIds] : [],
    suggestion,
  };
  if (options?.location !== undefined) {
    diagnostic.location = options.location;
  }
  if (options?.details !== undefined) {
    diagnostic.details = options.details;
  }
  return diagnostic;
}

export function emitRuntimeDiagnostic(diagnostic: LoomDiagnostic): LoomDiagnostic {
  if (devDiagnosticSink !== null) {
    try {
      devDiagnosticSink(diagnostic);
    } catch {
      // Never allow an inspection listener failure to corrupt runtime state.
    }
  }
  if (diagnosticListeners.size > 0) {
    for (const listener of [...diagnosticListeners]) {
      try {
        listener(diagnostic);
      } catch {
        // Isolate diagnostic listener errors.
      }
    }
  }
  return diagnostic;
}

export interface CreateRuntimeErrorOptions extends CreateDiagnosticOptions {
  cause?: unknown;
}

export function createRuntimeError(
  code: LoomRuntimeCode,
  message: string,
  suggestion: string,
  options?: CreateRuntimeErrorOptions
): LoomRuntimeError {
  const diagnostic = createDiagnostic(code, "error", "runtime", message, suggestion, options);
  emitRuntimeDiagnostic(diagnostic);
  return new LoomRuntimeError(
    diagnostic,
    options?.cause !== undefined ? { cause: options.cause } : undefined
  );
}
