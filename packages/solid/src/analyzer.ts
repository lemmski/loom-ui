import path from "node:path";
import { parse } from "@babel/parser";
import * as t from "@babel/types";
import _traverse from "@babel/traverse";
import type { Binding, NodePath } from "@babel/traverse";
import _generate from "@babel/generator";
import {
  LOOM_SCHEMA_VERSION,
  type DiagnosticSeverity,
  type LoomDiagnostic,
  type LoomSolidCompileCode,
  type SourceLocation,
} from "@loom-ui/core";

const traverse: typeof _traverse.default =
  (_traverse as unknown as { default?: typeof _traverse.default }).default ??
  (_traverse as unknown as typeof _traverse.default);

const generate: typeof _generate.default =
  (_generate as unknown as { default?: typeof _generate.default }).default ??
  (_generate as unknown as typeof _generate.default);

export interface RawSourceMap {
  version: number;
  sources: string[];
  names: string[];
  sourceRoot?: string;
  sourcesContent?: string[];
  mappings: string;
  file?: string;
}

export interface AnalyzeSolidOptions {
  /** Path or virtual filename of the source module being analyzed. */
  filename: string;
  /** Optional workspace/project root used to compute stable POSIX-relative `compilerId`s. */
  rootDir?: string;
  /**
   * Enable lightweight dev-only instrumentation injecting deterministic metadata
   * (`compilerId`, `location`, `name`, `staticDeps`) into `@loom-ui/solid` primitive options.
   * Defaults to `false` (returns original source untouched with `map: null`).
   */
  instrument?: boolean;
  /** Emit V3 source map when `instrument: true` mutates code. Defaults to `true`. */
  sourceMaps?: boolean;
}

export type SolidAnalyzedNodeKind =
  | "signal"
  | "computed"
  | "effect"
  | "resource"
  | "binding"
  | "bindValue"
  | "bindChecked"
  | "memo"
  | "component";

export interface SolidAnalyzedNodeRecord {
  compilerId: string;
  kind: SolidAnalyzedNodeKind;
  enclosingSymbol: string;
  target?: string;
  location: SourceLocation;
  staticDeps: string[];
}

export interface SolidAnalyzeResult {
  code: string;
  map: RawSourceMap | null;
  diagnostics: LoomDiagnostic[];
  bindings: SolidAnalyzedNodeRecord[];
}

interface BabelSyntaxError extends Error {
  loc?: {
    line: number;
    column: number;
  };
  reasonCode?: string;
}

interface ModuleImports {
  solidImports: Map<string, string>;
  solidNamespaces: Set<string>;
  loomImports: Map<string, string>;
  loomNamespaces: Set<string>;
}

interface TypeTable {
  interfaces: Map<string, t.TSInterfaceDeclaration>;
  typeAliases: Map<string, t.TSType>;
}

interface SemanticTracker {
  solidSignalGetters: Map<Binding, "signal" | "memo" | "resource">;
  solidSignalSetters: Set<Binding>;
  readonlyDecls: Map<Binding, string>;
  loomWritables: Set<Binding>;
  loomResources: Set<Binding>;
  asyncFunctions: Set<Binding>;
  mapLikeBindings: Set<Binding>;
}

interface CallOrigin {
  source: "solid" | "loom" | "fallback";
  name: string;
}

const SOLID_MODULE_RE = /^solid-js(?:\/.*)?$/;
const LOOM_SOLID_MODULE_RE = /^@loom-ui\/(?:solid|core)(?:\/.*)?$/;

const FORBIDDEN_RAW_HTML_ATTRS = new Set<string>([
  "innerHTML",
  "outerHTML",
  "dangerouslySetInnerHTML",
]);

const SAFE_CAPABILITY_TYPE_NAMES = new Set<string>([
  "Readable",
  "ReadonlySignal",
  "Writable",
  "Binding",
  "Bindable",
  "Computed",
  "Resource",
  "Accessor",
  "Setter",
  "EventHandler",
  "EventHandlerUnion",
  "BoundEventHandler",
  "Function",
]);

const READONLY_TYPE_NAMES = new Set<string>([
  "Computed",
  "ReadonlySignal",
  "Readable",
  "Accessor",
]);

const COMPONENT_WRAPPER_TYPES = new Set<string>([
  "Component",
  "ParentComponent",
  "FlowComponent",
  "VoidComponent",
  "FC",
]);

const TRANSPARENT_UTILITY_TYPES = new Set<string>([
  "Readonly",
  "Partial",
  "Required",
  "ParentProps",
  "FlowProps",
  "VoidProps",
]);

const REACTIVE_CALLBACK_CONTAINERS = new Set<string>([
  "createMemo",
  "createEffect",
  "createRenderEffect",
  "createComputed",
  "createResource",
  "createSelector",
  "createRoot",
  "computed",
  "effect",
  "resource",
  "binding",
  "untrack",
  "batch",
  "onMount",
  "onCleanup",
  "runWithOwner",
  "render",
]);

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

