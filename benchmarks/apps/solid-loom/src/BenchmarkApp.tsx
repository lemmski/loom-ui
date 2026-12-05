import { createSelector, For } from "solid-js";
import {
  batch,
  bindChecked,
  binding,
  bindValue,
  computed,
  signal,
  type Writable,
} from "@loom-ui/solid";
import {
  buildRows,
  formatFormSummary,
  parseNumericDraft,
  type TierValue,
} from "../../shared/data.js";

interface SolidLoomBenchRow {
  readonly id: number;
  readonly label: Writable<string>;
}

// Keep directive bindings referenced for strict TS/bundler builds while compiling via `use:*`.
void bindValue;
void bindChecked;

export function BenchmarkApp() {
  const rows = signal<SolidLoomBenchRow[]>([]);
  const selectedId = signal<number | null>(null);
  const isSelected = createSelector(() => selectedId.get());
  let nextId = 1;

  // Form panel state (idiomatic @loom-ui/solid: explicit Writable + Binding + Computed + use:bindValue/bindChecked)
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

  const createMany = (count: number) => {
    const raw = buildRows(count, nextId);
    nextId += count;
    const solidRows: SolidLoomBenchRow[] = raw.map((r) => ({
      id: r.id,
      label: signal(r.label),
    }));
    batch(() => {
      rows.set(solidRows);
      selectedId.set(null);
    });
  };

  const updateSparse = () => {
    batch(() => {
      const list = rows.peek();
      for (let i = 0; i < list.length; i += 10) {
        list[i]!.label.update((l) => `${l} !!!`);
      }
    });
  };

  const updateBroad = () => {
    batch(() => {
      const list = rows.peek();
      for (let i = 0; i < list.length; i++) {
        list[i]!.label.update((l) => `${l} *`);
      }
    });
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
    <main class="bench-app" data-framework="solid-loom">
      <header class="bench-header">
        <h1>Loom Benchmark Suite</h1>
        <div class="bench-controls">
          <button
            id="btn-create-1000"
            type="button"
            onClick={() => createMany(1000)}
          >
            Create 1,000 rows
          </button>
          <button
            id="btn-create-200"
            type="button"
            onClick={() => createMany(200)}
          >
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
          Rows: <span id="row-count">{String(rows.get().length)}</span> | Selected:{" "}
          <span id="selected-id">
            {selectedId.get() === null ? "none" : String(selectedId.get())}
          </span>
        </p>
      </header>

      <section class="bench-form-panel">
        <form id="bench-form">
          <label for="input-name">Name</label>
          <input id="input-name" name="name" type="text" use:bindValue={name} />

          <label for="input-amount">Amount</label>
          <input
            id="input-amount"
            name="amount"
            type="text"
            ref={(el) => {
              el.defaultValue = "0";
            }}
            use:bindValue={amountBinding}
          />

          <label for="input-agree">
            <input
              id="input-agree"
              name="agree"
              type="checkbox"
              use:bindChecked={agreed}
            />
            Active
          </label>

          <label for="select-tier">Tier</label>
          <select id="select-tier" name="tier" use:bindValue={tierBinding}>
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
          <For each={rows.get()}>
            {(row) => (
              <tr
                data-id={String(row.id)}
                class="row"
                classList={{ selected: isSelected(row.id) }}
              >
                <td class="col-id">{String(row.id)}</td>
                <td class="col-label">
                  <button
                    type="button"
                    class="row-select"
                    onClick={() => selectedId.set(row.id)}
                  >
                    {row.label.get()}
                  </button>
                </td>
                <td class="col-action">
                  <button
                    type="button"
                    class="row-remove"
                    aria-label="Remove"
                    onClick={() => removeRow(row.id)}
                  >
                    x
                  </button>
                </td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </main>
  );
}
