import type { LoomNode } from "@loom-ui/dom";

export type ActivePage = "home" | "profile-editor" | "data-grid" | "async-search";

export function TopNav(props: { active: ActivePage }): LoomNode {
  return (
    <header class="topbar">
      <a class="brand" href="./index.html">
        <span>Loom UI</span>
        <span class="brand-badge">Examples</span>
      </a>
      <nav class="nav-links" aria-label="Examples navigation">
        <a
          class={props.active === "profile-editor" ? "nav-link active" : "nav-link"}
          href="./profile-editor.html"
        >
          Profile Editor
        </a>
        <a
          class={props.active === "data-grid" ? "nav-link active" : "nav-link"}
          href="./data-grid.html"
        >
          Keyed Data Grid
        </a>
        <a
          class={props.active === "async-search" ? "nav-link active" : "nav-link"}
          href="./async-search.html"
        >
          Async Search
        </a>
      </nav>
    </header>
  );
}
