# Loom (`@loom-ui/*`)

Loom is an experimental TypeScript compiler-assisted web UI library and **SolidJS 1.9 tooling/capability layer** built around explicit fine-grained signals, static template extraction (no Virtual DOM), strict read/write capability types (`Readable<T>` vs. `Writable<T>`/`Binding<T>`), explicit two-way form bindings with IME/caret/reset hygiene, monotonic-version async `resource()` cancellation, and structured versioned (`schemaVersion: "1.0.0"`) static and live-runtime diagnostics.

---

## Overview, Hypothesis & Honest Framing

None of Loom's underlying techniques is individually novel: fine-grained push-pull signals (SolidJS, Preact Signals, Vue 3.5), static template hoisting with targeted DOM bindings (SolidJS, Svelte 5), and explicit two-way input bindings are all well-established ideas.

Loom tests a narrower **design-combination hypothesis**—both as a standalone experimental runtime (`@loom-ui/{core,dom,compiler}`) and ported directly as a **non-invasive tooling & capability layer on top of SolidJS 1.9** (`@loom-ui/solid` + `@loom-ui/inspect/solid`)—whether combining:

1. **Strict explicit capabilities & zero hidden magic** (`Readable<T>` vs. `Writable<T>`/`Binding<T>`, non-writable `computed()`, capability-aware props destructuring, explicit two-way form bindings, mandatory keyed list rendering),
2. **Reactive graph invariants & async hygiene** (rejecting synchronous signal writes in `computed()` and `effect()`, cycle detection with paths, glitch-free diamonds, and monotonic `requestId` + `AbortController` cancellation in `resource()`), and
3. **Structured, versioned static + live runtime inspection** (`loom-inspect check [--framework loom|solid|auto]` and `loom-inspect live` with `graph`, minimal causal `slice`, `explain`, and privacy-first bounded `trace` stripped from production builds)—

produces a cleaner, lower-surprise reactive UI model that is easier for both humans and automated coding agents to inspect and repair while remaining competitive with production fine-grained frameworks.

**Tradeoffs measured empirically across the 4-way production benchmark:**
- **Standalone Loom (`@loom-ui/{core,dom,compiler}`):** Always-on runtime safety guards and per-row `Owner` + direct DOM listeners increase production JS bundle size (`12.05 KB` vs. bare SolidJS `7.08 KB` gzipped), active 1,000-row JS heap (`5.76 MB` vs. `3.34 MB`), and DOM listeners (`2,044` vs. `31`).
- **Loom-on-SolidJS (`@loom-ui/solid` + `loomSolidPlugin` + `vite-plugin-solid`):** Delegating scheduling and JSX compilation directly to `solid-js@1.9.20` cuts active 1,000-row JS heap by **37%** vs. standalone Loom (`3.64 MB` vs. `5.76 MB`), inherits Solid's document-level event delegation (`38` constant listeners vs. `2,044`), shrinks gzipped JS below standalone Loom (`11.13 KB`, `+4.05 KB` above bare SolidJS for the capability/IME/reset layer), stays statistically tied (`0.85x–1.07x`) with bare SolidJS across all 10 paint workloads, and preserves SolidJS's full SSR/hydration/library ecosystem—at the cost of dev-only write guards on `@loom-ui/solid` handles (unable to globally intercept third-party vanilla `createSignal` writes inside arbitrary vanilla effects).

---

## Workspace Layout & Documentation

