# Loom Benchmark Results

Generated: `2026-11-30T07:50:03.554Z` | Schema: `1.0.0` | Raw data: [`results/latest.json`](./results/latest.json)

## Environment & Exact Pinned Versions

- **OS:** win32 10.0.26300 (x64)
- **CPU:** AMD Ryzen 7 5800X3D 8-Core Processor (16 logical cores)
- **RAM:** 63.9 GB
- **Node.js:** v24.3.0
- **Chromium (Playwright):** 159.0.8154.6
- **Frameworks:** Loom `0.1.0` | React `19.3.1` + `babel-plugin-react-compiler@1.0.0` | SolidJS `1.9.20` | Vite `8.4.0`
- **Trials:** 3 warmups + 15 measured repetitions per workload (10 repetitions x 30 cycles for mount/unmount)
- **Timing boundary:** Action triggered at requestAnimationFrame boundary; timer stops inside MessageChannel macrotask scheduled from rAF after Blink style/layout/paint commit plus offsetHeight layout check and post-paint DOM assertion.

## Build & Structural Verification

- **React Compiler active in production bundle:** `true` (`index-BN_3XKt6.js`, `react.memo_cache_sentinel` present: `true`, memo cache slot assignments detected: `125`).
- **Loom production dev-stripping verified:** `true` (`index-CpC3DQE0.js`, forbidden dev tokens found: `0`).
- **Structural DOM & identity assertions:** `ALL PASSED` across Loom, React, and SolidJS (identical rendered text output: `true`, exact `===` DOM node identity preserved on sparse updates, keyed swaps, and 1,000-row reverses).

## Production Bundle Sizes

| Framework | JS (raw) | JS (gzip) | CSS (raw) | CSS (gzip) | Total (gzip) |
|---|---:|---:|---:|---:|---:|
| loom | 34.53 KB | 12.05 KB | 1.36 KB | 0.61 KB | 12.66 KB |
| react | 222.45 KB | 69.28 KB | 1.36 KB | 0.61 KB | 69.89 KB |
| solid | 17.71 KB | 7.08 KB | 1.36 KB | 0.61 KB | 7.69 KB |

## Workload Timings (Completed Browser Paint, Median / p90 / Mean ± Stddev)

| Workload | Loom (median / p90) | React 19 + Compiler (median / p90) | SolidJS 1.9 (median / p90) | Loom vs React (median) | Loom vs Solid (median) |
|---|---:|---:|---:|---:|---:|
| Cold Startup (load + mount + first paint) | 57.90 ms / 60.56 ms | 74.20 ms / 75.44 ms | 57.10 ms / 58.78 ms | 0.78x | 1.01x |
| Initial Mount (1,000 keyed rows) | 33.80 ms / 36.28 ms | 36.20 ms / 39.16 ms | 31.60 ms / 33.62 ms | 0.93x | 1.07x |
| Sparse Update (every 10th of 1,000 rows) | 3.70 ms / 4.20 ms | 4.20 ms / 4.56 ms | 3.60 ms / 3.98 ms | 0.88x | 1.03x |
| Broad Update (all 1,000 rows) | 12.60 ms / 13.84 ms | 13.60 ms / 15.06 ms | 12.90 ms / 14.70 ms | 0.93x | 0.98x |
| Keyed Swap (index 1 <-> 998 in 1,000 rows) | 4.00 ms / 4.20 ms | 35.60 ms / 38.62 ms | 4.10 ms / 4.82 ms | 0.11x | 0.98x |
| Keyed Reorder (reverse 1,000 rows) | 31.90 ms / 35.02 ms | 36.60 ms / 38.22 ms | 41.40 ms / 49.96 ms | 0.87x | 0.77x |
| Row Remove (1 row from 1,000 rows) | 6.30 ms / 7.48 ms | 6.40 ms / 7.70 ms | 6.60 ms / 6.86 ms | 0.98x | 0.95x |
| Clear Rows (1,000 -> 0 rows) | 4.90 ms / 6.16 ms | 5.70 ms / 6.28 ms | 3.30 ms / 3.76 ms | 0.86x | 1.48x |
| Form Panel (20 edits + draft validation + reset) | 5.30 ms / 5.66 ms | 7.20 ms / 9.34 ms | 6.00 ms / 6.32 ms | 0.74x | 0.88x |
| Mount/Unmount (30 cycles x 200 rows) | 251.20 ms / 262.57 ms | 324.90 ms / 340.92 ms | 265.20 ms / 272.04 ms | 0.77x | 0.95x |

