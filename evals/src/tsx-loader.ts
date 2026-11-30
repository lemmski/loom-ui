/**
 * Compiles and loads Loom `.tsx` modules in-process using the real `@loom-ui/compiler`
 * (`compileLoom`), `typescript` (`ts.transpileModule`), and the workspace's live
 * `@loom-ui/core`, `@loom-ui/core/internal`, `@loom-ui/dom`, and `@loom-ui/inspect`
 * module instances so runtime stats, DOM stats, and dev inspector hooks observe every
 * reactive primitive and DOM binding created by compiled fixtures.
 */

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import * as loomCompiler from "@loom-ui/compiler";
import * as loomCore from "@loom-ui/core";
import * as loomCoreInternal from "@loom-ui/core/internal";
import * as loomDom from "@loom-ui/dom";
import * as loomInspect from "@loom-ui/inspect";

export interface LoadedTsxModule<TExports extends Record<string, unknown> = Record<string, unknown>> {
  readonly filePath: string;
  readonly compileResult: loomCompiler.CompileResult;
  readonly exports: TExports;
}

const WORKSPACE_MODULES: Record<string, unknown> = {
  "@loom-ui/core": loomCore,
  "@loom-ui/core/internal": loomCoreInternal,
  "@loom-ui/dom": loomDom,
  "@loom-ui/compiler": loomCompiler,
  "@loom-ui/inspect": loomInspect,
};

export interface LoadTsxOptions {
  rootDir?: string;
  dev?: boolean;
  allowCompileErrors?: boolean;
}

/**
 * Compiles a `.tsx` file via `@loom-ui/compiler` (`compileLoom`) and executes it
 * against the live `@loom-ui/*` runtime packages.
 */
export function loadCompiledTsxFile<
  TExports extends Record<string, unknown> = Record<string, unknown>,
>(filePath: string, options?: LoadTsxOptions): LoadedTsxModule<TExports> {
  const absPath = path.resolve(filePath);
  const source = fs.readFileSync(absPath, "utf8");
  return loadCompiledTsxSource<TExports>(source, absPath, options);
}

/**
 * Compiles a Loom `.tsx` source string via `@loom-ui/compiler` (`compileLoom`) and
 * executes it against the live `@loom-ui/*` runtime packages.
 */
export function loadCompiledTsxSource<
  TExports extends Record<string, unknown> = Record<string, unknown>,
>(source: string, filename: string, options?: LoadTsxOptions): LoadedTsxModule<TExports> {
  const absPath = path.resolve(filename);
  const compileResult = loomCompiler.compileLoom(source, {
    filename: absPath,
    ...(options?.rootDir !== undefined ? { rootDir: options.rootDir } : {}),
    dev: options?.dev ?? true,
    sourceMaps: false,
  });

  const compileErrors = compileResult.diagnostics.filter((d) => d.severity === "error");
  if (compileErrors.length > 0 && !options?.allowCompileErrors) {
    const formatted = compileErrors.map(loomCompiler.formatDiagnostic).join("\n");
    throw new Error(`Loom compile failed for ${absPath}:\n${formatted}`);
  }

  const transpiled = ts.transpileModule(compileResult.code, {
    fileName: absPath.replace(/\.tsx$/i, ".ts"),
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      strict: false,
    },
  });

  const moduleObj: { exports: Record<string, unknown> } = { exports: {} };
  const customRequire = (specifier: string): unknown => {
    if (specifier in WORKSPACE_MODULES) {
      return WORKSPACE_MODULES[specifier];
    }
    throw new Error(
      `Unsupported module import "${specifier}" in compiled eval fixture "${absPath}".`
    );
  };

  const evaluator = new Function(
    "require",
    "module",
    "exports",
    transpiled.outputText
  ) as (
    req: (spec: string) => unknown,
    mod: { exports: Record<string, unknown> },
    exp: Record<string, unknown>
  ) => void;

  evaluator(customRequire, moduleObj, moduleObj.exports);

  return {
    filePath: absPath,
    compileResult,
    exports: moduleObj.exports as TExports,
  };
}