```text
loom-ui/
├── packages/
│   ├── core/        # @loom-ui/core & @loom-ui/core/internal — push-pull signals, owners, resource, errors
│   ├── dom/         # @loom-ui/dom — template cloning, bindings, bindValue/bindChecked, Show/For/ErrorBoundary
│   ├── compiler/    # @loom-ui/compiler & @loom-ui/compiler/vite — Babel v7 TSX compiler + dev HMR inspect bridge
│   ├── solid/       # @loom-ui/solid (., ./internal, ./analyzer, ./vite) — SolidJS 1.9 capability layer, 10 LOOM_SOLID_* checks, Vite plugin & DEV.hooks bridge
│   └── inspect/     # @loom-ui/inspect (., ./browser, ./solid, ./cli) — graph/slice/explain/trace engine, Loom & SolidJS browser bridges, loom-inspect CLI
├── examples/        # Standalone Loom Vite app: profile-editor, data-grid, async-search
├── examples-solid/  # SolidJS 1.9 + @loom-ui/solid Workbench: profile-editor, keyed data-grid, async-search, vanilla solid-js interop
├── e2e/             # Playwright real-Chromium E2E tests (Loom + SolidJS behavior, CDP IME, leaks, prod stripping, live CLI)
├── benchmarks/      # 4-way production-build Chromium benchmark harness: Loom vs. SolidJS+@loom-ui/solid vs. Bare SolidJS vs. React 19+Compiler
├── evals/           # 4 starter-fail / reference-pass agent-evaluation fixtures, Loom & SolidJS worked debugging workflows, experimental protocol
└── docs/            # Authoritative specification, API reference, diagnostics guide, SolidJS tooling guide, SSR architecture note
```

**Documentation:**
- [SolidJS 1.9 Tooling Layer Guide (`docs/solid-tooling.md`)](./docs/solid-tooling.md) — Acyclic architecture, full `@loom-ui/solid` & `@loom-ui/inspect/solid` API reference, all 10 `LOOM_SOLID_*` diagnostics, test-verified SolidJS debugging workflow, honest 3-way capability matrix, and 4-way benchmark analysis.
- [Semantic Specification (`docs/semantics.md`)](./docs/semantics.md) — Authoritative reactive, scheduling, compiler, two-way binding, `resource`, and inspection contracts.
- [Public API & TSX Reference (`docs/api.md`)](./docs/api.md) — Exact exported signatures, TSX subset, IME policy, and CLI commands.
- [Structured Diagnostics & Worked Debugging Workflow (`docs/diagnostics.md`)](./docs/diagnostics.md) — `schemaVersion: "1.0.0"` schemas, all 19 `LOOM_COMPILE_*` / `LOOM_RUNTIME_*` codes, and a test-backed Loom debugging walkthrough.
- [SSR & Hydration Architecture Note (`docs/ssr-architecture.md`)](./docs/ssr-architecture.md) — Future standalone Loom SSR/hydration architecture, zero-stub audit, deferred milestones, and honest critique of current v0.1 implementation tensions.
- [4-Way Benchmark Results (`benchmarks/RESULTS.md`)](./benchmarks/RESULTS.md) & Raw JSON ([`benchmarks/results/latest.json`](./benchmarks/results/latest.json)) — Full distributions, bundle verification, and memory checkpoints.
- [Agent-Evaluation Protocol (`evals/PROTOCOL.md`)](./evals/PROTOCOL.md) — Controlled study design and confounder controls (**hypothesis currently untested**).

---

## Setup & Commands

**Requirements:** Node.js `>=24.0.0` (verified on Node `v24.3.0`, npm `11.4.2`, Windows x64). All workspace dependencies are pinned to exact semver versions with zero `^` or `~` ranges.

