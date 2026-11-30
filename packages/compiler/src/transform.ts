import * as t from "@babel/types";
import _traverse from "@babel/traverse";
import type { NodePath } from "@babel/traverse";
import type { LoomDiagnostic, SourceLocation } from "@loom-ui/core";
import { createCompileDiagnostic, toSourceLocation } from "./diagnostics.js";
import {
  BOOLEAN_HTML_ATTRS,
  BUILTIN_CONTROL_FLOW,
  canBakeStaticPropAsHtmlAttr,
  checkNonWritableBindingExpr,
  cleanJsxText,
  DOM_PROPERTIES,
  escapeHtmlAttr,
  escapeHtmlText,
  extractMemberPath,
  extractStaticDeps,
  FORBIDDEN_RAW_HTML_ATTRS,
  isGuaranteedPrimitiveText,
  isIntrinsicTagName,
  isJsxValueExpression,
  isValidJsIdentifier,
  RCDATA_ELEMENTS,
  toHtmlAttrName,
  tryExtractStaticLiteral,
  unwrapExpression,
  VOID_ELEMENTS,
} from "./dom-metadata.js";
import type {
  BindingKind,
  CompiledBindingRecord,
  CompiledTemplateRecord,
} from "./types.js";

const traverse: typeof _traverse.default =
  (_traverse as unknown as { default?: typeof _traverse.default }).default ??
  (_traverse as unknown as typeof _traverse.default);

export type DomHelperName =
  | "template"
  | "createComponent"
  | "setText"
  | "insert"
  | "setProp"
  | "setAttr"
  | "setClass"
  | "setClassList"
  | "setStyle"
  | "setRawHtml"
  | "addEvent"
  | "bindValue"
  | "bindChecked"
  | "createBranch"
  | "Fragment";

interface StaticPropAssign {
  propName: string;
  value: t.Expression;
  loc?: t.SourceLocation | null;
}

interface DynamicBindingTask {
  kind:
    | "prop"
    | "attr"
    | "class"
    | "classList"
    | "style"
    | "rawHtml"
    | "event"
    | "setText"
    | "insert"
    | "bindValue"
    | "bindChecked"
    | "ref";
  name?: string;
  expr: t.Expression;
  isReactive?: boolean;
  markerNode?: TemplateCommentNode | null;
  loc?: t.SourceLocation | null;
  staticDeps: string[];
  enclosingSymbol: string;
}

interface TemplateElementNode {
  type: "element";
  tagName: string;
  staticAttrsHtml: string;
  children: TemplateSlotNode[];
  staticProps: StaticPropAssign[];
  bindings: DynamicBindingTask[];
  postBindings: DynamicBindingTask[];
  refs: DynamicBindingTask[];
  varName?: string;
  needsVar: boolean;
  loc?: t.SourceLocation | null;
}

interface TemplateTextNode {
  type: "text";
  text: string;
  isPlaceholder: boolean;
  setTextTask?: DynamicBindingTask;
  varName?: string;
  needsVar: boolean;
}

interface TemplateCommentNode {
  type: "comment";
  varName?: string;
  needsVar: boolean;
}

type TemplateSlotNode =
  | TemplateElementNode
  | TemplateTextNode
  | TemplateCommentNode;

type NormalizedChildItem =
  | { kind: "staticText"; text: string }
  | { kind: "staticElement"; node: TemplateElementNode }
  | {
      kind: "dynamicExpr";
      expr: t.Expression;
      isPrimitiveText: boolean;
      loc?: t.SourceLocation | null;
      staticDeps: string[];
      enclosingSymbol: string;
    }
  | {
      kind: "staticInsert";
      expr: t.Expression;
      loc?: t.SourceLocation | null;
      staticDeps: string[];
      enclosingSymbol: string;
    };

export interface TransformContext {
  posixFile: string;
  dev: boolean;
  diagnostics: LoomDiagnostic[];
  bindings: CompiledBindingRecord[];
  templates: CompiledTemplateRecord[];
  usedHelpers: Map<DomHelperName, string>;
  hoistedTemplates: t.VariableDeclaration[];
  templateOrdinal: number;
  idOrdinals: Map<string, number>;
  existingTopBindings: Set<string>;
}

function withLoc<N extends t.Node>(node: N, loc: t.SourceLocation | null | undefined): N {
  if (loc) {
    node.loc = loc;
  }
  return node;
}

function getHelperId(ctx: TransformContext, helper: DomHelperName): t.Identifier {
  let local = ctx.usedHelpers.get(helper);
  if (!local) {
    let candidate = `_$${helper}`;
    let suffix = 1;
    while (ctx.existingTopBindings.has(candidate)) {
      candidate = `_$${helper}_${suffix++}`;
    }
    local = candidate;
    ctx.usedHelpers.set(helper, local);
    ctx.existingTopBindings.add(local);
  }
  return t.identifier(local);
}

function allocTemplateVar(ctx: TransformContext): string {
  while (true) {
    const candidate = `_tmpl$${ctx.templateOrdinal++}`;
    if (!ctx.existingTopBindings.has(candidate)) {
      ctx.existingTopBindings.add(candidate);
      return candidate;
    }
  }
}

function allocCompilerId(
  ctx: TransformContext,
  enclosingSymbol: string,
  kind: string
): string {
  const key = `${enclosingSymbol}:${kind}`;
  const ordinal = ctx.idOrdinals.get(key) ?? 0;
  ctx.idOrdinals.set(key, ordinal + 1);
  return `c:${ctx.posixFile}:${enclosingSymbol}:${kind}:${ordinal}`;
}

function getEnclosingSymbol(path: NodePath): string {
  let cur: NodePath | null = path;
  while (cur) {
    const node = cur.node;
    if (t.isFunctionDeclaration(node) && node.id) {
      return node.id.name;
    }
    if (t.isFunctionExpression(node) && node.id) {
      return node.id.name;
    }
    if (t.isObjectMethod(node) || t.isClassMethod(node)) {
      if (t.isIdentifier(node.key)) {
        return node.key.name;
      }
    }
    if (t.isVariableDeclarator(node) && t.isIdentifier(node.id)) {
      return node.id.name;
    }
    if (t.isObjectProperty(node) && t.isIdentifier(node.key)) {
      return node.key.name;
    }
    if (t.isClassDeclaration(node) && node.id) {
      return node.id.name;
    }
    if (t.isExportDefaultDeclaration(node)) {
      return "default";
    }
    cur = cur.parentPath;
  }
  return "module";
}

function recordBinding(
  ctx: TransformContext,
  kind: BindingKind,
  enclosingSymbol: string,
  loc: t.SourceLocation | null | undefined,
  staticDeps: string[],
  target?: string
): CompiledBindingRecord {
  const compilerId = allocCompilerId(ctx, enclosingSymbol, kind);
  const location = toSourceLocation(ctx.posixFile, loc);
  const record: CompiledBindingRecord = {
    compilerId,
    kind,
    enclosingSymbol,
    location,
    staticDeps: [...staticDeps],
  };
  if (target !== undefined) {
    record.target = target;
  }
  ctx.bindings.push(record);
  return record;
}

function buildDevMetaExpr(
  ctx: TransformContext,
  record: CompiledBindingRecord
): t.ObjectExpression | null {
  if (!ctx.dev) {
    return null;
  }
  const locProps: t.ObjectProperty[] = [
    t.objectProperty(t.identifier("file"), t.stringLiteral(record.location.file)),
    t.objectProperty(t.identifier("line"), t.numericLiteral(record.location.line)),
    t.objectProperty(t.identifier("column"), t.numericLiteral(record.location.column)),
  ];
  if (record.location.endLine !== undefined) {
    locProps.push(
      t.objectProperty(t.identifier("endLine"), t.numericLiteral(record.location.endLine))
    );
  }
  if (record.location.endColumn !== undefined) {
    locProps.push(
      t.objectProperty(t.identifier("endColumn"), t.numericLiteral(record.location.endColumn))
    );
  }

  const props: t.ObjectProperty[] = [
    t.objectProperty(t.identifier("compilerId"), t.stringLiteral(record.compilerId)),
    t.objectProperty(t.identifier("location"), t.objectExpression(locProps)),
  ];
  if (record.staticDeps.length > 0) {
    props.push(
      t.objectProperty(
        t.identifier("staticDeps"),
        t.arrayExpression(record.staticDeps.map((d) => t.stringLiteral(d)))
      )
    );
  }
  const metaName = record.target
    ? `${record.enclosingSymbol}.${record.target}`
    : `${record.enclosingSymbol}.${record.kind}`;
  props.push(t.objectProperty(t.identifier("name"), t.stringLiteral(metaName)));

  return t.objectExpression(props);
}

function appendMetaArg(
  ctx: TransformContext,
  args: t.Expression[],
  record: CompiledBindingRecord
): void {
  const metaExpr = buildDevMetaExpr(ctx, record);
  if (metaExpr) {
    args.push(metaExpr);
  }
}

function makeThunk(expr: t.Expression, loc?: t.SourceLocation | null): t.ArrowFunctionExpression {
  return withLoc(t.arrowFunctionExpression([], expr), loc ?? expr.loc);
}

function isFunctionExpr(expr: t.Expression): boolean {
  const inner = unwrapExpression(expr);
  return t.isArrowFunctionExpression(inner) || t.isFunctionExpression(inner);
}

function jsxMemberToExpression(
  node: t.JSXIdentifier | t.JSXMemberExpression
): t.Expression {
  if (t.isJSXIdentifier(node)) {
    return withLoc(t.identifier(node.name), node.loc);
  }
  return withLoc(
    t.memberExpression(
      jsxMemberToExpression(node.object),
      withLoc(t.identifier(node.property.name), node.property.loc)
    ),
    node.loc
  );
}

