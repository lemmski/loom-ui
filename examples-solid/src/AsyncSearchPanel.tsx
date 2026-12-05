import { For, Show, type JSX } from "solid-js";
import {
  batch,
  bindChecked,
  bindValue,
  computed,
  effect,
  resource,
  signal,
  type Readable,
} from "@loom-ui/solid";
import {
  executeSolidSearch,
  type SearchQuerySpec,
  type SearchResponse,
} from "./search-backend.js";

interface SearchWidgetProps {
  querySpec: Readable<SearchQuerySpec | null>;
  retainPreviousData: boolean;
  onStart: (spec: SearchQuerySpec, requestId: number) => void;
  onAbort: (spec: SearchQuerySpec, requestId: number) => void;
  onBackendSettled: (spec: SearchQuerySpec, requestId: number, ok: boolean) => void;
  onUiCommit: (status: string, requestId: number, query: string | null) => void;
}

function SearchResultsWidget(props: SearchWidgetProps): JSX.Element {
  const searchResource = resource<SearchQuerySpec, SearchResponse>(
    () => props.querySpec.get(),
    (spec, ctx) =>
      executeSolidSearch(spec, ctx.signal, ctx.requestId, {
        onStart: props.onStart,
        onAbort: props.onAbort,
        onBackendSettled: props.onBackendSettled,
      }),
    {
      retainPreviousData: props.retainPreviousData,
      name: `searchResource(retain=${String(props.retainPreviousData)})`,
    }
  );

  // Unmasked commit tracker: relies strictly on @loom-ui/solid resource() disposal + Solid owner cleanup!
  effect(
    () => {
      const state = searchResource.state.get();
      const reqId = searchResource.requestId.get();
      const q = state.data?.query ?? null;
      queueMicrotask(() => {
        props.onUiCommit(state.status, reqId, q);
      });
    },
    { name: "trackSearchCommits" }
  );

  const items = computed(() => searchResource.data.get()?.items ?? [], { name: "searchItems" });
  const resultQuery = computed(() => searchResource.data.get()?.query ?? null, {
    name: "resultQuery",
  });
  const isStaleWhilePending = computed(
    () => searchResource.status.get() === "pending" && searchResource.data.get() !== undefined,
    { name: "isStaleWhilePending" }
  );

  return (
    <div class="panel-inset" data-testid="search-widget" aria-live="polite">
      <div class="btn-row" style={{ "justify-content": "space-between", "margin-bottom": "10px" }}>
        <div class="btn-row">
          <span
            class="pill"
            classList={{
              accent: searchResource.status.get() === "pending",
              ok: searchResource.status.get() === "success",
              err: searchResource.status.get() === "error",
            }}
            data-testid="resource-status"
          >
            {searchResource.status.get()}
          </span>
          <span class="pill mono" data-testid="resource-req-id">
            req #{searchResource.requestId.get()}
          </span>
          <span class="pill" data-testid="retain-mode-pill">
            retainPreviousData: {props.retainPreviousData ? "true" : "false"}
          </span>
        </div>
        <div class="btn-row">
          <button type="button" data-testid="btn-refetch" onClick={() => searchResource.refetch()}>
            Refetch
          </button>
          <button type="button" data-testid="btn-abort" onClick={() => searchResource.abort()}>
            Abort
          </button>
        </div>
      </div>

      <Show when={isStaleWhilePending.get()}>
        <div class="stale-banner" data-testid="stale-banner">
          Loading fresh results while retaining previous data for &quot;{resultQuery.get()}&quot;...
        </div>
      </Show>

      <Show when={searchResource.status.get() === "error"}>
        <div class="error-banner" data-testid="error-banner">
          <strong>Request Failed:</strong>{" "}
          {(() => {
            const err = searchResource.error.get();
            return err instanceof Error ? err.message : String(err ?? "Unknown error");
          })()}
        </div>
      </Show>

      <Show when={searchResource.status.get() === "idle"}>
        <div class="empty-state" data-testid="idle-state">
          Enter a search query (or run a race scenario) to fetch results.
        </div>
      </Show>

      <Show when={searchResource.status.get() === "pending" && searchResource.data.get() === undefined}>
        <div class="empty-state" data-testid="loading-empty-state">
          Fetching results (no retained data)...
        </div>
      </Show>

      <Show when={searchResource.data.get() !== undefined}>
        <div data-testid="results-container">
          <div class="field-hint" style={{ "margin-bottom": "6px" }} data-testid="results-query-label">
            Showing results for: <strong>{resultQuery.get()}</strong> ({items.get().length} matches)
          </div>
          <ul class="result-list" data-testid="results-list">
            <For each={items.get()}>
              {(item) => (
                <li class="result-item" data-testid={`result-item-${item.id}`}>
                  <div>
                    <strong>{item.title}</strong>
                    <span>{item.summary}</span>
                  </div>
                  <span class="pill">{item.category}</span>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
    </div>
  );
}

export function AsyncSearchPanel(props: { onStatsHint?: () => void }): JSX.Element {
  const queryText = signal<string>("solid", { name: "searchQuery" });
  const delayDraft = signal<string>("30", { name: "searchDelayDraft" });
  const forceError = signal<boolean>(false, { name: "searchForceError" });
  const retainPreviousData = signal<boolean>(true, { name: "retainPreviousData" });
  const widgetMounted = signal<boolean>(true, { name: "searchWidgetMounted" });
  const specOverride = signal<SearchQuerySpec | null>(null, { name: "searchSpecOverride" });

  const startedCount = signal<number>(0, { name: "searchStartedCount" });
  const abortedCount = signal<number>(0, { name: "searchAbortedCount" });
  const settledCount = signal<number>(0, { name: "searchSettledCount" });
  const uiCommitCount = signal<number>(0, { name: "searchUiCommitCount" });

  const activeSpec = computed<SearchQuerySpec | null>(
    () => {
      const override = specOverride.get();
      if (override !== null) {
        return override;
      }
      const q = queryText.get().trim();
      if (q.length === 0) {
        return null;
      }
      const parsedDelay = Number(delayDraft.get());
      const delayMs = Number.isFinite(parsedDelay) && parsedDelay >= 0 ? parsedDelay : 30;
      return {
        query: q,
        delayMs,
        forceError: forceError.get(),
        ignoreAbort: false,
      };
    },
    { name: "activeSearchSpec" }
  );

  const onStart = (): void => {
    queueMicrotask(() => {
      startedCount.update((n) => n + 1);
    });
  };
  const onAbort = (): void => {
    queueMicrotask(() => {
      abortedCount.update((n) => n + 1);
    });
  };
  const onBackendSettled = (): void => {
    queueMicrotask(() => {
      settledCount.update((n) => n + 1);
    });
  };
  const onUiCommit = (): void => {
    uiCommitCount.update((n) => n + 1);
  };

  const runStaleSuccessRace = (): void => {
    specOverride.set({
      query: "stale-slow",
      delayMs: 260,
      forceError: false,
      ignoreAbort: true,
    });
    setTimeout(() => {
      specOverride.set({
        query: "fresh-fast-winner",
        delayMs: 25,
        forceError: false,
        ignoreAbort: false,
      });
    }, 15);
  };

  const runStaleErrorRace = (): void => {
    specOverride.set({
      query: "stale-slow-error",
      delayMs: 260,
      forceError: true,
      ignoreAbort: true,
    });
    setTimeout(() => {
      specOverride.set({
        query: "fresh-after-error",
        delayMs: 25,
        forceError: false,
        ignoreAbort: false,
      });
    }, 15);
  };

  const startSlowUnabortable = (): void => {
    specOverride.set({
      query: "slow-unabortable-unmount",
      delayMs: 240,
      forceError: false,
      ignoreAbort: true,
    });
  };

  const toggleWidget = (): void => {
    widgetMounted.update((m) => !m);
    queueMicrotask(() => props.onStatsHint?.());
  };

  void [bindValue, bindChecked];

  return (
    <section class="card" id="search-panel" data-testid="search-panel">
      <h2 class="card-title">
        <span>3. Async Search (resource)</span>
        <button type="button" data-testid="btn-toggle-widget" onClick={toggleWidget}>
          {widgetMounted.get() ? "Unmount Widget" : "Mount Widget"}
        </button>
      </h2>
      <p class="section-subtitle">
        <code>@loom-ui/solid</code> <code>resource()</code> with <code>AbortController</code>,
        monotonic <code>requestId</code> stale rejection, <code>retainPreviousData</code>, and
        mid-flight unmount safety.
      </p>

      <div class="stats-strip">
        <span class="pill mono" data-testid="stat-started">
          started: {startedCount.get()}
        </span>
        <span class="pill mono warn" data-testid="stat-aborted">
          aborted: {abortedCount.get()}
        </span>
        <span class="pill mono" data-testid="stat-settled">
          settled: {settledCount.get()}
        </span>
        <span class="pill mono ok" data-testid="stat-commits">
          commits: {uiCommitCount.get()}
        </span>
      </div>

      <div class="field-grid">
        <div class="field">
          <label for="solid-search-query">Search Query</label>
          <input
            id="solid-search-query"
            type="search"
            data-testid="input-query"
            use:bindValue={queryText}
            onInput={() => {
              if (specOverride.peek() !== null) {
                specOverride.set(null);
              }
            }}
          />
        </div>

        <div class="field">
          <label for="solid-search-delay">Latency (ms)</label>
          <input
            id="solid-search-delay"
            type="text"
            data-testid="input-delay"
            use:bindValue={delayDraft}
            onInput={() => {
              if (specOverride.peek() !== null) {
                specOverride.set(null);
              }
            }}
          />
        </div>
      </div>

      <div class="btn-row" style={{ margin: "8px 0 10px" }}>
        <label class="checkbox-row" style={{ margin: "0" }}>
          <input
            type="checkbox"
            data-testid="checkbox-retain"
            use:bindChecked={retainPreviousData}
          />
          <span>retainPreviousData</span>
        </label>
        <label class="checkbox-row" style={{ margin: "0" }}>
          <input
            type="checkbox"
            data-testid="checkbox-force-error"
            use:bindChecked={forceError}
            onChange={() => {
              batch(() => {
                if (specOverride.peek() !== null) {
                  specOverride.set(null);
                }
              });
            }}
          />
          <span>Force Error</span>
        </label>
      </div>

      <div class="btn-row">
        <button type="button" data-testid="btn-race-stale-success" onClick={runStaleSuccessRace}>
          Race Stale Success
        </button>
        <button type="button" data-testid="btn-race-stale-error" onClick={runStaleErrorRace}>
          Race Stale Error
        </button>
        <button type="button" data-testid="btn-start-slow" onClick={startSlowUnabortable}>
          Start Slow Unabortable
        </button>
      </div>

      <Show
        when={widgetMounted.get()}
        fallback={
          <div class="empty-state" data-testid="widget-unmounted">
            Search widget unmounted — in-flight request aborted and late completions discarded.
          </div>
        }
      >
        <Show
          when={retainPreviousData.get()}
          fallback={
            <SearchResultsWidget
              querySpec={activeSpec}
              retainPreviousData={false}
              onStart={onStart}
              onAbort={onAbort}
              onBackendSettled={onBackendSettled}
              onUiCommit={onUiCommit}
            />
          }
        >
          <SearchResultsWidget
            querySpec={activeSpec}
            retainPreviousData={true}
            onStart={onStart}
            onAbort={onAbort}
            onBackendSettled={onBackendSettled}
            onUiCommit={onUiCommit}
          />
        </Show>
      </Show>
    </section>
  );
}
