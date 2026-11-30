import { batch, computed, effect, onCleanup, signal, type Readable, type Writable } from "@loom-ui/core";
import { For, Show, type LoomNode } from "@loom-ui/dom";
import { TopNav } from "../shared/TopNav.js";

export interface GridRow {
  readonly id: number;
  readonly name: string;
  readonly department: string;
  readonly score: number;
  readonly revision: number;
}

const DEPARTMENTS = ["Core", "Compiler", "Runtime", "Inspector", "Design"] as const;
const INITIAL_NAMES = [
  "Ada Lovelace",
  "Grace Hopper",
  "Margaret Hamilton",
  "Barbara Liskov",
  "Alan Kay",
  "Donald Knuth",
  "Leslie Lamport",
  "Radia Perlman",
];

let nextRowId = 1;

function createInitialRows(): GridRow[] {
  nextRowId = 1;
  return INITIAL_NAMES.map((name, i) => ({
    id: nextRowId++,
    name,
    department: DEPARTMENTS[i % DEPARTMENTS.length]!,
    score: 70 + ((i * 7) % 30),
    revision: 1,
  }));
}

function makeNewRow(): GridRow {
  const id = nextRowId++;
  return {
    id,
    name: `Engineer #${id}`,
    department: DEPARTMENTS[id % DEPARTMENTS.length]!,
    score: 50 + ((id * 13) % 50),
    revision: 1,
  };
}

interface GridRowViewProps {
  item: Readable<GridRow>;
  index: Readable<number>;
  selectedId: Readable<number | null>;
  onSelect: (id: number) => void;
  onMoveUp: (id: number) => void;
  onMoveDown: (id: number) => void;
  onBumpScore: (id: number) => void;
  onReplace: (id: number) => void;
  onDelete: (id: number) => void;
}

function GridRowView(props: GridRowViewProps): LoomNode {
  // Owned per-row local state that MUST survive reorders & in-place key replacement,
  // and MUST dispose immediately when this row is deleted or cleared.
  const localNote = signal<string>("", { name: `rowNote:${props.item.peek().id}` });
  const isSelected = computed<boolean>(() => props.selectedId.get() === props.item.get().id);

  // Owned reactive effect per row so leak tests detect any undisposed row scope.
  effect(() => {
    void props.item.get().revision;
    onCleanup(() => {});
  });

  const rowId = props.item.peek().id;

  return (
    <tr
      data-testid={`grid-row-${rowId}`}
      data-row-id={rowId}
      classList={{ selected: isSelected.get() }}
    >
      <td class="mono" data-testid={`row-pos-${rowId}`}>
        {props.index.get() + 1}
      </td>
      <td class="mono">#{props.item.get().id}</td>
      <td>
        <button
          type="button"
          data-testid={`btn-select-${rowId}`}
          onClick={() => props.onSelect(props.item.peek().id)}
          style={{
            border: "none",
            background: "transparent",
            padding: "0",
            fontWeight: 600,
            color: "var(--accent)",
            textAlign: "left",
          }}
        >
          {props.item.get().name}
        </button>
      </td>
      <td>{props.item.get().department}</td>
      <td class="mono" data-testid={`row-score-${rowId}`}>
        {props.item.get().score}
      </td>
      <td class="mono" data-testid={`row-rev-${rowId}`}>
        v{props.item.get().revision}
      </td>
      <td>
        <input
          type="text"
          aria-label={`Local note for row ${rowId}`}
          placeholder="Owned row note..."
          data-testid={`row-note-${rowId}`}
          bindValue={localNote}
        />
      </td>
      <td>
        <div class="btn-row">
          <button
            type="button"
            title="Move up"
            data-testid={`btn-up-${rowId}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.onMoveUp(props.item.peek().id)}
          >
            ↑
          </button>
          <button
            type="button"
            title="Move down"
            data-testid={`btn-down-${rowId}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.onMoveDown(props.item.peek().id)}
          >
            ↓
          </button>
          <button
            type="button"
            data-testid={`btn-bump-${rowId}`}
            onClick={() => props.onBumpScore(props.item.peek().id)}
          >
            +10
          </button>
          <button
            type="button"
            data-testid={`btn-replace-${rowId}`}
            onClick={() => props.onReplace(props.item.peek().id)}
          >
            Replace
          </button>
          <button
            type="button"
            class="danger"
            data-testid={`btn-delete-${rowId}`}
            onClick={() => props.onDelete(props.item.peek().id)}
          >
            Delete
          </button>
        </div>
      </td>
    </tr>
  );
}