function toSourceLocation(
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

function createSolidDiagnostic(
  code: LoomSolidCompileCode,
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

export function formatSolidDiagnostic(diag: LoomDiagnostic): string {
  const loc = diag.location
    ? ` (${diag.location.file}:${diag.location.line}:${diag.location.column})`
    : "";
  return `[${diag.code}] ${diag.message}${loc}\nSuggestion: ${diag.suggestion}`;
}

function isPascalCase(name: string | null): boolean {
  return Boolean(name && /^[A-Z]/.test(name));
}

function isIntrinsicTagName(name: string): boolean {
  if (name.length === 0) return false;
  const first = name.charCodeAt(0);
  return first >= 97 && first <= 122;
}

function unwrapExpression(expr: t.Expression): t.Expression {
  let cur: t.Expression = expr;
  while (true) {
    if (t.isParenthesizedExpression(cur)) {
      cur = cur.expression;
    } else if (t.isTSNonNullExpression(cur)) {
      cur = cur.expression;
    } else if (t.isTSAsExpression(cur)) {
      cur = cur.expression;
    } else if (t.isTSSatisfiesExpression(cur)) {
      cur = cur.expression;
    } else if (t.isTSTypeAssertion(cur)) {
      cur = cur.expression;
    } else {
      break;
    }
  }
  return cur;
}

function extractMemberPath(node: t.Node): string | null {
  if (t.isIdentifier(node)) {
    return node.name;
  }
  if (t.isThisExpression(node)) {
    return "this";
  }
  if (t.isMemberExpression(node) || t.isOptionalMemberExpression(node)) {
    const obj = extractMemberPath(node.object);
    if (!obj) return null;
    if (!node.computed && t.isIdentifier(node.property)) {
      return `${obj}.${node.property.name}`;
    }
    if (node.computed && t.isStringLiteral(node.property)) {
      return `${obj}[${JSON.stringify(node.property.value)}]`;
    }
    if (node.computed && t.isNumericLiteral(node.property)) {
      return `${obj}[${node.property.value}]`;
    }
    return null;
  }
  if (
    t.isParenthesizedExpression(node) ||
    t.isTSNonNullExpression(node) ||
    t.isTSAsExpression(node) ||
    t.isTSSatisfiesExpression(node) ||
    t.isTSTypeAssertion(node)
  ) {
    return extractMemberPath(node.expression);
  }
  return null;
}

function getFunctionName(fnPath: NodePath<t.Function>): string | null {
  const node = fnPath.node;
  if ((t.isFunctionDeclaration(node) || t.isFunctionExpression(node)) && node.id) {
    return node.id.name;
  }
  const parent = fnPath.parentPath;
  if (parent?.isVariableDeclarator() && t.isIdentifier(parent.node.id)) {
    return parent.node.id.name;
  }
  if (parent?.isObjectProperty() && t.isIdentifier(parent.node.key)) {
    return parent.node.key.name;
  }
  if (parent?.isExportDefaultDeclaration()) {
    return "default";
  }
  return null;
}

function getEnclosingSymbol(path: NodePath): string {
  let cur: NodePath | null = path;
  let fallbackVarName: string | null = null;

  while (cur) {
    const node = cur.node;
    if (t.isFunctionDeclaration(node) && node.id) {
      return node.id.name;
    }
    if (t.isFunctionExpression(node) && node.id) {
      return node.id.name;
    }
    if ((t.isObjectMethod(node) || t.isClassMethod(node)) && t.isIdentifier(node.key)) {
      return node.key.name;
    }
    if (t.isVariableDeclarator(node) && t.isIdentifier(node.id)) {
      const init = node.init ? unwrapExpression(node.init) : null;
      if (init && (t.isArrowFunctionExpression(init) || t.isFunctionExpression(init))) {
        return node.id.name;
      }
      if (fallbackVarName === null) {
        fallbackVarName = node.id.name;
      }
    }
    if (t.isObjectProperty(node) && !node.computed && t.isIdentifier(node.key)) {
      const val = t.isExpression(node.value) ? unwrapExpression(node.value) : null;
      if (val && (t.isArrowFunctionExpression(val) || t.isFunctionExpression(val))) {
        return node.key.name;
      }
    }
    if (t.isClassDeclaration(node) && node.id) {
      return node.id.name;
    }
    if (t.isExportDefaultDeclaration(node)) {
      return "default";
    }
    cur = cur.parentPath;
  }
  return fallbackVarName ?? "module";
}

function getAssignedVariableName(callPath: NodePath): string | null {
  let cur: NodePath | null = callPath.parentPath;
  while (
    cur &&
    (cur.isParenthesizedExpression() ||
      cur.isTSAsExpression() ||
      cur.isTSSatisfiesExpression() ||
      cur.isTSNonNullExpression())
  ) {
    cur = cur.parentPath;
  }
  if (cur?.isVariableDeclarator() && t.isIdentifier(cur.node.id)) {
    return cur.node.id.name;
  }
  if (cur?.isObjectProperty() && !cur.node.computed && t.isIdentifier(cur.node.key)) {
    return cur.node.key.name;
  }
  return null;
}

function isFunctionBoundary(node: t.Node): boolean {
  return (
    t.isFunctionDeclaration(node) ||
    t.isFunctionExpression(node) ||
    t.isArrowFunctionExpression(node) ||
    t.isObjectMethod(node) ||
    t.isClassMethod(node) ||
    t.isClassPrivateMethod(node)
  );
}

function walkNodeChildren(node: t.Node, visitor: (child: t.Node) => void): void {
  const keys = t.VISITOR_KEYS[node.type];
  if (!keys) return;
  for (const key of keys) {
    const child = (node as unknown as Record<string, unknown>)[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        if (item && typeof item === "object" && "type" in item) {
          visitor(item as t.Node);
        }
      }
    } else if (child && typeof child === "object" && "type" in child) {
      visitor(child as t.Node);
    }
  }
}

function containsJsxInOwnScope(node: t.Node | null | undefined): boolean {
  if (!node || typeof node !== "object") return false;
  if (t.isJSXElement(node) || t.isJSXFragment(node)) return true;
  if (isFunctionBoundary(node)) return false;

  let found = false;
  walkNodeChildren(node, (child) => {
    if (!found && containsJsxInOwnScope(child)) {
      found = true;
    }
  });
  return found;
}

function functionReturnsJsx(fn: t.Function): { returnsJsx: boolean; hasOwnJsx: boolean } {
  if (!t.isBlockStatement(fn.body)) {
    const has = containsJsxInOwnScope(fn.body);
    return { returnsJsx: has, hasOwnJsx: has };
  }

  let returnsJsx = false;
  let hasOwnJsx = false;

  const scan = (cur: t.Node | null | undefined): void => {
    if (!cur || typeof cur !== "object" || returnsJsx) return;
    if (isFunctionBoundary(cur)) return;
    if (t.isReturnStatement(cur)) {
      if (containsJsxInOwnScope(cur.argument)) {
        returnsJsx = true;
        hasOwnJsx = true;
      }
      return;
    }
    if (t.isJSXElement(cur) || t.isJSXFragment(cur)) {
      hasOwnJsx = true;
      return;
    }
    walkNodeChildren(cur, scan);
  };

  for (const stmt of fn.body.body) {
    scan(stmt);
    if (returnsJsx) break;
  }

  return { returnsJsx, hasOwnJsx };
}

function getCalleeSimpleName(callee: t.Expression | t.V8IntrinsicIdentifier): string | null {
  if (t.isIdentifier(callee)) return callee.name;
  if (t.isMemberExpression(callee) && !callee.computed && t.isIdentifier(callee.property)) {
    return callee.property.name;
  }
  return null;
}

function isInsideReactiveCallArg(fnPath: NodePath<t.Function>): boolean {
  let cur: NodePath | null = fnPath.parentPath;
  while (cur) {
    if (cur.isCallExpression()) {
      const name = getCalleeSimpleName(cur.node.callee);
      if (name && REACTIVE_CALLBACK_CONTAINERS.has(name)) {
        return true;
      }
      return false;
    }
    if (
      cur.isParenthesizedExpression() ||
      cur.isTSAsExpression() ||
      cur.isTSSatisfiesExpression() ||
      cur.isTSNonNullExpression() ||
      cur.isObjectProperty() ||
      cur.isObjectExpression()
    ) {
      cur = cur.parentPath;
      continue;
    }
    return false;
  }
  return false;
}

function collectModuleImports(ast: t.File): ModuleImports {
  const solidImports = new Map<string, string>();
  const solidNamespaces = new Set<string>();
  const loomImports = new Map<string, string>();
  const loomNamespaces = new Set<string>();

  for (const stmt of ast.program.body) {
    if (!t.isImportDeclaration(stmt) || stmt.importKind === "type") continue;
    const mod = stmt.source.value;
    const isSolid = SOLID_MODULE_RE.test(mod);
    const isLoom = LOOM_SOLID_MODULE_RE.test(mod);
    if (!isSolid && !isLoom) continue;

    for (const spec of stmt.specifiers) {
      if (t.isImportNamespaceSpecifier(spec)) {
        if (isSolid) solidNamespaces.add(spec.local.name);
        if (isLoom) loomNamespaces.add(spec.local.name);
      } else if (t.isImportSpecifier(spec)) {
        if (spec.importKind === "type") continue;
        const importedName = t.isIdentifier(spec.imported)
          ? spec.imported.name
          : spec.imported.value;
        if (isSolid) solidImports.set(spec.local.name, importedName);
        if (isLoom) loomImports.set(spec.local.name, importedName);
      }
    }
  }

  return { solidImports, solidNamespaces, loomImports, loomNamespaces };
}

function collectTypeTable(ast: t.File): TypeTable {
  const interfaces = new Map<string, t.TSInterfaceDeclaration>();
  const typeAliases = new Map<string, t.TSType>();

  const registerDecl = (node: t.Node | null | undefined): void => {
    if (!node) return;
    if (t.isTSInterfaceDeclaration(node)) {
      interfaces.set(node.id.name, node);
    } else if (t.isTSTypeAliasDeclaration(node)) {
      typeAliases.set(node.id.name, node.typeAnnotation);
    } else if (t.isExportNamedDeclaration(node) && node.declaration) {
      registerDecl(node.declaration);
    }
  };

  for (const stmt of ast.program.body) {
    registerDecl(stmt);
  }

  return { interfaces, typeAliases };
}

function getEntityRightmostName(entity: t.TSEntityName): string {
  if (t.isIdentifier(entity)) return entity.name;
  return entity.right.name;
}

function getPropertyKeyName(key: t.Expression | t.PrivateName): string | null {
  if (t.isIdentifier(key)) return key.name;
  if (t.isStringLiteral(key)) return key.value;
  return null;
}

function resolvePropTypeFromContainer(
  typeNode: t.TSType,
  propName: string,
  table: TypeTable,
  visited: Set<string>
): t.TSType | "method" | null {
  if (t.isTSParenthesizedType(typeNode)) {
    return resolvePropTypeFromContainer(typeNode.typeAnnotation, propName, table, visited);
  }

  if (t.isTSTypeLiteral(typeNode)) {
    for (const member of typeNode.members) {
      if (t.isTSPropertySignature(member) && !member.computed) {
        const keyName = getPropertyKeyName(member.key);
        if (keyName === propName) {
          return member.typeAnnotation?.typeAnnotation ?? null;
        }
      } else if (t.isTSMethodSignature(member) && !member.computed) {
        const keyName = getPropertyKeyName(member.key);
        if (keyName === propName) {
          return "method";
        }
      }
    }
    return null;
  }

  if (t.isTSIntersectionType(typeNode)) {
    for (const part of typeNode.types) {
      const found = resolvePropTypeFromContainer(part, propName, table, visited);
      if (found !== null) return found;
    }
    return null;
  }

  if (t.isTSUnionType(typeNode)) {
    const matches: t.TSType[] = [];
    for (const part of typeNode.types) {
      const found = resolvePropTypeFromContainer(part, propName, table, visited);
      if (found === "method") return "method";
      if (found !== null) matches.push(found);
    }
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) return t.tsUnionType(matches);
    return null;
  }

  if (t.isTSTypeReference(typeNode)) {
    const refName = getEntityRightmostName(typeNode.typeName);
    if (
      TRANSPARENT_UTILITY_TYPES.has(refName) &&
      typeNode.typeParameters &&
      typeNode.typeParameters.params.length > 0
    ) {
      return resolvePropTypeFromContainer(
        typeNode.typeParameters.params[0]!,
        propName,
        table,
        visited
      );
    }

    if (visited.has(refName)) return null;
    const nextVisited = new Set(visited);
    nextVisited.add(refName);

    const iface = table.interfaces.get(refName);
    if (iface) {
      for (const member of iface.body.body) {
        if (t.isTSPropertySignature(member) && !member.computed) {
          const keyName = getPropertyKeyName(member.key);
          if (keyName === propName) {
            return member.typeAnnotation?.typeAnnotation ?? null;
          }
        } else if (t.isTSMethodSignature(member) && !member.computed) {
          const keyName = getPropertyKeyName(member.key);
          if (keyName === propName) {
            return "method";
          }
        }
      }
      if (iface.extends) {
        for (const ext of iface.extends) {
          if (t.isIdentifier(ext.expression) || t.isTSQualifiedName(ext.expression)) {
            const syntheticRef = t.tsTypeReference(ext.expression, ext.typeParameters ?? null);
            const found = resolvePropTypeFromContainer(
              syntheticRef,
              propName,
              table,
              nextVisited
            );
            if (found !== null) return found;
          }
        }
      }
      return null;
    }

    const alias = table.typeAliases.get(refName);
    if (alias) {
      return resolvePropTypeFromContainer(alias, propName, table, nextVisited);
    }
  }

  return null;
}

function isSafeDestructuredPropType(
  propType: t.TSType | "method" | null,
  table: TypeTable,
  visited: Set<string>
): boolean {
  if (propType === "method") return true;
  if (!propType) return false;

  if (t.isTSParenthesizedType(propType)) {
    return isSafeDestructuredPropType(propType.typeAnnotation, table, visited);
  }
  if (t.isTSFunctionType(propType)) {
    return true;
  }
  if (t.isTSUnionType(propType)) {
    const nonNullish = propType.types.filter(
      (m) =>
        !t.isTSUndefinedKeyword(m) &&
        !t.isTSNullKeyword(m) &&
        !t.isTSVoidKeyword(m)
    );
    return (
      nonNullish.length > 0 &&
      nonNullish.every((m) => isSafeDestructuredPropType(m, table, visited))
    );
  }
  if (t.isTSIntersectionType(propType)) {
    return propType.types.some((m) => isSafeDestructuredPropType(m, table, visited));
  }
  if (t.isTSTypeReference(propType)) {
    const name = getEntityRightmostName(propType.typeName);
    if (SAFE_CAPABILITY_TYPE_NAMES.has(name)) {
      return true;
    }
    if (visited.has(name)) return false;
    const alias = table.typeAliases.get(name);
    if (alias) {
      const nextVisited = new Set(visited);
      nextVisited.add(name);
      return isSafeDestructuredPropType(alias, table, nextVisited);
    }
  }
  return false;
}

