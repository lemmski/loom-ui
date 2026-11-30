import { useRef, useState } from "react";
import {
  buildRows,
  formatFormSummary,
  parseNumericDraft,
  type BenchRow,
  type TierValue,
} from "../../shared/data.js";

interface RowItemProps {
  row: BenchRow;
  selected: boolean;
  onSelect: (id: number) => void;
  onRemove: (id: number) => void;
}

function BenchRowItem({ row, selected, onSelect, onRemove }: RowItemProps) {
  return (
    <tr
      data-id={String(row.id)}
      className={selected ? "row selected" : "row"}
    >
      <td className="col-id">{String(row.id)}</td>
      <td className="col-label">
        <button
          type="button"
          className="row-select"
          onClick={() => onSelect(row.id)}
        >
          {row.label}
        </button>
      </td>
      <td className="col-action">
        <button
          type="button"
          className="row-remove"
          aria-label="Remove"
          onClick={() => onRemove(row.id)}
        >
          x
        </button>
      </td>
    </tr>
  );
}

export function BenchmarkApp() {
  const [rows, setRows] = useState<BenchRow[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const nextIdRef = useRef(1);

  const [name, setName] = useState("");
  const [amountDraft, setAmountDraft] = useState("0");
  const [committedAmount, setCommittedAmount] = useState(0);
  const [agreed, setAgreed] = useState(false);
  const [tier, setTier] = useState<TierValue>("standard");

  const amountParsed = parseNumericDraft(amountDraft);
  const formSummary = formatFormSummary(
    name,
    amountDraft,
    amountParsed,
    committedAmount,
    agreed,
    tier
  );

  function createMany(count: number) {
    const start = nextIdRef.current;
    nextIdRef.current = start + count;
    setRows(buildRows(count, start));
    setSelectedId(null);
  }

  function updateSparse() {
    setRows((prev) => {
      const next = prev.slice();
      for (let i = 0; i < next.length; i += 10) {
        const row = next[i]!;
        next[i] = { id: row.id, label: `${row.label} !!!` };
      }
      return next;
    });
  }

  function updateBroad() {
    setRows((prev) =>
      prev.map((row) => ({ id: row.id, label: `${row.label} *` }))
    );
  }

  function swapRows() {
    setRows((prev) => {
      if (prev.length <= 998) return prev;
      const next = prev.slice();
      const tmp = next[1]!;
      next[1] = next[998]!;
      next[998] = tmp;
      return next;
    });
  }

  function reorderRows() {
    setRows((prev) => prev.slice().reverse());
  }

  function clearRows() {
    setRows([]);
    setSelectedId(null);
  }

  function handleSelect(id: number) {
    setSelectedId(id);
  }

  function handleRemove(id: number) {
    setRows((prev) => prev.filter((r) => r.id !== id));
    setSelectedId((cur) => (cur === id ? null : cur));
  }

  function handleAmountChange(next: string) {
    setAmountDraft(next);
    const parsed = parseNumericDraft(next);
    if (parsed.ok) {
      setCommittedAmount(parsed.value);
    }
  }

  function handleTierChange(next: string) {
    if (next === "standard" || next === "pro" || next === "enterprise") {
      setTier(next);
    }
  }

  function handleReset(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setName("");
    setAmountDraft("0");
    setCommittedAmount(0);
    setAgreed(false);
    setTier("standard");
  }

  return (
    <main className="bench-app" data-framework="react">
      <header className="bench-header">
        <h1>Loom Benchmark Suite</h1>
        <div className="bench-controls">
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
          Rows: <span id="row-count">{String(rows.length)}</span> | Selected:{" "}
          <span id="selected-id">
            {selectedId === null ? "none" : String(selectedId)}
          </span>
        </p>
      </header>

      <section className="bench-form-panel">
        <form id="bench-form" onReset={handleReset}>
          <label htmlFor="input-name">Name</label>
          <input
            id="input-name"
            name="name"
            type="text"
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />

          <label htmlFor="input-amount">Amount</label>
          <input
            id="input-amount"
            name="amount"
            type="text"
            value={amountDraft}
            onChange={(e) => handleAmountChange(e.currentTarget.value)}
          />

          <label htmlFor="input-agree">
            <input
              id="input-agree"
              name="agree"
              type="checkbox"
              checked={agreed}
              onChange={(e) => setAgreed(e.currentTarget.checked)}
            />
            Active
          </label>

          <label htmlFor="select-tier">Tier</label>
          <select
            id="select-tier"
            name="tier"
            value={tier}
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
        <p id="form-summary">{formSummary}</p>
      </section>

      <table className="bench-table">
        <tbody id="tbody">
          {rows.map((row) => (
            <BenchRowItem
              key={row.id}
              row={row}
              selected={selectedId === row.id}
              onSelect={handleSelect}
              onRemove={handleRemove}
            />
          ))}
        </tbody>
      </table>
    </main>
  );
}
