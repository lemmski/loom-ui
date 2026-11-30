import * as t from "@babel/types";

/**
 * HTML5 void elements that must not emit closing tags in template HTML.
 */
export const VOID_ELEMENTS = new Set<string>([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

/**
 * HTML RCDATA/RAWTEXT elements where HTML comments `<!---->` are parsed as literal text
 * rather than Comment nodes.
 */
export const RCDATA_ELEMENTS = new Set<string>([
  "textarea",
  "title",
  "style",
  "script",
]);

/**
 * Built-in compiler-recognized control-flow primitives (§4.3.7–§4.3.9).
 */
export const BUILTIN_CONTROL_FLOW = new Set<string>([
  "Show",
  "For",
  "ErrorBoundary",
]);

/**
 * Forbidden raw HTML attribute names (§4.3.1, §4.4).
 */
export const FORBIDDEN_RAW_HTML_ATTRS = new Set<string>([
  "innerHTML",
  "outerHTML",
  "dangerouslySetInnerHTML",
]);

/**
 * Standard DOM properties bound via `setProp` (§4.3.2).
 */
export const DOM_PROPERTIES = new Set<string>([
  "value",
  "checked",
  "selectedIndex",
  "selected",
  "disabled",
  "readOnly",
  "tabIndex",
  "id",
  "indeterminate",
  "multiple",
  "muted",
  "volume",
  "currentTime",
  "playbackRate",
  "defaultValue",
  "defaultChecked",
  "open",
  "className",
  "textContent",
  "valueAsNumber",
  "valueAsDate",
]);

/**
 * DOM properties that have no reliable HTML attribute equivalent and must be set
 * via direct property assignment even when given a static literal value.
 */
export const PROPERTY_ONLY_NO_HTML_ATTR = new Set<string>([
  "selectedIndex",
  "indeterminate",
  "volume",
  "currentTime",
  "playbackRate",
  "textContent",
  "valueAsNumber",
  "valueAsDate",
  "muted",
]);

/**
 * Boolean DOM properties that reflect as presence-only HTML attributes when static.
 */
export const BOOLEAN_HTML_ATTRS = new Set<string>([
  "disabled",
  "checked",
  "readOnly",
  "multiple",
  "selected",
  "open",
  "defaultChecked",
  "hidden",
  "required",
  "autofocus",
  "autoFocus",
  "novalidate",
  "noValidate",
  "controls",
  "loop",
  "autoplay",
  "autoPlay",
  "playsInline",
  "defer",
  "async",
  "reversed",
  "ismap",
  "allowfullscreen",
  "allowFullScreen",
  "inert",
]);

/**
 * Maps JSX property/attribute names to their canonical HTML attribute names for static baking.
 */
export function toHtmlAttrName(name: string): string {
  switch (name) {
    case "htmlFor":
      return "for";
    case "className":
      return "class";
    case "readOnly":
      return "readonly";
    case "tabIndex":
      return "tabindex";
    case "defaultValue":
      return "value";
    case "defaultChecked":
      return "checked";
    default:
      return name;
  }
}

/**
 * Returns true if a static DOM property can be baked directly into the HTML template string
 * for the given element tag.
 */
export function canBakeStaticPropAsHtmlAttr(tagName: string, propName: string): boolean {
  if (PROPERTY_ONLY_NO_HTML_ATTR.has(propName)) {
    return false;
  }
  if (propName === "value" && (tagName === "textarea" || tagName === "select")) {
    return false;
  }
  return true;
}

export function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Standard JSX whitespace normalization (matching Babel/TypeScript JSX text rules).
 */
export function cleanJsxText(raw: string): string {
  const lines = raw.split(/\r\n|\n|\r/);
  if (lines.length === 1) {
    return lines[0]!;
  }

  let lastNonEmptyLine = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/[^ \t]/.test(lines[i]!)) {
      lastNonEmptyLine = i;
    }
  }

  let out = "";
  for (let i = 0; i < lines.length; i++) {
    const isFirstLine = i === 0;
    const isLastLine = i === lines.length - 1;
    const isLastNonEmptyLine = i === lastNonEmptyLine;

    let trimmed = lines[i]!.replace(/\t/g, " ");
    if (!isFirstLine) {
      trimmed = trimmed.replace(/^ +/, "");
    }
    if (!isLastLine) {
      trimmed = trimmed.replace(/ +$/, "");
    }
    if (trimmed) {
      if (!isLastNonEmptyLine) {
        trimmed += " ";
      }
      out += trimmed;
    }
  }
  return out;
}