function attrKeyToObjectKey(name: string): t.Identifier | t.StringLiteral {
  return isValidJsIdentifier(name) ? t.identifier(name) : t.stringLiteral(name);
}

/**
 * Recursively transforms any JSX elements, fragments, and JSX conditionals/logical-&&
 * inside an arbitrary sub-expression `NodePath`.
 */
function transformSubExpression(
  subPath: NodePath<t.Expression>,
  ctx: TransformContext
): t.Expression {
  // Handle the root expression itself first if it is a JSX construct
  if (subPath.isJSXElement()) {
    const compiled = compileJsxElement(subPath, ctx);
    subPath.replaceWith(compiled);
    return compiled;
  }
  if (subPath.isJSXFragment()) {
    const compiled = compileJsxFragment(subPath, ctx);
    subPath.replaceWith(compiled);
    return compiled;
  }
  if (subPath.isConditionalExpression() && isJsxValueExpression(subPath.node)) {
    const compiled = compileJsxConditional(subPath, ctx);
    subPath.replaceWith(compiled);
    return compiled;
  }
  if (
    subPath.isLogicalExpression() &&
    subPath.node.operator === "&&" &&
    isJsxValueExpression(subPath.node.right)
  ) {
    const compiled = compileJsxLogicalAnd(subPath, ctx);
    subPath.replaceWith(compiled);
    return compiled;
  }

  // Otherwise traverse inside the sub-expression to transform nested JSX
  subPath.traverse(createJsxVisitor(ctx));
  return subPath.node;
}

/**
 * Compiles JSX ternary `cond ? <A /> : <B />` to `_$createBranch(() => cond, () => A, () => B, meta?)`.
 */
function compileJsxConditional(
  path: NodePath<t.ConditionalExpression>,
  ctx: TransformContext
): t.Expression {
  const loc = path.node.loc;
  const enclosingSymbol = getEnclosingSymbol(path);
  const testPath = path.get("test");
  const staticDeps = extractStaticDeps(testPath.node);

  const testExpr = transformSubExpression(testPath, ctx);
  const consequentExpr = transformSubExpression(path.get("consequent"), ctx);
  const alternateExpr = transformSubExpression(path.get("alternate"), ctx);

  const record = recordBinding(ctx, "branch", enclosingSymbol, loc, staticDeps, "ternary");
  const args: t.Expression[] = [
    makeThunk(testExpr, testExpr.loc),
    makeThunk(consequentExpr, consequentExpr.loc),
    makeThunk(alternateExpr, alternateExpr.loc),
  ];
  appendMetaArg(ctx, args, record);

  return withLoc(t.callExpression(getHelperId(ctx, "createBranch"), args), loc);
}

/**
 * Compiles JSX logical-`&&` `cond && <A />` to `_$createBranch(() => cond, () => A, undefined, meta?)`.
 */
function compileJsxLogicalAnd(
  path: NodePath<t.LogicalExpression>,
  ctx: TransformContext
): t.Expression {
  const loc = path.node.loc;
  const enclosingSymbol = getEnclosingSymbol(path);
  const leftPath = path.get("left");
  const staticDeps = extractStaticDeps(leftPath.node);

  const condExpr = transformSubExpression(leftPath, ctx);
  const truthyExpr = transformSubExpression(path.get("right"), ctx);

  const record = recordBinding(ctx, "branch", enclosingSymbol, loc, staticDeps, "and");
  const args: t.Expression[] = [
    makeThunk(condExpr, condExpr.loc),
    makeThunk(truthyExpr, truthyExpr.loc),
  ];
  const metaExpr = buildDevMetaExpr(ctx, record);
  if (metaExpr) {
    args.push(t.identifier("undefined"), metaExpr);
  }

  return withLoc(t.callExpression(getHelperId(ctx, "createBranch"), args), loc);
}

/**
 * Compiles a list of JSX children for non-intrinsic containers (Fragments, user Components,
 * `<Show>`, `<ErrorBoundary>`).
 */
function compileStandaloneChildren(
  childPaths: NodePath<
    t.JSXText | t.JSXExpressionContainer | t.JSXSpreadChild | t.JSXElement | t.JSXFragment
  >[],
  ctx: TransformContext,
  options: { makeExpressionsReactive: boolean }
): t.Expression[] {
  const results: t.Expression[] = [];

  for (const childPath of childPaths) {
    if (childPath.isJSXText()) {
      const cleaned = cleanJsxText(childPath.node.value);
      if (cleaned !== "") {
        results.push(withLoc(t.stringLiteral(cleaned), childPath.node.loc));
      }
      continue;
    }

    if (childPath.isJSXElement()) {
      results.push(compileJsxElement(childPath, ctx));
      continue;
    }

    if (childPath.isJSXFragment()) {
      results.push(compileJsxFragment(childPath, ctx));
      continue;
    }

    if (childPath.isJSXSpreadChild()) {
      ctx.diagnostics.push(
        createCompileDiagnostic(
          "LOOM_COMPILE_UNSUPPORTED_SYNTAX",
          "error",
          "JSX spread children (`{...children}`) are not supported in Loom.",
          "Pass an array expression `{children}` directly or use `<For>` for dynamic keyed lists.",
          { location: toSourceLocation(ctx.posixFile, childPath.node.loc) }
        )
      );
      continue;
    }

    if (childPath.isJSXExpressionContainer()) {
      const exprPath = childPath.get("expression");
      if (exprPath.isJSXEmptyExpression()) {
        continue;
      }
      const typedExprPath = exprPath as NodePath<t.Expression>;
      const rawExpr = typedExprPath.node;

      // Static literal check
      const staticLit = tryExtractStaticLiteral(rawExpr);
      if (staticLit.isStatic) {
        if (
          staticLit.value === null ||
          staticLit.value === undefined ||
          typeof staticLit.value === "boolean"
        ) {
          continue;
        }
        results.push(
          typeof staticLit.value === "string"
            ? withLoc(t.stringLiteral(staticLit.value), rawExpr.loc)
            : withLoc(t.numericLiteral(staticLit.value), rawExpr.loc)
        );
        continue;
      }

      // Direct JSX / JSX conditional / JSX logical-&& produce LoomNode / LoomControlNode directly
      const isDirectJsxOrControl =
        t.isJSXElement(unwrapExpression(rawExpr)) ||
        t.isJSXFragment(unwrapExpression(rawExpr)) ||
        (t.isConditionalExpression(unwrapExpression(rawExpr)) &&
          isJsxValueExpression(rawExpr)) ||
        (t.isLogicalExpression(unwrapExpression(rawExpr)) &&
          (unwrapExpression(rawExpr) as t.LogicalExpression).operator === "&&" &&
          isJsxValueExpression((unwrapExpression(rawExpr) as t.LogicalExpression).right));

      const staticDeps = extractStaticDeps(rawExpr);
      const isPrimitive = isGuaranteedPrimitiveText(rawExpr);
      const enclosingSymbol = getEnclosingSymbol(childPath);
      const compiledExpr = transformSubExpression(typedExprPath, ctx);

      if (isDirectJsxOrControl || !options.makeExpressionsReactive) {
        results.push(compiledExpr);
      } else if (isPrimitive) {
        // Primitive text expression inside Fragment/Show/ErrorBoundary:
        // create reactive Text node directly with setText so DevBindingMeta attaches cleanly.
        const record = recordBinding(
          ctx,
          "text",
          enclosingSymbol,
          childPath.node.loc,
          staticDeps
        );
        const textVar = t.identifier("_t");
        const setTextArgs: t.Expression[] = [textVar, makeThunk(compiledExpr, compiledExpr.loc)];
        appendMetaArg(ctx, setTextArgs, record);

        const iife = t.callExpression(
          t.arrowFunctionExpression(
            [],
            t.blockStatement([
              t.variableDeclaration("const", [
                t.variableDeclarator(
                  textVar,
                  t.callExpression(
                    t.memberExpression(
                      t.identifier("document"),
                      t.identifier("createTextNode")
                    ),
                    [t.stringLiteral("")]
                  )
                ),
              ]),
              t.expressionStatement(
                t.callExpression(getHelperId(ctx, "setText"), setTextArgs)
              ),
              t.returnStatement(textVar),
            ])
          ),
          []
        );
        results.push(withLoc(iife, childPath.node.loc));
      } else {
        // General dynamic expression inside Fragment: emit thunk `() => expr`
        // (handled safely by `@loom-ui/dom`'s `insert()` inside arrays/fragments).
        results.push(makeThunk(compiledExpr, childPath.node.loc));
      }
    }
  }

  return results;
}

/**
 * Compiles standalone JSX fragment `<>...</>`.
 */
function compileJsxFragment(
  path: NodePath<t.JSXFragment>,
  ctx: TransformContext
): t.Expression {
  const loc = path.node.loc;
  const childPaths = path.get("children");
  const items = compileStandaloneChildren(childPaths, ctx, {
    makeExpressionsReactive: true,
  });

  if (items.length === 0) {
    return withLoc(t.callExpression(getHelperId(ctx, "Fragment"), [t.objectExpression([])]), loc);
  }
  const childrenValue = items.length === 1 ? items[0]! : t.arrayExpression(items);
  return withLoc(
    t.callExpression(getHelperId(ctx, "Fragment"), [
      t.objectExpression([t.objectProperty(t.identifier("children"), childrenValue)]),
    ]),
    loc
  );
}

/**
 * Extracts raw non-empty JSX children (excluding whitespace-only text and empty comments)
 * to inspect whether `<Show>` / `<For>` / `<ErrorBoundary>` has a single render function child.
 */
function getSignificantChildPaths(
  path: NodePath<t.JSXElement>
): NodePath<
  t.JSXText | t.JSXExpressionContainer | t.JSXSpreadChild | t.JSXElement | t.JSXFragment