function getComponentPropsType(fnPath: NodePath<t.Function>): t.TSType | null {
  const firstParam = fnPath.node.params[0];
  if (firstParam) {
    const targetParam = t.isAssignmentPattern(firstParam) ? firstParam.left : firstParam;
    if (
      (t.isIdentifier(targetParam) || t.isObjectPattern(targetParam)) &&
      t.isTSTypeAnnotation(targetParam.typeAnnotation)
    ) {
      return targetParam.typeAnnotation.typeAnnotation;
    }
  }

  const parent = fnPath.parentPath;
  if (
    parent?.isVariableDeclarator() &&
    t.isIdentifier(parent.node.id) &&
    t.isTSTypeAnnotation(parent.node.id.typeAnnotation)
  ) {
    const varType = parent.node.id.typeAnnotation.typeAnnotation;
    if (
      t.isTSTypeReference(varType) &&
      COMPONENT_WRAPPER_TYPES.has(getEntityRightmostName(varType.typeName)) &&
      varType.typeParameters &&
      varType.typeParameters.params.length > 0
    ) {
      return varType.typeParameters.params[0]!;
    }
  }

  return null;
}

function resolveCallOrigin(
  callee: t.Expression | t.V8IntrinsicIdentifier,
  path: NodePath,
  imports: ModuleImports
): CallOrigin | null {
  if (t.isIdentifier(callee)) {
    const binding = path.scope.getBinding(callee.name);
    if (binding) {
      if (binding.kind === "module") {
        const loomName = imports.loomImports.get(callee.name);
        if (loomName) return { source: "loom", name: loomName };
        const solidName = imports.solidImports.get(callee.name);
        if (solidName) return { source: "solid", name: solidName };
        return null;
      }
      return null;
    }
    return { source: "fallback", name: callee.name };
  }

  if (
    t.isMemberExpression(callee) &&
    !callee.computed &&
    t.isIdentifier(callee.object) &&
    t.isIdentifier(callee.property)
  ) {
    if (imports.loomNamespaces.has(callee.object.name)) {
      return { source: "loom", name: callee.property.name };
    }
    if (imports.solidNamespaces.has(callee.object.name)) {
      return { source: "solid", name: callee.property.name };
    }
  }

  return null;
}

function getReadonlyTypeAnnotationReason(
  typeAnnotation: t.TSTypeAnnotation | t.Noop | null | undefined,
  table: TypeTable,
  visited = new Set<string>()
): string | null {
  if (!typeAnnotation || !t.isTSTypeAnnotation(typeAnnotation)) return null;
  const tsType = typeAnnotation.typeAnnotation;
  return checkReadonlyTsType(tsType, table, visited);
}

function checkReadonlyTsType(
  tsType: t.TSType,
  table: TypeTable,
  visited: Set<string>
): string | null {
  if (t.isTSParenthesizedType(tsType)) {
    return checkReadonlyTsType(tsType.typeAnnotation, table, visited);
  }
  if (
    t.isTSStringKeyword(tsType) ||
    t.isTSNumberKeyword(tsType) ||
    t.isTSBooleanKeyword(tsType) ||
    t.isTSLiteralType(tsType)
  ) {
    return "plain primitive value (not a Writable/Binding handle)";
  }
  if (t.isTSTypeReference(tsType)) {
    const name = getEntityRightmostName(tsType.typeName);
    if (READONLY_TYPE_NAMES.has(name)) {
      return `read-only '${name}<...>' handle`;
    }
    if (!visited.has(name)) {
      const alias = table.typeAliases.get(name);
      if (alias) {
        const nextVisited = new Set(visited);
        nextVisited.add(name);
        return checkReadonlyTsType(alias, table, nextVisited);
      }
    }
  }
  return null;
}

function buildSemanticTracker(
  ast: t.File,
  imports: ModuleImports,
  typeTable: TypeTable
): SemanticTracker {
  const solidSignalGetters = new Map<Binding, "signal" | "memo" | "resource">();
  const solidSignalSetters = new Set<Binding>();
  const readonlyDecls = new Map<Binding, string>();
  const loomWritables = new Set<Binding>();
  const loomResources = new Set<Binding>();
  const asyncFunctions = new Set<Binding>();
  const mapLikeBindings = new Set<Binding>();

  traverse(ast, {
    FunctionDeclaration(fnPath) {
      if (fnPath.node.async && fnPath.node.id) {
        const b = fnPath.scope.parent?.getBinding(fnPath.node.id.name) ?? fnPath.scope.getBinding(fnPath.node.id.name);
        if (b) asyncFunctions.add(b);
      }
      registerParamTypes(fnPath, typeTable, readonlyDecls, solidSignalGetters);
    },
    FunctionExpression(fnPath) {
      registerParamTypes(fnPath, typeTable, readonlyDecls, solidSignalGetters);
    },
    ArrowFunctionExpression(fnPath) {
      registerParamTypes(fnPath, typeTable, readonlyDecls, solidSignalGetters);
    },
    VariableDeclarator(declPath) {
      const { id, init } = declPath.node;

      if (t.isIdentifier(id) && t.isTSTypeAnnotation(id.typeAnnotation)) {
        const b = declPath.scope.getBinding(id.name);
        if (b) {
          const roReason = getReadonlyTypeAnnotationReason(id.typeAnnotation, typeTable);
          if (roReason) readonlyDecls.set(b, roReason);
          const tsType = id.typeAnnotation.typeAnnotation;
          if (
            t.isTSTypeReference(tsType) &&
            getEntityRightmostName(tsType.typeName) === "Accessor"
          ) {
            solidSignalGetters.set(b, "signal");
          }
        }
      }

      if (!init) return;
      const unwrapped = unwrapExpression(init);

      if (
        (t.isArrowFunctionExpression(unwrapped) || t.isFunctionExpression(unwrapped)) &&
        unwrapped.async &&
        t.isIdentifier(id)
      ) {
        const b = declPath.scope.getBinding(id.name);
        if (b) asyncFunctions.add(b);
      }

      if (
        t.isNewExpression(unwrapped) &&
        t.isIdentifier(unwrapped.callee) &&
        (unwrapped.callee.name === "Map" || unwrapped.callee.name === "WeakMap") &&
        t.isIdentifier(id)
      ) {
        const b = declPath.scope.getBinding(id.name);
        if (b) mapLikeBindings.add(b);
      }

      if (!t.isCallExpression(unwrapped)) return;
      const origin = resolveCallOrigin(unwrapped.callee, declPath, imports);
      if (!origin) return;

      if (
        (origin.source === "solid" || origin.source === "fallback") &&
        origin.name === "createSignal" &&
        t.isArrayPattern(id)
      ) {
        const getterEl = id.elements[0];
        if (getterEl && t.isIdentifier(getterEl)) {
          const b = declPath.scope.getBinding(getterEl.name);
          if (b) {
            solidSignalGetters.set(b, "signal");
            readonlyDecls.set(b, "createSignal() getter (Accessor)");
          }
        }
        const setterEl = id.elements[1];
        if (setterEl && t.isIdentifier(setterEl)) {
          const b = declPath.scope.getBinding(setterEl.name);
          if (b) solidSignalSetters.add(b);
        }
        return;
      }

      if (
        (origin.source === "solid" || origin.source === "fallback") &&
        origin.name === "createMemo" &&
        t.isIdentifier(id)
      ) {
        const b = declPath.scope.getBinding(id.name);
        if (b) {
          solidSignalGetters.set(b, "memo");
          readonlyDecls.set(b, "createMemo()");
        }
        return;
      }

      if (
        (origin.source === "solid" || origin.source === "fallback") &&
        origin.name === "createResource" &&
        t.isArrayPattern(id)
      ) {
        const resEl = id.elements[0];
        if (resEl && t.isIdentifier(resEl)) {
          const b = declPath.scope.getBinding(resEl.name);
          if (b) {
            solidSignalGetters.set(b, "resource");
            readonlyDecls.set(b, "createResource()");
          }
        }
        return;
      }

      if (origin.source === "loom" || origin.source === "fallback") {
        if (!t.isIdentifier(id)) return;
        const b = declPath.scope.getBinding(id.name);
        if (!b) return;

        if (origin.name === "computed") {
          readonlyDecls.set(b, "computed()");
        } else if (origin.name === "readonly") {
          readonlyDecls.set(b, "readonly()");
        } else if (origin.name === "fromSolidAccessor") {
          readonlyDecls.set(b, "fromSolidAccessor()");
        } else if (origin.name === "resource") {
          readonlyDecls.set(b, "resource()");
          loomResources.add(b);
        } else if (
          origin.name === "signal" ||
          origin.name === "binding" ||
          origin.name === "fromSolidSignal"
        ) {
          loomWritables.add(b);
        }
      }
    },
  });

  return {
    solidSignalGetters,
    solidSignalSetters,
    readonlyDecls,
    loomWritables,
    loomResources,
    asyncFunctions,
    mapLikeBindings,
  };
}

function registerParamTypes(
  fnPath: NodePath<t.Function>,
  typeTable: TypeTable,
  readonlyDecls: Map<Binding, string>,
  solidSignalGetters: Map<Binding, "signal" | "memo" | "resource">
): void {
  const propsType = getComponentPropsType(fnPath);

  for (let i = 0; i < fnPath.node.params.length; i++) {
    const rawParam = fnPath.node.params[i]!;
    const param = t.isAssignmentPattern(rawParam) ? rawParam.left : rawParam;

    if (t.isIdentifier(param)) {
      const b = fnPath.scope.getBinding(param.name);
      if (b && t.isTSTypeAnnotation(param.typeAnnotation)) {
        const ro = getReadonlyTypeAnnotationReason(param.typeAnnotation, typeTable);
        if (ro) readonlyDecls.set(b, ro);
        const tsType = param.typeAnnotation.typeAnnotation;
        if (
          t.isTSTypeReference(tsType) &&
          getEntityRightmostName(tsType.typeName) === "Accessor"
        ) {
          solidSignalGetters.set(b, "signal");
        }
      }
    } else if (t.isObjectPattern(param) && i === 0 && propsType) {
      for (const prop of param.properties) {
        if (!t.isObjectProperty(prop) || prop.computed) continue;
        const keyName = getPropertyKeyName(prop.key);
        if (!keyName) continue;
        const localNode = t.isAssignmentPattern(prop.value) ? prop.value.left : prop.value;
        if (!t.isIdentifier(localNode)) continue;
        const b = fnPath.scope.getBinding(localNode.name);
        if (!b) continue;
        const resolved = resolvePropTypeFromContainer(propsType, keyName, typeTable, new Set());
        if (resolved && resolved !== "method") {
          const ro = checkReadonlyTsType(resolved, typeTable, new Set());
          if (ro) readonlyDecls.set(b, ro);
          if (
            t.isTSTypeReference(resolved) &&
            getEntityRightmostName(resolved.typeName) === "Accessor"
          ) {
            solidSignalGetters.set(b, "signal");
          }
        }
      }
    }
  }
}