*(Lower is faster. Ratios `< 1.00x` indicate Loom is faster; ratios `> 1.00x` indicate Loom is slower.)*

### Full Distribution Details (Min / Mean ± Stddev)

| Workload | Loom | React 19 + Compiler | SolidJS 1.9 |
|---|---|---|---|
| Cold Startup (load + mount + first paint) | min 48.30 ms, mean 56.46 ms ± 4.33 ms | min 66.30 ms, mean 72.85 ms ± 3.11 ms | min 48.10 ms, mean 56.75 ms ± 2.79 ms |
| Initial Mount (1,000 keyed rows) | min 32.20 ms, mean 34.07 ms ± 1.63 ms | min 32.80 ms, mean 36.42 ms ± 2.02 ms | min 30.10 ms, mean 31.79 ms ± 1.41 ms |
| Sparse Update (every 10th of 1,000 rows) | min 3.50 ms, mean 3.90 ms ± 0.43 ms | min 3.80 ms, mean 4.23 ms ± 0.32 ms | min 3.30 ms, mean 3.64 ms ± 0.27 ms |
| Broad Update (all 1,000 rows) | min 10.70 ms, mean 12.50 ms ± 1.04 ms | min 11.30 ms, mean 13.50 ms ± 1.32 ms | min 10.30 ms, mean 12.68 ms ± 1.62 ms |
| Keyed Swap (index 1 <-> 998 in 1,000 rows) | min 3.60 ms, mean 3.91 ms ± 0.24 ms | min 31.10 ms, mean 35.57 ms ± 3.89 ms | min 3.70 ms, mean 4.15 ms ± 0.43 ms |
| Keyed Reorder (reverse 1,000 rows) | min 29.80 ms, mean 32.48 ms ± 2.12 ms | min 33.80 ms, mean 36.51 ms ± 1.58 ms | min 34.70 ms, mean 42.34 ms ± 5.68 ms |
| Row Remove (1 row from 1,000 rows) | min 4.80 ms, mean 6.12 ms ± 1.10 ms | min 5.60 ms, mean 6.59 ms ± 0.81 ms | min 5.50 ms, mean 6.49 ms ± 0.55 ms |
| Clear Rows (1,000 -> 0 rows) | min 4.10 ms, mean 5.26 ms ± 1.10 ms | min 4.60 ms, mean 5.59 ms ± 0.59 ms | min 2.50 ms, mean 3.12 ms ± 0.48 ms |
| Form Panel (20 edits + draft validation + reset) | min 4.70 ms, mean 5.27 ms ± 0.38 ms | min 6.40 ms, mean 7.60 ms ± 1.14 ms | min 5.30 ms, mean 5.92 ms ± 0.36 ms |
| Mount/Unmount (30 cycles x 200 rows) | min 245.40 ms, mean 253.97 ms ± 6.71 ms | min 305.40 ms, mean 324.63 ms ± 12.63 ms | min 250.50 ms, mean 265.46 ms ± 9.23 ms |

## Retained Memory Checkpoints (Chromium CDP)

| Framework | Baseline Heap | After 1,000 Mount | After 1,000 Clear (Δ vs base) | After 30×200 Mount/Unmount (Δ vs base) | DOM Nodes (base → 1k → clear → 30×) | Listeners (base → 1k → clear → 30×) |
|---|---:|---:|---:|---:|---:|---:|
| loom | 2.18 MB | 5.77 MB | 2.31 MB (+135.23 KB) | 2.40 MB (+220.66 KB) | 186 → 10186 → 186 → 260 | 44 → 2044 → 44 → 44 |
| react | 2.70 MB | 4.46 MB | 3.03 MB (+341.32 KB) | 2.95 MB (+254.84 KB) | 102 → 9102 → 102 → 180 | 182 → 2182 → 182 → 193 |
| solid | 2.03 MB | 3.34 MB | 2.08 MB (+46.08 KB) | 2.15 MB (+118.04 KB) | 181 → 9181 → 181 → 258 | 31 → 31 → 31 → 34 |

