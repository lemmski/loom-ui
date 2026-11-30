# Task 02: Repair Stale Async Search Results & Unmount Mutations

## Goal
Repair the seeded async race and unmount-mutation bugs in `SearchWidget` (`index.tsx`) using Loom's `resource()` primitive.

## Seeded Bugs in `starter/index.tsx`
- Uses an ad-hoc `effect` + `Promise` callback without cancellation or monotonic request versioning.
- When an earlier slow request resolves or rejects after a newer query completes, the stale completion overwrites the newer search results or error state.
- Previous in-flight requests are never aborted via `AbortSignal`.
- Requests completing after component unmount still mutate reactive state.

## Requirements
1. Keep the exported component signature:
   ```ts
   export interface SearchWidgetProps {
     search: (query: string, signal: AbortSignal) => Promise<string[]>;
     initialQuery?: string;
   }
   export function SearchWidget(props: SearchWidgetProps): LoomNode;
   ```
2. Render a `<section data-testid="search-widget">` containing:
   - `<input data-testid="search-input" type="search" ... />` bound via `bindValue`.
   - `<span data-testid="search-status">{status}</span>` showing `"idle" | "pending" | "success" | "error"`.
   - `<ul data-testid="search-results">` rendering each result as `<li data-testid="search-item">{item}</li>` via keyed `<For>`.
   - `<p data-testid="search-error">` showing the error message when `status === "error"` (empty otherwise).
3. Empty/whitespace-only queries MUST NOT trigger a fetch, MUST abort any in-flight fetch, and MUST transition status to `"idle"` with no results.
4. Changing the query MUST abort the prior request's `AbortSignal` and reject stale out-of-order resolutions AND stale rejections (even if the fetcher ignores `AbortSignal`).
5. Unmounting the component MUST abort any in-flight request, release the resource cleanly (`getRuntimeStats().activeResources` returns to baseline), and cause zero state writes if the in-flight promise settles later.
6. Must compile cleanly under `loom-inspect check` with zero errors and zero warnings.
