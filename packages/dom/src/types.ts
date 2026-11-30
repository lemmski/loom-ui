import type { SourceLocation } from "@loom-ui/core";

export interface DevBindingMeta {
  compilerId?: string;
  location?: SourceLocation;
  staticDeps?: string[];
  name?: string;
}

declare const rawHtmlBrand: unique symbol;
const RAW_HTML_SYMBOL = Symbol("loom.rawHtml");

export interface RawHtmlValue {
  readonly [rawHtmlBrand]: true;
  readonly html: string;
}

export function createRawHtmlValue(html: string): RawHtmlValue {
  const str = typeof html === "string" ? html : String(html);
  return Object.freeze({
    [RAW_HTML_SYMBOL]: true,
    html: str,
  }) as unknown as RawHtmlValue;
}

export function isRawHtmlValue(value: unknown): value is RawHtmlValue {
  return (
    value !== null &&
    typeof value === "object" &&
    (value as Record<symbol, unknown>)[RAW_HTML_SYMBOL] === true &&
    typeof (value as { html?: unknown }).html === "string"
  );
}

export const LOOM_CONTROL: unique symbol = Symbol("loom.control");

export interface LoomControlNode {
  readonly [LOOM_CONTROL]: (parent: Node, marker: Node | null) => void;
}

export function isControlNode(value: unknown): value is LoomControlNode {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as Record<symbol, unknown>)[LOOM_CONTROL] === "function"
  );
}

export type LoomNode =
  | Node
  | string
  | number
  | boolean
  | null
  | undefined
  | LoomControlNode
  | LoomNode[];

export interface DomRuntimeStats {
  activeListeners: number;
  activeBindings: number;
}
