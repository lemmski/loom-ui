# Loom (`@loom-ui/*`)

Loom is an experimental TypeScript compiler-assisted web UI library built around explicit fine-grained signals, compile-time static template extraction (no Virtual DOM), strict read/write capability types, explicit two-way form bindings, and structured versioned (`schemaVersion: "1.0.0"`) compile-time and live-runtime diagnostics.

---

## Overview, Hypothesis & Honest Framing

None of Loom's underlying techniques is individually novel: fine-grained push-pull signals (SolidJS, Preact Signals, Vue 3.5), static template hoisting with targeted DOM bindings (SolidJS, Svelte 5), and explicit two-way input bindings are all well-established ideas.

Loom tests a narrower **design-combination hypothesis**: whether combining—

1. **Strict explicit capabilities & zero hidden magic** (`Readable<T>` vs. `Writable<T>`/`Binding<T>`, non-writable `computed()`, no deep proxies, single-run components with no hidden prop-getter rewrites, mandatory `<For key={...}>`),
2. **Always-on reactive graph invariants** (rejecting synchronous signal writes in `computed()` and `effect()` bodies/cleanups before equality checks, O(1) cycle detection with paths, glitch-free diamonds, zombie-child-safe flush ordering, and monotonic request-version cancellation in `resource()`), and
3. **Structured, versioned compiler + live runtime inspection** (`loom-inspect check` and `loom-inspect live` with `graph`, minimal causal `slice`, `explain`, and privacy-first bounded `trace` stripped from production builds)—

produces a cleaner, lower-surprise reactive UI model that is easier for both humans and automated coding agents to inspect and repair while remaining competitive with production fine-grained frameworks.

**Tradeoffs built into this design:**
- More explicit `.get()` / `Readable<T>` / `Writable<T>` boilerplate than implicit proxy stores or compiler-transformed reactive variables.
- Always-on runtime safety guards and per-row `Owner` + direct DOM listeners increase production bundle size (`12.05 KB` vs. SolidJS `7.08 KB` gzipped JS) and active 1,000-row JS heap (`5.77 MB` vs. SolidJS `3.34 MB`) in exchange for strict runtime diagnostics and deterministic scope teardown.

---

## Workspace Layout & Documentation

```text
loom-ui/
├── packages/
│   ├── core/        # @loom-ui/core & @loom-ui/core/internal — push-pull signals, owners, resource, errors
│   ├── dom/         # @loom-ui/dom — template cloning, bindings, bindValue/bindChecked, Show/For/ErrorBoundary
│   ├── compiler/    # @loom-ui/compiler & @loom-ui/compiler/vite — Babel v7 TSX compiler + dev HMR inspect bridge
│   └── inspect/     # @loom-ui/inspect — graph/slice/explain/trace engine, browser bridge, loom-inspect CLI
├── examples/        # Vite app with 3 standalone apps: profile-editor, data-grid, async-search
├── e2e/             # Playwright real-Chromium E2E tests (behavior, CDP IME, leaks, prod stripping, live CLI)
├── benchmarks/      # Production-build Chromium benchmark harness: Loom vs. React 19+Compiler vs. SolidJS 1.9
├── evals/           # 4 starter-fail / reference-pass agent-evaluation fixtures + experimental protocol
└── docs/            # Authoritative specification, API reference, diagnostics guide, SSR architecture note
```

**Documentation:**
- [Semantic Specification (`docs/semantics.md`)](./docs/semantics.md) — Authoritative reactive, scheduling, compiler, two-way binding, `resource`, and inspection contracts.
- [Public API & TSX Reference (`docs/api.md`)](./docs/api.md) — Exact exported signatures, TSX subset, IME policy, and CLI commands.
- [Structured Diagnostics & Worked Debugging Workflow (`docs/diagnostics.md`)](./docs/diagnostics.md) — `schemaVersion: "1.0.0"` schemas, all 19 `LOOM_COMPILE_*` / `LOOM_RUNTIME_*` codes, and a test-backed debugging walkthrough.
- [SSR & Hydration Architecture Note (`docs/ssr-architecture.md`)](./docs/ssr-architecture.md) — Future SSR/hydration architecture, zero-stub audit, deferred milestones, and honest critique of current v0.1 implementation tensions.
- [Benchmark Results (`benchmarks/RESULTS.md`)](./benchmarks/RESULTS.md) & Raw JSON ([`benchmarks/results/latest.json`](./benchmarks/results/latest.json)) — Full distributions, bundle verification, and memory checkpoints.
- [Agent-Evaluation Protocol (`evals/PROTOCOL.md`)](./evals/PROTOCOL.md) — Controlled study design and confounder controls (**hypothesis currently untested**).

