export interface BenchRow {
  readonly id: number;
  readonly label: string;
}

export type TierValue = "standard" | "pro" | "enterprise";

export type NumericParseResult =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly reason: "empty" | "incomplete" | "invalid" };

const ADJECTIVES = [
  "pretty",
  "large",
  "big",
  "small",
  "tall",
  "short",
  "long",
  "handsome",
  "plain",
  "quaint",
  "clean",
  "elegant",
  "easy",
  "angry",
  "crazy",
  "helpful",
  "mushy",
  "odd",
  "unsightly",
  "adorable",
  "important",
  "inexpensive",
  "cheap",
  "expensive",
  "fancy",
] as const;

const COLOURS = [
  "red",
  "yellow",
  "blue",
  "green",
  "pink",
  "brown",
  "purple",
  "brown",
  "white",
  "black",
  "orange",
] as const;

const NOUNS = [
  "table",
  "chair",
  "house",
  "bbq",
  "desk",
  "car",
  "pony",
  "cookie",
  "sandwich",
  "burger",
  "pizza",
  "mouse",
  "keyboard",
] as const;

/**
 * Deterministic row dataset generator (zero Math.random variance across frameworks or trials).
 */
export function buildRows(count: number, startId = 1): BenchRow[] {
  const rows: BenchRow[] = new Array<BenchRow>(count);
  for (let i = 0; i < count; i++) {
    const id = startId + i;
    const adj = ADJECTIVES[(id * 7) % ADJECTIVES.length]!;
    const col = COLOURS[(id * 11) % COLOURS.length]!;
    const noun = NOUNS[(id * 13) % NOUNS.length]!;
    rows[i] = {
      id,
      label: `${adj} ${col} ${noun}`,
    };
  }
  return rows;
}

const INCOMPLETE_NUMERIC_RE = /^[-+]?(\d+\.|\.\d*|\.)$|^[-+]$/;
const VALID_NUMERIC_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)$/;

/**
 * Numeric draft parser preserving intermediate editing states verbatim
 * ("", "-", ".", "-.", "12.") matching Loom semantics §5.6.
 */
export function parseNumericDraft(raw: string): NumericParseResult {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: false, reason: "empty" };
  }
  if (INCOMPLETE_NUMERIC_RE.test(trimmed)) {
    return { ok: false, reason: "incomplete" };
  }
  if (!VALID_NUMERIC_RE.test(trimmed)) {
    return { ok: false, reason: "invalid" };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, value };
}

export function formatFormSummary(
  name: string,
  amountDraft: string,
  parsed: NumericParseResult,
  committedAmount: number,
  agreed: boolean,
  tier: TierValue
): string {
  const status = parsed.ok ? "valid" : parsed.reason;
  return `${name || "(unnamed)"} | draft=${amountDraft} | status=${status} | committed=${committedAmount} | active=${agreed ? "yes" : "no"} | tier=${tier}`;
}

export interface BenchWindowHandle {
  readonly framework: "loom" | "solid-loom" | "solid" | "react";
  readonly readyAt: number;
  mount: (container?: HTMLElement) => void;
  unmount: () => void;
  isMounted: () => boolean;
}

declare global {
  interface Window {
    __BENCH__?: BenchWindowHandle;
  }
}
