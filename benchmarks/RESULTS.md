# Loom 4-Way Benchmark Results

Generated: `2026-12-05T11:19:55.442Z` | Schema: `1.0.0` | Raw data: [`results/latest.json`](./results/latest.json)

## Environment & Exact Pinned Versions

- **OS:** win32 10.0.26300 (x64)
- **CPU:** AMD Ryzen 7 5800X3D 8-Core Processor (16 logical cores)
- **RAM:** 63.9 GB
- **Node.js:** v24.3.0
- **Chromium (Playwright):** 159.0.8154.6
- **Frameworks:** Standalone Loom `0.1.0` | SolidJS `1.9.20` + `@loom-ui/solid@0.1.0` + `vite-plugin-solid@2.11.17` | Bare SolidJS `1.9.20` | React `19.3.1` + `babel-plugin-react-compiler@1.0.0` | Vite `8.4.0`
- **Trials:** 3 warmups + 15 measured repetitions per workload (10 repetitions x 30 cycles for mount/unmount)
- **Timing boundary:** Action triggered at requestAnimationFrame boundary; timer stops inside MessageChannel macrotask scheduled from rAF after Blink style/layout/paint commit plus offsetHeight layout check and post-paint DOM assertion.

## Build & Structural Verification

- **React Compiler active in production bundle:** `true` (`index-BN_3XKt6.js`, `react.memo_cache_sentinel` present: `true`, memo cache slot assignments detected: `125`).
- **Standalone Loom production dev-stripping verified:** `true` (`index-CpC3DQE0.js`, forbidden dev tokens found: `0`).
- **SolidJS + `@loom-ui/solid` production dev-stripping verified:** `true` (`index-B-qaAn0Q.js`, forbidden dev tokens found: `0` across `@loom-ui/inspect`, `__LOOM_INSPECT__`, `installSolidNativeHooks`, `LOOM_RUNTIME_WRITE_IN_COMPUTED`, `LOOM_RUNTIME_WRITE_IN_EFFECT`, `compilerId:`, `c:apps/`, `c:src/`).
- **Bare SolidJS production bundle verified:** `true` (`index-BVDVuzSL.js`).
- **Structural DOM & identity assertions:** `ALL PASSED (9/9 per framework)` across all 4 frameworks (`loom`, `solid-loom`, `solid`, `react`): character-for-character identical rendered output: `true`, exact `===` DOM node identity preserved on sparse updates, keyed swaps, and 1,000-row reverses.

## Production Bundle Sizes (4-Way)

| Framework | JS (raw) | JS (gzip) | Δ JS gzip vs Solid | CSS (raw) | CSS (gzip) | Total (gzip) |
|---|---:|---:|---:|---:|---:|---:|
| `loom` (Standalone Loom) | 34.53 KB | 12.05 KB | +4.97 KB (1.70x) | 1.36 KB | 0.61 KB | 12.66 KB |
| `solid-loom` (SolidJS + `@loom-ui/solid`) | 29.34 KB | 11.13 KB | +4.05 KB (1.57x) | 1.36 KB | 0.61 KB | 11.74 KB |
| `solid` (Bare SolidJS 1.9) | 17.71 KB | 7.08 KB | baseline | 1.36 KB | 0.61 KB | 7.69 KB |
| `react` (React 19 + Compiler) | 222.45 KB | 69.28 KB | +62.20 KB (9.79x) | 1.36 KB | 0.61 KB | 69.89 KB |

## Workload Timings (Completed Browser Paint, Median / p90)

