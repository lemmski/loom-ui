import * as t from "@babel/types";
import _traverse from "@babel/traverse";
import type { NodePath } from "@babel/traverse";
import type { LoomDiagnostic } from "@loom-ui/core";
import { createCompileDiagnostic, toSourceLocation } from "./diagnostics.js";
import { extractMemberPath } from "./dom-metadata.js";

const traverse: typeof _traverse.default =
  (_traverse as unknown as { default?: typeof _traverse.default }).default ??
  (_traverse as unknown as typeof _traverse.default);

const REACTIVE_CALL_NAMES = new Set<string>([
  "computed",
  "effect",
  "resource",
  "binding",
  "untrack",
  "batch",
  "createBranch",
  "createRoot",
  "onCleanup",
  "runWithOwner",
  "mount",
]);

function getCalleeName(callee: t.Expression | t.V8IntrinsicIdentifier): string | null {
  if (t.isIdentifier(callee)) {
    return callee.name;
  }
  if (
    t.isMemberExpression(callee) &&
    !callee.computed &&
    t.isIdentifier(callee.property)
  ) {
    return callee.property.name;
  }
  return null;
}

/**
 * Checks whether a function path is directly passed as a callback argument
 * to a reactive primitive (`computed(...)`, `effect(...)`, `resource(...)`, etc.).
 */