export type StaticLiteralResult =
  | { readonly isStatic: true; readonly value: string | number | boolean | null | undefined }
  | { readonly isStatic: false };

/**
 * Extracts a compile-time constant literal value for static elision.
 */
export function tryExtractStaticLiteral(expr: t.Expression): StaticLiteralResult {
  if (t.isParenthesizedExpression(expr)) {
    return tryExtractStaticLiteral(expr.expression);
  }
  if (t.isStringLiteral(expr)) {
    return { isStatic: true, value: expr.value };
  }
  if (t.isNumericLiteral(expr)) {
    return { isStatic: true, value: expr.value };
  }
  if (t.isBooleanLiteral(expr)) {
    return { isStatic: true, value: expr.value };
  }
  if (t.isNullLiteral(expr)) {
    return { isStatic: true, value: null };
  }
  if (t.isIdentifier(expr) && expr.name === "undefined") {
    return { isStatic: true, value: undefined };
  }
  if (t.isTemplateLiteral(expr) && expr.expressions.length === 0) {
    const quasi = expr.quasis[0];
    return {
      isStatic: true,
      value: quasi ? (quasi.value.cooked ?? quasi.value.raw) : "",
    };
  }
  if (
    t.isUnaryExpression(expr) &&
    (expr.operator === "-" || expr.operator === "+") &&
    t.isNumericLiteral(expr.argument)
  ) {
    return {
      isStatic: true,
      value: expr.operator === "-" ? -expr.argument.value : expr.argument.value,
    };
  }
  return { isStatic: false };
}

/**
 * Unwraps transparent TypeScript/parenthesis wrappers around an expression.
 */
