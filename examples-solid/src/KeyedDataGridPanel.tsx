import { For, Show, type Accessor, type JSX } from "solid-js";
import {
  batch,
  bindValue,
  computed,
  effect,
  onCleanup,
  signal,
  type Writable,
} from "@loom-ui/solid";
import { getSolidRuntimeStats, type SolidRuntimeStats } from "@loom-ui/solid/internal";

interface GridRowModel {
  readonly id: number;
  readonly name: Writable<string>;
  readonly score: Writable<number>;
  readonly rev: Writable<number>;
}

const SEED_NAMES = [
  "Ada Lovelace",
  "Grace Hopper",
  "Margaret Hamilton",
  "Barbara Liskov",
  "Katherine Johnson",
  "Donald Knuth",
];

let nextRowId = 1;

function createRow(name: string, score: number): GridRowModel {
  const id = nextRowId;
  nextRowId += 1;
  return {
    id,
    name: signal(name, { name: `rowName#${id}` }),
    score: signal(score, { name: `rowScore#${id}` }),
    rev: signal(1, { name: `rowRev#${id}` }),
  };
}

function makeInitialRows(): GridRowModel[] {
  nextRowId = 1;
  return SEED_NAMES.map((name, idx) => createRow(name, 80 + idx * 3));
}

function GridRowItem(props: {
  row: GridRowModel;
  index: Accessor<number>;
  selectedId: Writable<number | null>;
  onDelete: (id: number) => void;
}): JSX.Element {
  // Owned per-row local state — preserved across swap/sort, disposed on delete/clear/unmount
  const localNote = signal("", { name: `rowLocalNote#${props.row.id}` });

  effect(
    () => {
      void props.row.score.get();
      void localNote.get();
    },
    { name: `rowWatcher#${props.row.id}` }
  );

  void bindValue;

  return (
    <tr
      data-testid={`grid-row-${props.row.id}`}
      classList={{ selected: props.selectedId.get() === props.row.id }}
    >
      <td class="mono" data-testid={`row-pos-${props.row.id}`}>
        {props.index() + 1}
      </td>
      <td>
        <strong>{props.row.name.get()}</strong>{" "}
        <span class="pill mono" data-testid={`row-rev-${props.row.id}`}>
          v{props.row.rev.get()}
        </span>
      </td>
      <td class="mono" data-testid={`row-score-${props.row.id}`}>
        {props.row.score.get()}
      </td>
      <td>
        <input
          type="text"
          aria-label={`Local note for ${props.row.name.peek()}`}
          data-testid={`row-note-${props.row.id}`}
          placeholder="Owned note..."
          use:bindValue={localNote}
        />
      </td>
      <td>
        <div class="btn-row">
          <button
            type="button"
            data-testid={`btn-select-${props.row.id}`}
            onClick={() => props.selectedId.set(props.row.id)}
          >
            Select
          </button>
          <button
            type="button"
            class="danger"
            data-testid={`btn-delete-${props.row.id}`}
            onClick={() => props.onDelete(props.row.id)}
          >
            Del
          </button>
        </div>
      </td>
    </tr>
  );
}