---

## Setup & Commands

**Requirements:** Node.js `>=24.0.0` (verified on Node `v24.3.0`, npm `11.4.2`, Windows x64). All workspace dependencies are pinned to exact semver versions with zero `^` or `~` ranges.

```bash
# Install locked dependencies & Playwright Chromium
npm install
npx playwright install chromium

# Build all 4 workspace packages (tsc -b)
npm run build

# Strict TypeScript typechecking (root tests/e2e, or full monorepo including examples/benchmarks/evals)
npm run typecheck
npm run typecheck:workspaces

# Run all Vitest unit & evaluation suites
npm test

# Run the evaluation acceptance harness (starter-fail + reference-pass + worked debugging workflow)
npm run eval

# Serve or production-build the 3 standalone example apps
npm run examples:dev
npm run examples:build

# Run Playwright real-Chromium E2E tests
npm run test:e2e

# Offline static compiler check & live dev-server inspection CLI
node packages/inspect/dist/cli.js check examples/src --json
node packages/inspect/dist/cli.js live --server http://127.0.0.1:4173 status --json
node packages/inspect/dist/cli.js live --server http://127.0.0.1:4173 graph --json
node packages/inspect/dist/cli.js live --server http://127.0.0.1:4173 slice --node <id> --direction upstream --depth 3 --json
node packages/inspect/dist/cli.js live --server http://127.0.0.1:4173 explain --node <id> --json
node packages/inspect/dist/cli.js live --server http://127.0.0.1:4173 trace --limit 50 --json

# Build all 3 benchmark apps (production) and run the Chromium benchmark suite
npm --workspace=@loom-ui/benchmarks run build
npm run bench
```

---

## Verified Test & E2E Coverage

All counts below are from real executions against the current workspace:

| Suite | Command | Result | What Is Verified |
|---|---|---|---|
| `@loom-ui/core` | `npx vitest run packages/core` | **5 files, 33 tests passed** | Push-pull `CLEAN`/`CHECK`/`DIRTY`, early cutoff, glitch-free diamonds, dynamic dep pruning, `(ownerDepth, creationOrder)` zombie-child skip, throw-inside-batch recovery, write guards, cycle paths, `readonly`/`binding`, `resource` abort + monotonic version + disposal guard, leak baselines |
| `@loom-ui/dom` | `npx vitest run packages/dom` | **4 files, 38 tests passed** | Template cloning, text escaping & branded `rawHtml`, `classList`/`style`/`prop`/`attr`, batched events, `bindValue`/`bindChecked` (read-only compile & runtime rejection, caret clamping, both IME orderings, native/programmatic form reset), `<Show>`, `<For>` LIS reorder/replacement/duplicate-key, `<ErrorBoundary>`, leak baselines |
| `@loom-ui/compiler` | `npx vitest run packages/compiler` | **5 files, 35 tests passed** | Template hoisting, control-flow thunkification, `<select bindValue>` child ordering, V3 source maps, deterministic `compilerId`s, all 9 `LOOM_COMPILE_*` diagnostics, zero `DevBindingMeta` in prod builds, Vite `/__loom_inspect` bridge |
| `@loom-ui/inspect` | `npx vitest run packages/inspect` | **3 files, 18 tests passed** | Live graph/slice/explain/trace, repeated `compilerId` vs. unique `runtimeId`, privacy-by-default (`captureValues: false`), browser-safety (zero Node/compiler imports in browser bundle), CLI `check` & live HTTP bridge end-to-end |
| `evals` | `npm run eval` | **2 files, 9 tests passed** | All 4 tasks' `starter/` fail independent acceptance checks; all 4 `reference/` pass acceptance + zero `loom-inspect check` diagnostics; worked debugging workflow test verified end-to-end |
| **Total Vitest** | `npm test` | **19 files, 133 tests passed** | `0` failed, `0` skipped |
| **Playwright Chromium E2E** | `npm run test:e2e` | **4 files, 9 tests passed** | Real Chromium (`159.0.8154.6`) tests across `profile-editor`, `data-grid`, and `async-search`: DOM identity, normalizing `binding()`, XSS escaping, numeric drafts, native/programmatic reset, focused caret, Chromium CDP IME (`Input.imeSetComposition`), keyed `<For>` identity/focus/notes, mid-flight `resource` unmount, zero-leak baselines, prod bundle stripping, and live `loom-inspect live` CLI-to-browser round-trip |
| **Static Check (`examples`)** | `node packages/inspect/dist/cli.js check examples/src --json` | **9 files, 0 errors, 0 warnings** | Clean compilation of all standalone example sources |
| **Workspace Typecheck** | `npm run typecheck:workspaces` | **exit 0** | Strict ESM TypeScript `6.0.3` across all packages, tests, `examples`, isolated `benchmarks` apps (`loom`/`react`/`solid`), and `evals` |

