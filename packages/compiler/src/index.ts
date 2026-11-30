import { parse } from "@babel/parser";
import _generate from "@babel/generator";
import type { LoomDiagnostic } from "@loom-ui/core";
import {
  createCompileDiagnostic,
  formatDiagnostic,
  toPosixRelativePath,
} from "./diagnostics.js";
import { checkTopLevelGetCalls } from "./top-level-check.js";
import { createTransformContext, transformAst } from "./transform.js";
import type { CompileOptions, CompileResult, RawSourceMap } from "./types.js";

const generate: typeof _generate.default =
  (_generate as unknown as { default?: typeof _generate.default }).default ??
  (_generate as unknown as typeof _generate.default);

export type {
  BindingKind,
  CompiledBindingRecord,
  CompiledTemplateRecord,
  CompileOptions,
  CompileResult,
  DiagnosticPhase,
  DiagnosticSeverity,
  LoomCompileCode,
  LoomDiagnostic,
  LoomDiagnosticCode,
  RawSourceMap,
  SourceLocation,
} from "./types.js";

export { formatDiagnostic, toPosixRelativePath } from "./diagnostics.js";

interface BabelSyntaxError extends Error {
  loc?: {
    line: number;
    column: number;
  };
  reasonCode?: string;
}

/**
 * Compiles a TypeScript / TSX / JSX source module using Loom's AST compiler.
 *
 * - Hoists static HTML element trees into module-level `template("...")` declarations.
 * - Lowers dynamic slots to targeted `@loom-ui/dom` helpers with zero Virtual DOM.
 * - Thunkifies `<Show>`, `<For>`, `<ErrorBoundary>`, and JSX ternary/`&&` branches.
 * - Emits deterministic `compilerId`s and V3 source maps.
 * - Emits `DevBindingMeta` arguments ONLY when `options.dev === true`.
 */
export function compileLoom(
  source: string,
  options: CompileOptions
): CompileResult {
  const posixFile = toPosixRelativePath(options.filename, options.rootDir);
  const dev = Boolean(options.dev);
  const sourceMaps = options.sourceMaps !== false;
  const diagnostics: LoomDiagnostic[] = [];

  let ast;
  try {
    ast = parse(source, {
      sourceType: "module",
      sourceFilename: options.filename,
      plugins: ["typescript", "jsx"],
      errorRecovery: false,
    });
  } catch (err) {
    const parseErr = err as BabelSyntaxError;
    const line = parseErr.loc?.line ?? 1;
    const column = (parseErr.loc?.column ?? 0) + 1;
    const rawMsg =
      parseErr instanceof Error ? parseErr.message : String(parseErr);

    diagnostics.push(
      createCompileDiagnostic(
        "LOOM_COMPILE_PARSE_ERROR",
        "error",
        `Failed to parse '${posixFile}': ${rawMsg}`,
        "Fix the TypeScript/TSX syntax error at the reported line and column.",
        {
          location: {
            file: posixFile,
            line,
            column,
          },
          details: parseErr.reasonCode
            ? { reasonCode: parseErr.reasonCode }
            : undefined,
        }
      )
    );

    return {
      code: source,
      map: null,
      diagnostics,
      bindings: [],
      templates: [],
    };
  }

  // Pass 1: Pre-transform component top-level `.get()` warning analysis
  checkTopLevelGetCalls(ast, posixFile, diagnostics);

  // Pass 2: JSX lowering, template hoisting, control-flow thunkification, diagnostics
  const ctx = createTransformContext(posixFile, dev, diagnostics);
  transformAst(ast, ctx);

  // Code + V3 SourceMap generation
  const generated = generate(
    ast,
    {
      sourceMaps,
      sourceFileName: options.filename,
      comments: true,
    },
    source
  );

  const map: RawSourceMap | null =
    sourceMaps && generated.map
      ? {
          version: generated.map.version,
          sources: generated.map.sources,
          names: generated.map.names,
          mappings: generated.map.mappings,
          ...(generated.map.sourceRoot !== undefined
            ? { sourceRoot: generated.map.sourceRoot }
            : {}),
          ...(generated.map.sourcesContent !== undefined
            ? { sourcesContent: generated.map.sourcesContent }
            : {}),
          ...(generated.map.file !== undefined ? { file: generated.map.file } : {}),
        }
      : null;

  return {
    code: generated.code,
    map,
    diagnostics,
    bindings: ctx.bindings,
    templates: ctx.templates,
  };
}