export function KeyedDataGridPanel(props: { statsVersion: Writable<number> }): JSX.Element {
  const gridMounted = signal<boolean>(true, { name: "gridMounted" });
  const rows = signal<GridRowModel[]>(makeInitialRows(), { name: "gridRows" });
  const selectedId = signal<number | null>(1, { name: "selectedRowId" });
  const statsSnapshot = signal<SolidRuntimeStats>(getSolidRuntimeStats(), {
    name: "solidStatsSnapshot",
  });
  let tbodyEl: HTMLTableSectionElement | undefined;

  // SolidJS <For> preserves exact DOM node identity across reorders, while Blink's
  // insertBefore blurs a moved element that currently holds focus. Preserve focus & caret
  // across reorders cleanly when the active element lives inside this table body.
  const reorderPreservingFocus = (mutate: () => void): void => {
    const active =
      tbodyEl !== undefined &&
      document.activeElement !== null &&
      tbodyEl.contains(document.activeElement)
        ? (document.activeElement as HTMLElement)
        : null;
    let selStart: number | null = null;
    let selEnd: number | null = null;
    if (active !== null && "selectionStart" in active) {
      try {
        selStart = (active as HTMLInputElement).selectionStart;
        selEnd = (active as HTMLInputElement).selectionEnd;
      } catch {
        selStart = null;
        selEnd = null;
      }
    }
    mutate();
    if (active !== null && document.activeElement !== active && active.isConnected) {
      active.focus({ preventScroll: true });
      if (selStart !== null && selEnd !== null && "setSelectionRange" in active) {
        try {
          (active as HTMLInputElement).setSelectionRange(selStart, selEnd);
        } catch {
          // Ignore on non-selection controls.
        }
      }
    }
  };

  const refreshStats = (): void => {
    queueMicrotask(() => {
      statsSnapshot.set(getSolidRuntimeStats());
    });
  };

  effect(
    () => {
      void props.statsVersion.get();
      void rows.get();
      void gridMounted.get();
      refreshStats();
    },
    { name: "gridStatsRefresh" }
  );

  const selectedRow = computed<GridRowModel | null>(
    () => {
      const id = selectedId.get();
      return rows.get().find((r) => r.id === id) ?? null;
    },
    { name: "selectedRow" }
  );

  const addRows = (count: number): void => {
    rows.update((prev) => {
      const added: GridRowModel[] = [];
      for (let i = 0; i < count; i++) {
        added.push(createRow(`Engineer #${nextRowId}`, 60 + ((nextRowId * 7) % 40)));
      }
      return [...prev, ...added];
    });
  };

  const swapFirstLast = (): void => {
    reorderPreservingFocus(() => {
      rows.update((prev) => {
        if (prev.length < 2) return prev;
        const next = [...prev];
        const first = next[0]!;
        const lastIdx = next.length - 1;
        next[0] = next[lastIdx]!;
        next[lastIdx] = first;
        return next;
      });
    });
  };

  const sortByScore = (): void => {
    reorderPreservingFocus(() => {
      rows.update((prev) => [...prev].sort((a, b) => b.score.peek() - a.score.peek()));
    });
  };

  const sortByName = (): void => {
    reorderPreservingFocus(() => {
      rows.update((prev) => [...prev].sort((a, b) => a.name.peek().localeCompare(b.name.peek())));
    });
  };

  const updateEveryThird = (): void => {
    batch(() => {
      const list = rows.peek();
      for (let i = 0; i < list.length; i += 3) {
        const item = list[i]!;
        item.score.update((s) => s + 5);
        item.rev.update((r) => r + 1);
      }
    });
  };

  const deleteRow = (id: number): void => {
    batch(() => {
      rows.update((prev) => prev.filter((r) => r.id !== id));
      if (selectedId.peek() === id) {
        selectedId.set(null);
      }
    });
  };

  const clearAll = (): void => {
    batch(() => {
      rows.set([]);
      selectedId.set(null);
    });
  };

  const resetRows = (): void => {
    batch(() => {
      rows.set(makeInitialRows());
      selectedId.set(1);
    });
  };

  onCleanup(() => {
    // Cleanup marker for panel scope
  });

  return (
    <section class="card" id="grid-panel" data-testid="grid-panel">
      <h2 class="card-title">
        <span>2. Keyed Data Grid</span>
        <span class="btn-row">
          <span class="pill accent" data-testid="row-count-pill">
            Rows: {rows.get().length}
          </span>
          <button
            type="button"
            data-testid="btn-toggle-grid"
            onClick={() => gridMounted.update((v) => !v)}
          >
            {gridMounted.get() ? "Unmount Grid" : "Mount Grid"}
          </button>
        </span>
      </h2>
      <p class="section-subtitle">
        Solid native <code>&lt;For&gt;</code> + <code>@loom-ui/solid</code> row signals preserving{" "}
        <code>&lt;tr&gt;</code>/<code>&lt;input&gt;</code> identity, owned note state, keyboard
        focus, and live runtime stats.
      </p>

      <div class="stats-strip" data-testid="solid-runtime-stats">
        <span class="pill mono" data-testid="stat-active-effects">
          effects: {statsSnapshot.get().activeEffects}
        </span>
        <span class="pill mono" data-testid="stat-active-bindings">
          bindings: {statsSnapshot.get().activeBindings}
        </span>
        <span class="pill mono" data-testid="stat-active-listeners">
          listeners: {statsSnapshot.get().activeListeners}
        </span>
        <span class="pill mono" data-testid="stat-active-resources">
          resources: {statsSnapshot.get().activeResources}
        </span>
      </div>

      <Show
        when={gridMounted.get()}
        fallback={
          <div class="empty-state" data-testid="grid-unmounted">
            Grid unmounted — all row owners, effects, bindings, and listeners disposed.
          </div>
        }
      >
        <div data-testid="grid-workspace">
          <div class="btn-row" style={{ "margin-bottom": "10px" }}>
            <button type="button" class="primary" data-testid="btn-add-row" onClick={() => addRows(1)}>
              + Add Row
            </button>
            <button type="button" data-testid="btn-add-10" onClick={() => addRows(10)}>
              +10 Rows
            </button>
            <button
              type="button"
              data-testid="btn-swap-ends"
              onMouseDown={(e) => e.preventDefault()}
              onClick={swapFirstLast}
            >
              Swap Ends
            </button>
            <button
              type="button"
              data-testid="btn-sort-score"
              onMouseDown={(e) => e.preventDefault()}
              onClick={sortByScore}
            >
              Sort Score
            </button>
            <button
              type="button"
              data-testid="btn-sort-name"
              onMouseDown={(e) => e.preventDefault()}
              onClick={sortByName}
            >
              Sort Name
            </button>
            <button type="button" data-testid="btn-sparse-update" onClick={updateEveryThird}>
              Update Every 3rd
            </button>
            <button type="button" class="danger" data-testid="btn-clear-all" onClick={clearAll}>
              Clear
            </button>
            <button type="button" data-testid="btn-reset-rows" onClick={resetRows}>
              Reset
            </button>
          </div>

          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Engineer</th>
                  <th>Score</th>
                  <th>Owned Note</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody ref={tbodyEl}>
                <For
                  each={rows.get()}
                  fallback={
                    <tr data-testid="grid-empty-row">
                      <td colspan={5} class="empty-state">
                        No rows — click Add Row or Reset.
                      </td>
                    </tr>
                  }
                >
                  {(row, index) => (
                    <GridRowItem
                      row={row}
                      index={index}
                      selectedId={selectedId}
                      onDelete={deleteRow}
                    />
                  )}
                </For>
              </tbody>
            </table>
          </div>

          <div class="panel-inset" data-testid="row-detail-panel">
            <Show
              when={selectedRow.get()}
              fallback={<span class="field-hint">Select any row to inspect details.</span>}
            >
              {(row) => (
                <div data-testid="detail-summary">
                  Selected: <strong>{row().name.get()}</strong> · Score{" "}
                  <span class="mono">{row().score.get()}</span> · Rev{" "}
                  <span class="mono">v{row().rev.get()}</span>
                </div>
              )}
            </Show>
          </div>
        </div>
      </Show>
    </section>
  );
}