>[] {
  const result: NodePath<
    t.JSXText | t.JSXExpressionContainer | t.JSXSpreadChild | t.JSXElement | t.JSXFragment
  >[] = [];
  for (const childPath of path.get("children")) {
    if (childPath.isJSXText()) {
      if (cleanJsxText(childPath.node.value) !== "") {
        result.push(childPath);
      }
      continue;
    }
    if (
      childPath.isJSXExpressionContainer() &&
      childPath.get("expression").isJSXEmptyExpression()
    ) {
      continue;
    }
    result.push(childPath);
  }
  return result;
}

/**
 * Compiles built-in control-flow elements `<Show>`, `<For>`, `<ErrorBoundary>` (§4.3.7–§4.3.9).
 */
function compileBuiltinControlFlow(
  path: NodePath<t.JSXElement>,
  tagName: "Show" | "For" | "ErrorBoundary",
  ctx: TransformContext
): t.Expression {
  const loc = path.node.loc;
  const enclosingSymbol = getEnclosingSymbol(path);
  const opening = path.get("openingElement");
  const attrPaths = opening.get("attributes");

  const propEntries: (t.ObjectProperty | t.SpreadElement)[] = [];
  let hasKeyAttr = false;
  let hasSpreadAttr = false;
  let hasExplicitChildrenProp = false;
  const staticDepsSet = new Set<string>();
  const staticDeps: string[] = [];

  const addDeps = (expr: t.Node): void => {
    for (const d of extractStaticDeps(expr)) {
      if (!staticDepsSet.has(d)) {
        staticDepsSet.add(d);
        staticDeps.push(d);
      }
    }
  };

  for (const attrPath of attrPaths) {
    if (attrPath.isJSXSpreadAttribute()) {
      hasSpreadAttr = true;
      const argExpr = transformSubExpression(attrPath.get("argument"), ctx);
      propEntries.push(withLoc(t.spreadElement(argExpr), attrPath.node.loc));
      continue;
    }

    const jsxAttr = attrPath as NodePath<t.JSXAttribute>;
    const nameNode = jsxAttr.node.name;
    if (t.isJSXNamespacedName(nameNode)) {
      ctx.diagnostics.push(
        createCompileDiagnostic(
          "LOOM_COMPILE_UNSUPPORTED_SYNTAX",
          "error",
          `Namespaced attribute '${nameNode.namespace.name}:${nameNode.name.name}' is not supported on <${tagName}>.`,
          `Use standard props on <${tagName}>.`,
          { location: toSourceLocation(ctx.posixFile, jsxAttr.node.loc) }
        )
      );
      continue;
    }

    const attrName = nameNode.name;
    if (attrName === "key") {
      hasKeyAttr = true;
    }
    if (attrName === "children") {
      hasExplicitChildrenProp = true;
    }

    const rawValPath = jsxAttr.get("value");
    let valueExpr: t.Expression;
    if (!rawValPath.node) {
      valueExpr = t.booleanLiteral(true);
    } else if (rawValPath.isStringLiteral()) {
      valueExpr = withLoc(t.stringLiteral(rawValPath.node.value), rawValPath.node.loc);
    } else if (rawValPath.isJSXElement()) {
      valueExpr = compileJsxElement(rawValPath, ctx);
    } else if (rawValPath.isJSXFragment()) {
      valueExpr = compileJsxFragment(rawValPath, ctx);
    } else if (rawValPath.isJSXExpressionContainer()) {
      const innerPath = rawValPath.get("expression");
      if (innerPath.isJSXEmptyExpression()) {
        continue;
      }
      const typedInner = innerPath as NodePath<t.Expression>;
      if (
        (tagName === "Show" && attrName === "when") ||
        (tagName === "For" && attrName === "each")
      ) {
        addDeps(typedInner.node);
        // If user passed a bare Readable identifier `when={userSig}`, record it too
        const barePath = extractMemberPath(typedInner.node);
        if (barePath && !staticDepsSet.has(barePath)) {
          staticDepsSet.add(barePath);
          staticDeps.push(barePath);
        }
      }
      valueExpr = transformSubExpression(typedInner, ctx);
    } else {
      continue;
    }

    // Apply control-flow thunkification (§4.3.7–§4.3.9)
    let finalValue = valueExpr;
    if (tagName === "Show") {
      if (attrName === "when" || attrName === "fallback") {
        finalValue = isFunctionExpr(valueExpr) ? valueExpr : makeThunk(valueExpr, valueExpr.loc);
      } else if (attrName === "children") {
        finalValue = isFunctionExpr(valueExpr) ? valueExpr : makeThunk(valueExpr, valueExpr.loc);
      }
    } else if (tagName === "For") {
      if (attrName === "each" || attrName === "fallback") {
        finalValue = isFunctionExpr(valueExpr) ? valueExpr : makeThunk(valueExpr, valueExpr.loc);
      }
    } else if (tagName === "ErrorBoundary") {
      if (attrName === "children") {
        finalValue = isFunctionExpr(valueExpr) ? valueExpr : makeThunk(valueExpr, valueExpr.loc);
      }
    }

    propEntries.push(
      withLoc(
        t.objectProperty(attrKeyToObjectKey(attrName), finalValue),
        jsxAttr.node.loc
      )
    );
  }

  // Mandatory key check on <For>
  if (tagName === "For" && !hasKeyAttr && !hasSpreadAttr) {
    ctx.diagnostics.push(
      createCompileDiagnostic(
        "LOOM_COMPILE_FOR_MISSING_KEY",
        "error",
        "<For> is missing the mandatory 'key' prop.",
        "Provide a stable key extractor function, e.g. <For each={items.get()} key={(item) => item.id}>.",
        {
          location: toSourceLocation(ctx.posixFile, opening.node.loc),
          relatedIds: [enclosingSymbol],
        }
      )
    );
  }

  // Compile JSX children of <Show>, <For>, <ErrorBoundary>
  const sigChildren = getSignificantChildPaths(path);
  if (sigChildren.length > 0 && !hasExplicitChildrenProp) {
    if (sigChildren.length === 1 && sigChildren[0]!.isJSXExpressionContainer()) {
      const exprPath = sigChildren[0]!.get("expression") as NodePath<t.Expression>;
      const rawInner = exprPath.node;
      if (isFunctionExpr(rawInner)) {
        // Render function child: keep as function (not double-wrapped)
        const compiledFn = transformSubExpression(exprPath, ctx);
        propEntries.push(
          t.objectProperty(t.identifier("children"), compiledFn)
        );
      } else if (tagName === "For") {
        // For's child expression (e.g. identifier pointing to render function)
        const compiledChild = transformSubExpression(exprPath, ctx);
        propEntries.push(
          t.objectProperty(t.identifier("children"), compiledChild)
        );
      } else {
        // Non-function single expression child in <Show> / <ErrorBoundary> -> compile via
        // compileStandaloneChildren so helper-function signal reads stay runtime-reactive
        // (matching multi-child <Show>, fragments, and intrinsic elements per §4.4).
        const items = compileStandaloneChildren(sigChildren, ctx, {
          makeExpressionsReactive: true,
        });
        if (items.length > 0) {
          const body = items.length === 1 ? items[0]! : t.arrayExpression(items);
          propEntries.push(
            t.objectProperty(
              t.identifier("children"),
              makeThunk(body, sigChildren[0]!.node.loc)
            )
          );
        }
      }
    } else {
      const items = compileStandaloneChildren(sigChildren, ctx, {
        makeExpressionsReactive: true,
      });
      if (items.length > 0) {
        const body = items.length === 1 ? items[0]! : t.arrayExpression(items);
        const childValue =
          tagName === "For" ? body : makeThunk(body, loc);
        propEntries.push(t.objectProperty(t.identifier("children"), childValue));
      }
    }
  }

  const kind: BindingKind =
    tagName === "Show"
      ? "show"
      : tagName === "For"
        ? "for"
        : "errorBoundary";
  const record = recordBinding(ctx, kind, enclosingSymbol, loc, staticDeps, tagName);

  const args: t.Expression[] = [t.objectExpression(propEntries)];
  appendMetaArg(ctx, args, record);

  return withLoc(t.callExpression(t.identifier(tagName), args), loc);
}

/**
 * Compiles a user component JSX element (`<MyComp ... />` or `<UI.Button ... />`).
 */