```bash
# Install locked dependencies & Playwright Chromium
npm install
npx playwright install chromium

# Build all 5 workspace packages (tsc -b)
npm run build

# Strict TypeScript typechecking (root tests/e2e, or full monorepo including examples/examples-solid/benchmarks/evals)
npm run typecheck
npm run typecheck:workspaces

# Run all Vitest unit & evaluation suites
npm test

# Run the evaluation acceptance harness (starter-fail + reference-pass + Loom & SolidJS worked debugging workflows)
npm run eval

# Serve or production-build the standalone Loom examples and SolidJS tooling workbench
npm run examples:dev
npm run examples:build
npm run examples-solid:dev
npm run examples-solid:build

# Run Playwright real-Chromium E2E tests (Loom + SolidJS)
npm run test:e2e

# Offline static checking (Loom default, explicit SolidJS, or automatic per-file import detection)
node packages/inspect/dist/cli.js check examples/src --json
node packages/inspect/dist/cli.js check examples-solid/src --framework auto --json
node packages/inspect/dist/cli.js check examples-solid/src --framework solid --json

# Live dev-server inspection CLI (works identically against Loom on :4173 or SolidJS on :4174)
node packages/inspect/dist/cli.js live --server http://127.0.0.1:4174 status --json
node packages/inspect/dist/cli.js live --server http://127.0.0.1:4174 graph --json
node packages/inspect/dist/cli.js live --server http://127.0.0.1:4174 slice --node <id> --direction upstream --depth 3 --json
node packages/inspect/dist/cli.js live --server http://127.0.0.1:4174 explain --node <id> --json
node packages/inspect/dist/cli.js live --server http://127.0.0.1:4174 trace --limit 50 --json

# Build all 4 benchmark apps (production) and run the 4-way Chromium benchmark suite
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
| `@loom-ui/solid` | `npx vitest run packages/solid` | **6 files, 42 tests passed** | Real `solid-js@1.9.20`-backed `signal`/`computed`/`effect`/`batch`/`createRoot`/`readonly`/`binding`/`fromSolidSignal`/`fromSolidAccessor`, dev write/cycle guards, `resource` stale success/error + abort + disposal, `use:bindValue`/`use:bindChecked`/`use:applyRawHtml` (IME both orderings, caret clamping, form reset, compile & runtime read-only rejection), `installSolidNativeHooks` (`DEV.hooks`), all 10 `LOOM_SOLID_*` static diagnostics (including capability-aware destructuring), `loomSolidPlugin` dev/prod behavior & `/__loom_inspect` bridge |
| `@loom-ui/inspect` | `npx vitest run packages/inspect` | **4 files, 24 tests passed** | Live graph/slice/explain/trace for both Loom and SolidJS (`@loom-ui/solid` + vanilla `solid-js` `DEV.hooks` + mixed graphs), repeated `compilerId` vs. unique `runtimeId`, privacy-by-default (`captureValues: false`), browser-bundle purity (zero Node/Babel/compiler imports in browser & Solid entrypoints), CLI `check [--framework loom\|solid\|auto]` & live HTTP bridge end-to-end |
| `evals` | `npm run eval` | **3 files, 10 tests passed** | All 4 tasks' `starter/` fail independent acceptance checks; all 4 `reference/` pass acceptance + zero `loom-inspect check` diagnostics; both Loom and SolidJS worked debugging workflows verified end-to-end |
| **Total Vitest** | `npm test` | **27 files, 182 tests passed** | `0` failed, `0` skipped |
| **Playwright Chromium E2E** | `npm run test:e2e` | **5 files, 14 tests passed** | Real Chromium (`159.0.8154.6`) tests across Loom (`profile-editor`, `data-grid`, `async-search`, `prod-and-inspect`) and SolidJS (`solid-tooling`): DOM identity, normalizing `binding()`, XSS escaping & `rawHtml`, numeric drafts, native/programmatic reset, focused caret, Chromium CDP IME (`Input.imeSetComposition`), keyed `<For>` identity/focus/notes, unmasked mid-flight `resource` unmount, zero-leak baselines, prod bundle stripping, and live `loom-inspect live` CLI-to-browser round-trip across `@loom-ui/solid` & vanilla `solid-js` nodes |
| **Static Checks** | `loom-inspect check examples/src --json` & `check examples-solid/src --framework auto --json` | **9 + 8 files, 0 errors, 0 warnings** | Clean offline static verification of both Loom and SolidJS example codebases |
| **Workspace Typecheck** | `npm run typecheck:workspaces` | **exit 0** | Strict ESM TypeScript `6.0.3` across all 5 packages, tests, `examples`, `examples-solid`, all 4 isolated `benchmarks` apps (`loom`/`solid-loom`/`solid`/`react`), and `evals` |

---

## 4-Way Benchmark Summary (Production Builds, Real Chromium)

Measured on Windows 10/11 x64 (`AMD Ryzen 7 5800X3D`, `63.9 GB RAM`, Node `v24.3.0`, Playwright Chromium `159.0.8154.6`, Vite `8.4.0`, generated `2026-12-05T11:19:55.442Z`; full distributions in [`benchmarks/RESULTS.md`](./benchmarks/RESULTS.md) and [`benchmarks/results/latest.json`](./benchmarks/results/latest.json)):

- **Verified fair production builds:**
  - **SolidJS `1.9.20` + `@loom-ui/solid@0.1.0` (`loomSolidPlugin({ dev: false })` + `vite-plugin-solid@2.11.17`):** verified stripped (`index-B-qaAn0Q.js`: `0` forbidden dev/inspect tokens across `@loom-ui/inspect`, `__LOOM_INSPECT__`, `installSolidNativeHooks`, `LOOM_RUNTIME_WRITE_IN_COMPUTED`, `LOOM_RUNTIME_WRITE_IN_EFFECT`, `compilerId:`, `c:apps/`, `c:src/`).
  - **Standalone Loom `0.1.0` (`dev: false`, `__LOOM_DEV__: false`):** verified stripped (`index-CpC3DQE0.js`: `0` forbidden dev/inspect tokens).
  - **Bare SolidJS `1.9.20` (`vite-plugin-solid@2.11.17`):** idiomatic `createSignal`/`createMemo`/`createSelector`/`<For>` (`index-BVDVuzSL.js`).
  - **React `19.3.1` + `babel-plugin-react-compiler@1.0.0`:** verified active in production bundle (`index-BN_3XKt6.js`: `react.memo_cache_sentinel` present, `125` memo cache slot assignments).
  - **Structural verification:** 9/9 pre-timing DOM assertions passed across all 4 frameworks with character-for-character identical output (`crossFrameworkOutputIdentical: true`) and `===` DOM identity preserved on sparse updates, swaps, and reverses.

### Production Bundle Sizes (4-Way)

| Framework | JS (raw) | JS (gzip) | Δ JS gzip vs. Bare SolidJS | CSS (raw) | CSS (gzip) | Total (gzip) |
|---|---:|---:|---:|---:|---:|---:|
| **Bare SolidJS `1.9.20`** (`solid`) | `17.71 KB` | `7.08 KB` | baseline | `1.36 KB` | `0.61 KB` | `7.69 KB` |
| **SolidJS + `@loom-ui/solid`** (`solid-loom`) | `29.34 KB` | `11.13 KB` | `+4.05 KB (1.57x)` | `1.36 KB` | `0.61 KB` | `11.74 KB` |
| **Standalone Loom `0.1.0`** (`loom`) | `34.53 KB` | `12.05 KB` | `+4.97 KB (1.70x)` | `1.36 KB` | `0.61 KB` | `12.66 KB` |
| **React `19.3.1` + Compiler** (`react`) | `222.45 KB` | `69.28 KB` | `+62.20 KB (9.79x)` | `1.36 KB` | `0.61 KB` | `69.89 KB` |

### Completed Browser Paint Latencies (3 Warmups + 15 Reps; 10×30 Cycles for Mount/Unmount)

| Workload | Standalone Loom (med / p90) | Solid + `@loom-ui/solid` (med / p90) | Bare SolidJS 1.9 (med / p90) | React 19 + Compiler (med / p90) | `solid-loom / solid` | `solid-loom / loom` | `solid-loom / react` |
|---|---:|---:|---:|---:|---:|---:|---:|
| Cold Startup (load + mount + first paint) | `51.20 ms / 56.48 ms` | `58.70 ms / 59.46 ms` | `57.80 ms / 59.16 ms` | `74.40 ms / 76.68 ms` | `1.02x` | `1.15x` | `0.79x` |
| Initial Mount (1,000 keyed rows) | `33.80 ms / 38.10 ms` | `32.00 ms / 34.72 ms` | `30.20 ms / 33.98 ms` | `34.80 ms / 37.96 ms` | `1.06x` | `0.95x` | `0.92x` |
| Sparse Update (every 10th of 1,000 rows) | `3.70 ms / 4.16 ms` | `3.60 ms / 4.16 ms` | `3.90 ms / 5.28 ms` | `4.20 ms / 4.78 ms` | `0.92x` | `0.97x` | `0.86x` |
| Broad Update (all 1,000 rows) | `12.50 ms / 14.26 ms` | `12.20 ms / 14.32 ms` | `13.40 ms / 14.90 ms` | `13.10 ms / 14.52 ms` | `0.91x` | `0.98x` | `0.93x` |
| Keyed Swap (index 1 <-> 998 in 1,000 rows) | `4.40 ms / 5.32 ms` | `3.90 ms / 4.16 ms` | `4.60 ms / 5.50 ms` | `38.10 ms / 41.34 ms` | `0.85x` | `0.89x` | `0.10x` |
| Keyed Reorder (reverse 1,000 rows) | `38.60 ms / 40.20 ms` | `39.10 ms / 54.04 ms` | `41.20 ms / 47.06 ms` | `39.40 ms / 41.22 ms` | `0.95x` | `1.01x` | `0.99x` |
| Row Remove (1 row from 1,000 rows) | `6.80 ms / 8.12 ms` | `6.30 ms / 6.88 ms` | `6.70 ms / 7.66 ms` | `6.70 ms / 8.00 ms` | `0.94x` | `0.93x` | `0.94x` |
| Clear Rows (1,000 -> 0 rows) | `5.50 ms / 6.50 ms` | `3.20 ms / 3.94 ms` | `3.10 ms / 4.46 ms` | `4.70 ms / 5.26 ms` | `1.03x` | `0.58x` | `0.68x` |
| Form Panel (20 edits + draft validation + reset) | `6.10 ms / 8.24 ms` | `6.30 ms / 7.76 ms` | `5.90 ms / 7.26 ms` | `7.50 ms / 9.18 ms` | `1.07x` | `1.03x` | `0.84x` |
| Mount/Unmount (30 cycles x 200 rows) | `305.05 ms / 342.08 ms` | `278.85 ms / 282.69 ms` | `267.55 ms / 276.87 ms` | `307.50 ms / 320.66 ms` | `1.04x` | `0.91x` | `0.91x` |

*(Lower is faster; `< 1.00x` means `solid-loom` is faster than the denominator, `> 1.00x` means slower. Differences within ±10% or 1 stddev should be treated as ties.)*

### Retained Memory & Listener Checkpoints (Chromium CDP)

| Framework | Baseline Heap | After 1,000 Mount | After 1,000 Clear (Δ vs. base) | After 30×200 Cycles (Δ vs. base) | DOM Nodes (base → 1k → clear → 30×) | Listeners (base → 1k → clear → 30×) |
|---|---:|---:|---:|---:|---:|---:|
| **Standalone Loom** | `2.18 MB` | `5.76 MB` | `2.31 MB (+130.27 KB)` | `2.39 MB (+216.53 KB)` | `186 → 10186 → 186 → 260` | `44 → 2044 → 44 → 44` |
| **Solid + `@loom-ui/solid`** | `2.08 MB` | `3.64 MB` | `2.13 MB (+47.89 KB)` | `2.27 MB (+193.34 KB)` | `181 → 9181 → 181 → 258` | `38 → 38 → 38 → 38` |
| **Bare SolidJS 1.9** | `2.03 MB` | `3.34 MB` | `2.08 MB (+46.08 KB)` | `2.15 MB (+118.04 KB)` | `181 → 9181 → 181 → 258` | `31 → 31 → 31 → 34` |
| **React 19 + Compiler** | `2.70 MB` | `4.46 MB` | `3.03 MB (+341.55 KB)` | `2.95 MB (+256.00 KB)` | `102 → 9102 → 102 → 180` | `182 → 2182 → 182 → 193` |

**Honest Interpretation & Disadvantages:**
- **Tooling-layer cost over bare SolidJS:** Adding `@loom-ui/solid` + `loomSolidPlugin({ dev: false })` adds `+4.05 KB` gzipped JS (`11.13 KB` vs. `7.08 KB`, `1.57x`) and `+305.86 KB` active 1,000-row heap (`3.64 MB` vs. `3.34 MB`) for explicit capability handles, always-on `LOOM_RUNTIME_READONLY_BINDING`, cycle checks, and IME/caret/reset two-way form bindings, while staying within statistical parity (`0.85x–1.07x`) across all 10 paint workloads and inheriting Solid's delegated events (`38 → 38 → 38 → 38` listeners).
- **Huge memory & teardown win over standalone Loom:** Compared to standalone Loom (`5.76 MB` peak heap, `2,044` listeners, `5.50 ms` clear, `305.05 ms` mount/unmount), `solid-loom` reduces active 1,000-row heap by **37%** (`3.64 MB`), eliminates per-row listeners (`38`), clears 1,000 rows **42% faster** (`3.20 ms`), and cuts 30×200 mount/unmount cycling by **9%** (`278.85 ms`).
- **Vs. React 19 + React Compiler:** Both `solid-loom` and standalone Loom ship ~6x smaller JS bundles (`11.13 KB` / `12.05 KB` vs. `69.28 KB` gzipped) and substantially outperform React on cold startup (`0.79x` / `0.69x`), keyed swap (`0.10x` / `0.12x`), and form interactions (`0.84x` / `0.81x`).
- **Caveats:** Single-machine Windows headless Chromium microbenchmarks carry tail noise and V8 GC variance; CDP `JSHeapUsedSize` excludes native Blink DOM/layout/GPU memory; and these workloads do not measure SSR, bundle splitting, routing, or large-app scaling.

---

## Agent-Evaluation Fixtures (`evals/`)

> **Agent-Productivity Hypothesis: UNTESTED.**  
> This repository contains **zero** fabricated coding-agent benchmark results and does not treat the implementing agents' familiarity with Loom as evidence.

`evals/tasks/` provides four self-contained UI engineering fixtures with hidden `reference/` implementations and independent `acceptance.ts` checks verified by `npm run eval` (alongside automated Loom and SolidJS worked debugging workflow tests in `evals/test/debug-workflow.test.ts` and `evals/test/solid-debug-workflow.test.ts`):
1. `01-validated-field` — Numeric draft preservation (`""`, `"-"`, `"."`, `"-."`, `"12."`), live validation, derived total, and native form reset.
2. `02-stale-search-result` — Replacing racy `effect` + `Promise` code with `resource()` abort + monotonic version rejection + disposal safety.
3. `03-leaked-subscription` — Fixing leaked `window` listener, interval, and unowned `effect` inside conditional `<Show>`, verified by exact `getRuntimeStats()` and `getDomRuntimeStats()` return to baseline.
4. `04-list-identity` — Repairing unkeyed list rendering to keyed `<For>` preserving exact `===` DOM identity, active input focus on reorder, and duplicate-key hygiene.

See [`evals/PROTOCOL.md`](./evals/PROTOCOL.md) for the controlled three-arm experimental protocol (`Arm A` baseline framework vs. `Arm B` Loom core only vs. `Arm C` Loom + `@loom-ui/inspect`).

---

## Known Limitations & Next Milestone

- **OS-Level IME Composition Coverage:** Automated happy-dom synthetic `CompositionEvent` tests and Playwright Chromium CDP (`Input.imeSetComposition` / `Input.insertText`) tests verify Loom's JS state machine and Blink's pre-edit path across both standalone Loom and `@loom-ui/solid`, but **cannot** replace real-device manual testing across Windows (Microsoft Pinyin / Japanese IME), macOS (Japanese Romaji / Korean Hangul), Firefox/WebKit, and mobile IMEs.
- **Standalone Loom Per-Row Memory & Client-Only Scope:** Standalone Loom v0.1 allocates per-row `Owner`s and direct DOM listeners (`2,044` listeners, `5.76 MB` heap for 1,000 rows) and has no built-in SSR/hydration runtime (see [`docs/ssr-architecture.md`](./docs/ssr-architecture.md) for the concrete refactor plan).
- **Loom-on-SolidJS Invariant Boundaries:** `@loom-ui/solid` enforces write-in-computed and write-in-effect guards in dev mode across `@loom-ui/solid` handles and catches same-file `createMemo` writes statically (`LOOM_SOLID_WRITE_IN_MEMO`), but **cannot** globally intercept third-party vanilla `solid-js` `createSignal` writes inside arbitrary vanilla effects or override Solid's internal effect flush ordering (see [`docs/solid-tooling.md`](./docs/solid-tooling.md) §5).

---

## Honest Architectural Assessment

### (a) What Was Demonstrated
- **Coherent standalone reactive semantics & inspection:** Push-pull scheduling with always-on write guards, cycle paths, zombie-child-safe `(ownerDepth, creationOrder)` flushing, monotonic `resource()` cancellation, type-checked `Bindable<T>` two-way bindings, 19 versioned (`schemaVersion: "1.0.0"`) Loom diagnostics, and live `loom-inspect` CLI inspection work end-to-end with zero subscription/listener leaks and zero production bleed.
- **Loom's core ideas port cleanly onto SolidJS 1.9 (`@loom-ui/solid` + `@loom-ui/inspect/solid`):** All 10 `LOOM_SOLID_*` static TSX diagnostics (including capability-aware destructuring that lets `Readable<T>`/`Writable<T>` props be destructured safely while warning on plain Solid props), strict `use:bindValue`/`use:bindChecked`/`use:applyRawHtml` directives, monotonic `resource()` cancellation, and live `graph`/`slice`/`explain`/`trace` inspection across **both** `@loom-ui/solid` **and** vanilla `solid-js` (`DEV.hooks`) compose directly ahead of `vite-plugin-solid` with **zero** production dev bleed—verified across 182 Vitest tests and 14 real-Chromium Playwright E2E tests.
- **Empirical 4-way validation:** Layering `@loom-ui/solid` onto SolidJS 1.9 retains Solid's delegated event architecture (`38` constant listeners vs. standalone Loom's `2,044`), cuts active 1,000-row JS heap by **37%** (`3.64 MB` vs. `5.76 MB`), keeps paint latencies statistically tied with bare SolidJS (`0.85x–1.07x`), shrinks gzipped JS (`11.13 KB` vs. `12.05 KB`, `+4.05 KB` over bare SolidJS), and preserves SolidJS's SSR, hydration, and library ecosystem.

### (b) What Remains an Untested Hypothesis
- Whether explicit capability types, versioned static diagnostics, and minimal causal `slice`/`explain` inspection actually improve **coding-agent or human engineering productivity** (completion rate, repair iterations, regression rate, or token efficiency) relative to bare SolidJS or React remains **untested** until an isolated multi-arm study following [`evals/PROTOCOL.md`](./evals/PROTOCOL.md) is run.
- Whether explicit `.get()` and `Readable<T>`/`Writable<T>` capability discipline scales ergonomically across large multi-team SolidJS codebases alongside third-party Solid stores/primitives is also untested.

### (c) Verdict: Tooling Layer on SolidJS vs. Standalone Runtime
The 4-way empirical evidence confirms our architectural conclusion decisively: **porting Loom's ideas as a tooling and capability layer on top of SolidJS 1.9 (`@loom-ui/solid` + `@loom-ui/inspect/solid`) captures the vast majority of Loom's ergonomic, safety, and inspectability benefits at dramatically lower memory (`-37%` peak 1k-row heap), listener (`38` vs. `2,044`), teardown (`-42%` 1k clear), and ecosystem cost than maintaining a separate independent UI runtime.**

Standalone Loom (`@loom-ui/{core,dom,compiler}`) remains valuable strictly as a clean research testbed for scheduler-level invariants that cannot be enforced globally across third-party vanilla SolidJS graphs (always-on production write guards and deterministic `(ownerDepth, creationOrder)` flush ordering). For practical application development and future agent-productivity studies, **`@loom-ui/solid` + `@loom-ui/inspect/solid` on top of SolidJS 1.9 is the clearly stronger path.**

---

## License

[MIT](./LICENSE) © 2026 lemmski
