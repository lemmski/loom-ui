import { binding, computed, signal } from "@loom-ui/core";
import type { LoomNode } from "@loom-ui/dom";

export interface OrderDiscountFormProps {
  subtotal: number;
  initialDiscount?: number;
  onCommit?: (discountPercent: number, discountedTotal: number) => void;
}

type DiscountParseResult =
  | { readonly ok: true; readonly value: number }
  | {
      readonly ok: false;
      readonly reason: "empty" | "incomplete" | "out-of-range" | "invalid";
      readonly message: string;
    };

const COMPLETE_NUMBER_RE = /^-?(?:\d+\.?\d*|\.\d+)$/;

function parseDiscountDraft(raw: string): DiscountParseResult {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: false, reason: "empty", message: "Discount percentage is required." };
  }
  if (trimmed === "-" || trimmed === "." || trimmed === "-." || trimmed.endsWith(".")) {
    return { ok: false, reason: "incomplete", message: "Finish entering a decimal number." };
  }
  if (!COMPLETE_NUMBER_RE.test(trimmed)) {
    return { ok: false, reason: "invalid", message: "Enter a valid number between 0 and 100." };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return { ok: false, reason: "invalid", message: "Enter a finite number." };
  }
  if (value < 0 || value > 100) {
    return { ok: false, reason: "out-of-range", message: "Discount must be between 0 and 100." };
  }
  return { ok: true, value };
}

/**
 * Reference solution: explicit draft string signal paired with a `computed`
 * validator, a committed numeric signal, and an explicit `binding({ get, set })`
 * adapter bound via `bindValue` (handling both user typing and native form reset
 * atomically without clobbering intermediate drafts or mutating inside `computed`).
 */
export function OrderDiscountForm(props: OrderDiscountFormProps): LoomNode {
  const initialNum = props.initialDiscount ?? 0;
  const initialDraft = String(initialNum);

  const draft = signal<string>(initialDraft, { name: "discountDraft" });
  const committed = signal<number>(initialNum, { name: "discountCommitted" });

  const parsed = computed<DiscountParseResult>(() => parseDiscountDraft(draft.get()), {
    name: "discountParsed",
  });

  const discountedTotal = computed<number>(
    () => props.subtotal * (1 - committed.get() / 100),
    { name: "discountedTotal" }
  );

  const draftBinding = binding<string>({
    name: "discountBinding",
    get: () => draft.get(),
    set: (next: string) => {
      draft.set(next);
      const res = parseDiscountDraft(next);
      if (res.ok) {
        committed.set(res.value);
      }
    },
  });

  const handleSubmit = (event: Event): void => {
    event.preventDefault();
    const res = parsed.peek();
    if (!res.ok) {
      return;
    }
    props.onCommit?.(res.value, discountedTotal.peek());
  };

  return (
    <form data-testid="discount-form" onSubmit={handleSubmit}>
      <label>
        Discount (%)
        <input
          data-testid="discount-input"
          name="discount"
          type="text"
          ref={(el) => {
            (el as HTMLInputElement).defaultValue = initialDraft;
          }}
          bindValue={draftBinding}
        />
      </label>
      <span
        data-testid="discount-status"
        data-valid={parsed.get().ok ? "true" : "false"}
      >
        {parsed.get().ok ? "" : (parsed.get() as { message: string }).message}
      </span>
      <span data-testid="discounted-total">{`$${discountedTotal.get().toFixed(2)}`}</span>
      <button type="submit" data-testid="submit-btn" disabled={!parsed.get().ok}>
        Apply
      </button>
      <button type="reset" data-testid="reset-btn">
        Reset
      </button>
    </form>
  );
}
