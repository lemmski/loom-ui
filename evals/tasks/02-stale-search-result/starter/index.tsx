import { effect, signal } from "@loom-ui/core";
import { For, type LoomNode } from "@loom-ui/dom";

export interface SearchWidgetProps {
  search: (query: string, signal: AbortSignal) => Promise<string[]>;
  initialQuery?: string;
}

/**
 * Starter implementation (BUGGY): ad-hoc effect + Promise without abort,
 * monotonic versioning, or disposal guard. Out-of-order responses overwrite
 * newer queries and post-unmount completions still mutate signals.
 */
export function SearchWidget(props: SearchWidgetProps): LoomNode {
  const query = signal<string>(props.initialQuery ?? "", { name: "searchQuery" });
  const status = signal<"idle" | "pending" | "success" | "error">("idle", {
    name: "searchStatus",
  });
  const results = signal<string[]>([], { name: "searchResults" });
  const errorText = signal<string>("", { name: "searchError" });

  effect(
    () => {
      const q = query.get().trim();
      const dummyController = new AbortController();
      if (q === "") {
        // Defer writes to microtask to avoid LOOM_RUNTIME_WRITE_IN_EFFECT
        Promise.resolve().then(() => {
          status.set("idle");
          results.set([]);
          errorText.set("");
        });
        return;
      }

      Promise.resolve().then(() => {
        status.set("pending");
        errorText.set("");
      });

      // BUG: no AbortController cancellation, no version guard, no disposal guard!
      props
        .search(q, dummyController.signal)
        .then((rows) => {
          results.set(rows);
          status.set("success");
          errorText.set("");
        })
        .catch((err: unknown) => {
          status.set("error");
          errorText.set(err instanceof Error ? err.message : String(err));
        });
    },
    { name: "adHocSearchEffect" }
  );

  return (
    <section data-testid="search-widget">
      <input data-testid="search-input" type="search" bindValue={query} />
      <span data-testid="search-status">{status.get()}</span>
      <p data-testid="search-error">{errorText.get()}</p>
      <ul data-testid="search-results">
        <For each={results.get()} key={(item) => item}>
          {(item) => <li data-testid="search-item">{item.get()}</li>}
        </For>
      </ul>
    </section>
  );
}
