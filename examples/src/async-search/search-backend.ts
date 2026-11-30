export interface SearchItem {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly summary: string;
}

export interface SearchResponse {
  readonly query: string;
  readonly requestId: number;
  readonly items: readonly SearchItem[];
}

export interface SearchQuerySpec {
  readonly query: string;
  readonly delayMs: number;
  readonly forceError: boolean;
  readonly ignoreAbort: boolean;
}

export const CATALOG: readonly SearchItem[] = [
  {
    id: "core-signal",
    title: "signal<T>()",
    category: "Core",
    summary: "Explicit writable reactive primitive with Object.is equality.",
  },
  {
    id: "core-computed",
    title: "computed<T>()",
    category: "Core",
    summary: "Lazy push-pull derivation with early cutoff and cycle diagnostics.",
  },
  {
    id: "core-effect",
    title: "effect()",
    category: "Core",
    summary: "Owner-scoped observer with LIFO cleanups and zombie-child safety.",
  },
  {
    id: "core-batch",
    title: "batch()",
    category: "Core",
    summary: "Coalesces synchronous signal writes into a single glitch-free flush.",
  },
  {
    id: "core-binding",
    title: "binding<T>()",
    category: "Core",
    summary: "Explicit get/set adapter for transformed two-way bindings.",
  },
  {
    id: "core-resource",
    title: "resource()",
    category: "Async",
    summary: "AbortController + monotonic requestId async state machine.",
  },
  {
    id: "dom-show",
    title: "<Show>",
    category: "DOM",
    summary: "Conditional mount with truthy-to-truthy Readable preservation.",
  },
  {
    id: "dom-for",
    title: "<For>",
    category: "DOM",
    summary: "Mandatory-key LIS minimal-move DOM list reconciliation.",
  },
  {
    id: "dom-error-boundary",
    title: "<ErrorBoundary>",
    category: "DOM",
    summary: "Catches sync render & effect errors and recovers via reset().",
  },
  {
    id: "inspect-cli",
    title: "loom-inspect CLI",
    category: "Inspect",
    summary: "Static check and live graph/slice/explain/trace terminal queries.",
  },
];

export interface SearchBackendCallbacks {
  onStart: (spec: SearchQuerySpec, requestId: number) => void;
  onAbort: (spec: SearchQuerySpec, requestId: number) => void;
  onBackendSettled: (spec: SearchQuerySpec, requestId: number, ok: boolean) => void;
}

export function executeSearch(
  spec: SearchQuerySpec,
  signal: AbortSignal,
  requestId: number,
  callbacks: SearchBackendCallbacks
): Promise<SearchResponse> {
  callbacks.onStart(spec, requestId);

  return new Promise<SearchResponse>((resolve, reject) => {
    let settled = false;

    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      callbacks.onBackendSettled(spec, requestId, ok);
    };

    const onAbort = (): void => {
      callbacks.onAbort(spec, requestId);
      if (!spec.ignoreAbort && !settled) {
        clearTimeout(timer);
        finish(false);
        reject(new DOMException("Aborted", "AbortError"));
      }
    };

    if (signal.aborted) {
      onAbort();
      if (!spec.ignoreAbort) {
        return;
      }
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      if (spec.forceError || spec.query.toLowerCase().includes("fail")) {
        finish(false);
        reject(new Error(`Simulated backend error for "${spec.query}" (req #${requestId})`));
        return;
      }

      const needle = spec.query.toLowerCase();
      const matched = CATALOG.filter(
        (entry) =>
          entry.title.toLowerCase().includes(needle) ||
          entry.category.toLowerCase().includes(needle) ||
          entry.summary.toLowerCase().includes(needle)
      );

      const items: readonly SearchItem[] =
        matched.length > 0
          ? matched
          : [
              {
                id: `synthetic-${needle}-${requestId}`,
                title: `Result for "${spec.query}"`,
                category: "Query",
                summary: `Served by deterministic backend request #${requestId} (${spec.delayMs}ms).`,
              },
            ];

      finish(true);
      resolve({
        query: spec.query,
        requestId,
        items,
      });
    }, spec.delayMs);
  });
}
