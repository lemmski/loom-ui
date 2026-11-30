import { computed, signal, type Writable } from "@loom-ui/core";
import type { LoomNode } from "@loom-ui/dom";

export interface InvoicePreviewProps {
  subtotal: number;
  discountPercent: Writable<number>;
}

/**
 * Intentionally buggy component for the worked debugging walkthrough in
 * `docs/diagnostics.md`:
 *
 * 1. Bug A (`LOOM_COMPILE_TOP_LEVEL_GET`): reads `props.discountPercent.get()`
 *    once at component setup top level, freezing `tierLabel` at its initial value.
 * 2. Bug B (`LOOM_RUNTIME_WRITE_IN_COMPUTED`): attempts to mutate an audit
 *    counter signal synchronously inside `computed`, triggering a structured
 *    runtime error captured by `@loom-ui/inspect`.
 */
export function BuggyInvoicePreview(props: InvoicePreviewProps): LoomNode {
  const auditCount = signal(0, { name: "auditCount" });

  // Bug A: top-level .get() snapshot inside single-run component setup
  const tierLabel = props.discountPercent.get() >= 20 ? "VIP" : "Standard";

  // Bug B: forbidden signal write during computed evaluation
  const finalTotal = computed(
    () => {
      auditCount.update((n) => n + 1);
      return props.subtotal * (1 - props.discountPercent.get() / 100);
    },
    { name: "finalTotal" }
  );

  return (
    <section data-testid="invoice-preview">
      <span data-testid="tier-badge">{tierLabel}</span>
      <span data-testid="final-total">{`$${finalTotal.get().toFixed(2)}`}</span>
      <button
        type="button"
        data-testid="add-5-btn"
        onClick={() => props.discountPercent.update((n) => n + 5)}
      >
        +5%
      </button>
    </section>
  );
}
