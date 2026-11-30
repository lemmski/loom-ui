import { computed, resource, signal } from "@loom-ui/core";
import { For, type LoomNode } from "@loom-ui/dom";

export interface SearchWidgetProps {
  search: (query: string, signal: AbortSignal) => Promise<string[]>;
  initialQuery?: string;
}

/**
 * Reference solution: uses Loom's `resource()` primitive for automatic
 * AbortController cancellation, independent monotonic version rejection of
 * stale resolutions and rejections, and automatic owner-scoped disposal.
 */
export function SearchWidget(props: SearchWidgetProps): LoomNode {
  const query = signal<string>(props.initialQuery ?? "", { name: "searchQuery" });

  const searchRes = resource<string, string[]>(
    () => {
      const trimmed = query.get().trim();
      return trimmed.length > 0 ? trimmed : null;
    },
    (trimmedQuery, ctx) => props.search(trimmedQuery, ctx.signal),
    { retainPreviousData: true, name: "searchResource" }
  );

  const items = computed<readonly string[]>(() => searchRes.data.get() ?? [], {
    name: "searchItems",
  });

  const errorMessage = computed<string>(() => {
    if (searchRes.status.get() !== "error") {
      return "";
    }
    const err = searchRes.error.get();
    return err instanceof Error ? err.message : String(err ?? "");
  }, { name: "searchErrorMessage" });

  return (
    <section data-testid="search-widget">
      <input data-testid="search-input" type="search" bindValue={query} />
      <span data-testid="search-status">{searchRes.status.get()}</span>
      <p data-testid="search-error">{errorMessage.get()}</p>
      <ul data-testid="search-results">
        <For each={items.get()} key={(item) => item}>
          {(item) => <li data-testid="search-item">{item.get()}</li>}
        </For>
      </ul>
    </section>
  );
}