function extractSolidStaticDeps(
  root: t.Node,
  scopePath: NodePath,
  tracker: SemanticTracker
): string[] {
  const seen = new Set<string>();
  const deps: string[] = [];

  const addDep = (dep: string | null): void => {
    if (dep && !seen.has(dep)) {
      seen.add(dep);
      deps.push(dep);
    }
  };

  const visit = (cur: t.Node | null | undefined): void => {
    if (!cur || typeof cur !== "object") return;
    if (t.isCallExpression(cur) || t.isOptionalCallExpression(cur)) {
      const callee = cur.callee;
      if (cur.arguments.length === 0) {
        if (
          (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) &&
          !callee.computed &&
          t.isIdentifier(callee.property) &&
          callee.property.name === "get"
        ) {
          addDep(extractMemberPath(callee.object));
        } else if (t.isIdentifier(callee)) {
          const b = scopePath.scope.getBinding(callee.name);
          if (b && tracker.solidSignalGetters.has(b)) {
            addDep(callee.name);
          }
        }
      }
    }
    walkNodeChildren(cur, visit);
  };

  visit(root);
  return deps;
}

function checkNonWritableBindingTarget(
  expr: t.Expression,
  path: NodePath,
  imports: ModuleImports,
  tracker: SemanticTracker,
  typeTable: TypeTable
): string | null {
  const cur = unwrapExpression(expr);

  if (
    t.isStringLiteral(cur) ||
    t.isNumericLiteral(cur) ||
    t.isBooleanLiteral(cur) ||
    t.isNullLiteral(cur) ||
    t.isBigIntLiteral(cur) ||
    t.isRegExpLiteral(cur) ||
    (t.isIdentifier(cur) && cur.name === "undefined")
  ) {
    return "Literal values are not writable Bindable<T> targets";
  }

  if (t.isTemplateLiteral(cur)) {
    return "Template literals are not writable Bindable<T> targets";
  }

  if (t.isArrowFunctionExpression(cur) || t.isFunctionExpression(cur)) {
    return "Function expressions are not writable Bindable<T> targets";
  }

  if (t.isBinaryExpression(cur)) {
    return "Binary expressions cannot be inverted into two-way bindings";
  }

  if (t.isUnaryExpression(cur)) {
    return "Unary expressions cannot be inverted into two-way bindings";
  }

  if (t.isConditionalExpression(cur)) {
    return "Conditional expressions are not permitted directly as two-way binding targets";
  }

  if (t.isLogicalExpression(cur)) {
    return "Logical expressions are not permitted directly as two-way binding targets";
  }

  if (t.isObjectExpression(cur) || t.isArrayExpression(cur)) {
    return "Plain object/array literals are not writable Bindable<T> targets";
  }

  if (t.isUpdateExpression(cur) || t.isAssignmentExpression(cur)) {
    return "Assignment/update expressions are not writable Bindable<T> targets";
  }

  if (t.isJSXElement(cur) || t.isJSXFragment(cur)) {
    return "JSX elements are not writable Bindable<T> targets";
  }

  if (t.isIdentifier(cur)) {
    const binding = path.scope.getBinding(cur.name);
    if (binding) {
      const reason = tracker.readonlyDecls.get(binding);
      if (reason) {
        return `Identifier '${cur.name}' comes from ${reason}, which is read-only and not writable`;
      }
    }
    return null;
  }

  if (
    t.isMemberExpression(cur) &&
    !cur.computed &&
    t.isIdentifier(cur.object) &&
    t.isIdentifier(cur.property)
  ) {
    const binding = path.scope.getBinding(cur.object.name);
    if (
      binding &&
      tracker.loomResources.has(binding) &&
      (cur.property.name === "data" ||
        cur.property.name === "loading" ||
        cur.property.name === "error" ||
        cur.property.name === "status")
    ) {
      return `'${cur.object.name}.${cur.property.name}' is a read-only resource signal and cannot be bound two-way`;
    }
    // Check if `obj.prop` references a read-only property on a typed parameter/variable (e.g. `props.doubled: Computed<string>`)
    if (binding) {
      let containerType: t.TSType | null = null;
      if (t.isIdentifier(binding.identifier) && t.isTSTypeAnnotation(binding.identifier.typeAnnotation)) {
        containerType = binding.identifier.typeAnnotation.typeAnnotation;
      } else if (binding.path.parentPath?.isFunction()) {
        containerType = getComponentPropsType(binding.path.parentPath as NodePath<t.Function>);
      }
      if (containerType) {
        const propType = resolvePropTypeFromContainer(
          containerType,
          cur.property.name,
          typeTable,
          new Set()
        );
        if (propType && propType !== "method") {
          const roReason = checkReadonlyTsType(propType, typeTable, new Set());
          if (roReason) {
            return `'${cur.object.name}.${cur.property.name}' is typed as ${roReason} and cannot be bound two-way`;
          }
        }
      }
    }
  }

  if (t.isCallExpression(cur) || t.isOptionalCallExpression(cur)) {
    const callee = cur.callee;
    if (t.isExpression(callee)) {
      const origin = resolveCallOrigin(callee, path, imports);
      if (origin) {
        if (
          origin.name === "createMemo" ||
          origin.name === "computed" ||
          origin.name === "readonly" ||
          origin.name === "fromSolidAccessor" ||
          origin.name === "createResource" ||
          origin.name === "resource"
        ) {
          return `Direct '${origin.name}(...)' call produces a read-only value and cannot be used as a two-way binding target`;
        }
      }
      if (t.isIdentifier(callee) && cur.arguments.length === 0) {
        const b = path.scope.getBinding(callee.name);
        if (b && tracker.solidSignalGetters.has(b)) {
          return `Calling '${callee.name}()' passes a snapshot value instead of a writable Bindable<T> handle`;
        }
      }
      if (
        (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) &&
        !callee.computed &&
        t.isIdentifier(callee.property)
      ) {
        const prop = callee.property.name;
        if (prop === "computed" || prop === "readonly" || prop === "createMemo") {
          return `Direct '${prop}(...)' call produces a read-only value and cannot be used as a two-way binding target`;
        }
        if ((prop === "get" || prop === "peek") && cur.arguments.length === 0) {
          return `Calling '.${prop}()' passes a snapshot value instead of a writable Bindable<T> handle`;
        }
      }
    }
  }

  return null;
}

function buildLocationAst(loc: SourceLocation): t.ObjectExpression {
  const props: t.ObjectProperty[] = [
    t.objectProperty(t.identifier("file"), t.stringLiteral(loc.file)),
    t.objectProperty(t.identifier("line"), t.numericLiteral(loc.line)),
    t.objectProperty(t.identifier("column"), t.numericLiteral(loc.column)),
  ];
  if (loc.endLine !== undefined) {
    props.push(t.objectProperty(t.identifier("endLine"), t.numericLiteral(loc.endLine)));
  }
  if (loc.endColumn !== undefined) {
    props.push(t.objectProperty(t.identifier("endColumn"), t.numericLiteral(loc.endColumn)));
  }
  return t.objectExpression(props);
}

function objectExpressionHasKey(obj: t.ObjectExpression, keyName: string): boolean {
  for (const prop of obj.properties) {
    if (t.isObjectProperty(prop) || t.isObjectMethod(prop)) {
      if (!prop.computed && t.isIdentifier(prop.key) && prop.key.name === keyName) {
        return true;
      }
      if (t.isStringLiteral(prop.key) && prop.key.value === keyName) {
        return true;
      }
    }
  }
  return false;
}

function buildDevMetaProperties(
  record: SolidAnalyzedNodeRecord,
  inferredName: string,
  existingObj?: t.ObjectExpression
): t.ObjectProperty[] {
  const props: t.ObjectProperty[] = [];
  if (!existingObj || !objectExpressionHasKey(existingObj, "name")) {
    props.push(t.objectProperty(t.identifier("name"), t.stringLiteral(inferredName)));
  }
  if (!existingObj || !objectExpressionHasKey(existingObj, "compilerId")) {
    props.push(t.objectProperty(t.identifier("compilerId"), t.stringLiteral(record.compilerId)));
  }
  if (!existingObj || !objectExpressionHasKey(existingObj, "location")) {
    props.push(t.objectProperty(t.identifier("location"), buildLocationAst(record.location)));
  }
  if (
    record.staticDeps.length > 0 &&
    (!existingObj || !objectExpressionHasKey(existingObj, "staticDeps"))
  ) {
    props.push(
      t.objectProperty(
        t.identifier("staticDeps"),
        t.arrayExpression(record.staticDeps.map((d) => t.stringLiteral(d)))
      )
    );
  }
  return props;
}

function injectOptionsAtIndex(
  callNode: t.CallExpression,
  optionsIndex: number,
  record: SolidAnalyzedNodeRecord,
  inferredName: string
): boolean {
  // Pad omitted leading arguments with `undefined` (e.g. `signal<string | undefined>()`)
  while (callNode.arguments.length < optionsIndex) {
    callNode.arguments.push(t.identifier("undefined"));
  }

  const existing = callNode.arguments[optionsIndex];
  if (!existing) {
    const props = buildDevMetaProperties(record, inferredName);
    callNode.arguments.push(t.objectExpression(props));
    return true;
  }

  if (t.isObjectExpression(existing)) {
    const extraProps = buildDevMetaProperties(record, inferredName, existing);
    if (extraProps.length === 0) return false;
    existing.properties.push(...extraProps);
    return true;
  }

  if (t.isExpression(existing)) {
    // Preserve user-supplied dynamic options object while attaching deterministic dev metadata
    const mergedProps: Array<t.ObjectProperty | t.SpreadElement> = [
      t.objectProperty(t.identifier("name"), t.stringLiteral(inferredName)),
      t.spreadElement(existing),
      t.objectProperty(t.identifier("compilerId"), t.stringLiteral(record.compilerId)),
      t.objectProperty(t.identifier("location"), buildLocationAst(record.location)),
    ];
    if (record.staticDeps.length > 0) {
      mergedProps.push(
        t.objectProperty(
          t.identifier("staticDeps"),
          t.arrayExpression(record.staticDeps.map((d) => t.stringLiteral(d)))
        )
      );
    }
    callNode.arguments[optionsIndex] = t.objectExpression(mergedProps);
    return true;
  }

  return false;
}

