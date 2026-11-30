import { computed, type Writable } from "@loom-ui/core";
import type { LoomNode } from "@loom-ui/dom";

export interface InvoicePreviewProps {
  subtotal: number;
  discountPercent: Writable<number>;
}

/**
 * Repaired component for the worked debugging walkthrough in `docs/diagnostics.md`:
 *
 * 1. Derives `discountTier` inside a reactive `computed` (no top-level `.get()`
 *    snapshot; also benefits from early equality cutoff when tier is unchanged).
 * 2. Keeps `finalTotal` strictly pure (no signal writes inside `computed`).
 */
export function FixedInvoicePreview(props: InvoicePreviewProps): LoomNode {
  const discountTier = computed(
    () => (props.discountPercent.get() >= 20 ? "VIP" : "Standard"),
    { name: "discountTier" }
  );

  const finalTotal = computed(
    () => props.subtotal * (1 - props.discountPercent.get() / 100),
    { name: "finalTotal" }
  );

  return (
    <section data-testid="invoice-preview">
      <span data-testid="tier-badge">{discountTier.get()}</span>
      <span data-testid="final-total">{`$${finalTotal.get().toFixed(2)}`}</span>
      <button
        type="button"
        data-testid="add-5-btn"
        onClick={() => props.discountPercent.update((n) => n + 5)}
      >
        +5%
      </button>
      <button
        type="button"
        data-testid="add-15-btn"
        onClick={() => props.discountPercent.update((n) => n + 15)}
      >
        +15%
      </button>
    </section>
  );
}