function compileUserComponent(
  path: NodePath<t.JSXElement>,
  ctx: TransformContext
): t.Expression {
  const loc = path.node.loc;
  const enclosingSymbol = getEnclosingSymbol(path);
  const opening = path.get("openingElement");
  const nameNode = opening.node.name;

  if (t.isJSXNamespacedName(nameNode)) {
    ctx.diagnostics.push(
      createCompileDiagnostic(
        "LOOM_COMPILE_UNSUPPORTED_SYNTAX",
        "error",
        `JSX namespaced element '<${nameNode.namespace.name}:${nameNode.name.name}>' is not supported in Loom.`,
        "Use a standard HTML/SVG tag name or a TypeScript component identifier.",
        { location: toSourceLocation(ctx.posixFile, opening.node.loc) }
      )
    );
    return withLoc(t.nullLiteral(), loc);
  }

  const componentExpr = jsxMemberToExpression(nameNode);
  const componentName = t.isJSXIdentifier(nameNode)
    ? nameNode.name
    : extractMemberPath(componentExpr) ?? "Component";

  const propEntries: (t.ObjectProperty | t.SpreadElement)[] = [];
  let hasExplicitChildrenProp = false;

  for (const attrPath of opening.get("attributes")) {
    if (attrPath.isJSXSpreadAttribute()) {
      const argExpr = transformSubExpression(attrPath.get("argument"), ctx);
      propEntries.push(withLoc(t.spreadElement(argExpr), attrPath.node.loc));
      continue;
    }

    const jsxAttr = attrPath as NodePath<t.JSXAttribute>;
    const attrNameNode = jsxAttr.node.name;
    if (t.isJSXNamespacedName(attrNameNode)) {
      ctx.diagnostics.push(
        createCompileDiagnostic(
          "LOOM_COMPILE_UNSUPPORTED_SYNTAX",
          "error",
          `Namespaced attribute '${attrNameNode.namespace.name}:${attrNameNode.name.name}' is only valid on intrinsic DOM elements, not component <${componentName}>.`,
          `Pass a regular prop to <${componentName}> instead.`,
          { location: toSourceLocation(ctx.posixFile, jsxAttr.node.loc) }
        )
      );
      continue;
    }

    const attrName = attrNameNode.name;
    if (attrName === "children") {
      hasExplicitChildrenProp = true;
    }

    const rawValPath = jsxAttr.get("value");
    let valueExpr: t.Expression;
    if (!rawValPath.node) {
      valueExpr = t.booleanLiteral(true);
    } else if (rawValPath.isStringLiteral()) {
      valueExpr = withLoc(t.stringLiteral(rawValPath.node.value), rawValPath.node.loc);
    } else if (rawValPath.isJSXElement()) {
      valueExpr = compileJsxElement(rawValPath, ctx);
    } else if (rawValPath.isJSXFragment()) {
      valueExpr = compileJsxFragment(rawValPath, ctx);
    } else if (rawValPath.isJSXExpressionContainer()) {
      const innerPath = rawValPath.get("expression");
      if (innerPath.isJSXEmptyExpression()) {
        continue;
      }
      valueExpr = transformSubExpression(innerPath as NodePath<t.Expression>, ctx);
    } else {
      continue;
    }

    propEntries.push(
      withLoc(
        t.objectProperty(attrKeyToObjectKey(attrName), valueExpr),
        jsxAttr.node.loc
      )
    );
  }

  // Compile JSX children passed to component
  const sigChildren = getSignificantChildPaths(path);
  if (sigChildren.length > 0 && !hasExplicitChildrenProp) {
    const items = compileStandaloneChildren(sigChildren, ctx, {
      makeExpressionsReactive: true,
    });
    if (items.length > 0) {
      const childValue = items.length === 1 ? items[0]! : t.arrayExpression(items);
      propEntries.push(t.objectProperty(t.identifier("children"), childValue));
    }
  }

  // `<Fragment>...</Fragment>` delegates directly to `Fragment` helper if named Fragment
  if (componentName === "Fragment") {
    return withLoc(
      t.callExpression(getHelperId(ctx, "Fragment"), [t.objectExpression(propEntries)]),
      loc
    );
  }

  const record = recordBinding(
    ctx,
    "component",
    enclosingSymbol,
    loc,
    [],
    componentName
  );
  const args: t.Expression[] = [componentExpr, t.objectExpression(propEntries)];
  appendMetaArg(ctx, args, record);

  return withLoc(t.callExpression(getHelperId(ctx, "createComponent"), args), loc);
}

/**
 * Builds the `TemplateElementNode` IR for an intrinsic DOM element and recursively
 * inlines nested intrinsic DOM elements into the same static template.
 */