**Memory Measurement Caveats:**
- V8 garbage collection is non-deterministic; even after 3 explicit CDP HeapProfiler.collectGarbage() passes with settle delays, retained heap snapshots can fluctuate by tens to hundreds of KB across runs.
- CDP HeapProfiler.collectGarbage is an experimental protocol command and reflects JS heap only, excluding native Blink DOM nodes, CSS/layout trees, and GPU compositor buffers (which is why DOM Nodes and JSEventListeners from Performance.getMetrics are reported alongside heap bytes).
- Cold-start V8 bytecode compilation and inline-cache allocation can cause small positive post-clear deltas unrelated to leaked reactive subscriptions.

## Honest Interpretation, Tradeoffs & Uncertainty

- **Bundle size tradeoff:** SolidJS 1.9 produces the smallest gzipped JS bundle (7.08 KB), followed by Loom (12.05 KB, 1.70x of SolidJS), while React 19 + React Compiler is significantly larger (69.28 KB). Loom's bundle includes always-on runtime safety guards (`LOOM_RUNTIME_WRITE_IN_COMPUTED`, `LOOM_RUNTIME_WRITE_IN_EFFECT`, cycle detection with paths, duplicate-key checks, and two-way IME/selection/form-reset runtime logic), which add ~4.97 KB gzipped over SolidJS.
- **Loom vs. React 19 + React Compiler:** On this machine, Loom's median paint latency was faster (>5% margin) on: cold-startup (0.78x), initial-mount (0.93x), sparse-update (0.88x), broad-update (0.93x), keyed-swap (0.11x), keyed-reorder (0.87x), clear-rows (0.86x), form-interactions (0.74x), mount-unmount (0.77x); slower (>5% margin) on: none. React Compiler actively memoized `BenchmarkApp` and `BenchRowItem` (125 cache-slot assignments), avoiding unchanged row re-renders on sparse updates, while VDOM diffing and fiber reconciliation still add overhead on large keyed structural updates.
- **Loom vs. SolidJS 1.9:** On this machine, Loom's median paint latency was faster (>5% margin) on: keyed-reorder (0.77x), form-interactions (0.88x), mount-unmount (0.95x); slower (>5% margin) on: initial-mount (1.07x), clear-rows (1.48x). SolidJS benefits from years of runtime tuning, delegated event listeners, `createSelector` O(1) selection notifications, and per-row label signals without recreating the row array on sparse/broad updates, whereas Loom's keyed `<For key={r => r.id}>` reconciles immutable row arrays via map + LIS and runs explicit write-guard checks and per-run effect owners on every update.
- **Active per-row memory & event-listener tradeoff:** While 1,000 rows are mounted, Loom's JS heap reaches 5.77 MB (vs. React 4.46 MB and SolidJS 3.34 MB) and holds 2044 event listeners (vs. SolidJS's 31 via document-level event delegation) because each Loom row owns an explicit `Owner` scope, internal `item`/`index` signals, per-run effect owners, and direct DOM listeners. On clear and after 30×200 mount/unmount cycles, Loom's listener count returns cleanly to baseline (44 → 2044 → 44 → 44) and heap drops back to 2.31 MB / 2.40 MB.
- **Measurement uncertainty:** Single-machine Chromium headless measurements on Windows have noticeable tail variance (see `p90` and `stddev` columns) due to OS scheduling, background processes, V8 tiered JIT warmup, and GPU/compositor frame pacing. Small differences within ±10% or within one standard deviation should be treated as ties rather than decisive wins.
- **Scope boundary:** These micro-workloads measure keyed table operations, a controlled form panel, cold load, and mount/unmount cycling in Chromium only. They do not measure SSR/hydration, large real-world bundle splitting, routing, accessibility tooling, or developer productivity.