| Workload | Loom (med / p90) | Solid + `@loom-ui/solid` (med / p90) | Bare SolidJS 1.9 (med / p90) | React 19 + Compiler (med / p90) | `solid-loom` / `solid` | `solid-loom` / `loom` | `solid-loom` / `react` |
|---|---:|---:|---:|---:|---:|---:|---:|
| Cold Startup (load + mount + first paint) | 51.20 ms / 56.48 ms | 58.70 ms / 59.46 ms | 57.80 ms / 59.16 ms | 74.40 ms / 76.68 ms | 1.02x | 1.15x | 0.79x |
| Initial Mount (1,000 keyed rows) | 33.80 ms / 38.10 ms | 32.00 ms / 34.72 ms | 30.20 ms / 33.98 ms | 34.80 ms / 37.96 ms | 1.06x | 0.95x | 0.92x |
| Sparse Update (every 10th of 1,000 rows) | 3.70 ms / 4.16 ms | 3.60 ms / 4.16 ms | 3.90 ms / 5.28 ms | 4.20 ms / 4.78 ms | 0.92x | 0.97x | 0.86x |
| Broad Update (all 1,000 rows) | 12.50 ms / 14.26 ms | 12.20 ms / 14.32 ms | 13.40 ms / 14.90 ms | 13.10 ms / 14.52 ms | 0.91x | 0.98x | 0.93x |
| Keyed Swap (index 1 <-> 998 in 1,000 rows) | 4.40 ms / 5.32 ms | 3.90 ms / 4.16 ms | 4.60 ms / 5.50 ms | 38.10 ms / 41.34 ms | 0.85x | 0.89x | 0.10x |
| Keyed Reorder (reverse 1,000 rows) | 38.60 ms / 40.20 ms | 39.10 ms / 54.04 ms | 41.20 ms / 47.06 ms | 39.40 ms / 41.22 ms | 0.95x | 1.01x | 0.99x |
| Row Remove (1 row from 1,000 rows) | 6.80 ms / 8.12 ms | 6.30 ms / 6.88 ms | 6.70 ms / 7.66 ms | 6.70 ms / 8.00 ms | 0.94x | 0.93x | 0.94x |
| Clear Rows (1,000 -> 0 rows) | 5.50 ms / 6.50 ms | 3.20 ms / 3.94 ms | 3.10 ms / 4.46 ms | 4.70 ms / 5.26 ms | 1.03x | 0.58x | 0.68x |
| Form Panel (20 edits + draft validation + reset) | 6.10 ms / 8.24 ms | 6.30 ms / 7.76 ms | 5.90 ms / 7.26 ms | 7.50 ms / 9.18 ms | 1.07x | 1.03x | 0.84x |
| Mount/Unmount (30 cycles x 200 rows) | 305.05 ms / 342.08 ms | 278.85 ms / 282.69 ms | 267.55 ms / 276.87 ms | 307.50 ms / 320.66 ms | 1.04x | 0.91x | 0.91x |

*(Lower is faster. Ratios `< 1.00x` indicate `solid-loom` is faster than the denominator; ratios `> 1.00x` indicate `solid-loom` is slower.)*

### Full Distribution Details (Min / Mean ± Stddev)

| Workload | Loom | Solid + `@loom-ui/solid` | Bare SolidJS 1.9 | React 19 + Compiler |
|---|---|---|---|---|
| Cold Startup (load + mount + first paint) | min 48.40 ms, mean 52.61 ms ± 3.15 ms | min 54.30 ms, mean 58.20 ms ± 1.65 ms | min 53.10 ms, mean 57.29 ms ± 1.89 ms | min 66.80 ms, mean 73.99 ms ± 2.97 ms |
| Initial Mount (1,000 keyed rows) | min 33.10 ms, mean 34.74 ms ± 2.04 ms | min 28.80 ms, mean 31.91 ms ± 2.20 ms | min 29.10 ms, mean 31.07 ms ± 1.80 ms | min 33.00 ms, mean 35.51 ms ± 1.94 ms |
| Sparse Update (every 10th of 1,000 rows) | min 3.30 ms, mean 3.78 ms ± 0.36 ms | min 3.30 ms, mean 3.75 ms ± 0.37 ms | min 3.30 ms, mean 4.11 ms ± 0.90 ms | min 3.90 ms, mean 4.31 ms ± 0.35 ms |
| Broad Update (all 1,000 rows) | min 10.50 ms, mean 12.49 ms ± 1.45 ms | min 11.00 ms, mean 12.41 ms ± 1.18 ms | min 12.00 ms, mean 13.49 ms ± 1.06 ms | min 11.60 ms, mean 13.22 ms ± 0.98 ms |
| Keyed Swap (index 1 <-> 998 in 1,000 rows) | min 3.80 ms, mean 4.59 ms ± 0.61 ms | min 3.40 ms, mean 3.83 ms ± 0.26 ms | min 3.80 ms, mean 4.62 ms ± 0.63 ms | min 31.40 ms, mean 37.31 ms ± 3.46 ms |
| Keyed Reorder (reverse 1,000 rows) | min 35.90 ms, mean 39.02 ms ± 2.87 ms | min 35.80 ms, mean 42.67 ms ± 7.36 ms | min 35.90 ms, mean 41.37 ms ± 4.05 ms | min 37.00 ms, mean 39.34 ms ± 1.60 ms |
| Row Remove (1 row from 1,000 rows) | min 5.50 ms, mean 6.86 ms ± 1.19 ms | min 5.10 ms, mean 6.14 ms ± 0.67 ms | min 5.20 ms, mean 6.55 ms ± 0.81 ms | min 6.00 ms, mean 7.01 ms ± 0.85 ms |
| Clear Rows (1,000 -> 0 rows) | min 5.00 ms, mean 5.73 ms ± 0.68 ms | min 2.40 ms, mean 3.22 ms ± 0.54 ms | min 2.30 ms, mean 3.27 ms ± 0.92 ms | min 4.20 ms, mean 4.87 ms ± 0.65 ms |
| Form Panel (20 edits + draft validation + reset) | min 5.20 ms, mean 6.63 ms ± 1.23 ms | min 5.10 ms, mean 6.30 ms ± 1.05 ms | min 4.90 ms, mean 6.19 ms ± 0.83 ms | min 6.40 ms, mean 7.84 ms ± 1.10 ms |
| Mount/Unmount (30 cycles x 200 rows) | min 292.00 ms, mean 313.86 ms ± 18.54 ms | min 265.70 ms, mean 277.84 ms ± 6.52 ms | min 249.60 ms, mean 266.62 ms ± 9.31 ms | min 280.50 ms, mean 304.56 ms ± 15.24 ms |