function buildTemplateElement(
  path: NodePath<t.JSXElement>,
  tagName: string,
  ctx: TransformContext
): TemplateElementNode {
  const opening = path.get("openingElement");
  const enclosingSymbol = getEnclosingSymbol(path);

  const elNode: TemplateElementNode = {
    type: "element",
    tagName,
    staticAttrsHtml: "",
    children: [],
    staticProps: [],
    bindings: [],
    postBindings: [],
    refs: [],
    needsVar: false,
    loc: path.node.loc,
  };

  // Pre-scan attributes for two-way binding conflict detection
  let hasBindValue = false;
  let hasBindChecked = false;
  const attrPaths = opening.get("attributes");
  for (const attrPath of attrPaths) {
    if (attrPath.isJSXAttribute()) {
      const nameNode = attrPath.node.name;
      if (t.isJSXIdentifier(nameNode)) {
        if (nameNode.name === "bindValue") hasBindValue = true;
        if (nameNode.name === "bindChecked") hasBindChecked = true;
      }
    }
  }

  for (const attrPath of attrPaths) {
    if (attrPath.isJSXSpreadAttribute()) {
      ctx.diagnostics.push(
        createCompileDiagnostic(
          "LOOM_COMPILE_UNSUPPORTED_SPREAD",
          "error",
          `Spread attributes ('{...props}') are not supported on intrinsic DOM element <${tagName}>.`,
          `Pass explicit attributes or use prop:name / attr:name / classList / style on <${tagName}>.`,
          {
            location: toSourceLocation(ctx.posixFile, attrPath.node.loc),
            relatedIds: [enclosingSymbol],
          }
        )
      );
      continue;
    }

    const jsxAttr = attrPath as NodePath<t.JSXAttribute>;
    const attrLoc = jsxAttr.node.loc;
    const nameNode = jsxAttr.node.name;
    const valPath = jsxAttr.get("value");

    // Helper to extract attribute expression (returns null for bare boolean attr, or error)
    const getAttrExpr = (): { isBare: true } | { isBare: false; expr: t.Expression; staticDeps: string[] } | null => {
      if (!valPath.node) {
        return { isBare: true };
      }
      if (valPath.isStringLiteral()) {
        return {
          isBare: false,
          expr: withLoc(t.stringLiteral(valPath.node.value), valPath.node.loc),
          staticDeps: [],
        };
      }
      if (valPath.isJSXElement()) {
        return { isBare: false, expr: compileJsxElement(valPath, ctx), staticDeps: [] };
      }
      if (valPath.isJSXFragment()) {
        return { isBare: false, expr: compileJsxFragment(valPath, ctx), staticDeps: [] };
      }
      if (valPath.isJSXExpressionContainer()) {
        const innerPath = valPath.get("expression");
        if (innerPath.isJSXEmptyExpression()) {
          return null;
        }
        const typedInner = innerPath as NodePath<t.Expression>;
        const deps = extractStaticDeps(typedInner.node);
        const compiled = transformSubExpression(typedInner, ctx);
        return { isBare: false, expr: compiled, staticDeps: deps };
      }
      return null;
    };

    // 1. Namespaced attributes: `prop:*`, `attr:*`, `on:*`
    if (t.isJSXNamespacedName(nameNode)) {
      const ns = nameNode.namespace.name;
      const local = nameNode.name.name;

      if (ns !== "prop" && ns !== "attr" && ns !== "on") {
        ctx.diagnostics.push(
          createCompileDiagnostic(
            "LOOM_COMPILE_UNSUPPORTED_SYNTAX",
            "error",
            `Unsupported JSX attribute namespace '${ns}:${local}' on <${tagName}>.`,
            "Only 'prop:*', 'attr:*', and 'on:*' attribute namespaces are supported in Loom.",
            {
              location: toSourceLocation(ctx.posixFile, attrLoc),
              relatedIds: [enclosingSymbol],
            }
          )
        );
        continue;
      }

      if ((ns === "prop" || ns === "attr") && FORBIDDEN_RAW_HTML_ATTRS.has(local)) {
        ctx.diagnostics.push(
          createCompileDiagnostic(
            "LOOM_COMPILE_RAW_HTML_FORBIDDEN",
            "error",
            `Setting '${ns}:${local}' directly on <${tagName}> is forbidden for XSS safety.`,
            "Use text interpolation for safe escaped text, or opt in explicitly with rawHtml={rawHtml(trustedHtml)} from '@loom-ui/dom'.",
            {
              location: toSourceLocation(ctx.posixFile, attrLoc),
              relatedIds: [enclosingSymbol],
            }
          )
        );
        continue;
      }

      if ((ns === "prop" || ns === "attr") && local === "value" && hasBindValue) {
        ctx.diagnostics.push(
          createCompileDiagnostic(
            "LOOM_COMPILE_CONFLICTING_BINDING",
            "error",
            `Conflicting '${ns}:value' and 'bindValue' on <${tagName}>.`,
            "Remove the conflicting 'value' prop when using 'bindValue'; bindValue manages element value synchronization automatically.",
            {
              location: toSourceLocation(ctx.posixFile, attrLoc),
              relatedIds: [enclosingSymbol],
            }
          )
        );
        continue;
      }

      if ((ns === "prop" || ns === "attr") && local === "checked" && hasBindChecked) {
        ctx.diagnostics.push(
          createCompileDiagnostic(
            "LOOM_COMPILE_CONFLICTING_BINDING",
            "error",
            `Conflicting '${ns}:checked' and 'bindChecked' on <${tagName}>.`,
            "Remove the conflicting 'checked' prop when using 'bindChecked'; bindChecked manages element checked state automatically.",
            {
              location: toSourceLocation(ctx.posixFile, attrLoc),
              relatedIds: [enclosingSymbol],
            }
          )
        );
        continue;
      }

      const extracted = getAttrExpr();
      if (!extracted) continue;

      if (ns === "on") {
        if (extracted.isBare) {
          ctx.diagnostics.push(
            createCompileDiagnostic(
              "LOOM_COMPILE_UNSUPPORTED_SYNTAX",
              "error",
              `Event handler 'on:${local}' on <${tagName}> requires a handler expression.`,
              `Provide a function expression, e.g. on:${local}={(e) => ...}.`,
              { location: toSourceLocation(ctx.posixFile, attrLoc) }
            )
          );
          continue;
        }
        elNode.bindings.push({
          kind: "event",
          name: local,
          expr: extracted.expr,
          loc: attrLoc,
          staticDeps: [],
          enclosingSymbol,
        });
        continue;
      }

      if (ns === "prop") {
        const expr = extracted.isBare ? t.booleanLiteral(true) : extracted.expr;
        const lit = tryExtractStaticLiteral(expr);
        if (lit.isStatic) {
          elNode.staticProps.push({ propName: local, value: expr, loc: attrLoc });
        } else {
          elNode.bindings.push({
            kind: "prop",
            name: local,
            expr,
            loc: attrLoc,
            staticDeps: extracted.isBare ? [] : extracted.staticDeps,
            enclosingSymbol,
          });
        }
        continue;
      }

      // ns === "attr"
      const expr = extracted.isBare ? t.booleanLiteral(true) : extracted.expr;
      const lit = tryExtractStaticLiteral(expr);
      if (lit.isStatic) {
        if (lit.value === true) {
          elNode.staticAttrsHtml += ` ${local}`;
        } else if (
          lit.value !== false &&
          lit.value !== null &&
          lit.value !== undefined
        ) {
          elNode.staticAttrsHtml += ` ${local}="${escapeHtmlAttr(String(lit.value))}"`;
        }
      } else {
        elNode.bindings.push({
          kind: "attr",
          name: local,
          expr,
          loc: attrLoc,
          staticDeps: extracted.isBare ? [] : extracted.staticDeps,
          enclosingSymbol,
        });
      }
      continue;
    }

    // 2. Standard identifier attributes
    const name = nameNode.name;

    // Forbidden raw HTML
    if (FORBIDDEN_RAW_HTML_ATTRS.has(name)) {
      ctx.diagnostics.push(
        createCompileDiagnostic(
          "LOOM_COMPILE_RAW_HTML_FORBIDDEN",
          "error",
          `'${name}' is forbidden on <${tagName}> for XSS safety.`,
          "Use text interpolation for safe escaped text, or opt in explicitly with rawHtml={rawHtml(trustedHtml)} from '@loom-ui/dom'.",
          {
            location: toSourceLocation(ctx.posixFile, attrLoc),
            relatedIds: [enclosingSymbol],
          }
        )
      );
      continue;
    }

    // Two-way bindings: bindValue / bindChecked
    if (name === "bindValue" || name === "bindChecked") {
      const isValidTarget =
        name === "bindValue"
          ? tagName === "input" || tagName === "textarea" || tagName === "select"
          : tagName === "input";

      if (!isValidTarget) {
        ctx.diagnostics.push(
          createCompileDiagnostic(
            "LOOM_COMPILE_INVALID_BINDING_TARGET",
            "error",
            `'${name}' is not valid on <${tagName}>.`,
            name === "bindValue"
              ? "Use 'bindValue' only on <input>, <textarea>, or <select> elements."
              : "Use 'bindChecked' only on <input> elements.",
            {
              location: toSourceLocation(ctx.posixFile, attrLoc),
              relatedIds: [enclosingSymbol],
              details: { binding: name, element: tagName },
            }
          )
        );
        continue;
      }

      if (!valPath.node || valPath.isStringLiteral()) {
        ctx.diagnostics.push(
          createCompileDiagnostic(
            "LOOM_COMPILE_NON_WRITABLE_BINDING",
            "error",
            `'${name}' on <${tagName}> requires a writable Bindable<T> expression (Writable<T> or Binding<T>).`,
            `Pass a Writable signal or binding({ get, set }) adapter, e.g. ${name}={mySignal}.`,
            {
              location: toSourceLocation(ctx.posixFile, attrLoc),
              relatedIds: [enclosingSymbol],
            }
          )
        );
        continue;
      }

      if (valPath.isJSXExpressionContainer()) {
        const innerPath = valPath.get("expression");
        if (innerPath.isJSXEmptyExpression()) {
          ctx.diagnostics.push(
            createCompileDiagnostic(
              "LOOM_COMPILE_NON_WRITABLE_BINDING",
              "error",
              `'${name}' on <${tagName}> cannot be empty.`,
              `Pass a Writable signal or binding({ get, set }) adapter, e.g. ${name}={mySignal}.`,
              {
                location: toSourceLocation(ctx.posixFile, attrLoc),
                relatedIds: [enclosingSymbol],
              }
            )
          );
          continue;
        }
        const typedInner = innerPath as NodePath<t.Expression>;
        const nonWritableReason = checkNonWritableBindingExpr(typedInner.node);
        if (nonWritableReason !== null) {
          ctx.diagnostics.push(
            createCompileDiagnostic(
              "LOOM_COMPILE_NON_WRITABLE_BINDING",
              "error",
              `Invalid '${name}' target on <${tagName}>: ${nonWritableReason}.`,
              "Pass a Writable<T> signal directly (without calling .get()) or create an explicit two-way adapter with binding({ get, set }).",
              {
                location: toSourceLocation(ctx.posixFile, attrLoc),
                relatedIds: [enclosingSymbol],
              }
            )
          );
          continue;
        }

        const targetPath = extractMemberPath(typedInner.node);
        const deps = targetPath ? [targetPath] : extractStaticDeps(typedInner.node);
        const compiledTarget = transformSubExpression(typedInner, ctx);
        elNode.postBindings.push({
          kind: name,
          name: name === "bindValue" ? "value" : "checked",
          expr: compiledTarget,
          loc: attrLoc,
          staticDeps: deps,
          enclosingSymbol,
        });
        continue;
      }
      continue;
    }

    // Conflicting value/checked with bindValue/bindChecked
    if (name === "value" && hasBindValue) {
      ctx.diagnostics.push(
        createCompileDiagnostic(
          "LOOM_COMPILE_CONFLICTING_BINDING",
          "error",
          `Conflicting 'value' and 'bindValue' props on <${tagName}>.`,
          "Remove 'value' when using 'bindValue'; two-way bindings synchronize the value property automatically.",
          {
            location: toSourceLocation(ctx.posixFile, attrLoc),
            relatedIds: [enclosingSymbol],
          }
        )
      );
      continue;
    }
    if (name === "checked" && hasBindChecked) {
      ctx.diagnostics.push(
        createCompileDiagnostic(
          "LOOM_COMPILE_CONFLICTING_BINDING",
          "error",
          `Conflicting 'checked' and 'bindChecked' props on <${tagName}>.`,
          "Remove 'checked' when using 'bindChecked'; two-way bindings synchronize the checked property automatically.",
          {
            location: toSourceLocation(ctx.posixFile, attrLoc),
            relatedIds: [enclosingSymbol],
          }
        )
      );
      continue;
    }

    const extracted = getAttrExpr();
    if (!extracted) continue;

    // Event handlers: onClick, onInput, onKeyDown, ...
    if (/^on[A-Z]/.test(name)) {
      if (extracted.isBare) {
        continue;
      }
      const lit = tryExtractStaticLiteral(extracted.expr);
      if (lit.isStatic && (lit.value === null || lit.value === undefined)) {
        continue;
      }
      const eventName = name.slice(2).toLowerCase();
      elNode.bindings.push({
        kind: "event",
        name: eventName,
        expr: extracted.expr,
        loc: attrLoc,
        staticDeps: [],
        enclosingSymbol,
      });
      continue;
    }

    // ref={(el) => ...}
    if (name === "ref") {
      if (!extracted.isBare) {
        elNode.refs.push({
          kind: "ref",
          expr: extracted.expr,
          loc: attrLoc,
          staticDeps: [],
          enclosingSymbol,
        });
      }
      continue;
    }

    // rawHtml={rawHtml(str)}
    if (name === "rawHtml") {
      if (!extracted.isBare) {
        elNode.bindings.push({
          kind: "rawHtml",
          name: "rawHtml",
          expr: extracted.expr,
          loc: attrLoc,
          staticDeps: extracted.staticDeps,
          enclosingSymbol,
        });
      }
      continue;
    }

    // class={...}
    if (name === "class") {
      const expr = extracted.isBare ? t.stringLiteral("") : extracted.expr;
      const lit = tryExtractStaticLiteral(expr);
      if (lit.isStatic) {
        if (
          lit.value !== null &&
          lit.value !== undefined &&
          lit.value !== false &&
          String(lit.value) !== ""
        ) {
          elNode.staticAttrsHtml += ` class="${escapeHtmlAttr(String(lit.value))}"`;
        }
      } else {
        elNode.bindings.push({
          kind: "class",
          name: "class",
          expr,
          loc: attrLoc,
          staticDeps: extracted.isBare ? [] : extracted.staticDeps,
          enclosingSymbol,
        });
      }
      continue;
    }

    // classList={{ active: flag.get() }}
    if (name === "classList") {
      if (!extracted.isBare) {
        elNode.bindings.push({
          kind: "classList",
          name: "classList",
          expr: extracted.expr,
          loc: attrLoc,
          staticDeps: extracted.staticDeps,
          enclosingSymbol,
        });
      }
      continue;
    }

    // style={...}
    if (name === "style") {
      if (!extracted.isBare) {
        const lit = tryExtractStaticLiteral(extracted.expr);
        if (lit.isStatic) {
          if (typeof lit.value === "string" && lit.value !== "") {
            elNode.staticAttrsHtml += ` style="${escapeHtmlAttr(lit.value)}"`;
          }
        } else {
          elNode.bindings.push({
            kind: "style",
            name: "style",
            expr: extracted.expr,
            loc: attrLoc,
            staticDeps: extracted.staticDeps,
            enclosingSymbol,
          });
        }
      }
      continue;
    }

    // Standard DOM properties
    if (DOM_PROPERTIES.has(name)) {
      const expr = extracted.isBare ? t.booleanLiteral(true) : extracted.expr;
      const lit = tryExtractStaticLiteral(expr);
      if (lit.isStatic) {
        if (canBakeStaticPropAsHtmlAttr(tagName, name)) {
          const htmlAttr = toHtmlAttrName(name);
          if (BOOLEAN_HTML_ATTRS.has(name)) {
            if (lit.value === true) {
              elNode.staticAttrsHtml += ` ${htmlAttr}`;
            }
          } else if (
            lit.value !== null &&
            lit.value !== undefined &&
            lit.value !== false
          ) {
            elNode.staticAttrsHtml += ` ${htmlAttr}="${escapeHtmlAttr(String(lit.value))}"`;
          }
        } else {
          elNode.staticProps.push({ propName: name, value: expr, loc: attrLoc });
        }
      } else {
        elNode.bindings.push({
          kind: "prop",
          name,
          expr,
          loc: attrLoc,
          staticDeps: extracted.isBare ? [] : extracted.staticDeps,
          enclosingSymbol,
        });
      }
      continue;
    }

    // General HTML/SVG attributes (`aria-*`, `data-*`, `role`, `href`, `src`, `type`, `placeholder`, `name`, `for`/`htmlFor`, etc.)
    const attrName = toHtmlAttrName(name);
    const expr = extracted.isBare ? t.booleanLiteral(true) : extracted.expr;
    const lit = tryExtractStaticLiteral(expr);
    if (lit.isStatic) {
      if (lit.value === true) {
        elNode.staticAttrsHtml += ` ${attrName}`;
      } else if (
        lit.value !== false &&
        lit.value !== null &&
        lit.value !== undefined
      ) {
        elNode.staticAttrsHtml += ` ${attrName}="${escapeHtmlAttr(String(lit.value))}"`;
      }
    } else {
      elNode.bindings.push({
        kind: "attr",
        name: attrName,
        expr,
        loc: attrLoc,
        staticDeps: extracted.isBare ? [] : extracted.staticDeps,
        enclosingSymbol,
      });
    }
  }

  // Build children (void elements cannot have children)
  if (!VOID_ELEMENTS.has(tagName)) {
    const rawItems = collectIntrinsicChildren(path.get("children"), ctx);
    const coalesced = coalesceStaticText(rawItems);
    const normalized =
      tagName === "table" ? normalizeTableTrChildren(coalesced) : coalesced;

    const isRcdata = RCDATA_ELEMENTS.has(tagName);
    const isTextProducing = (item: NormalizedChildItem | undefined): boolean => {
      if (!item) return false;
      if (item.kind === "staticText") return true;
      if (item.kind === "dynamicExpr" && item.isPrimitiveText) return true;
      return false;
    };

    for (let i = 0; i < normalized.length; i++) {
      const item = normalized[i]!;
      const prev = normalized[i - 1];
      const next = normalized[i + 1];
      const hasFollowing = i < normalized.length - 1;

      if (item.kind === "staticText") {
        elNode.children.push({
          type: "text",
          text: item.text,
          isPlaceholder: false,
          needsVar: false,
        });
        continue;
      }

      if (item.kind === "staticElement") {
        elNode.children.push(item.node);
        continue;
      }

      if (item.kind === "dynamicExpr") {
        const canUseSetText =
          item.isPrimitiveText &&
          !isTextProducing(prev) &&
          !isTextProducing(next);

        if (canUseSetText) {
          const textSlot: TemplateTextNode = {
            type: "text",
            text: " ",
            isPlaceholder: true,
            needsVar: true,
            setTextTask: {
              kind: "setText",
              expr: item.expr,
              loc: item.loc,
              staticDeps: item.staticDeps,
              enclosingSymbol: item.enclosingSymbol,
            },
          };
          elNode.children.push(textSlot);
          continue;
        }

        if (hasFollowing && !isRcdata) {
          const marker: TemplateCommentNode = {
            type: "comment",
            needsVar: true,
          };
          elNode.children.push(marker);
          elNode.bindings.push({
            kind: "insert",
            expr: item.expr,
            isReactive: true,
            markerNode: marker,
            loc: item.loc,
            staticDeps: item.staticDeps,
            enclosingSymbol: item.enclosingSymbol,
          });
        } else {
          elNode.bindings.push({
            kind: "insert",
            expr: item.expr,
            isReactive: true,
            markerNode: null,
            loc: item.loc,
            staticDeps: item.staticDeps,
            enclosingSymbol: item.enclosingSymbol,
          });
        }
        continue;
      }

      // staticInsert (component / Show / For / ErrorBoundary / createBranch)
      if (hasFollowing && !isRcdata) {
        const marker: TemplateCommentNode = {
          type: "comment",
          needsVar: true,
        };
        elNode.children.push(marker);
        elNode.bindings.push({
          kind: "insert",
          expr: item.expr,
          isReactive: false,
          markerNode: marker,
          loc: item.loc,
          staticDeps: item.staticDeps,
          enclosingSymbol: item.enclosingSymbol,
        });
      } else {
        elNode.bindings.push({
          kind: "insert",
          expr: item.expr,
          isReactive: false,
          markerNode: null,
          loc: item.loc,
          staticDeps: item.staticDeps,
          enclosingSymbol: item.enclosingSymbol,
        });
      }
    }
  }

  return elNode;
}