/**
 * Analyzes a SolidJS TypeScript / TSX / JSX module for Loom's 10 static safety & reactivity
 * diagnostics (`LOOM_SOLID_*`), records deterministic `compilerId`s + `staticDeps`, and
 * optionally injects lightweight dev-only metadata into `@loom-ui/solid` primitive calls
 * without interfering with `vite-plugin-solid`'s JSX transform.
 */
export function analyzeSolidSource(
  source: string,
  options: AnalyzeSolidOptions
): SolidAnalyzeResult {
  const posixFile = toPosixRelativePath(options.filename, options.rootDir);
  const instrument = Boolean(options.instrument);
  const sourceMaps = options.sourceMaps !== false;
  const diagnostics: LoomDiagnostic[] = [];
  const bindings: SolidAnalyzedNodeRecord[] = [];
  const idOrdinals = new Map<string, number>();

  const allocCompilerId = (enclosingSymbol: string, kind: SolidAnalyzedNodeKind): string => {
    const key = `${enclosingSymbol}:${kind}`;
    const ordinal = idOrdinals.get(key) ?? 0;
    idOrdinals.set(key, ordinal + 1);
    return `c:${posixFile}:${enclosingSymbol}:${kind}:${ordinal}`;
  };

  const recordNode = (
    kind: SolidAnalyzedNodeKind,
    enclosingSymbol: string,
    loc: t.SourceLocation | null | undefined,
    staticDeps: string[],
    target?: string
  ): SolidAnalyzedNodeRecord => {
    const record: SolidAnalyzedNodeRecord = {
      compilerId: allocCompilerId(enclosingSymbol, kind),
      kind,
      enclosingSymbol,
      location: toSourceLocation(posixFile, loc),
      staticDeps: [...staticDeps],
    };
    if (target !== undefined) {
      record.target = target;
    }
    bindings.push(record);
    return record;
  };

  let ast: t.File;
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
    const rawMsg = parseErr instanceof Error ? parseErr.message : String(parseErr);

    diagnostics.push(
      createSolidDiagnostic(
        "LOOM_SOLID_PARSE_ERROR",
        "error",
        `Failed to parse '${posixFile}': ${rawMsg}`,
        "Fix the TypeScript/TSX syntax error at the reported line and column.",
        {
          location: { file: posixFile, line, column },
          details: parseErr.reasonCode ? { reasonCode: parseErr.reasonCode } : undefined,
        }
      )
    );

    return {
      code: source,
      map: null,
      diagnostics,
      bindings: [],
    };
  }

  const imports = collectModuleImports(ast);
  const typeTable = collectTypeTable(ast);
  const tracker = buildSemanticTracker(ast, imports, typeTable);
  const checkedBindCalls = new WeakSet<t.Node>();
  const checkedMapCalls = new WeakSet<t.Node>();
  let didMutate = false;

  const inspectDestructuredObjectPattern = (
    pattern: t.ObjectPattern,
    propsType: t.TSType | null,
    componentName: string
  ): void => {
    const unsafeProps: string[] = [];
    let hasRest = false;

    for (const prop of pattern.properties) {
      if (t.isRestElement(prop)) {
        hasRest = true;
        const restName = t.isIdentifier(prop.argument) ? `...${prop.argument.name}` : "...rest";
        unsafeProps.push(restName);
        continue;
      }
      if (prop.computed) {
        unsafeProps.push("[computed]");
        continue;
      }
      const keyName = getPropertyKeyName(prop.key);
      if (!keyName) {
        unsafeProps.push("<prop>");
        continue;
      }
      const propType = propsType
        ? resolvePropTypeFromContainer(propsType, keyName, typeTable, new Set())
        : null;
      if (!isSafeDestructuredPropType(propType, typeTable, new Set())) {
        unsafeProps.push(keyName);
      }
    }

    if (unsafeProps.length > 0) {
      const formattedProps = unsafeProps.map((p) => `'${p}'`).join(", ");
      const suggestion = hasRest
        ? `Access reactive props via 'props.<name>', split rest props with Solid's 'splitProps(props, [...])', or pass explicit Loom capability handles (Readable<T>, Writable<T>, Binding<T>) if you want safe destructuring.`
        : `Read reactive props lazily via 'props.${unsafeProps[0]}' inside JSX/createMemo/createEffect, or pass an explicit Loom capability handle (Readable<T>, ReadonlySignal<T>, Writable<T>, Binding<T>) if you want to destructure safely.`;

      diagnostics.push(
        createSolidDiagnostic(
          "LOOM_SOLID_DESTRUCTURED_PROPS",
          "warning",
          `Component '${componentName}' destructures reactive Solid prop(s) ${formattedProps}, which reads them once and breaks reactivity.`,
          suggestion,
          {
            location: toSourceLocation(posixFile, pattern.loc),
            relatedIds: [componentName, ...unsafeProps],
            details: { component: componentName, props: unsafeProps },
          }
        )
      );
    }
  };

  const inspectTopLevelReads = (
    body: t.BlockStatement,
    componentName: string,
    fnPath: NodePath<t.Function>,
    propsParamName: string | null,
    propsType: t.TSType | null
  ): void => {
    const scan = (node: t.Node | null | undefined): void => {
      if (!node || typeof node !== "object") return;
      if (
        isFunctionBoundary(node) ||
        t.isJSXElement(node) ||
        t.isJSXFragment(node)
      ) {
        return;
      }

      if (t.isCallExpression(node) || t.isOptionalCallExpression(node)) {
        const callee = node.callee;
        if (t.isExpression(callee)) {
          const origin = resolveCallOrigin(callee, fnPath, imports);
          if (origin && (origin.name === "untrack" || origin.name === "createSelector")) {
            return;
          }
        }

        // Case A: zero-arg `.get()` on Loom signal/computed/resource handle
        if (
          node.arguments.length === 0 &&
          (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) &&
          !callee.computed &&
          t.isIdentifier(callee.property) &&
          callee.property.name === "get"
        ) {
          const receiver = extractMemberPath(callee.object) ?? "signal";
          diagnostics.push(
            createSolidDiagnostic(
              "LOOM_SOLID_TOP_LEVEL_READ",
              "warning",
              `Calling '${receiver}.get()' at the top level of component '${componentName}' reads a non-reactive one-time snapshot because Solid components run once untracked.`,
              `Move '${receiver}.get()' inside JSX, createMemo()/computed(), or createEffect()/effect() for reactive updates, or use '${receiver}.peek()' for an intentional one-time snapshot.`,
              {
                location: toSourceLocation(posixFile, node.loc),
                relatedIds: [componentName, receiver],
                details: { component: componentName, target: `${receiver}.get()` },
              }
            )
          );
          scan(callee.object);
          return;
        }

        // Case B: zero-arg call to tracked Solid signal/memo/resource getter (`count()`, `doubled()`)
        if (node.arguments.length === 0 && t.isIdentifier(callee)) {
          const b = fnPath.scope.getBinding(callee.name);
          if (b && tracker.solidSignalGetters.has(b)) {
            diagnostics.push(
              createSolidDiagnostic(
                "LOOM_SOLID_TOP_LEVEL_READ",
                "warning",
                `Calling reactive getter '${callee.name}()' at the top level of component '${componentName}' reads a non-reactive one-time snapshot because Solid components run once untracked.`,
                `Move '${callee.name}()' inside JSX, createMemo()/computed(), or createEffect()/effect() for reactive updates, or wrap it in 'untrack(() => ${callee.name}())' for an intentional one-time snapshot.`,
                {
                  location: toSourceLocation(posixFile, node.loc),
                  relatedIds: [componentName, callee.name],
                  details: { component: componentName, target: `${callee.name}()` },
                }
              )
            );
            return;
          }
        }

        // Case C: zero-arg call to a prop explicitly typed as `Accessor<T>` (`props.count()`)
        if (
          node.arguments.length === 0 &&
          propsParamName !== null &&
          propsType !== null &&
          (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) &&
          !callee.computed &&
          t.isIdentifier(callee.object) &&
          callee.object.name === propsParamName &&
          t.isIdentifier(callee.property)
        ) {
          const propType = resolvePropTypeFromContainer(
            propsType,
            callee.property.name,
            typeTable,
            new Set()
          );
          if (
            propType &&
            propType !== "method" &&
            t.isTSTypeReference(propType) &&
            getEntityRightmostName(propType.typeName) === "Accessor"
          ) {
            const target = `${propsParamName}.${callee.property.name}`;
            diagnostics.push(
              createSolidDiagnostic(
                "LOOM_SOLID_TOP_LEVEL_READ",
                "warning",
                `Calling reactive accessor '${target}()' at the top level of component '${componentName}' reads a non-reactive one-time snapshot because Solid components run once untracked.`,
                `Move '${target}()' inside JSX, createMemo()/computed(), or createEffect()/effect() for reactive updates, or wrap it in 'untrack(() => ${target}())' for an intentional one-time snapshot.`,
                {
                  location: toSourceLocation(posixFile, node.loc),
                  relatedIds: [componentName, target],
                  details: { component: componentName, target: `${target}()` },
                }
              )
            );
            return;
          }
        }
      }

      walkNodeChildren(node, scan);
    };

    for (const stmt of body.body) {
      scan(stmt);
    }
  };

  const inspectMemoBodyForWrites = (
    fnBody: t.Node,
    fnScopePath: NodePath,
    memoName: string,
    enclosingSymbol: string
  ): void => {
    const scan = (node: t.Node | null | undefined): void => {
      if (!node || typeof node !== "object") return;
      if (isFunctionBoundary(node)) return;

      if (t.isCallExpression(node) || t.isOptionalCallExpression(node)) {
        const callee = node.callee;

        // Synchronous helpers `batch(() => ...)` / `untrack(() => ...)` still execute synchronously inside the memo
        if (t.isExpression(callee)) {
          const origin = resolveCallOrigin(callee, fnScopePath, imports);
          if (origin && (origin.name === "batch" || origin.name === "untrack")) {
            const firstArg = node.arguments[0];
            if (firstArg && t.isExpression(firstArg)) {
              const unwrappedArg = unwrapExpression(firstArg);
              if (
                t.isArrowFunctionExpression(unwrappedArg) ||
                t.isFunctionExpression(unwrappedArg)
              ) {
                scan(unwrappedArg.body);
                return;
              }
            }
          }
        }

        // Tracked Solid signal setter `setX(...)`
        if (t.isIdentifier(callee)) {
          const b = fnScopePath.scope.getBinding(callee.name);
          if (b && tracker.solidSignalSetters.has(b)) {
            diagnostics.push(
              createSolidDiagnostic(
                "LOOM_SOLID_WRITE_IN_MEMO",
                "error",
                `Signal setter '${callee.name}(...)' is called synchronously inside '${memoName}(...)'. Derivations must remain pure and side-effect free.`,
                `Remove the state write from '${memoName}(...)' and perform writes in event handlers, actions, or createEffect()/effect().`,
                {
                  location: toSourceLocation(posixFile, node.loc),
                  relatedIds: [enclosingSymbol, callee.name],
                  details: { primitive: memoName, writer: callee.name },
                }
              )
            );
          }
        }

        // Loom Writable/Binding `.set(...)` or `.update(...)`
        if (
          (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) &&
          !callee.computed &&
          t.isIdentifier(callee.property) &&
          (callee.property.name === "set" || callee.property.name === "update")
        ) {
          const method = callee.property.name;
          const objBinding = t.isIdentifier(callee.object)
            ? fnScopePath.scope.getBinding(callee.object.name)
            : undefined;
          const isKnownMap = objBinding !== undefined && tracker.mapLikeBindings.has(objBinding);
          const isKnownWritable = objBinding !== undefined && tracker.loomWritables.has(objBinding);

          if (!isKnownMap && (isKnownWritable || node.arguments.length === 1)) {
            const receiver = extractMemberPath(callee.object) ?? "signal";
            diagnostics.push(
              createSolidDiagnostic(
                "LOOM_SOLID_WRITE_IN_MEMO",
                "error",
                `Signal write '${receiver}.${method}(...)' is called synchronously inside '${memoName}(...)'. Derivations must remain pure and side-effect free.`,
                `Remove '${receiver}.${method}(...)' from '${memoName}(...)' and perform writes in event handlers, actions, or createEffect()/effect().`,
                {
                  location: toSourceLocation(posixFile, node.loc),
                  relatedIds: [enclosingSymbol, receiver],
                  details: { primitive: memoName, writer: `${receiver}.${method}` },
                }
              )
            );
          }
        }
      }

      walkNodeChildren(node, scan);
    };

    scan(fnBody);
  };

  traverse(ast, {
    // Rules 2 & 3: Component props destructuring & top-level reactive reads
    Function(fnPath: NodePath<t.Function>) {
      if (isInsideReactiveCallArg(fnPath)) return;

      const fnName = getFunctionName(fnPath);
      const { returnsJsx, hasOwnJsx } = functionReturnsJsx(fnPath.node);
      const isPascalComponent = isPascalCase(fnName) && returnsJsx;
      const isComponent = returnsJsx || (isPascalCase(fnName) && hasOwnJsx);

      if (isPascalComponent && fnName) {
        const propsType = getComponentPropsType(fnPath);
        const firstParam = fnPath.node.params[0];

        // 2a. Parameter destructuring: `function Card({ title }: Props)`
        if (firstParam) {
          const targetParam = t.isAssignmentPattern(firstParam) ? firstParam.left : firstParam;
          if (t.isObjectPattern(targetParam)) {
            inspectDestructuredObjectPattern(targetParam, propsType, fnName);
          } else if (t.isIdentifier(targetParam) && t.isBlockStatement(fnPath.node.body)) {
            // 2b. Top-level `const { title } = props` inside component body
            const propsParamName = targetParam.name;
            const propsParamBinding = fnPath.scope.getBinding(propsParamName);
            const scanForPropsDestruct = (node: t.Node | null | undefined): void => {
              if (!node || typeof node !== "object") return;
              if (isFunctionBoundary(node) || t.isJSXElement(node) || t.isJSXFragment(node)) {
                return;
              }
              if (t.isVariableDeclarator(node) && t.isObjectPattern(node.id) && node.init) {
                const unwrappedInit = unwrapExpression(node.init);
                if (t.isIdentifier(unwrappedInit) && unwrappedInit.name === propsParamName) {
                  const initBinding = fnPath.scope.getBinding(unwrappedInit.name);
                  if (!propsParamBinding || initBinding === propsParamBinding) {
                    inspectDestructuredObjectPattern(node.id, propsType, fnName);
                  }
                }
              }
              walkNodeChildren(node, scanForPropsDestruct);
            };
            for (const stmt of fnPath.node.body.body) {
              scanForPropsDestruct(stmt);
            }
          }
        }
      }

      // 3. Top-level signal/memo reads inside block-bodied component function
      if (isComponent && t.isBlockStatement(fnPath.node.body)) {
        const componentName = fnName ?? "anonymous";
        const firstParam = fnPath.node.params[0];
        const targetParam = firstParam
          ? t.isAssignmentPattern(firstParam)
            ? firstParam.left
            : firstParam
          : null;
        const propsParamName = targetParam && t.isIdentifier(targetParam) ? targetParam.name : null;
        const propsType = propsParamName ? getComponentPropsType(fnPath) : null;
        inspectTopLevelReads(fnPath.node.body, componentName, fnPath, propsParamName, propsType);
      }
    },

    // Rule 5: `.map(...)` inside JSX expression container returning JSX
    JSXExpressionContainer(containerPath) {
      const exprNode = containerPath.node.expression;
      if (t.isJSXEmptyExpression(exprNode)) return;
      const enclosingSymbol = getEnclosingSymbol(containerPath);

      const scanForJsxMap = (node: t.Node | null | undefined): void => {
        if (!node || typeof node !== "object") return;
        // Stop at nested JSX elements/fragments — their own JSXExpressionContainers will be visited separately
        if (t.isJSXElement(node) || t.isJSXFragment(node)) return;

        if (
          (t.isCallExpression(node) || t.isOptionalCallExpression(node)) &&
          !checkedMapCalls.has(node)
        ) {
          const callee = node.callee;
          if (
            (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) &&
            !callee.computed &&
            t.isIdentifier(callee.property) &&
            callee.property.name === "map" &&
            node.arguments.length >= 1
          ) {
            const cbArg = node.arguments[0];
            if (cbArg && t.isExpression(cbArg)) {
              const unwrappedCb = unwrapExpression(cbArg);
              if (
                (t.isArrowFunctionExpression(unwrappedCb) ||
                  t.isFunctionExpression(unwrappedCb)) &&
                functionReturnsJsx(unwrappedCb).returnsJsx
              ) {
                checkedMapCalls.add(node);
                const listExpr = extractMemberPath(callee.object) ?? "array";
                diagnostics.push(
                  createSolidDiagnostic(
                    "LOOM_SOLID_ARRAY_MAP_IN_JSX",
                    "warning",
                    `Using '.map(...)' inside JSX in '${enclosingSymbol}' recreates DOM nodes on every list update in SolidJS.`,
                    `Replace '${listExpr}.map(...)' with Solid's <For each={...}> (for keyed objects) or <Index each={...}> (for primitive values) to preserve DOM identity and input focus.`,
                    {
                      location: toSourceLocation(posixFile, node.loc),
                      relatedIds: [enclosingSymbol, listExpr],
                      details: { component: enclosingSymbol, list: listExpr },
                    }
                  )
                );
              }
            }
          }
        }

        // Do not descend into non-map callback bodies here; nested JSX inside them has its own JSXExpressionContainer
        if (isFunctionBoundary(node)) return;
        walkNodeChildren(node, scanForJsxMap);
      };

      scanForJsxMap(exprNode);
    },

    // Rules 4, 8, 9, 10 (JSX attributes): raw HTML, binding targets, conflicts, writability
    JSXOpeningElement(openingPath) {
      const nameNode = openingPath.node.name;
      const tagName = t.isJSXIdentifier(nameNode) ? nameNode.name : null;
      const isIntrinsic = tagName !== null && isIntrinsicTagName(tagName);
      const enclosingSymbol = getEnclosingSymbol(openingPath);

      let hasBindValue = false;
      let hasBindChecked = false;

      // Pre-scan attributes to detect bindValue / bindChecked regardless of attribute ordering
      for (const attr of openingPath.node.attributes) {
        if (!t.isJSXAttribute(attr)) continue;
        if (t.isJSXNamespacedName(attr.name)) {
          if (attr.name.namespace.name === "use") {
            if (attr.name.name.name === "bindValue") hasBindValue = true;
            if (attr.name.name.name === "bindChecked") hasBindChecked = true;
          }
        } else if (t.isJSXIdentifier(attr.name)) {
          if (attr.name.name === "bindValue") hasBindValue = true;
          if (attr.name.name === "bindChecked") hasBindChecked = true;
          if (
            attr.name.name === "ref" &&
            attr.value &&
            t.isJSXExpressionContainer(attr.value) &&
            t.isExpression(attr.value.expression)
          ) {
            const refExpr = unwrapExpression(attr.value.expression);
            if (t.isCallExpression(refExpr)) {
              const origin = resolveCallOrigin(refExpr.callee, openingPath, imports);
              if (origin && (origin.source === "loom" || origin.source === "fallback")) {
                if (origin.name === "bindValue") hasBindValue = true;
                if (origin.name === "bindChecked") hasBindChecked = true;
              }
            }
          }
        }
      }

      for (const attrPath of openingPath.get("attributes")) {
        if (!attrPath.isJSXAttribute()) continue;
        const attrNode = attrPath.node;
        const attrLoc = attrNode.loc;

        // Namespaced attributes: `use:*`, `prop:*`, `attr:*`
        if (t.isJSXNamespacedName(attrNode.name)) {
          const ns = attrNode.name.namespace.name;
          const local = attrNode.name.name.name;

          // Rule 4: forbidden prop:innerHTML / attr:innerHTML / prop:outerHTML / attr:outerHTML
          if (isIntrinsic && (ns === "prop" || ns === "attr") && FORBIDDEN_RAW_HTML_ATTRS.has(local)) {
            diagnostics.push(
              createSolidDiagnostic(
                "LOOM_SOLID_RAW_HTML_FORBIDDEN",
                "error",
                `Setting '${ns}:${local}' directly on <${tagName}> is forbidden for XSS safety.`,
                "Use text interpolation for safe escaped text, or opt in explicitly with branded rawHtml(trustedHtml) + use:applyRawHtml={rawHtml(...)} from '@loom-ui/solid'.",
                {
                  location: toSourceLocation(posixFile, attrLoc),
                  relatedIds: [enclosingSymbol],
                  details: { attribute: `${ns}:${local}`, element: tagName },
                }
              )
            );
            continue;
          }

          // Rule 9: conflicting prop:value / attr:value or prop:checked / attr:checked
          if (isIntrinsic && (ns === "prop" || ns === "attr") && local === "value" && hasBindValue) {
            diagnostics.push(
              createSolidDiagnostic(
                "LOOM_SOLID_CONFLICTING_BINDING",
                "error",
                `Conflicting '${ns}:value' and 'bindValue' on <${tagName}>.`,
                "Remove the conflicting 'value' binding when using 'use:bindValue' / 'bindValue'; it manages the element value automatically.",
                {
                  location: toSourceLocation(posixFile, attrLoc),
                  relatedIds: [enclosingSymbol],
                  details: { element: tagName, conflict: `${ns}:value` },
                }
              )
            );
            continue;
          }

          if (isIntrinsic && (ns === "prop" || ns === "attr") && local === "checked" && hasBindChecked) {
            diagnostics.push(
              createSolidDiagnostic(
                "LOOM_SOLID_CONFLICTING_BINDING",
                "error",
                `Conflicting '${ns}:checked' and 'bindChecked' on <${tagName}>.`,
                "Remove the conflicting 'checked' binding when using 'use:bindChecked' / 'bindChecked'; it manages checked state automatically.",
                {
                  location: toSourceLocation(posixFile, attrLoc),
                  relatedIds: [enclosingSymbol],
                  details: { element: tagName, conflict: `${ns}:checked` },
                }
              )
            );
            continue;
          }

          // Rules 8 & 10: `use:bindValue` / `use:bindChecked`
          if (ns === "use" && (local === "bindValue" || local === "bindChecked")) {
            validateJsxBindingAttr(
              local,
              `use:${local}`,
              tagName,
              isIntrinsic,
              attrNode,
              attrPath,
              enclosingSymbol
            );
            continue;
          }

          continue;
        }

        // Standard identifier attributes
        const attrName = attrNode.name.name;

        // Rule 4: innerHTML / outerHTML / dangerouslySetInnerHTML
        if (
          FORBIDDEN_RAW_HTML_ATTRS.has(attrName) &&
          (isIntrinsic || attrName === "dangerouslySetInnerHTML")
        ) {
          diagnostics.push(
            createSolidDiagnostic(
              "LOOM_SOLID_RAW_HTML_FORBIDDEN",
              "error",
              `'${attrName}' is forbidden on <${tagName ?? "element"}> for XSS safety.`,
              "Use text interpolation for safe escaped text, or opt in explicitly with branded rawHtml(trustedHtml) + use:applyRawHtml={rawHtml(...)} from '@loom-ui/solid'.",
              {
                location: toSourceLocation(posixFile, attrLoc),
                relatedIds: [enclosingSymbol],
                details: { attribute: attrName, element: tagName ?? "unknown" },
              }
            )
          );
          continue;
        }

        // Rules 8 & 10: direct `bindValue` / `bindChecked` JSX attribute
        if (attrName === "bindValue" || attrName === "bindChecked") {
          validateJsxBindingAttr(
            attrName,
            attrName,
            tagName,
            isIntrinsic,
            attrNode,
            attrPath,
            enclosingSymbol
          );
          continue;
        }

        // Rule 8 & 10: `ref={bindValue(sig)}` / `ref={bindChecked(sig)}`
        if (
          attrName === "ref" &&
          attrNode.value &&
          t.isJSXExpressionContainer(attrNode.value) &&
          t.isExpression(attrNode.value.expression)
        ) {
          const refExpr = unwrapExpression(attrNode.value.expression);
          if (t.isCallExpression(refExpr)) {
            const origin = resolveCallOrigin(refExpr.callee, attrPath, imports);
            if (
              origin &&
              (origin.source === "loom" || origin.source === "fallback") &&
              (origin.name === "bindValue" || origin.name === "bindChecked")
            ) {
              const kind = origin.name;
              if (isIntrinsic && tagName) {
                const validTarget =
                  kind === "bindValue"
                    ? tagName === "input" || tagName === "textarea" || tagName === "select"
                    : tagName === "input";
                if (!validTarget) {
                  diagnostics.push(
                    createSolidDiagnostic(
                      "LOOM_SOLID_INVALID_BINDING_TARGET",
                      "error",
                      `'${kind}' is not valid on <${tagName}>.`,
                      kind === "bindValue"
                        ? "Use 'bindValue' only on <input>, <textarea>, or <select> elements."
                        : "Use 'bindChecked' only on <input> elements.",
                      {
                        location: toSourceLocation(posixFile, attrLoc),
                        relatedIds: [enclosingSymbol],
                        details: { binding: kind, element: tagName },
                      }
                    )
                  );
                }
              }
            }
          }
          continue;
        }

        // Rule 9: conflicting `value` + `bindValue` or `checked` + `bindChecked`
        if (isIntrinsic && attrName === "value" && hasBindValue) {
          diagnostics.push(
            createSolidDiagnostic(
              "LOOM_SOLID_CONFLICTING_BINDING",
              "error",
              `Conflicting 'value' and 'bindValue' on <${tagName}>.`,
              "Remove 'value' when using 'use:bindValue' / 'bindValue'; two-way bindings synchronize the value property automatically.",
              {
                location: toSourceLocation(posixFile, attrLoc),
                relatedIds: [enclosingSymbol],
                details: { element: tagName, conflict: "value" },
              }
            )
          );
          continue;
        }
        if (isIntrinsic && attrName === "checked" && hasBindChecked) {
          diagnostics.push(
            createSolidDiagnostic(
              "LOOM_SOLID_CONFLICTING_BINDING",
              "error",
              `Conflicting 'checked' and 'bindChecked' on <${tagName}>.`,
              "Remove 'checked' when using 'use:bindChecked' / 'bindChecked'; two-way bindings synchronize the checked property automatically.",
              {
                location: toSourceLocation(posixFile, attrLoc),
                relatedIds: [enclosingSymbol],
                details: { element: tagName, conflict: "checked" },
              }
            )
          );
          continue;
        }
      }
    },

    // Rules 6, 7, 10 (call expressions) + Dev instrumentation & node recording
    CallExpression(callPath) {
      const origin = resolveCallOrigin(callPath.node.callee, callPath, imports);
      if (!origin) return;

      const enclosingSymbol = getEnclosingSymbol(callPath);

      // Rule 6: Signal writes inside `createMemo(...)` or `computed(...)`
      if (
        (origin.name === "createMemo" && (origin.source === "solid" || origin.source === "fallback")) ||
        (origin.name === "computed" && (origin.source === "loom" || origin.source === "fallback"))
      ) {
        const fnArg = callPath.node.arguments[0];
        if (fnArg && t.isExpression(fnArg)) {
          const unwrapped = unwrapExpression(fnArg);
          if (t.isArrowFunctionExpression(unwrapped) || t.isFunctionExpression(unwrapped)) {
            const argPath = callPath.get("arguments.0") as NodePath;
            inspectMemoBodyForWrites(unwrapped.body, argPath, origin.name, enclosingSymbol);
          } else if (t.isIdentifier(unwrapped)) {
            const b = callPath.scope.getBinding(unwrapped.name);
            if (b) {
              if (b.path.isFunctionDeclaration()) {
                inspectMemoBodyForWrites(b.path.node.body, b.path, origin.name, enclosingSymbol);
              } else if (b.path.isVariableDeclarator() && b.path.node.init) {
                const initUnwrapped = unwrapExpression(b.path.node.init);
                if (
                  t.isArrowFunctionExpression(initUnwrapped) ||
                  t.isFunctionExpression(initUnwrapped)
                ) {
                  inspectMemoBodyForWrites(
                    initUnwrapped.body,
                    b.path,
                    origin.name,
                    enclosingSymbol
                  );
                }
              }
            }
          }
        }
      }

      // Rule 7: `async` function passed directly to `createEffect` / `createRenderEffect` / `createComputed` / `effect`
      if (
        ((origin.name === "createEffect" ||
          origin.name === "createRenderEffect" ||
          origin.name === "createComputed") &&
          (origin.source === "solid" || origin.source === "fallback")) ||
        (origin.name === "effect" && (origin.source === "loom" || origin.source === "fallback"))
      ) {
        const fnArg = callPath.node.arguments[0];
        if (fnArg && t.isExpression(fnArg)) {
          const unwrapped = unwrapExpression(fnArg);
          let isAsync = false;
          if (
            (t.isArrowFunctionExpression(unwrapped) || t.isFunctionExpression(unwrapped)) &&
            unwrapped.async
          ) {
            isAsync = true;
          } else if (t.isIdentifier(unwrapped)) {
            const b = callPath.scope.getBinding(unwrapped.name);
            if (b && tracker.asyncFunctions.has(b)) {
              isAsync = true;
            }
          }

          if (isAsync) {
            diagnostics.push(
              createSolidDiagnostic(
                "LOOM_SOLID_ASYNC_EFFECT",
                "warning",
                `Passing an 'async' function directly to '${origin.name}(...)' breaks reactive tracking after 'await' and can commit stale async results.`,
                "Use 'resource(source, fetcher)' from '@loom-ui/solid' for reactive async data fetching with AbortController cancellation and stale-response rejection.",
                {
                  location: toSourceLocation(posixFile, fnArg.loc ?? callPath.node.loc),
                  relatedIds: [enclosingSymbol, origin.name],
                  details: { primitive: origin.name },
                }
              )
            );
          }
        }
      }

      // Rule 10: Direct `bindValue(...)` / `bindChecked(...)` calls
      if (
        (origin.name === "bindValue" || origin.name === "bindChecked") &&
        (origin.source === "loom" || origin.source === "fallback") &&
        !checkedBindCalls.has(callPath.node)
      ) {
        checkedBindCalls.add(callPath.node);
        const args = callPath.node.arguments;
        let targetExpr: t.Expression | null = null;
        if (args.length === 1 && args[0] && t.isExpression(args[0])) {
          targetExpr = args[0];
        } else if (args.length >= 2 && args[1] && t.isExpression(args[1])) {
          const second = unwrapExpression(args[1]);
          if (t.isArrowFunctionExpression(second) && t.isExpression(second.body)) {
            targetExpr = second.body;
          } else if (
            t.isObjectExpression(second) &&
            args[0] &&
            t.isExpression(args[0])
          ) {
            // Curried `bindValue(target, meta)` form
            targetExpr = args[0];
          } else {
            targetExpr = second;
          }
        }

        if (targetExpr) {
          const reason = checkNonWritableBindingTarget(
            targetExpr,
            callPath,
            imports,
            tracker,
            typeTable
          );
          if (reason !== null) {
            diagnostics.push(
              createSolidDiagnostic(
                "LOOM_SOLID_NON_WRITABLE_BINDING",
                "error",
                `Invalid '${origin.name}' target: ${reason}.`,
                "Pass a Writable<T> signal (or fromSolidSignal([get, set])) or an explicit binding({ get, set }) adapter from '@loom-ui/solid'.",
                {
                  location: toSourceLocation(posixFile, targetExpr.loc ?? callPath.node.loc),
                  relatedIds: [enclosingSymbol, origin.name],
                  details: { binding: origin.name, reason },
                }
              )
            );
          } else {
            const targetPath = extractMemberPath(targetExpr);
            const staticDeps = targetPath
              ? [targetPath]
              : extractSolidStaticDeps(targetExpr, callPath, tracker);
            const record = recordNode(
              origin.name,
              enclosingSymbol,
              callPath.node.loc,
              staticDeps,
              targetPath ?? origin.name
            );
            // Instrument 1-arg curried form `bindValue(target)` -> `bindValue(target, meta)`
            if (instrument && args.length === 1) {
              const metaName = targetPath
                ? `${enclosingSymbol}.${origin.name}(${targetPath})`
                : `${enclosingSymbol}.${origin.name}`;
              if (injectOptionsAtIndex(callPath.node, 1, record, metaName)) {
                didMutate = true;
              }
            }
          }
        }
        return;
      }

      // Record & optionally instrument `@loom-ui/solid` primitives (`signal`, `computed`, `effect`, `resource`, `binding`, `fromSolidSignal`, `fromSolidAccessor`)
      if (origin.source === "loom" || origin.source === "fallback") {
        const assignedName = getAssignedVariableName(callPath);

        if (origin.name === "signal" || origin.name === "fromSolidSignal") {
          const name = assignedName ?? `${enclosingSymbol}.signal`;
          const record = recordNode("signal", enclosingSymbol, callPath.node.loc, [], name);
          if (instrument && injectOptionsAtIndex(callPath.node, 1, record, name)) {
            didMutate = true;
          }
          return;
        }

        if (origin.name === "fromSolidAccessor") {
          const name = assignedName ?? `${enclosingSymbol}.signal`;
          const record = recordNode("signal", enclosingSymbol, callPath.node.loc, [], name);
          if (instrument && injectOptionsAtIndex(callPath.node, 1, record, name)) {
            didMutate = true;
          }
          return;
        }

        if (origin.name === "computed") {
          const fnArg = callPath.node.arguments[0];
          const staticDeps = fnArg
            ? extractSolidStaticDeps(fnArg, callPath, tracker)
            : [];
          const name = assignedName ?? `${enclosingSymbol}.computed`;
          const record = recordNode("computed", enclosingSymbol, callPath.node.loc, staticDeps, name);
          if (instrument && injectOptionsAtIndex(callPath.node, 1, record, name)) {
            didMutate = true;
          }
          return;
        }

        if (origin.name === "effect") {
          const fnArg = callPath.node.arguments[0];
          const staticDeps = fnArg
            ? extractSolidStaticDeps(fnArg, callPath, tracker)
            : [];
          const name = assignedName ?? `${enclosingSymbol}.effect`;
          const record = recordNode("effect", enclosingSymbol, callPath.node.loc, staticDeps, name);
          if (instrument && injectOptionsAtIndex(callPath.node, 1, record, name)) {
            didMutate = true;
          }
          return;
        }

        if (origin.name === "resource") {
          const srcArg = callPath.node.arguments[0];
          const staticDeps = srcArg
            ? extractSolidStaticDeps(srcArg, callPath, tracker)
            : [];
          const name = assignedName ?? `${enclosingSymbol}.resource`;
          const record = recordNode("resource", enclosingSymbol, callPath.node.loc, staticDeps, name);
          if (
            instrument &&
            callPath.node.arguments.length >= 2 &&
            injectOptionsAtIndex(callPath.node, 2, record, name)
          ) {
            didMutate = true;
          }
          return;
        }

        if (origin.name === "binding") {
          const optsArg = callPath.node.arguments[0];
          const staticDeps = optsArg
            ? extractSolidStaticDeps(optsArg, callPath, tracker)
            : [];
          const name = assignedName ?? `${enclosingSymbol}.binding`;
          const record = recordNode("binding", enclosingSymbol, callPath.node.loc, staticDeps, name);
          if (
            instrument &&
            callPath.node.arguments.length >= 1 &&
            injectOptionsAtIndex(callPath.node, 0, record, name)
          ) {
            didMutate = true;
          }
          return;
        }
      }

      // Record vanilla Solid `createMemo` / `createEffect` nodes for static check visibility (never mutating Solid calls!)
      if (origin.source === "solid") {
        const assignedName = getAssignedVariableName(callPath);
        if (origin.name === "createMemo") {
          const fnArg = callPath.node.arguments[0];
          const staticDeps = fnArg ? extractSolidStaticDeps(fnArg, callPath, tracker) : [];
          recordNode(
            "memo",
            enclosingSymbol,
            callPath.node.loc,
            staticDeps,
            assignedName ?? `${enclosingSymbol}.memo`
          );
        } else if (origin.name === "createEffect" || origin.name === "createRenderEffect") {
          const fnArg = callPath.node.arguments[0];
          const staticDeps = fnArg ? extractSolidStaticDeps(fnArg, callPath, tracker) : [];
          recordNode(
            "effect",
            enclosingSymbol,
            callPath.node.loc,
            staticDeps,
            assignedName ?? `${enclosingSymbol}.effect`
          );
        }
      }
    },
  });

  function validateJsxBindingAttr(
    kind: "bindValue" | "bindChecked",
    displayAttr: string,
    tagName: string | null,
    isIntrinsic: boolean,
    attrNode: t.JSXAttribute,
    attrPath: NodePath<t.JSXAttribute>,
    enclosingSymbol: string
  ): void {
    const attrLoc = attrNode.loc;

    // Rule 8: invalid target element
    if (isIntrinsic && tagName) {
      const validTarget =
        kind === "bindValue"
          ? tagName === "input" || tagName === "textarea" || tagName === "select"
          : tagName === "input";
      if (!validTarget) {
        diagnostics.push(
          createSolidDiagnostic(
            "LOOM_SOLID_INVALID_BINDING_TARGET",
            "error",
            `'${displayAttr}' is not valid on <${tagName}>.`,
            kind === "bindValue"
              ? "Use 'use:bindValue' / 'bindValue' only on <input>, <textarea>, or <select> elements."
              : "Use 'use:bindChecked' / 'bindChecked' only on <input> elements.",
            {
              location: toSourceLocation(posixFile, attrLoc),
              relatedIds: [enclosingSymbol],
              details: { binding: kind, element: tagName },
            }
          )
        );
        return;
      }
    }

    // Rule 10: non-writable target expression
    const valNode = attrNode.value;
    if (!valNode || t.isStringLiteral(valNode)) {
      diagnostics.push(
        createSolidDiagnostic(
          "LOOM_SOLID_NON_WRITABLE_BINDING",
          "error",
          `'${displayAttr}' on <${tagName ?? "element"}> requires a writable Bindable<T> handle (Writable<T> or Binding<T>).`,
          `Pass a Writable signal or binding({ get, set }) adapter, e.g. ${displayAttr}={mySignal}.`,
          {
            location: toSourceLocation(posixFile, attrLoc),
            relatedIds: [enclosingSymbol],
            details: { binding: kind, element: tagName ?? "unknown" },
          }
        )
      );
      return;
    }

    if (t.isJSXExpressionContainer(valNode)) {
      if (t.isJSXEmptyExpression(valNode.expression)) {
        diagnostics.push(
          createSolidDiagnostic(
            "LOOM_SOLID_NON_WRITABLE_BINDING",
            "error",
            `'${displayAttr}' on <${tagName ?? "element"}> cannot be empty.`,
            `Pass a Writable signal or binding({ get, set }) adapter, e.g. ${displayAttr}={mySignal}.`,
            {
              location: toSourceLocation(posixFile, attrLoc),
              relatedIds: [enclosingSymbol],
              details: { binding: kind, element: tagName ?? "unknown" },
            }
          )
        );
        return;
      }

      const targetExpr = valNode.expression;
      const reason = checkNonWritableBindingTarget(
        targetExpr,
        attrPath,
        imports,
        tracker,
        typeTable
      );
      if (reason !== null) {
        diagnostics.push(
          createSolidDiagnostic(
            "LOOM_SOLID_NON_WRITABLE_BINDING",
            "error",
            `Invalid '${displayAttr}' target on <${tagName ?? "element"}>: ${reason}.`,
            "Pass a Writable<T> signal (or fromSolidSignal([get, set])) or an explicit binding({ get, set }) adapter from '@loom-ui/solid'.",
            {
              location: toSourceLocation(posixFile, attrLoc),
              relatedIds: [enclosingSymbol],
              details: { binding: kind, element: tagName ?? "unknown", reason },
            }
          )
        );
        return;
      }

      const targetPath = extractMemberPath(targetExpr);
      const staticDeps = targetPath
        ? [targetPath]
        : extractSolidStaticDeps(targetExpr, attrPath, tracker);
      recordNode(kind, enclosingSymbol, attrLoc, staticDeps, targetPath ?? kind);
    }
  }

  // Production (`instrument: false`) or no AST mutations -> return original source untouched!
  if (!instrument || !didMutate) {
    return {
      code: source,
      map: null,
      diagnostics,
      bindings,
    };
  }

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
    bindings,
  };
}
