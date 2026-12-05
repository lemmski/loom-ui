import type { JSX } from "solid-js";
import { signal } from "@loom-ui/solid";
import { AsyncSearchPanel } from "./AsyncSearchPanel.js";
import { KeyedDataGridPanel } from "./KeyedDataGridPanel.js";
import { ProfileEditorPanel } from "./ProfileEditorPanel.js";
import { VanillaInteropPanel } from "./VanillaInteropPanel.js";

export function WorkbenchApp(): JSX.Element {
  const statsVersion = signal(0, { name: "workbenchStatsVersion" });
  const bumpStats = (): void => {
    statsVersion.update((v) => v + 1);
  };

  return (
    <div>
      <header class="topbar">
        <a class="brand" href="#top">
          <span>Loom × SolidJS 1.9</span>
          <span class="brand-badge">Tooling Workbench</span>
        </a>
        <nav class="nav-links" aria-label="Workbench sections">
          <a class="nav-link" href="#profile-panel">
            Profile Editor
          </a>
          <a class="nav-link" href="#grid-panel">
            Keyed Data Grid
          </a>
          <a class="nav-link" href="#search-panel">
            Async Search
          </a>
          <a class="nav-link" href="#interop-panel">
            Vanilla SolidJS Interop
          </a>
        </nav>
      </header>

      <main class="page" id="top">
        <section class="page-header">
          <div>
            <h1>SolidJS 1.9 Tooling Layer Workbench</h1>
            <p>
              Compiled with <code>vite-plugin-solid</code> + <code>loomSolidPlugin()</code> —
              explicit capability handles, two-way directives, <code>resource()</code> cancellation,
              and unified live inspection across <code>@loom-ui/solid</code> and vanilla{" "}
              <code>solid-js</code>.
            </p>
          </div>
          <span class="pill accent">solid-js 1.9.20 · @loom-ui/solid</span>
        </section>

        <div class="workbench-grid">
          <ProfileEditorPanel onStatsHint={bumpStats} />
          <KeyedDataGridPanel statsVersion={statsVersion} />
          <AsyncSearchPanel onStatsHint={bumpStats} />
          <VanillaInteropPanel />
        </div>
      </main>
    </div>
  );
}