---

## Benchmark Summary (Production Builds, Real Chromium)

Measured on Windows 10/11 x64 (`AMD Ryzen 7 5800X3D`, `63.9 GB RAM`, Node `v24.3.0`, Playwright Chromium `159.0.8154.6`, Vite `8.4.0`, generated `2026-11-30T07:50:03.554Z`; full distributions in [`benchmarks/RESULTS.md`](./benchmarks/RESULTS.md) and [`benchmarks/results/latest.json`](./benchmarks/results/latest.json)):

- **Verified fair production builds:**
  - **React `19.3.1` + `babel-plugin-react-compiler@1.0.0`:** verified active in production bundle (`index-BN_3XKt6.js`: `react.memo_cache_sentinel` present, `125` memo cache slot assignments).
  - **Loom `0.1.0` (`dev: false`, `__LOOM_DEV__: false`):** verified stripped (`index-CpC3DQE0.js`: `0` forbidden dev/inspect tokens).
  - **SolidJS `1.9.20` (`vite-plugin-solid@2.11.17`):** idiomatic `createSignal`/`createMemo`/`createSelector`/`<For>`.
  - **Structural verification:** 9/9 pre-timing DOM assertions passed across all three frameworks with character-for-character identical output and `===` DOM identity preserved on sparse updates, swaps, and reverses.

### Production Bundle Sizes

| Framework | JS (raw) | JS (gzip) | CSS (raw) | CSS (gzip) | Total (gzip) |
|---|---:|---:|---:|---:|---:|
| **Loom `0.1.0`** | `34.53 KB` | `12.05 KB` | `1.36 KB` | `0.61 KB` | `12.66 KB` |
| **React `19.3.1` + Compiler** | `222.45 KB` | `69.28 KB` | `1.36 KB` | `0.61 KB` | `69.89 KB` |
| **SolidJS `1.9.20`** | `17.71 KB` | `7.08 KB` | `1.36 KB` | `0.61 KB` | `7.69 KB` |

### Completed Browser Paint Latencies (3 Warmups + 15 Reps; 10×30 Cycles for Mount/Unmount)

| Workload | Loom (median / p90) | React 19 + Compiler (median / p90) | SolidJS 1.9 (median / p90) | Loom vs. React | Loom vs. Solid |
|---|---:|---:|---:|---:|---:|
| Cold Startup (load + mount + first paint) | `57.90 ms / 60.56 ms` | `74.20 ms / 75.44 ms` | `57.10 ms / 58.78 ms` | `0.78x` | `1.01x` |
| Initial Mount (1,000 keyed rows) | `33.80 ms / 36.28 ms` | `36.20 ms / 39.16 ms` | `31.60 ms / 33.62 ms` | `0.93x` | `1.07x` |
| Sparse Update (every 10th of 1,000 rows) | `3.70 ms / 4.20 ms` | `4.20 ms / 4.56 ms` | `3.60 ms / 3.98 ms` | `0.88x` | `1.03x` |
| Broad Update (all 1,000 rows) | `12.60 ms / 13.84 ms` | `13.60 ms / 15.06 ms` | `12.90 ms / 14.70 ms` | `0.93x` | `0.98x` |
| Keyed Swap (index 1 <-> 998 in 1,000 rows) | `4.00 ms / 4.20 ms` | `35.60 ms / 38.62 ms` | `4.10 ms / 4.82 ms` | `0.11x` | `0.98x` |
| Keyed Reorder (reverse 1,000 rows) | `31.90 ms / 35.02 ms` | `36.60 ms / 38.22 ms` | `41.40 ms / 49.96 ms` | `0.87x` | `0.77x` |
| Row Remove (1 row from 1,000 rows) | `6.30 ms / 7.48 ms` | `6.40 ms / 7.70 ms` | `6.60 ms / 6.86 ms` | `0.98x` | `0.95x` |
| Clear Rows (1,000 -> 0 rows) | `4.90 ms / 6.16 ms` | `5.70 ms / 6.28 ms` | `3.30 ms / 3.76 ms` | `0.86x` | `1.48x` |
| Form Panel (20 edits + draft validation + reset) | `5.30 ms / 5.66 ms` | `7.20 ms / 9.34 ms` | `6.00 ms / 6.32 ms` | `0.74x` | `0.88x` |
| Mount/Unmount (30 cycles x 200 rows) | `251.20 ms / 262.57 ms` | `324.90 ms / 340.92 ms` | `265.20 ms / 272.04 ms` | `0.77x` | `0.95x` |

