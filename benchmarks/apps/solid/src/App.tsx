import {
  batch,
  createMemo,
  createSelector,
  createSignal,
  For,
  type Accessor,
  type Setter,
} from "solid-js";
import {
  buildRows,
  formatFormSummary,
  parseNumericDraft,
  type TierValue,
} from "../../shared/data.js";

interface SolidBenchRow {
  readonly id: number;
  readonly label: Accessor<string>;
  readonly setLabel: Setter<string>;
}

export function BenchmarkApp() {
  const [rows, setRows] = createSignal<SolidBenchRow[]>([]);
  const [selectedId, setSelectedId] = createSignal<number | null>(null);
  const isSelected = createSelector(selectedId);
  let nextId = 1;

  const [name, setName] = createSignal("");
  const [amountDraft, setAmountDraft] = createSignal("0");
  const [committedAmount, setCommittedAmount] = createSignal(0);
  const [agreed, setAgreed] = createSignal(false);
  const [tier, setTier] = createSignal<TierValue>("standard");

  const amountParsed = createMemo(() => parseNumericDraft(amountDraft()));
  const formSummary = createMemo(() =>
    formatFormSummary(
      name(),
      amountDraft(),
      amountParsed(),
      committedAmount(),
      agreed(),
      tier()
    )
  );

  const createMany = (count: number) => {
    const raw = buildRows(count, nextId);
    nextId += count;
    const solidRows: SolidBenchRow[] = raw.map((r) => {
      const [label, setLabel] = createSignal(r.label);
      return { id: r.id, label, setLabel };
    });
    batch(() => {
      setRows(solidRows);
      setSelectedId(null);
    });
  };

  const updateSparse = () => {
    batch(() => {
      const list = rows();
      for (let i = 0; i < list.length; i += 10) {
        const row = list[i]!;
        row.setLabel((l) => `${l} !!!`);
      }
    });
  };

  const updateBroad = () => {
    batch(() => {
      const list = rows();
      for (let i = 0; i < list.length; i++) {
        list[i]!.setLabel((l) => `${l} *`);
      }
    });
  };

  const swapRows = () => {
    setRows((prev) => {
      if (prev.length <= 998) return prev;
      const next = prev.slice();
      const tmp = next[1]!;
      next[1] = next[998]!;
      next[998] = tmp;
      return next;
    });
  };

  const reorderRows = () => {
    setRows((prev) => prev.slice().reverse());
  };

  const clearRows = () => {
    batch(() => {
      setRows([]);
      setSelectedId(null);
    });
  };

  const removeRow = (id: number) => {
    batch(() => {
      setRows((prev) => prev.filter((r) => r.id !== id));
      if (selectedId() === id) {
        setSelectedId(null);
      }
    });
  };

  const handleAmountInput = (next: string) => {
    batch(() => {
      setAmountDraft(next);
      const parsed = parseNumericDraft(next);
      if (parsed.ok) {
        setCommittedAmount(parsed.value);
      }
    });
  };

  const handleTierChange = (next: string) => {
    if (next === "standard" || next === "pro" || next === "enterprise") {
      setTier(next);
    }
  };

  const handleReset = (e: Event) => {
    e.preventDefault();
    batch(() => {
      setName("");
      setAmountDraft("0");
      setCommittedAmount(0);
      setAgreed(false);
      setTier("standard");
    });
  };

  return (
    <main class="bench-app" data-framework="solid">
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
          Rows: <span id="row-count">{String(rows().length)}</span> | Selected:{" "}
          <span id="selected-id">
            {selectedId() === null ? "none" : String(selectedId())}
          </span>
        </p>
      </header>

      <section class="bench-form-panel">
        <form id="bench-form" onReset={handleReset}>
          <label for="input-name">Name</label>
          <input
            id="input-name"
            name="name"
            type="text"
            value={name()}
            onInput={(e) => setName(e.currentTarget.value)}
          />

          <label for="input-amount">Amount</label>
          <input
            id="input-amount"
            name="amount"
            type="text"
            value={amountDraft()}
            onInput={(e) => handleAmountInput(e.currentTarget.value)}
          />

          <label for="input-agree">
            <input
              id="input-agree"
              name="agree"
              type="checkbox"
              checked={agreed()}
              onChange={(e) => setAgreed(e.currentTarget.checked)}
            />
            Active
          </label>

          <label for="select-tier">Tier</label>
          <select
            id="select-tier"
            name="tier"
            value={tier()}
            onChange={(e) => handleTierChange(e.currentTarget.value)}
          >
            <option value="standard">Standard</option>
            <option value="pro">Pro</option>
            <option value="enterprise">Enterprise</option>
          </select>

          <button id="btn-form-reset" type="reset">
            Reset Form
          </button>
        </form>
        <p id="form-summary">{formSummary()}</p>
      </section>

      <table class="bench-table">
        <tbody id="tbody">
          <For each={rows()}>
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
                    onClick={() => setSelectedId(row.id)}
                  >
                    {row.label()}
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