function collectIntrinsicChildren(
  childPaths: NodePath<
    t.JSXText | t.JSXExpressionContainer | t.JSXSpreadChild | t.JSXElement | t.JSXFragment
  >[],
  ctx: TransformContext
): NormalizedChildItem[] {
  const items: NormalizedChildItem[] = [];

  for (const childPath of childPaths) {
    if (childPath.isJSXText()) {
      const cleaned = cleanJsxText(childPath.node.value);
      if (cleaned !== "") {
        items.push({ kind: "staticText", text: cleaned });
      }
      continue;
    }

    if (childPath.isJSXFragment()) {
      // Flatten fragment children directly into parent intrinsic element
      items.push(...collectIntrinsicChildren(childPath.get("children"), ctx));
      continue;
    }

    if (childPath.isJSXSpreadChild()) {
      ctx.diagnostics.push(
        createCompileDiagnostic(
          "LOOM_COMPILE_UNSUPPORTED_SYNTAX",
          "error",
          "JSX spread children (`{...children}`) are not supported in Loom.",
          "Pass an array expression `{children}` directly or use `<For>` for keyed lists.",
          { location: toSourceLocation(ctx.posixFile, childPath.node.loc) }
        )
      );
      continue;
    }

    if (childPath.isJSXElement()) {
      const nameNode = childPath.node.openingElement.name;
      if (t.isJSXIdentifier(nameNode) && isIntrinsicTagName(nameNode.name)) {
        items.push({
          kind: "staticElement",
          node: buildTemplateElement(childPath, nameNode.name, ctx),
        });
      } else {
        const compiled = compileJsxElement(childPath, ctx);
        items.push({
          kind: "staticInsert",
          expr: compiled,
          loc: childPath.node.loc,
          staticDeps: [],
          enclosingSymbol: getEnclosingSymbol(childPath),
        });
      }
      continue;
    }

    if (childPath.isJSXExpressionContainer()) {
      const exprPath = childPath.get("expression");
      if (exprPath.isJSXEmptyExpression()) {
        continue;
      }
      const typedExprPath = exprPath as NodePath<t.Expression>;
      const rawExpr = typedExprPath.node;

      // Static literal elision
      const lit = tryExtractStaticLiteral(rawExpr);
      if (lit.isStatic) {
        if (
          lit.value === null ||
          lit.value === undefined ||
          typeof lit.value === "boolean"
        ) {
          continue;
        }
        items.push({ kind: "staticText", text: String(lit.value) });
        continue;
      }

      // Direct JSXElement inside `{...}`
      if (typedExprPath.isJSXElement()) {
        const nameNode = typedExprPath.node.openingElement.name;
        if (t.isJSXIdentifier(nameNode) && isIntrinsicTagName(nameNode.name)) {
          items.push({
            kind: "staticElement",
            node: buildTemplateElement(typedExprPath, nameNode.name, ctx),
          });
        } else {
          items.push({
            kind: "staticInsert",
            expr: compileJsxElement(typedExprPath, ctx),
            loc: childPath.node.loc,
            staticDeps: [],
            enclosingSymbol: getEnclosingSymbol(childPath),
          });
        }
        continue;
      }

      // Direct JSXFragment inside `{...}`
      if (typedExprPath.isJSXFragment()) {
        items.push(...collectIntrinsicChildren(typedExprPath.get("children"), ctx));
        continue;
      }

      // JSX conditional ternary `cond ? <A /> : <B />` -> static LoomControlNode (createBranch)
      if (typedExprPath.isConditionalExpression() && isJsxValueExpression(rawExpr)) {
        const branchExpr = compileJsxConditional(typedExprPath, ctx);
        items.push({
          kind: "staticInsert",
          expr: branchExpr,
          loc: childPath.node.loc,
          staticDeps: [],
          enclosingSymbol: getEnclosingSymbol(childPath),
        });
        continue;
      }

      // JSX logical-&& `cond && <A />` -> static LoomControlNode (createBranch)
      if (
        typedExprPath.isLogicalExpression() &&
        typedExprPath.node.operator === "&&" &&
        isJsxValueExpression(typedExprPath.node.right)
      ) {
        const branchExpr = compileJsxLogicalAnd(typedExprPath, ctx);
        items.push({
          kind: "staticInsert",
          expr: branchExpr,
          loc: childPath.node.loc,
          staticDeps: [],
          enclosingSymbol: getEnclosingSymbol(childPath),
        });
        continue;
      }

      // General dynamic child expression
      const staticDeps = extractStaticDeps(rawExpr);
      const isPrimitiveText = isGuaranteedPrimitiveText(rawExpr);
      const compiledExpr = transformSubExpression(typedExprPath, ctx);
      items.push({
        kind: "dynamicExpr",
        expr: compiledExpr,
        isPrimitiveText,
        loc: childPath.node.loc,
        staticDeps,
        enclosingSymbol: getEnclosingSymbol(childPath),
      });
    }
  }

  return items;
}