## Retained Memory Checkpoints (Chromium CDP)

| Framework | Baseline Heap | After 1,000 Mount | After 1,000 Clear (Δ vs base) | After 30×200 Mount/Unmount (Δ vs base) | DOM Nodes (base → 1k → clear → 30×) | Listeners (base → 1k → clear → 30×) |
|---|---:|---:|---:|---:|---:|---:|
| `loom` (Standalone Loom) | 2.18 MB | 5.76 MB | 2.31 MB (+130.27 KB) | 2.39 MB (+216.53 KB) | 186 → 10186 → 186 → 260 | 44 → 2044 → 44 → 44 |
| `solid-loom` (SolidJS + `@loom-ui/solid`) | 2.08 MB | 3.64 MB | 2.13 MB (+47.89 KB) | 2.27 MB (+193.34 KB) | 181 → 9181 → 181 → 258 | 38 → 38 → 38 → 38 |
| `solid` (Bare SolidJS 1.9) | 2.03 MB | 3.34 MB | 2.08 MB (+46.08 KB) | 2.15 MB (+118.04 KB) | 181 → 9181 → 181 → 258 | 31 → 31 → 31 → 34 |
| `react` (React 19 + Compiler) | 2.70 MB | 4.46 MB | 3.03 MB (+341.55 KB) | 2.95 MB (+256.00 KB) | 102 → 9102 → 102 → 180 | 182 → 2182 → 182 → 193 |

**Memory Measurement Caveats:**
- V8 garbage collection is non-deterministic; even after 3 explicit CDP HeapProfiler.collectGarbage() passes with settle delays, retained heap snapshots can fluctuate by tens to hundreds of KB across runs.
- CDP HeapProfiler.collectGarbage is an experimental protocol command and reflects JS heap only, excluding native Blink DOM nodes, CSS/layout trees, and GPU compositor buffers (which is why DOM Nodes and JSEventListeners from Performance.getMetrics are reported alongside heap bytes).
- Cold-start V8 bytecode compilation and inline-cache allocation can cause small positive post-clear deltas unrelated to leaked reactive subscriptions.

## Honest Interpretation, Tradeoffs & Uncertainty