function RowDetailPanel(props: {
  row: Readable<GridRow>;
  onBump: (id: number) => void;
  onReplace: (id: number) => void;
  onClearSelection: () => void;
}): LoomNode {
  const detailSummary = computed(
    () =>
      `${props.row.get().name} (${props.row.get().department}) — Score ${props.row.get().score}, rev v${props.row.get().revision}`,
    { name: "selectedRowSummary" }
  );

  return (
    <div class="card" data-testid="row-detail-panel">
      <h2 class="card-title">
        <span>Selected Row Detail</span>
        <span class="pill accent">ID #{props.row.get().id}</span>
      </h2>
      <p style={{ margin: "0 0 12px", fontWeight: 550 }} data-testid="detail-summary">
        {detailSummary.get()}
      </p>
      <div class="btn-row">
        <button
          type="button"
          class="primary"
          data-testid="detail-bump-btn"
          onClick={() => props.onBump(props.row.peek().id)}
        >
          Increment Score (+10)
        </button>
        <button
          type="button"
          data-testid="detail-replace-btn"
          onClick={() => props.onReplace(props.row.peek().id)}
        >
          Replace Object (Same Key)
        </button>
        <button
          type="button"
          data-testid="detail-close-btn"
          onClick={props.onClearSelection}
        >
          Deselect
        </button>
      </div>
    </div>
  );
}