export function unwrapExpression(expr: t.Expression): t.Expression {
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

/**
 * Returns true if `expr` directly evaluates to JSX (without crossing into nested functions).
 */
export function isJsxValueExpression(expr: t.Expression): boolean {
  const inner = unwrapExpression(expr);
  if (t.isJSXElement(inner) || t.isJSXFragment(inner)) {
    return true;
  }
  if (t.isConditionalExpression(inner)) {
    return isJsxValueExpression(inner.consequent) || isJsxValueExpression(inner.alternate);
  }
  if (t.isLogicalExpression(inner)) {
    return isJsxValueExpression(inner.left) || isJsxValueExpression(inner.right);
  }
  if (t.isArrayExpression(inner)) {
    return inner.elements.some(
      (el) => el !== null && t.isExpression(el) && isJsxValueExpression(el)
    );
  }
  return false;
}

const PRIMITIVE_RETURNING_METHODS = new Set<string>([
  "toFixed",
  "toPrecision",
  "toExponential",
  "toLocaleString",
  "toString",
  "toUpperCase",
  "toLowerCase",
  "trim",
  "trimStart",
  "trimEnd",
  "padStart",
  "padEnd",
  "replace",
  "replaceAll",
  "repeat",
  "join",
  "charAt",
  "charCodeAt",
  "codePointAt",
  "indexOf",
  "lastIndexOf",
  "includes",
  "startsWith",
  "endsWith",
]);

const PRIMITIVE_RETURNING_GLOBALS = new Set<string>([
  "String",
  "Number",
  "Boolean",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "encodeURIComponent",
  "decodeURIComponent",
]);

/**
 * Returns true ONLY when `expr` is statically guaranteed to produce a primitive value
 * (string/number/boolean/null/undefined) and can NEVER evaluate to a DOM Node,
 * LoomControlNode, or array of nodes. Safe to bind via `setText`.
 */
export function isGuaranteedPrimitiveText(expr: t.Expression): boolean {
  const inner = unwrapExpression(expr);
  if (
    t.isStringLiteral(inner) ||
    t.isNumericLiteral(inner) ||
    t.isBooleanLiteral(inner) ||
    t.isNullLiteral(inner) ||
    t.isBigIntLiteral(inner) ||
    t.isTemplateLiteral(inner) ||
    t.isBinaryExpression(inner) ||
    t.isUnaryExpression(inner)
  ) {
    return true;
  }
  if (t.isIdentifier(inner) && inner.name === "undefined") {
    return true;
  }
  if (
    t.isMemberExpression(inner) &&
    !inner.computed &&
    t.isIdentifier(inner.property) &&
    inner.property.name === "length"
  ) {
    return true;
  }
  if (t.isConditionalExpression(inner)) {
    return (
      isGuaranteedPrimitiveText(inner.consequent) &&
      isGuaranteedPrimitiveText(inner.alternate)
    );
  }
  if (t.isLogicalExpression(inner)) {
    return (
      isGuaranteedPrimitiveText(inner.left) &&
      isGuaranteedPrimitiveText(inner.right)
    );
  }
  if (t.isCallExpression(inner)) {
    const callee = inner.callee;
    if (t.isIdentifier(callee) && PRIMITIVE_RETURNING_GLOBALS.has(callee.name)) {
      return true;
    }
    if (t.isMemberExpression(callee) && !callee.computed && t.isIdentifier(callee.property)) {
      if (PRIMITIVE_RETURNING_METHODS.has(callee.property.name)) {
        return true;
      }
      if (
        t.isIdentifier(callee.object) &&
        (callee.object.name === "Math" ||
          (callee.object.name === "JSON" && callee.property.name === "stringify"))
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Checks whether an expression passed to `bindValue` or `bindChecked` is statically
 * known to be non-writable (`LOOM_COMPILE_NON_WRITABLE_BINDING`).
 * Returns a human-readable reason string if invalid, or `null` if acceptable.
 */
export function checkNonWritableBindingExpr(expr: t.Expression): string | null {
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

  if (t.isCallExpression(cur)) {
    const callee = cur.callee;
    if (t.isIdentifier(callee)) {
      if (callee.name === "computed" || callee.name === "readonly") {
        return `Direct '${callee.name}(...)' call produces a read-only signal and cannot be used as a two-way binding target`;
      }
    } else if (
      t.isMemberExpression(callee) &&
      !callee.computed &&
      t.isIdentifier(callee.property)
    ) {
      const prop = callee.property.name;
      if (prop === "computed" || prop === "readonly") {
        return `Direct '${prop}(...)' call produces a read-only signal and cannot be used as a two-way binding target`;
      }
      if ((prop === "get" || prop === "peek") && cur.arguments.length === 0) {
        return `Calling '.${prop}()' passes a snapshot value instead of the Writable/Binding handle`;
      }
    }
  }

  return null;
}

/**
 * Extracts a dotted identifier/member expression string (e.g. `props.count`, `form.email`),
 * returning `null` if the expression is not a static identifier/member path.
 */
export function extractMemberPath(node: t.Node): string | null {
  if (t.isIdentifier(node)) {
    return node.name;
  }
  if (t.isThisExpression(node)) {
    return "this";
  }
  if (t.isMemberExpression(node) || t.isOptionalMemberExpression(node)) {
    const obj = extractMemberPath(node.object);
    if (!obj) {
      return null;
    }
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
  if (t.isParenthesizedExpression(node) || t.isTSNonNullExpression(node)) {
    return extractMemberPath(node.expression);
  }
  return null;
}

/**
 * Walks an AST expression subtree and extracts unique receiver paths of `.get()` calls
 * (zero-arg `.get()` invocations) for `CompiledBindingRecord.staticDeps` and `DevBindingMeta.staticDeps`.
 */
export function extractStaticDeps(node: t.Node): string[] {
  const seen = new Set<string>();
  const deps: string[] = [];

  const visit = (cur: t.Node | null | undefined): void => {
    if (!cur || typeof cur !== "object") {
      return;
    }
    if (t.isCallExpression(cur) || t.isOptionalCallExpression(cur)) {
      const callee = cur.callee;
      if (
        cur.arguments.length === 0 &&
        (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) &&
        !callee.computed &&
        t.isIdentifier(callee.property) &&
        callee.property.name === "get"
      ) {
        const depPath = extractMemberPath(callee.object);
        if (depPath && !seen.has(depPath)) {
          seen.add(depPath);
          deps.push(depPath);
        }
      }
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
            visit(item as t.Node);
          }
        }
      } else if (child && typeof child === "object" && "type" in child) {
        visit(child as t.Node);
      }
    }
  };

  visit(node);
  return deps;
}

export function isIntrinsicTagName(name: string): boolean {
  if (name.length === 0) {
    return false;
  }
  const first = name.charCodeAt(0);
  // Lowercase ASCII a-z (standard HTML/SVG/custom-element tags)
  return first >= 97 && first <= 122;
}

export function isValidJsIdentifier(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
}