*(Lower is faster; `< 1.00x` means Loom is faster, `> 1.00x` means Loom is slower. Differences within ±10% or 1 stddev should be treated as ties.)*

### Retained Memory & Listener Checkpoints (Chromium CDP)

| Framework | Baseline Heap | After 1,000 Mount | After 1,000 Clear (Δ vs. base) | After 30×200 Cycles (Δ vs. base) | DOM Nodes (base → 1k → clear → 30×) | Listeners (base → 1k → clear → 30×) |
|---|---:|---:|---:|---:|---:|---:|
| **Loom** | `2.18 MB` | `5.77 MB` | `2.31 MB (+135.23 KB)` | `2.40 MB (+220.66 KB)` | `186 → 10186 → 186 → 260` | `44 → 2044 → 44 → 44` |
| **React** | `2.70 MB` | `4.46 MB` | `3.03 MB (+341.32 KB)` | `2.95 MB (+254.84 KB)` | `102 → 9102 → 102 → 180` | `182 → 2182 → 182 → 193` |
| **SolidJS** | `2.03 MB` | `3.34 MB` | `2.08 MB (+46.08 KB)` | `2.15 MB (+118.04 KB)` | `181 → 9181 → 181 → 258` | `31 → 31 → 31 → 34` |

**Honest Interpretation & Disadvantages:**
- **Where Loom loses clearly:** SolidJS produces a substantially smaller JS bundle (`7.08 KB` vs. `12.05 KB` gzipped), uses less peak JS heap while 1,000 rows are mounted (`3.34 MB` vs. `5.77 MB`), registers far fewer active DOM listeners (`31` via event delegation vs. Loom's `2044` direct row listeners), and clears 1,000 rows faster (`3.30 ms` vs. `4.90 ms`, `1.48x`).
- **Where Loom is competitive or ahead:** Loom matches SolidJS closely on cold startup (`1.01x`), sparse update (`1.03x`), broad update (`0.98x`), keyed swap (`0.98x`), row remove (`0.95x`), and mount/unmount (`0.95x`), edges ahead on full 1,000-row reverse (`0.77x`) and the form panel (`0.88x`), and outperforms React 19 + React Compiler on cold startup (`0.78x`), keyed swap (`0.11x`), form interactions (`0.74x`), and mount/unmount (`0.77x`), while returning cleanly to exact listener baseline (`44 → 2044 → 44 → 44`).
- **Caveats:** Single-machine Windows headless Chromium microbenchmarks carry tail noise and V8 GC variance; CDP `JSHeapUsedSize` excludes native Blink DOM/layout/GPU memory; and these workloads do not measure SSR, bundle splitting, routing, or large-app scaling.

---

## Agent-Evaluation Fixtures (`evals/`)

> **Agent-Productivity Hypothesis: UNTESTED.**  
> This repository contains **zero** fabricated coding-agent benchmark results and does not treat the implementing agents' familiarity with Loom as evidence.

`evals/tasks/` provides four self-contained UI engineering fixtures with hidden `reference/` implementations and independent `acceptance.ts` checks verified by `npm run eval`:
1. `01-validated-field` — Numeric draft preservation (`""`, `"-"`, `"."`, `"-."`, `"12."`), live validation, derived total, and native form reset.
2. `02-stale-search-result` — Replacing racy `effect` + `Promise` code with `resource()` abort + monotonic version rejection + disposal safety.
3. `03-leaked-subscription` — Fixing leaked `window` listener, interval, and unowned `effect` inside conditional `<Show>`, verified by exact `getRuntimeStats()` and `getDomRuntimeStats()` return to baseline.
4. `04-list-identity` — Repairing unkeyed list rendering to keyed `<For>` preserving exact `===` DOM identity, active input focus on reorder, and duplicate-key hygiene.

See [`evals/PROTOCOL.md`](./evals/PROTOCOL.md) for the controlled three-arm experimental protocol (`Arm A` baseline framework vs. `Arm B` Loom core only vs. `Arm C` Loom + `@loom-ui/inspect`).

---

## Known Limitations & Next Milestone

- **OS-Level IME Composition Coverage:** Automated happy-dom synthetic `CompositionEvent` tests and Playwright Chromium CDP (`Input.imeSetComposition` / `Input.insertText`) tests verify Loom's JS state machine and Blink's pre-edit path, but **cannot** replace real-device manual testing across Windows (Microsoft Pinyin / Japanese IME), macOS (Japanese Romaji / Korean Hangul), Firefox/WebKit, and mobile IMEs.
- **Active Per-Row Memory & Direct Event Listeners:** Each `<For>` row allocates an `Owner`, internal `item`/`index` signals, per-run effect owners, and direct DOM event listeners (`2044` listeners and `5.77 MB` JS heap for 1,000 mounted rows vs. SolidJS's `31` delegated listeners and `3.34 MB`). Delegated event dispatch and lighter row ownership remain clear optimization targets.
- **Single-Machine, Client-Only Scope:** Benchmarks were collected on one Windows Chromium desktop machine; Loom v0.1 has no router, component library, styling framework, streaming, or SSR runtime.
- **Next Architectural Milestone — SSR & Hydration:** Detailed in [`docs/ssr-architecture.md`](./docs/ssr-architecture.md), which confirms zero stubbed SSR APIs exist in v0.1 and documents the concrete refactors required (request-local `AsyncLocalStorage` context replacing 15 module-level scheduler globals, dual-target SSR/hydration codegen, deterministic hydration cursors, safe `resource()` serialization, `LOOM_RUNTIME_HYDRATION_MISMATCH`, and pre-hydration form input preservation).

---

## Honest Architectural Assessment

### (a) What Was Demonstrated
- **Coherent, low-surprise reactive semantics without a VDOM:** Push-pull scheduling with always-on write guards (`LOOM_RUNTIME_WRITE_IN_COMPUTED`, `LOOM_RUNTIME_WRITE_IN_EFFECT`), cycle paths, zombie-child-safe `(ownerDepth, creationOrder)` flushing, monotonic `resource()` cancellation, and type-checked `Bindable<T>` two-way bindings compose cleanly across 133 unit/eval tests and 9 real-Chromium E2E tests with zero subscription/listener leaks.
- **Practical compile-time + live-runtime inspection with zero production bleed:** Deterministic `compilerId`s, 19 versioned (`schemaVersion: "1.0.0"`) diagnostics, offline `loom-inspect check`, and the live Vite HMR `/__loom_inspect` bridge (`graph`, minimal causal `slice`, `explain`, privacy-first `trace`) work end-to-end against real Chromium while stripping cleanly from production bundles (`0` leaked dev tokens).
- **Competitive client-side paint performance vs. React 19 + React Compiler and near-parity with SolidJS 1.9** across most interactive workloads, with transparent, reproducible regressions where Loom's direct listeners and richer safety checks cost memory (`5.77 MB` peak 1k-row heap) and bundle size (`12.05 KB` gzipped JS).

### (b) What Remains an Untested Hypothesis
- Whether Loom's explicit capability types, compile diagnostics, and minimal causal `slice`/`explain` inspection actually improve **coding-agent or human engineering productivity** (completion rate, repair iterations, regression rate, or token efficiency) relative to React or SolidJS remains **untested** until an isolated multi-arm study following [`evals/PROTOCOL.md`](./evals/PROTOCOL.md) is run.
- Whether Loom's explicit `.get()` and `Readable<T>`/`Writable<T>` discipline scales ergonomically to large multi-team applications, SSR/hydration, and routing without becoming overly verbose is also untested.

### (c) Continue as an Independent Runtime, or Port the Ideas as a Tooling Layer?
Based on the evidence gathered in v0.1, **the strongest case is NOT to build yet another full-ecosystem independent UI runtime from scratch**, unless the explicit research goal is experimenting with runtime-level invariants (such as non-writable `computed`, write-in-effect guards, and strict owner-depth scheduling) that existing frameworks cannot easily retrofit without breaking backwards compatibility.

SolidJS 1.9 already delivers a smaller production bundle (`7.08 KB` vs. `12.05 KB`), lower active 1,000-row heap (`3.34 MB` vs. `5.77 MB`), delegated listeners, mature SSR/hydration, and an established ecosystem. Conversely, Loom's most distinctive, immediately transferable contributions—**versioned static TSX diagnostics (`LOOM_COMPILE_*`), strict read/write capability typing (`Readable<T>` vs. `Bindable<T>`), privacy-first bounded causal tracing (`slice`/`explain`), and a scriptable dev-server HTTP<->HMR inspection CLI (`loom-inspect`)**—could be brought as a **compiler/lint + dev-inspection tooling layer onto an established fine-grained framework (such as SolidJS or Svelte 5)** at a fraction of the ecosystem cost. Continuing Loom as a standalone runtime is only justified if controlled agent/developer evaluations first demonstrate measurable gains from the stricter runtime semantics themselves.

---

## License

[MIT](./LICENSE) © 2026 lemmski