function DataGridWorkspace(props: {
  rows: Writable<GridRow[]>;
  selectedId: Writable<number | null>;
}): LoomNode {
  const rowCount = computed(() => props.rows.get().length, { name: "gridRowCount" });
  const averageScore = computed(() => {
    const list = props.rows.get();
    if (list.length === 0) return "0.0";
    let total = 0;
    for (let i = 0; i < list.length; i++) {
      total += list[i]!.score;
    }
    return (total / list.length).toFixed(1);
  }, { name: "gridAverageScore" });

  const selectedRow = computed<GridRow | null>(() => {
    const id = props.selectedId.get();
    if (id === null) return null;
    return props.rows.get().find((r) => r.id === id) ?? null;
  }, { name: "selectedRow" });

  const addOne = (): void => {
    props.rows.update((list) => [...list, makeNewRow()]);
  };

  const addFifty = (): void => {
    props.rows.update((list) => {
      const next = [...list];
      for (let i = 0; i < 50; i++) {
        next.push(makeNewRow());
      }
      return next;
    });
  };

  const updateEveryTenth = (): void => {
    props.rows.update((list) =>
      list.map((row, idx) =>
        idx % 10 === 0
          ? { ...row, score: row.score + 5, revision: row.revision + 1 }
          : row
      )
    );
  };

  const sortByName = (): void => {
    props.rows.update((list) => [...list].sort((a, b) => a.name.localeCompare(b.name)));
  };

  const sortByScoreDesc = (): void => {
    props.rows.update((list) =>
      [...list].sort((a, b) => b.score - a.score || a.id - b.id)
    );
  };

  const swapFirstLast = (): void => {
    props.rows.update((list) => {
      if (list.length < 2) return list;
      const next = [...list];
      const first = next[0]!;
      next[0] = next[next.length - 1]!;
      next[next.length - 1] = first;
      return next;
    });
  };

  const moveById = (id: number, delta: -1 | 1): void => {
    props.rows.update((list) => {
      const idx = list.findIndex((r) => r.id === id);
      const target = idx + delta;
      if (idx < 0 || target < 0 || target >= list.length) return list;
      const next = [...list];
      const tmp = next[idx]!;
      next[idx] = next[target]!;
      next[target] = tmp;
      return next;
    });
  };

  const bumpScoreById = (id: number): void => {
    props.rows.update((list) =>
      list.map((r) => (r.id === id ? { ...r, score: r.score + 10 } : r))
    );
  };

  const replaceById = (id: number): void => {
    props.rows.update((list) =>
      list.map((r) =>
        r.id === id
          ? {
              id: r.id,
              name: `${r.name.replace(/ \(rev \d+\)$/, "")} (rev ${r.revision + 1})`,
              department: DEPARTMENTS[(DEPARTMENTS.indexOf(r.department as (typeof DEPARTMENTS)[number]) + 1) % DEPARTMENTS.length]!,
              score: r.score + 1,
              revision: r.revision + 1,
            }
          : r
      )
    );
  };

  const deleteById = (id: number): void => {
    batch(() => {
      props.rows.update((list) => list.filter((r) => r.id !== id));
      if (props.selectedId.peek() === id) {
        props.selectedId.set(null);
      }
    });
  };

  const clearAll = (): void => {
    batch(() => {
      props.rows.set([]);
      props.selectedId.set(null);
    });
  };

  const resetRows = (): void => {
    batch(() => {
      const fresh = createInitialRows();
      props.rows.set(fresh);
      props.selectedId.set(fresh[0]?.id ?? null);
    });
  };

  return (
    <div data-testid="grid-workspace">
      <div class="card" style={{ marginBottom: "18px" }}>
        <div class="stats-strip">
          <span class="pill accent" data-testid="row-count-pill">
            Rows: {rowCount.get()}
          </span>
          <span class="pill ok" data-testid="avg-score-pill">
            Avg Score: {averageScore.get()}
          </span>
          <span class="pill" data-testid="selected-id-pill">
            Selected: {props.selectedId.get() === null ? "None" : `#${props.selectedId.get()}`}
          </span>
        </div>

        <div class="btn-row">
          <button type="button" class="primary" data-testid="btn-add-row" onClick={addOne}>
            Add Row
          </button>
          <button type="button" data-testid="btn-add-50" onClick={addFifty}>
            Add 50 Rows
          </button>
          <button type="button" data-testid="btn-update-10th" onClick={updateEveryTenth}>
            Update Every 10th
          </button>
          <button
            type="button"
            data-testid="btn-sort-name"
            onMouseDown={(e) => e.preventDefault()}
            onClick={sortByName}
          >
            Sort by Name
          </button>
          <button
            type="button"
            data-testid="btn-sort-score"
            onMouseDown={(e) => e.preventDefault()}
            onClick={sortByScoreDesc}
          >
            Sort by Score
          </button>
          <button
            type="button"
            data-testid="btn-swap-ends"
            onMouseDown={(e) => e.preventDefault()}
            onClick={swapFirstLast}
          >
            Swap First &amp; Last
          </button>
          <button type="button" data-testid="btn-reset-rows" onClick={resetRows}>
            Reset 8 Rows
          </button>
          <button type="button" class="danger" data-testid="btn-clear-all" onClick={clearAll}>
            Clear All
          </button>
        </div>
      </div>

      <div style={{ marginBottom: "18px" }}>
        <Show when={selectedRow}>
          {(row) => (
            <RowDetailPanel
              row={row}
              onBump={bumpScoreById}
              onReplace={replaceById}
              onClearSelection={() => props.selectedId.set(null)}
            />
          )}
        </Show>
      </div>

      <div class="card" style={{ padding: "0" }}>
        <div class="table-wrap" style={{ border: "none" }}>
          <table class="data-table" data-testid="grid-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Key</th>
                <th>Name</th>
                <th>Team</th>
                <th>Score</th>
                <th>Rev</th>
                <th>Owned Note Input</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody data-testid="grid-tbody">
              <For
                each={props.rows}
                key={(row) => row.id}
                fallback={
                  <tr data-testid="grid-empty-row">
                    <td colSpan={8} class="empty-state">
                      No rows mounted. Click "Add Row" or "Reset 8 Rows" to populate the grid.
                    </td>
                  </tr>
                }
              >
                {(item, index) => (
                  <GridRowView
                    item={item}
                    index={index}
                    selectedId={props.selectedId}
                    onSelect={(id) => props.selectedId.set(id)}
                    onMoveUp={(id) => moveById(id, -1)}
                    onMoveDown={(id) => moveById(id, 1)}
                    onBumpScore={bumpScoreById}
                    onReplace={replaceById}
                    onDelete={deleteById}
                  />
                )}
              </For>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function DataGridApp(): LoomNode {
  const initial = createInitialRows();
  const rows = signal<GridRow[]>(initial, { name: "gridRows" });
  const selectedId = signal<number | null>(initial[0]?.id ?? null, { name: "selectedRowId" });
  const mounted = signal<boolean>(true, { name: "gridMounted" });

  return (
    <div>
      <TopNav active="data-grid" />
      <main class="page">
        <section class="page-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "16px" }}>
          <div>
            <h1>Keyed Data Grid</h1>
            <p>
              Keyed <code>&lt;For&gt;</code> with LIS minimal-move DOM reordering, owned per-row
              local state &amp; focus preservation, sparse updates, in-place key replacement, and
              deterministic scope disposal.
            </p>
          </div>
          <button
            type="button"
            data-testid="btn-toggle-grid"
            onClick={() => mounted.update((v) => !v)}
          >
            {mounted.get() ? "Unmount Grid" : "Mount Grid"}
          </button>
        </section>

        <Show
          when={mounted}
          fallback={
            <div class="card empty-state" data-testid="grid-unmounted">
              Grid workspace unmounted — all row owners, effects, subscriptions, and listeners have
              been disposed.
            </div>
          }
        >
          <DataGridWorkspace rows={rows} selectedId={selectedId} />
        </Show>
      </main>
    </div>
  );
}