function coalesceStaticText(items: NormalizedChildItem[]): NormalizedChildItem[] {
  const out: NormalizedChildItem[] = [];
  for (const item of items) {
    const prev = out[out.length - 1];
    if (item.kind === "staticText" && prev && prev.kind === "staticText") {
      prev.text += item.text;
    } else {
      out.push(item);
    }
  }
  return out;
}

/**
 * HTML5 `<template>` implicitly wraps direct `<tr>` children of `<table>` inside a `<tbody>`.
 * Mirror that structure in the template IR so `.firstChild`/`.nextSibling` paths stay exact.
 */
function normalizeTableTrChildren(items: NormalizedChildItem[]): NormalizedChildItem[] {
  const hasDirectTr = items.some(
    (item) => item.kind === "staticElement" && item.node.tagName === "tr"
  );
  if (!hasDirectTr) {
    return items;
  }

  const out: NormalizedChildItem[] = [];
  let currentTbody: TemplateElementNode | null = null;

  for (const item of items) {
    if (item.kind === "staticElement" && item.node.tagName === "tr") {
      if (!currentTbody) {
        currentTbody = {
          type: "element",
          tagName: "tbody",
          staticAttrsHtml: "",
          children: [],
          staticProps: [],
          bindings: [],
          postBindings: [],
          refs: [],
          needsVar: false,
        };
        out.push({ kind: "staticElement", node: currentTbody });
      }
      currentTbody.children.push(item.node);
    } else {
      currentTbody = null;
      out.push(item);
    }
  }

  return out;
}

function serializeTemplateNode(node: TemplateSlotNode): string {
  if (node.type === "comment") {
    return "<!---->";
  }
  if (node.type === "text") {
    return node.isPlaceholder ? " " : escapeHtmlText(node.text);
  }
  if (VOID_ELEMENTS.has(node.tagName)) {
    return `<${node.tagName}${node.staticAttrsHtml}>`;
  }
  let inner = "";
  for (const child of node.children) {
    inner += serializeTemplateNode(child);
  }
  return `<${node.tagName}${node.staticAttrsHtml}>${inner}</${node.tagName}>`;
}

function markNeededVars(node: TemplateSlotNode): boolean {
  if (node.type === "comment") {
    node.needsVar = true;
    return true;
  }
  if (node.type === "text") {
    node.needsVar = Boolean(node.setTextTask);
    return node.needsVar;
  }

  let childNeeds = false;
  for (const child of node.children) {
    if (markNeededVars(child)) {
      childNeeds = true;
    }
  }
  const ownNeeds =
    node.staticProps.length > 0 ||
    node.bindings.length > 0 ||
    node.postBindings.length > 0 ||
    node.refs.length > 0;

  node.needsVar = ownNeeds || childNeeds;
  return node.needsVar;
}

function buildSiblingPath(
  startExpr: t.Expression,
  startIndex: number,
  targetIndex: number
): t.Expression {
  let expr = startExpr;
  for (let i = startIndex; i < targetIndex; i++) {
    expr = t.memberExpression(expr, t.identifier("nextSibling"));
  }
  return expr;
}

/**
 * Compiles an intrinsic `JSXElement` into a hoisted module-level `template("...")`
 * declaration plus minimal clone + slot traversal + targeted bindings.
 */
function compileIntrinsicElement(
  path: NodePath<t.JSXElement>,
  tagName: string,
  ctx: TransformContext
): t.Expression {
  const loc = path.node.loc;
  const enclosingSymbol = getEnclosingSymbol(path);

  const rootNode = buildTemplateElement(path, tagName, ctx);
  const hasAnyDynamic = markNeededVars(rootNode);

  const html = serializeTemplateNode(rootNode);
  const tmplVarName = allocTemplateVar(ctx);
  const tmplCompilerId = allocCompilerId(ctx, enclosingSymbol, "tmpl");

  ctx.templates.push({
    compilerId: tmplCompilerId,
    id: tmplVarName,
    html,
    enclosingSymbol,
    location: toSourceLocation(ctx.posixFile, loc),
  });

  const tmplCall = t.callExpression(getHelperId(ctx, "template"), [
    t.stringLiteral(html),
  ]);
  t.addComment(tmplCall, "leading", "#__PURE__");

  ctx.hoistedTemplates.push(
    t.variableDeclaration("const", [
      t.variableDeclarator(t.identifier(tmplVarName), tmplCall),
    ])
  );

  // Pure static subtree: no IIFE needed, just `_tmpl$N()`!
  if (!hasAnyDynamic) {
    return withLoc(t.callExpression(t.identifier(tmplVarName), []), loc);
  }

  // Allocate element/slot variables and emit ALL navigation declarations first
  // (strictly BEFORE any DOM-mutating `insert` / `setText` / `setRawHtml` calls).
  let varSeq = 0;
  const nextVar = (): string => `_el${varSeq++}`;

  const navStmts: t.Statement[] = [];
  rootNode.varName = nextVar();
  navStmts.push(
    t.variableDeclaration("const", [
      t.variableDeclarator(
        t.identifier(rootNode.varName),
        t.callExpression(t.identifier(tmplVarName), [])
      ),
    ])
  );

  const emitNavigations = (parent: TemplateElementNode): void => {
    let lastAnchorVar: string | null = null;
    let lastAnchorIndex = -1;

    for (let i = 0; i < parent.children.length; i++) {
      const child = parent.children[i]!;
      if (!child.needsVar) {
        continue;
      }
      const varName = nextVar();
      child.varName = varName;

      let initExpr: t.Expression;
      if (lastAnchorVar !== null) {
        initExpr = buildSiblingPath(t.identifier(lastAnchorVar), lastAnchorIndex, i);
      } else {
        const firstChildExpr = t.memberExpression(
          t.identifier(parent.varName!),
          t.identifier("firstChild")
        );
        initExpr = buildSiblingPath(firstChildExpr, 0, i);
      }

      navStmts.push(
        t.variableDeclaration("const", [
          t.variableDeclarator(t.identifier(varName), initExpr),
        ])
      );

      lastAnchorVar = varName;
      lastAnchorIndex = i;

      if (child.type === "element") {
        emitNavigations(child);
      }
    }
  };

  emitNavigations(rootNode);

  // Emit bindings in structured order:
  // 1. Static property assignments & element own bindings (excluding postBindings)
  // 2. Children (setText & nested element bindings)
  // 3. postBindings (bindValue, bindChecked — strictly AFTER children so <select> options exist!)
  // 4. ref callbacks
  const bindStmts: t.Statement[] = [];

  const emitBindingTask = (elVar: string, task: DynamicBindingTask): void => {
    const elId = t.identifier(elVar);

    switch (task.kind) {
      case "prop": {
        const record = recordBinding(
          ctx,
          "prop",
          task.enclosingSymbol,
          task.loc,
          task.staticDeps,
          task.name
        );
        const args: t.Expression[] = [
          elId,
          t.stringLiteral(task.name!),
          makeThunk(task.expr, task.expr.loc),
        ];
        appendMetaArg(ctx, args, record);
        bindStmts.push(
          t.expressionStatement(
            withLoc(t.callExpression(getHelperId(ctx, "setProp"), args), task.loc)
          )
        );
        break;
      }
      case "attr": {
        const record = recordBinding(
          ctx,
          "attr",
          task.enclosingSymbol,
          task.loc,
          task.staticDeps,
          task.name
        );
        const args: t.Expression[] = [
          elId,
          t.stringLiteral(task.name!),
          makeThunk(task.expr, task.expr.loc),
        ];
        appendMetaArg(ctx, args, record);
        bindStmts.push(
          t.expressionStatement(
            withLoc(t.callExpression(getHelperId(ctx, "setAttr"), args), task.loc)
          )
        );
        break;
      }
      case "class": {
        const record = recordBinding(
          ctx,
          "class",
          task.enclosingSymbol,
          task.loc,
          task.staticDeps,
          "class"
        );
        const args: t.Expression[] = [elId, makeThunk(task.expr, task.expr.loc)];
        appendMetaArg(ctx, args, record);
        bindStmts.push(
          t.expressionStatement(
            withLoc(t.callExpression(getHelperId(ctx, "setClass"), args), task.loc)
          )
        );
        break;
      }
      case "classList": {
        const record = recordBinding(
          ctx,
          "classList",
          task.enclosingSymbol,
          task.loc,
          task.staticDeps,
          "classList"
        );
        const args: t.Expression[] = [elId, makeThunk(task.expr, task.expr.loc)];
        appendMetaArg(ctx, args, record);
        bindStmts.push(
          t.expressionStatement(
            withLoc(t.callExpression(getHelperId(ctx, "setClassList"), args), task.loc)
          )
        );
        break;
      }
      case "style": {
        const record = recordBinding(
          ctx,
          "style",
          task.enclosingSymbol,
          task.loc,
          task.staticDeps,
          "style"
        );
        const args: t.Expression[] = [elId, makeThunk(task.expr, task.expr.loc)];
        appendMetaArg(ctx, args, record);
        bindStmts.push(
          t.expressionStatement(
            withLoc(t.callExpression(getHelperId(ctx, "setStyle"), args), task.loc)
          )
        );
        break;
      }
      case "rawHtml": {
        const record = recordBinding(
          ctx,
          "rawHtml",
          task.enclosingSymbol,
          task.loc,
          task.staticDeps,
          "rawHtml"
        );
        const args: t.Expression[] = [elId, makeThunk(task.expr, task.expr.loc)];
        appendMetaArg(ctx, args, record);
        bindStmts.push(
          t.expressionStatement(
            withLoc(t.callExpression(getHelperId(ctx, "setRawHtml"), args), task.loc)
          )
        );
        break;
      }
      case "event": {
        const record = recordBinding(
          ctx,
          "event",
          task.enclosingSymbol,
          task.loc,
          [],
          task.name
        );
        const args: t.Expression[] = [
          elId,
          t.stringLiteral(task.name!),
          task.expr,
        ];
        appendMetaArg(ctx, args, record);
        bindStmts.push(
          t.expressionStatement(
            withLoc(t.callExpression(getHelperId(ctx, "addEvent"), args), task.loc)
          )
        );
        break;
      }
      case "insert": {
        const valueArg = task.isReactive
          ? makeThunk(task.expr, task.expr.loc)
          : task.expr;
        const markerExpr: t.Expression | null = task.markerNode?.varName
          ? t.identifier(task.markerNode.varName)
          : null;

        if (task.isReactive) {
          const record = recordBinding(
            ctx,
            "insert",
            task.enclosingSymbol,
            task.loc,
            task.staticDeps
          );
          const args: t.Expression[] = [elId, valueArg];
          const metaExpr = buildDevMetaExpr(ctx, record);
          if (metaExpr) {
            args.push(markerExpr ?? t.nullLiteral(), metaExpr);
          } else if (markerExpr) {
            args.push(markerExpr);
          }
          bindStmts.push(
            t.expressionStatement(
              withLoc(t.callExpression(getHelperId(ctx, "insert"), args), task.loc)
            )
          );
        } else {
          // Static component / Show / For / ErrorBoundary / createBranch mount:
          // those carry their own meta; insert just mounts them before marker.
          const args: t.Expression[] = [elId, valueArg];
          if (markerExpr) {
            args.push(markerExpr);
          }
          bindStmts.push(
            t.expressionStatement(
              withLoc(t.callExpression(getHelperId(ctx, "insert"), args), task.loc)
            )
          );
        }
        break;
      }
      case "bindValue": {
        const record = recordBinding(
          ctx,
          "bindValue",
          task.enclosingSymbol,
          task.loc,
          task.staticDeps,
          "value"
        );
        const args: t.Expression[] = [elId, task.expr];
        appendMetaArg(ctx, args, record);
        bindStmts.push(
          t.expressionStatement(
            withLoc(t.callExpression(getHelperId(ctx, "bindValue"), args), task.loc)
          )
        );
        break;
      }
      case "bindChecked": {
        const record = recordBinding(
          ctx,
          "bindChecked",
          task.enclosingSymbol,
          task.loc,
          task.staticDeps,
          "checked"
        );
        const args: t.Expression[] = [elId, task.expr];
        appendMetaArg(ctx, args, record);
        bindStmts.push(
          t.expressionStatement(
            withLoc(t.callExpression(getHelperId(ctx, "bindChecked"), args), task.loc)
          )
        );
        break;
      }
      case "ref": {
        const call = isFunctionExpr(task.expr)
          ? t.callExpression(task.expr, [elId])
          : t.optionalCallExpression(task.expr, [elId], true);
        bindStmts.push(t.expressionStatement(withLoc(call, task.loc)));
        break;
      }
      case "setText":
        // Handled on TemplateTextNode directly
        break;
    }
  };

  const emitAllBindings = (node: TemplateSlotNode): void => {
    if (node.type === "comment") {
      return;
    }
    if (node.type === "text") {
      if (node.setTextTask && node.varName) {
        const task = node.setTextTask;
        const record = recordBinding(
          ctx,
          "text",
          task.enclosingSymbol,
          task.loc,
          task.staticDeps
        );
        const args: t.Expression[] = [
          t.identifier(node.varName),
          makeThunk(task.expr, task.expr.loc),
        ];
        appendMetaArg(ctx, args, record);
        bindStmts.push(
          t.expressionStatement(
            withLoc(t.callExpression(getHelperId(ctx, "setText"), args), task.loc)
          )
        );
      }
      return;
    }

    const elVar = node.varName;
    if (elVar) {
      // Static non-HTML-attribute properties (no reactive effect!)
      for (const sp of node.staticProps) {
        const member = isValidJsIdentifier(sp.propName)
          ? t.memberExpression(t.identifier(elVar), t.identifier(sp.propName), false)
          : t.memberExpression(t.identifier(elVar), t.stringLiteral(sp.propName), true);
        bindStmts.push(
          t.expressionStatement(
            withLoc(t.assignmentExpression("=", member, sp.value), sp.loc)
          )
        );
      }

      // Attribute/prop/class/style/event/insert bindings (inserts populate children!)
      for (const task of node.bindings) {
        emitBindingTask(elVar, task);
      }
    }

    // Recurse into children BEFORE emitting postBindings (bindValue/bindChecked)
    for (const child of node.children) {
      emitAllBindings(child);
    }

    if (elVar) {
      // Post-children bindings (bindValue, bindChecked) — e.g. <select> options exist first!
      for (const task of node.postBindings) {
        emitBindingTask(elVar, task);
      }
      // Refs run once after element & children are ready
      for (const refTask of node.refs) {
        emitBindingTask(elVar, refTask);
      }
    }
  };

  emitAllBindings(rootNode);

  const iife = t.callExpression(
    t.arrowFunctionExpression(
      [],
      t.blockStatement([
        ...navStmts,
        ...bindStmts,
        t.returnStatement(t.identifier(rootNode.varName)),
      ])
    ),
    []
  );

  return withLoc(iife, loc);
}

