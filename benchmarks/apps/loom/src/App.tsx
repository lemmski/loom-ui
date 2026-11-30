import { batch, binding, computed, signal } from "@loom-ui/core";
import { For } from "@loom-ui/dom";
import {
  buildRows,
  formatFormSummary,
  parseNumericDraft,
  type BenchRow,
  type TierValue,
} from "../../shared/data.js";

export function BenchmarkApp() {
  const rows = signal<BenchRow[]>([]);
  const selectedId = signal<number | null>(null);
  let nextId = 1;

  // Form panel state (idiomatic Loom: explicit Writable + Binding + Computed)
  const name = signal("");
  const amountDraft = signal("0");
  const committedAmount = signal(0);
  const agreed = signal(false);
  const tier = signal<TierValue>("standard");

  const amountParsed = computed(() => parseNumericDraft(amountDraft.get()));

  const amountBinding = binding<string>({
    get: () => amountDraft.get(),
    peek: () => amountDraft.peek(),
    set: (next) => {
      batch(() => {
        amountDraft.set(next);
        const parsed = parseNumericDraft(next);
        if (parsed.ok) {
          committedAmount.set(parsed.value);
        }
      });
    },
  });

  const tierBinding = binding<string>({
    get: () => tier.get(),
    peek: () => tier.peek(),
    set: (next) => {
      if (next === "standard" || next === "pro" || next === "enterprise") {
        tier.set(next);
      }
    },
  });

  const formSummary = computed(() =>
    formatFormSummary(
      name.get(),
      amountDraft.get(),
      amountParsed.get(),
      committedAmount.get(),
      agreed.get(),
      tier.get()
    )
  );

  const rowCountText = computed(() => String(rows.get().length));
  const selectedText = computed(() => {
    const id = selectedId.get();
    return id === null ? "none" : String(id);
  });

  const createMany = (count: number) => {
    const created = buildRows(count, nextId);
    nextId += count;
    batch(() => {
      rows.set(created);
      selectedId.set(null);
    });
  };

  const updateSparse = () => {
    rows.update((prev) => {
      const next = prev.slice();
      for (let i = 0; i < next.length; i += 10) {
        const row = next[i]!;
        next[i] = { id: row.id, label: `${row.label} !!!` };
      }
      return next;
    });
  };

  const updateBroad = () => {
    rows.update((prev) =>
      prev.map((row) => ({ id: row.id, label: `${row.label} *` }))
    );
  };

  const swapRows = () => {
    rows.update((prev) => {
      if (prev.length <= 998) return prev;
      const next = prev.slice();
      const tmp = next[1]!;
      next[1] = next[998]!;
      next[998] = tmp;
      return next;
    });
  };

  const reorderRows = () => {
    rows.update((prev) => prev.slice().reverse());
  };

  const clearRows = () => {
    batch(() => {
      rows.set([]);
      selectedId.set(null);
    });
  };

  const removeRow = (id: number) => {
    batch(() => {
      rows.update((prev) => prev.filter((r) => r.id !== id));
      if (selectedId.peek() === id) {
        selectedId.set(null);
      }
    });
  };

  return (
    <main class="bench-app" data-framework="loom">
      <header class="bench-header">
        <h1>Loom Benchmark Suite</h1>
        <div class="bench-controls">
          <button id="btn-create-1000" type="button" onClick={() => createMany(1000)}>
            Create 1,000 rows
          </button>
          <button id="btn-create-200" type="button" onClick={() => createMany(200)}>
            Create 200 rows
          </button>
          <button id="btn-update-sparse" type="button" onClick={updateSparse}>
            Update every 10th
          </button>
          <button id="btn-update-broad" type="button" onClick={updateBroad}>
            Update all rows
          </button>
          <button id="btn-swap" type="button" onClick={swapRows}>
            Swap rows
          </button>
          <button id="btn-reorder" type="button" onClick={reorderRows}>
            Reverse rows
          </button>
          <button id="btn-clear" type="button" onClick={clearRows}>
            Clear rows
          </button>
        </div>
        <p id="row-summary">
          Rows: <span id="row-count">{rowCountText.get()}</span> | Selected:{" "}
          <span id="selected-id">{selectedText.get()}</span>
        </p>
      </header>

      <section class="bench-form-panel">
        <form id="bench-form">
          <label htmlFor="input-name">Name</label>
          <input id="input-name" name="name" type="text" bindValue={name} />

          <label htmlFor="input-amount">Amount</label>
          <input
            id="input-amount"
            name="amount"
            type="text"
            defaultValue="0"
            bindValue={amountBinding}
          />

          <label htmlFor="input-agree">
            <input id="input-agree" name="agree" type="checkbox" bindChecked={agreed} />
            Active
          </label>

          <label htmlFor="select-tier">Tier</label>
          <select id="select-tier" name="tier" bindValue={tierBinding}>
            <option value="standard" selected>
              Standard
            </option>
            <option value="pro">Pro</option>
            <option value="enterprise">Enterprise</option>
          </select>

          <button id="btn-form-reset" type="reset">
            Reset Form
          </button>
        </form>
        <p id="form-summary">{formSummary.get()}</p>
      </section>

      <table class="bench-table">
        <tbody id="tbody">
          <For each={rows.get()} key={(r) => r.id}>
            {(item) => {
              const rowId = item.peek().id;
              return (
                <tr
                  data-id={String(rowId)}
                  class="row"
                  classList={{ selected: selectedId.get() === rowId }}
                >
                  <td class="col-id">{String(rowId)}</td>
                  <td class="col-label">
                    <button
                      type="button"
                      class="row-select"
                      onClick={() => selectedId.set(rowId)}
                    >
                      {item.get().label}
                    </button>
                  </td>
                  <td class="col-action">
                    <button
                      type="button"
                      class="row-remove"
                      aria-label="Remove"
                      onClick={() => removeRow(rowId)}
                    >
                      x
                    </button>
                  </td>
                </tr>
              );
            }}
          </For>
        </tbody>
      </table>
    </main>
  );
}
