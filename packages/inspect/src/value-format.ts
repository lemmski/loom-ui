/**
 * Privacy-preserving JS value type tagging and optional bounded value previews.
 *
 * By default (`captureValues: false`), `@loom-ui/inspect` ONLY records `ValueTypeTag`
 * and never reads, stringifies, or retains raw application state values.
 */

export type ValueTypeTag =
  | "undefined"
  | "null"
  | "boolean"
  | "number"
  | "bigint"
  | "string"
  | "symbol"
  | "function"
  | "array"
  | "object";

export const DEFAULT_VALUE_PREVIEW_MAX_LENGTH = 120;

/**
 * Classifies a JS value by coarse type tag without inspecting or retaining contents.
 */
export function getValueType(value: unknown): ValueTypeTag {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  return typeof value;
}

function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  if (maxLength <= 1) {
    return text.slice(0, Math.max(0, maxLength));
  }
  return `${text.slice(0, maxLength - 1)}…`;
}

function isDomNodeLike(value: object): value is { nodeType: number; nodeName: string; id?: unknown; className?: unknown } {
  return (
    "nodeType" in value &&
    typeof (value as { nodeType?: unknown }).nodeType === "number" &&
    "nodeName" in value &&
    typeof (value as { nodeName?: unknown }).nodeName === "string"
  );
}

function formatInner(
  value: unknown,
  depth: number,
  maxDepth: number,
  seen: WeakSet<object>,
): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";

  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      return Object.is(value, -0) ? "-0" : String(value);
    case "bigint":
      return `${value.toString()}n`;
    case "string": {
      const escaped = JSON.stringify(truncate(value, 80));
      return escaped;
    }
    case "symbol":
      return value.toString();
    case "function": {
      const fnName = value.name ? ` ${value.name}` : "";
      return `[Function${fnName}]`;
    }
    case "object": {
      if (seen.has(value)) {
        return "[Circular]";
      }
      if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
      }
      if (value instanceof RegExp) {
        return value.toString();
      }
      if (value instanceof Error) {
        return `${value.name}: ${truncate(value.message, 60)}`;
      }
      if (isDomNodeLike(value)) {
        const tag = value.nodeName.toLowerCase();
        const idPart = typeof value.id === "string" && value.id.length > 0 ? `#${value.id}` : "";
        return `[DOM ${tag}${idPart}]`;
      }
      if (value instanceof Map) {
        return `Map(${value.size})`;
      }
      if (value instanceof Set) {
        return `Set(${value.size})`;
      }

      if (Array.isArray(value)) {
        if (depth >= maxDepth) {
          return `Array(${value.length})`;
        }
        seen.add(value);
        try {
          const limit = 5;
          const parts: string[] = [];
          const count = Math.min(value.length, limit);
          for (let i = 0; i < count; i++) {
            parts.push(formatInner(value[i], depth + 1, maxDepth, seen));
          }
          if (value.length > limit) {
            parts.push(`… +${value.length - limit}`);
          }
          return `[${parts.join(", ")}]`;
        } finally {
          seen.delete(value);
        }
      }

      if (depth >= maxDepth) {
        const ctorName =
          value.constructor && value.constructor.name && value.constructor.name !== "Object"
            ? value.constructor.name
            : "Object";
        return `[${ctorName}]`;
      }

      seen.add(value);
      try {
        const keys = Object.keys(value);
        const limit = 5;
        const parts: string[] = [];
        const count = Math.min(keys.length, limit);
        for (let i = 0; i < count; i++) {
          const key = keys[i]!;
          let propPreview: string;
          try {
            propPreview = formatInner(
              (value as Record<string, unknown>)[key],
              depth + 1,
              maxDepth,
              seen,
            );
          } catch {
            propPreview = "[Unreadable]";
          }
          parts.push(`${key}: ${propPreview}`);
        }
        if (keys.length > limit) {
          parts.push(`… +${keys.length - limit}`);
        }
        return `{ ${parts.join(", ")} }`;
      } catch {
        return "[Object]";
      } finally {
        seen.delete(value);
      }
    }
    default:
      return String(value);
  }
}

/**
 * Produces a bounded, sanitized string preview of a JS value when `captureValues: true`.
 * Never throws and never retains object references.
 */
export function formatValuePreview(
  value: unknown,
  maxLength: number = DEFAULT_VALUE_PREVIEW_MAX_LENGTH,
): string {
  try {
    const raw = formatInner(value, 0, 2, new WeakSet<object>());
    return truncate(raw, maxLength);
  } catch {
    return "[Unserializable]";
  }
}