/**
 * Main dispatcher for any `JSXElement`.
 */
function compileJsxElement(
  path: NodePath<t.JSXElement>,
  ctx: TransformContext
): t.Expression {
  const nameNode = path.node.openingElement.name;

  if (t.isJSXNamespacedName(nameNode)) {
    ctx.diagnostics.push(
      createCompileDiagnostic(
        "LOOM_COMPILE_UNSUPPORTED_SYNTAX",
        "error",
        `JSX namespaced element '<${nameNode.namespace.name}:${nameNode.name.name}>' is not supported in Loom.`,
        "Use a standard HTML/SVG element tag or a TypeScript component identifier.",
        { location: toSourceLocation(ctx.posixFile, path.node.openingElement.loc) }
      )
    );
    return withLoc(t.nullLiteral(), path.node.loc);
  }

  if (t.isJSXIdentifier(nameNode)) {
    const tag = nameNode.name;
    if (isIntrinsicTagName(tag)) {
      return compileIntrinsicElement(path, tag, ctx);
    }
    if (BUILTIN_CONTROL_FLOW.has(tag)) {
      return compileBuiltinControlFlow(
        path,
        tag as "Show" | "For" | "ErrorBoundary",
        ctx
      );
    }
  }

  return compileUserComponent(path, ctx);
}

function createJsxVisitor(ctx: TransformContext) {
  return {
    JSXElement(path: NodePath<t.JSXElement>) {
      const compiled = compileJsxElement(path, ctx);
      path.replaceWith(compiled);
      path.skip();
    },
    JSXFragment(path: NodePath<t.JSXFragment>) {
      const compiled = compileJsxFragment(path, ctx);
      path.replaceWith(compiled);
      path.skip();
    },
    ConditionalExpression(path: NodePath<t.ConditionalExpression>) {
      if (isJsxValueExpression(path.node)) {
        const compiled = compileJsxConditional(path, ctx);
        path.replaceWith(compiled);
        path.skip();
      }
    },
    LogicalExpression(path: NodePath<t.LogicalExpression>) {
      if (
        path.node.operator === "&&" &&
        isJsxValueExpression(path.node.right)
      ) {
        const compiled = compileJsxLogicalAnd(path, ctx);
        path.replaceWith(compiled);
        path.skip();
      }
    },
  };
}

/**
 * Transforms all JSX and Loom control-flow/conditional expressions in `ast` in place,
 * injecting `@loom-ui/dom` helper imports and hoisted module-level templates.
 */
export function transformAst(ast: t.File, ctx: TransformContext): void {
  // Collect existing top-level bindings so injected helpers/templates never collide
  traverse(ast, {
    Program(programPath: NodePath<t.Program>) {
      for (const name of Object.keys(programPath.scope.bindings)) {
        ctx.existingTopBindings.add(name);
      }
      programPath.stop();
    },
  });

  // Transform all JSX nodes
  traverse(ast, createJsxVisitor(ctx));

  // Inject imports & hoisted templates at module top level
  const body = ast.program.body;
  let lastImportIndex = -1;
  for (let i = 0; i < body.length; i++) {
    if (t.isImportDeclaration(body[i])) {
      lastImportIndex = i;
    }
  }

  if (ctx.hoistedTemplates.length > 0) {
    body.splice(lastImportIndex + 1, 0, ...ctx.hoistedTemplates);
  }

  if (ctx.usedHelpers.size > 0) {
    const sortedHelpers = [...ctx.usedHelpers.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    const specifiers = sortedHelpers.map(([imported, local]) =>
      t.importSpecifier(t.identifier(local), t.identifier(imported))
    );
    const importDecl = t.importDeclaration(
      specifiers,
      t.stringLiteral("@loom-ui/dom")
    );
    body.unshift(importDecl);
  }
}

export function createTransformContext(
  posixFile: string,
  dev: boolean,
  diagnostics: LoomDiagnostic[]
): TransformContext {
  return {
    posixFile,
    dev,
    diagnostics,
    bindings: [],
    templates: [],
    usedHelpers: new Map(),
    hoistedTemplates: [],
    templateOrdinal: 0,
    idOrdinals: new Map(),
    existingTopBindings: new Set(),
  };
}