function isInsideReactiveCallArg(fnPath: NodePath<t.Function>): boolean {
  let cur: NodePath | null = fnPath.parentPath;
  while (cur) {
    if (cur.isCallExpression()) {
      const name = getCalleeName(cur.node.callee);
      if (name && REACTIVE_CALL_NAMES.has(name)) {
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

/**
 * Extracts a function's name when available (FunctionDeclaration id, VariableDeclarator id, etc.).
 */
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

function isPascalCase(name: string | null): boolean {
  return Boolean(name && /^[A-Z]/.test(name));
}

/**
 * Checks whether `node` contains a `JSXElement` or `JSXFragment` without crossing
 * into nested function boundaries.
 */
function containsJsxInOwnScope(node: t.Node | null | undefined): boolean {
  if (!node || typeof node !== "object") {
    return false;
  }
  if (t.isJSXElement(node) || t.isJSXFragment(node)) {
    return true;
  }
  if (
    t.isFunctionDeclaration(node) ||
    t.isFunctionExpression(node) ||
    t.isArrowFunctionExpression(node) ||
    t.isObjectMethod(node) ||
    t.isClassMethod(node) ||
    t.isClassPrivateMethod(node)
  ) {
    return false;
  }
  const keys = t.VISITOR_KEYS[node.type];
  if (!keys) {
    return false;
  }
  for (const key of keys) {
    const child = (node as unknown as Record<string, unknown>)[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        if (item && typeof item === "object" && "type" in item) {
          if (containsJsxInOwnScope(item as t.Node)) {
            return true;
          }
        }
      }
    } else if (child && typeof child === "object" && "type" in child) {
      if (containsJsxInOwnScope(child as t.Node)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Checks whether a function directly returns JSX (or is PascalCase and constructs JSX
 * in its own scope).
 */
function isComponentFunction(fnPath: NodePath<t.Function>): boolean {
  if (isInsideReactiveCallArg(fnPath)) {
    return false;
  }
  const body = fnPath.node.body;
  if (!t.isBlockStatement(body)) {
    // Expression-bodied arrow function: `() => <div />`
    // Expression body itself is JSX (handled inside JSX), so no top-level statements exist before return.
    return false;
  }

  const fnName = getFunctionName(fnPath);
  let returnsJsx = false;
  let hasOwnJsx = false;

  const scanForJsx = (cur: t.Node | null | undefined): void => {
    if (!cur || typeof cur !== "object" || returnsJsx) {
      return;
    }
    if (
      t.isFunctionDeclaration(cur) ||
      t.isFunctionExpression(cur) ||
      t.isArrowFunctionExpression(cur) ||
      t.isObjectMethod(cur) ||
      t.isClassMethod(cur) ||
      t.isClassPrivateMethod(cur)
    ) {
      return;
    }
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
    const keys = t.VISITOR_KEYS[cur.type];
    if (!keys) {
      return;
    }
    for (const key of keys) {
      const child = (cur as unknown as Record<string, unknown>)[key];
      if (Array.isArray(child)) {
        for (const item of child) {
          if (item && typeof item === "object" && "type" in item) {
            scanForJsx(item as t.Node);
          }
        }
      } else if (child && typeof child === "object" && "type" in child) {
        scanForJsx(child as t.Node);
      }
    }
  };

  for (const stmt of body.body) {
    scanForJsx(stmt);
    if (returnsJsx) {
      break;
    }
  }

  return returnsJsx || (isPascalCase(fnName) && hasOwnJsx);
}

/**
 * Runs a pre-transform AST pass emitting `LOOM_COMPILE_TOP_LEVEL_GET` warnings
 * whenever zero-argument `.get()` is called directly at the top level of a
 * component function body outside JSX, reactive primitives, or nested callbacks.
 */
export function checkTopLevelGetCalls(
  ast: t.File,
  posixFile: string,
  diagnostics: LoomDiagnostic[]
): void {
  const inspectBody = (body: t.BlockStatement, symbolName: string): void => {
    const scan = (node: t.Node | null | undefined): void => {
      if (!node || typeof node !== "object") {
        return;
      }
      // Do not cross into nested functions, JSX trees, or reactive wrapper calls
      if (
        t.isFunctionDeclaration(node) ||
        t.isFunctionExpression(node) ||
        t.isArrowFunctionExpression(node) ||
        t.isObjectMethod(node) ||
        t.isClassMethod(node) ||
        t.isClassPrivateMethod(node) ||
        t.isJSXElement(node) ||
        t.isJSXFragment(node)
      ) {
        return;
      }

      if (t.isCallExpression(node) || t.isOptionalCallExpression(node)) {
        const callee = node.callee;
        if (t.isExpression(callee)) {
          const callName = getCalleeName(callee);
          if (callName && REACTIVE_CALL_NAMES.has(callName)) {
            return;
          }
        }
        if (
          node.arguments.length === 0 &&
          (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) &&
          !callee.computed &&
          t.isIdentifier(callee.property) &&
          callee.property.name === "get"
        ) {
          const receiver = extractMemberPath(callee.object) ?? "signal";
          diagnostics.push(
            createCompileDiagnostic(
              "LOOM_COMPILE_TOP_LEVEL_GET",
              "warning",
              `Calling '${receiver}.get()' at the top level of component '${symbolName}' reads a non-reactive one-time snapshot because Loom components run once untracked.`,
              `Move '${receiver}.get()' inside JSX, computed(), or effect() for reactive updates, or replace it with '${receiver}.peek()' for an intentional one-time snapshot.`,
              {
                location: toSourceLocation(posixFile, node.loc),
                relatedIds: [symbolName, receiver],
                details: { component: symbolName, receiver },
              }
            )
          );
          // Still scan receiver object in case of chained calls, though usually identifier/member
          scan(callee.object);
          return;
        }
      }

      const keys = t.VISITOR_KEYS[node.type];
      if (!keys) {
        return;
      }
      for (const key of keys) {
        const child = (node as unknown as Record<string, unknown>)[key];
        if (Array.isArray(child)) {
          for (const item of child) {
            if (item && typeof item === "object" && "type" in item) {
              scan(item as t.Node);
            }
          }
        } else if (child && typeof child === "object" && "type" in child) {
          scan(child as t.Node);
        }
      }
    };

    for (const stmt of body.body) {
      scan(stmt);
    }
  };

  traverse(ast, {
    Function(path: NodePath<t.Function>) {
      if (!isComponentFunction(path)) {
        return;
      }
      if (t.isBlockStatement(path.node.body)) {
        const symbolName = getFunctionName(path) ?? "anonymous";
        inspectBody(path.node.body, symbolName);
      }
    },
  });
}