- **Bundle-size delta of porting Loom onto SolidJS 1.9:** Bare SolidJS 1.9 produces the smallest gzipped JS bundle (7.08 KB gzip / 17.71 KB raw). Layering `@loom-ui/solid` + `loomSolidPlugin({ dev: false })` onto SolidJS (`solid-loom`) produces 11.13 KB gzip (29.34 KB raw) — a tooling-layer delta of +4.05 KB gzipped (1.57x of bare SolidJS) and -0.92 KB vs. standalone Loom (12.05 KB gzip), while React 19 + React Compiler remains much larger (69.28 KB gzip). Because `__LOOM_DEV__` folds to `false` in production, `solid-loom` ships zero `@loom-ui/inspect`, zero `DEV.hooks` bridging, zero `compilerId` metadata, and zero dev write-in-computed/effect guards; its bundle delta over bare SolidJS comes from the always-on capability wrappers (`Writable`/`Computed`/`Binding`), cycle check, `LOOM_RUNTIME_READONLY_BINDING`, and full two-way `use:bindValue`/`use:bindChecked` IME, caret-clamping, and coalesced form-reset logic.
- **`solid-loom` vs. Bare SolidJS 1.9 (paint latency):** On this machine, `solid-loom` was within ±5% parity on: cold-startup (1.02x), clear-rows (1.03x), mount-unmount (1.04x); faster (>5% margin) on: sparse-update (0.92x), broad-update (0.91x), keyed-swap (0.85x), keyed-reorder (0.95x), row-remove (0.94x); slower (>5% margin) on: initial-mount (1.06x), form-interactions (1.07x). Because `solid-loom` runs on Solid's unmodified `vite-plugin-solid` compiled DOM, native `<For>`, `createSelector`, and delegated events, table updates and structural reorders stay close to bare SolidJS; any overhead comes from per-row `Writable<string>` object wrappers and the richer `use:bindValue`/`use:bindChecked` two-way binding runtime.
- **`solid-loom` vs. Standalone Loom (paint latency):** `solid-loom` was faster (>5% margin) than standalone Loom on: initial-mount (0.95x), keyed-swap (0.89x), row-remove (0.93x), clear-rows (0.58x), mount-unmount (0.91x); slower (>5% margin) on: cold-startup (1.15x). SolidJS's compiled DOM templates, per-row label signals, `createSelector` O(1) selection updates, and delegated event listeners differ in profile from standalone Loom's immutable-array `<For>` LIS reconciler and always-on write guards.
- **`solid-loom` and Standalone Loom vs. React 19 + React Compiler:** `solid-loom` was faster (>5% margin) than React 19 + Compiler on: cold-startup (0.79x), initial-mount (0.92x), sparse-update (0.86x), broad-update (0.93x), keyed-swap (0.10x), row-remove (0.94x), clear-rows (0.68x), form-interactions (0.84x), mount-unmount (0.91x); slower (>5% margin) on: none. Standalone Loom was faster (>5% margin) than React on: cold-startup (0.69x), sparse-update (0.88x), keyed-swap (0.12x), form-interactions (0.81x); slower (>5% margin) on: clear-rows (1.17x). React Compiler actively memoized `BenchmarkApp` and `BenchRowItem` (125 cache-slot assignments), while VDOM diffing and fiber reconciliation still add cost on large structural operations such as `keyed-swap`.
- **Active per-row memory & event-listener tradeoff (4-way):** With 1,000 rows mounted, JS heap reaches 3.34 MB (bare SolidJS), 3.64 MB (`solid-loom`, +305.86 KB vs. bare SolidJS), 4.46 MB (React 19 + Compiler), and 5.76 MB (standalone Loom). Crucially, `solid-loom` inherits SolidJS's document-level event delegation, holding only 38 listeners at 1,000 rows (vs. bare SolidJS 31, standalone Loom 2044, and React 2182 — the small baseline listener difference vs. bare SolidJS is from `use:bindValue`/`use:bindChecked` IME and form-reset listeners on the 4 form controls). After clearing 1,000 rows and after 30×200 mount/unmount cycles, `solid-loom` returns cleanly to baseline DOM nodes and listeners (38 → 38 → 38 → 38) and heap drops back to 2.13 MB / 2.27 MB.
- **Measurement uncertainty:** Single-machine Chromium headless measurements on Windows have noticeable tail variance (see `p90` and `stddev` columns) due to OS scheduling, background processes, V8 tiered JIT warmup, and GPU/compositor frame pacing. Small differences within ±10% or within one standard deviation should be treated as ties rather than decisive wins.
- **Scope boundary:** These micro-workloads measure keyed table operations, a controlled form panel, cold load, and mount/unmount cycling in Chromium only. They do not measure SSR/hydration, large real-world bundle splitting, routing, accessibility tooling, or developer productivity.
