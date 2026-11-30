import { computed, signal } from "@loom-ui/core";
import type { LoomNode } from "@loom-ui/dom";

export interface OrderDiscountFormProps {
  subtotal: number;
  initialDiscount?: number;
  onCommit?: (discountPercent: number, discountedTotal: number) => void;
}

/**
 * Starter implementation: uses a naive numeric coercion on input instead of a
 * draft string signal + validator, overwriting intermediate inputs ("", "-", "12.")
 * and lacking validation state and form-reset synchronization.
 */
export function OrderDiscountForm(props: OrderDiscountFormProps): LoomNode {
  const initial = props.initialDiscount ?? 0;
  const discount = signal<number>(initial, { name: "discount" });
  const total = computed(() => props.subtotal * (1 - discount.get() / 100), {
    name: "discountedTotal",
  });

  const handleInput = (event: Event): void => {
    const el = event.currentTarget as HTMLInputElement;
    // Bug: immediately coerces and writes back, clobbering "", "-", ".", "12."
    const parsed = Number(el.value);
    const clamped = Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 0;
    discount.set(clamped);
    el.value = String(clamped);
  };

  const handleSubmit = (event: Event): void => {
    event.preventDefault();
    props.onCommit?.(discount.peek(), total.peek());
  };

  return (
    <form data-testid="discount-form" onSubmit={handleSubmit}>
      <label>
        Discount (%)
        <input
          data-testid="discount-input"
          name="discount"
          type="text"
          value={String(discount.get())}
          onInput={handleInput}
        />
      </label>
      <span data-testid="discount-status" data-valid="true">
        OK
      </span>
      <span data-testid="discounted-total">{`$${total.get().toFixed(2)}`}</span>
      <button type="submit" data-testid="submit-btn">
        Apply
      </button>
      <button type="reset" data-testid="reset-btn">
        Reset
      </button>
    </form>
  );
}
