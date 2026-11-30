import {
  batch,
  binding,
  computed,
  effect,
  resource,
  signal,
  type Readable,
} from "@loom-ui/core";
import { For, Show, type LoomNode } from "@loom-ui/dom";
import { TopNav } from "../shared/TopNav.js";
import {
  executeSearch,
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

function SearchResultsWidget(props: SearchWidgetProps): LoomNode {
  const searchResource = resource<SearchQuerySpec, SearchResponse>(
    () => props.querySpec.get(),
    (spec, ctx) =>
      executeSearch(spec, ctx.signal, ctx.requestId, {
        onStart: props.onStart,
        onAbort: props.onAbort,
        onBackendSettled: props.onBackendSettled,
      }),
    {
      retainPreviousData: props.retainPreviousData,
      name: `searchResource(retain=${String(props.retainPreviousData)})`,
    }
  );

  // Track every reactive state transition observed while this widget is mounted.
  // Disposed immediately when <Show> unmounts the widget mid-flight!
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
    <section class="card" data-testid="search-widget" aria-live="polite">
      <div class="card-title">
        <span>Search Results</span>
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
      </div>

      <div class="btn-row" style={{ marginBottom: "14px" }}>
        <button
          type="button"
          data-testid="btn-refetch"
          onClick={() => searchResource.refetch()}
        >
          Refetch
        </button>
        <button
          type="button"
          data-testid="btn-abort"
          onClick={() => searchResource.abort()}
        >
          Abort In-Flight
        </button>
      </div>

      <Show when={isStaleWhilePending}>
        <div class="stale-banner" data-testid="stale-banner">
          Loading fresh results while retaining previous data for "{resultQuery.get()}"...
        </div>
      </Show>

      <Show when={() => searchResource.status.get() === "error"}>
        <div class="error-banner" data-testid="error-banner">
          <strong>Request Failed:</strong>{" "}
          {(() => {
            const err = searchResource.error.get();
            return err instanceof Error ? err.message : String(err ?? "Unknown error");
          })()}
        </div>
      </Show>

      <Show when={() => searchResource.status.get() === "idle"}>
        <div class="empty-state" data-testid="idle-state">
          Enter a search query (or run a race scenario) to fetch results.
        </div>
      </Show>

      <Show when={() => searchResource.status.get() === "pending" && searchResource.data.get() === undefined}>
        <div class="empty-state" data-testid="loading-empty-state">
          Fetching results (no retained data)...
        </div>
      </Show>

      <Show when={() => searchResource.data.get() !== undefined}>
        <div data-testid="results-container">
          <div class="field-hint" style={{ marginBottom: "8px" }} data-testid="results-query-label">
            Showing results for: <strong>{resultQuery.get()}</strong> ({items.get().length} matches)
          </div>
          <ul class="result-list" data-testid="results-list">
            <For each={items} key={(item) => item.id}>
              {(item) => (
                <li class="result-item" data-testid={`result-item-${item.peek().id}`}>
                  <div>
                    <strong>{item.get().title}</strong>
                    <span>{item.get().summary}</span>
                  </div>
                  <span class="pill accent">{item.get().category}</span>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
    </section>
  );
}

export function AsyncSearchApp(): LoomNode {
  const queryText = signal<string>("signal", { name: "queryText" });
  const delayDraft = signal<string>("80", { name: "delayDraft" });
  const forceError = signal<boolean>(false, { name: "forceError" });
  const retainPreviousData = signal<boolean>(true, { name: "retainPreviousData" });
  const widgetMounted = signal<boolean>(true, { name: "widgetMounted" });

  // Active spec override used by deterministic race scenarios; when null, derived from form inputs.
  const raceSpecOverride = signal<SearchQuerySpec | null>(null, { name: "raceSpecOverride" });

  // Telemetry counters
  const startedCount = signal<number>(0, { name: "startedCount" });
  const abortedCount = signal<number>(0, { name: "abortedCount" });
  const settledCount = signal<number>(0, { name: "settledCount" });
  const uiCommitCount = signal<number>(0, { name: "uiCommitCount" });
  const lastEventLog = signal<string>("Ready", { name: "lastEventLog" });

  const activeQuerySpec = computed<SearchQuerySpec | null>(() => {
    const override = raceSpecOverride.get();
    if (override !== null) {
      return override;
    }
    const q = queryText.get().trim();
    if (q === "") {
      return null;
    }
    const parsedDelay = Number(delayDraft.get());
    const delayMs = Number.isFinite(parsedDelay) && parsedDelay >= 0 ? parsedDelay : 80;
    return {
      query: q,
      delayMs,
      forceError: forceError.get(),
      ignoreAbort: false,
    };
  }, { name: "activeQuerySpec" });

  const onStart = (spec: SearchQuerySpec, requestId: number): void => {
    queueMicrotask(() => {
      batch(() => {
        startedCount.update((n) => n + 1);
        lastEventLog.set(`Started req #${requestId} ("${spec.query}", ${spec.delayMs}ms)`);
      });
    });
  };

  const onAbort = (spec: SearchQuerySpec, requestId: number): void => {
    queueMicrotask(() => {
      batch(() => {
        abortedCount.update((n) => n + 1);
        lastEventLog.set(`Aborted req #${requestId} ("${spec.query}")`);
      });
    });
  };

  const onBackendSettled = (spec: SearchQuerySpec, requestId: number, ok: boolean): void => {
    queueMicrotask(() => {
      batch(() => {
        settledCount.update((n) => n + 1);
        lastEventLog.set(
          `Backend settled req #${requestId} ("${spec.query}", ${ok ? "ok" : "err"})`
        );
      });
    });
  };

  const onUiCommit = (status: string, requestId: number, query: string | null): void => {
    uiCommitCount.update((n) => n + 1);
    void status;
    void requestId;
    void query;
  };

  const runStaleSuccessRace = (): void => {
    // 1. Slow request that ignores AbortSignal to verify monotonic requestId rejection!
    raceSpecOverride.set({
      query: "stale-slow-success",
      delayMs: 260,
      forceError: false,
      ignoreAbort: true,
    });
    // 2. Newer fast request issued 25ms later finishes first; slow stale response arrives later and must be discarded!
    setTimeout(() => {
      raceSpecOverride.set({
        query: "fresh-fast-winner",
        delayMs: 25,
        forceError: false,
        ignoreAbort: false,
      });
    }, 25);
  };

  const runStaleErrorRace = (): void => {
    // 1. Slow failing request that ignores AbortSignal!
    raceSpecOverride.set({
      query: "stale-slow-error",
      delayMs: 260,
      forceError: true,
      ignoreAbort: true,
    });
    // 2. Newer fast succeeding request finishes first; slow stale rejection must NOT overwrite success!
    setTimeout(() => {
      raceSpecOverride.set({
        query: "fresh-after-error",
        delayMs: 25,
        forceError: false,
        ignoreAbort: false,
      });
    }, 25);
  };

  const startSlowUnabortable = (): void => {
    raceSpecOverride.set({
      query: "inflight-unmount-test",
      delayMs: 220,
      forceError: false,
      ignoreAbort: true,
    });
  };

  const clearQuery = (): void => {
    batch(() => {
      raceSpecOverride.set(null);
      queryText.set("");
    });
  };

  const updateQueryFromInput = binding<string>({
    name: "searchQueryBinding",
    get: () => queryText.get(),
    set: (next: string) => {
      batch(() => {
        raceSpecOverride.set(null);
        queryText.set(next);
      });
    },
  });

  return (
    <div>
      <TopNav active="async-search" />
      <main class="page">
        <section class="page-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "16px" }}>
          <div>
            <h1>Async Search</h1>
            <p>
              Built on <code>resource()</code> with <code>AbortController</code> cancellation,
              independent monotonic <code>requestId</code> stale rejection (both stale success and
              stale error), <code>retainPreviousData</code> policy, and mid-flight disposal safety.
            </p>
          </div>
          <button
            type="button"
            data-testid="btn-toggle-widget"
            onClick={() => widgetMounted.update((v) => !v)}
          >
            {widgetMounted.get() ? "Unmount Search Widget" : "Mount Search Widget"}
          </button>
        </section>

        <div class="grid-2">
          <section class="card">
            <h2 class="card-title">Query &amp; Race Controls</h2>

            <div class="field-grid">
              <div class="field">
                <label htmlFor="search-query">Search Query</label>
                <input
                  id="search-query"
                  data-testid="input-query"
                  type="search"
                  placeholder="Try signal, computed, For, or fail..."
                  bindValue={updateQueryFromInput}
                />
              </div>
              <div class="field">
                <label htmlFor="search-delay">Simulated Latency (ms)</label>
                <input
                  id="search-delay"
                  data-testid="input-delay"
                  type="text"
                  inputMode="numeric"
                  bindValue={delayDraft}
                />
              </div>
            </div>

            <div class="checkbox-row" style={{ marginTop: "14px" }}>
              <input
                id="retain-prev"
                data-testid="checkbox-retain"
                type="checkbox"
                bindChecked={retainPreviousData}
              />
              <label htmlFor="retain-prev">
                <code>retainPreviousData</code> (keep prior results visible while pending/error)
              </label>
            </div>

            <div class="checkbox-row">
              <input
                id="force-error"
                data-testid="checkbox-force-error"
                type="checkbox"
                bindChecked={forceError}
              />
              <label htmlFor="force-error">Simulate backend error on next query</label>
            </div>

            <div class="btn-row" style={{ marginTop: "14px" }}>
              <button
                type="button"
                class="primary"
                data-testid="btn-race-stale-success"
                onClick={runStaleSuccessRace}
              >
                Race: Stale Success vs Fast
              </button>
              <button
                type="button"
                data-testid="btn-race-stale-error"
                onClick={runStaleErrorRace}
              >
                Race: Stale Error vs Fast
              </button>
              <button
                type="button"
                data-testid="btn-start-slow"
                onClick={startSlowUnabortable}
              >
                Start Slow Request (220ms)
              </button>
              <button type="button" data-testid="btn-clear-query" onClick={clearQuery}>
                Clear Query (Idle)
              </button>
            </div>

            <div class="panel-inset">
              <div class="stats-strip" style={{ marginBottom: "8px" }}>
                <span class="pill" data-testid="stat-started">
                  Started: {startedCount.get()}
                </span>
                <span class="pill warn" data-testid="stat-aborted">
                  Aborted: {abortedCount.get()}
                </span>
                <span class="pill" data-testid="stat-settled">
                  Backend Settled: {settledCount.get()}
                </span>
                <span class="pill accent" data-testid="stat-commits">
                  UI Commits: {uiCommitCount.get()}
                </span>
              </div>
              <div class="field-hint mono" data-testid="last-event-log">
                {lastEventLog.get()}
              </div>
            </div>
          </section>

          <div>
            <Show
              when={widgetMounted}
              fallback={
                <section class="card empty-state" data-testid="widget-unmounted">
                  Search widget unmounted — in-flight requests were aborted and any late completions
                  are silently discarded with zero state writes.
                </section>
              }
            >
              <Show
                when={retainPreviousData}
                fallback={
                  <SearchResultsWidget
                    querySpec={activeQuerySpec}
                    retainPreviousData={false}
                    onStart={onStart}
                    onAbort={onAbort}
                    onBackendSettled={onBackendSettled}
                    onUiCommit={onUiCommit}
                  />
                }
              >
                <SearchResultsWidget
                  querySpec={activeQuerySpec}
                  retainPreviousData={true}
                  onStart={onStart}
                  onAbort={onAbort}
                  onBackendSettled={onBackendSettled}
                  onUiCommit={onUiCommit}
                />
              </Show>
            </Show>
          </div>
        </div>
      </main>
    </div>
  );
}
