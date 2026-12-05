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

export const SOLID_CATALOG: readonly SearchItem[] = [
  {
    id: "solid-signal",
    title: "signal<T>()",
    category: "Capabilities",
    summary: "SolidJS createSignal wrapped as explicit Writable<T> with Object.is equality.",
  },
  {
    id: "solid-computed",
    title: "computed<T>()",
    category: "Capabilities",
    summary: "Read-only SolidJS createMemo derivation with dev write & cycle guards.",
  },
  {
    id: "solid-binding",
    title: "use:bindValue / binding()",
    category: "Bindings",
    summary: "Explicit two-way directive with IME policy, caret clamping, and form reset.",
  },
  {
    id: "solid-resource",
    title: "resource()",
    category: "Async",
    summary: "AbortController + monotonic requestId state machine rejecting stale responses.",
  },
  {
    id: "solid-analyzer",
    title: "loomSolidPlugin()",
    category: "Tooling",
    summary: "Pre-transform TSX analyzer with 10 LOOM_SOLID_* diagnostics & zero prod overhead.",
  },
  {
    id: "solid-inspect",
    title: "SolidJS Live Inspector",
    category: "Inspect",
    summary: "Captures both @loom-ui/solid and vanilla solid-js via DEV.hooks in one graph.",
  },
];

export interface SearchBackendCallbacks {
  onStart: (spec: SearchQuerySpec, requestId: number) => void;
  onAbort: (spec: SearchQuerySpec, requestId: number) => void;
  onBackendSettled: (spec: SearchQuerySpec, requestId: number, ok: boolean) => void;
}

export function executeSolidSearch(
  spec: SearchQuerySpec,
  abortSignal: AbortSignal,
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

    if (abortSignal.aborted) {
      onAbort();
      if (!spec.ignoreAbort) {
        return;
      }
    } else {
      abortSignal.addEventListener("abort", onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      abortSignal.removeEventListener("abort", onAbort);
      if (spec.forceError || spec.query.toLowerCase().includes("fail")) {
        finish(false);
        reject(new Error(`Simulated backend error for "${spec.query}" (req #${requestId})`));
        return;
      }

      const needle = spec.query.toLowerCase();
      const matched = SOLID_CATALOG.filter(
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
