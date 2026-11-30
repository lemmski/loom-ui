import type {
  DiagnosticPhase,
  DiagnosticSeverity,
  LoomCompileCode,
  LoomDiagnostic,
  LoomDiagnosticCode,
  SourceLocation,
} from "@loom-ui/core";

export type {
  DiagnosticPhase,
  DiagnosticSeverity,
  LoomCompileCode,
  LoomDiagnostic,
  LoomDiagnosticCode,
  SourceLocation,
};

export interface CompileOptions {
  /** Path or virtual filename of the source module being compiled. */
  filename: string;
  /** Optional workspace/project root used to compute stable posix-relative compilerIds. */
  rootDir?: string;
  /** Enable dev instrumentation (`DevBindingMeta` arguments). Defaults to `false`. */
  dev?: boolean;
  /** Emit V3 source map. Defaults to `true`. */
  sourceMaps?: boolean;
}

export interface RawSourceMap {
  version: number;
  sources: string[];
  names: string[];
  sourceRoot?: string;
  sourcesContent?: string[];
  mappings: string;
  file?: string;
}

export type BindingKind =
  | "text"
  | "insert"
  | "prop"
  | "attr"
  | "class"
  | "classList"
  | "style"
  | "rawHtml"
  | "event"
  | "bindValue"
  | "bindChecked"
  | "branch"
  | "component"
  | "show"
  | "for"
  | "errorBoundary";

export interface CompiledBindingRecord {
  compilerId: string;
  kind: BindingKind;
  enclosingSymbol: string;
  target?: string;
  location: SourceLocation;
  staticDeps: string[];
}

export interface CompiledTemplateRecord {
  compilerId: string;
  id: string;
  html: string;
  enclosingSymbol: string;
  location: SourceLocation;
}

export interface CompileResult {
  code: string;
  map: RawSourceMap | null;
  diagnostics: LoomDiagnostic[];
  bindings: CompiledBindingRecord[];
  templates: CompiledTemplateRecord[];
}
