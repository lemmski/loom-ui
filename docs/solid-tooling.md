# Loom Tooling Layer for SolidJS 1.9 (`@loom-ui/solid` + `@loom-ui/inspect/solid`)

**Packages:** `@loom-ui/solid` (`.`, `./internal`, `./analyzer`, `./vite`), `@loom-ui/inspect/solid`, `@loom-ui/inspect/cli`  
**Schema Version:** `1.0.0` (`LOOM_SCHEMA_VERSION` / `LOOM_INSPECT_SCHEMA_VERSION`)  
**Target Runtime:** `solid-js@1.9.20` + `vite-plugin-solid@2.11.17`

`@loom-ui/solid` ports Loom's distinctive ideas—strict read/write capability handles, explicit two-way form bindings with IME/caret/reset hygiene, monotonic-version `resource()` cancellation, versioned static TSX diagnostics (`LOOM_SOLID_*`), and scriptable live reactive graph inspection (`graph`, minimal `slice`, `explain`, privacy-first `trace`)—**as a lightweight tooling and capability layer on top of real SolidJS 1.9**, without reimplementing Solid's reactive scheduler or replacing `vite-plugin-solid`.

---

## 1. Architecture & Acyclic Dependency Graph

### Why `@loom-ui/solid` Never Replaces `vite-plugin-solid`

SolidJS already ships a mature, tiny, delegated-event JSX-to-DOM compiler (`babel-preset-solid` via `vite-plugin-solid`), full SSR/hydration support, and a large ecosystem. Replacing Solid's compiler or reactive runtime would discard those strengths.

Instead, `@loom-ui/solid` composes strictly **before** `vite-plugin-solid`:

1. **`loomSolidPlugin()` runs with `enforce: "pre"`** to analyze `.tsx`/`.jsx` sources for all 10 `LOOM_SOLID_*` diagnostics.
2. **In development (`command === "serve"`):** `loomSolidPlugin()` optionally injects deterministic dev metadata (`name`, `compilerId`, `location`, `staticDeps`) into `@loom-ui/solid` primitive options with V3 source maps—leaving JSX elements and `solid-js` calls intact for `vite-plugin-solid`—and exposes the `/__loom_inspect` HTTP↔HMR bridge (`loom:inspect:req` / `loom:inspect:res`).
3. **In production (`command === "build"` or `dev: false`):** `loomSolidPlugin()` sets `define: { __LOOM_DEV__: "false" }`, returns `null` from `transform` (**zero** code rewriting or metadata injection), and registers **zero** dev middleware. Bundlers dead-code-eliminate all dev-only runtime guards and native `DEV.hooks` wiring.

### Strict Acyclic Package DAG

```text
@loom-ui/core  (shared capability interfaces, LoomDiagnostic / LoomSolidCompileCode, LoomDevHooks)
   ├── @loom-ui/dom
   ├── @loom-ui/compiler
   ├── @loom-ui/solid (., ./internal, ./analyzer, ./vite)   <-- NEVER depends on @loom-ui/inspect
   └── @loom-ui/inspect (., ./browser, ./solid, ./cli)      <-- depends on core, compiler, solid
```

### Browser-Bundle Purity & Production Stripping

- **Browser-safe entrypoints** (`@loom-ui/solid`, `@loom-ui/solid/internal`, `@loom-ui/inspect`, `@loom-ui/inspect/browser`, `@loom-ui/inspect/solid`) contain **zero** `node:*`, `@babel/*`, `@loom-ui/compiler`, `@loom-ui/solid/analyzer`, or `@loom-ui/solid/vite` runtime imports.
- **`@loom-ui/solid` never imports `@loom-ui/inspect`**. Dev inspection is attached strictly from app dev guards:
  ```ts
  if (import.meta.env.DEV) {
    const { connectSolidViteInspector } = await import("@loom-ui/inspect/solid");
    connectSolidViteInspector({ hot: import.meta.hot });
  }
  ```
- **Always-on safety guards vs. dev-only guards:**
  - **Always active (dev & prod):** `LOOM_RUNTIME_READONLY_BINDING` in `bindValue`/`bindChecked`, direct/mutual `LOOM_RUNTIME_CYCLE` (re-entrant `evaluating` guard in `computed()`), `LOOM_RUNTIME_DISPOSED_OWNER` (on `effect`, `createRoot`, and `resource`), branded `rawHtml` runtime check in `applyRawHtml`, `resource()` `AbortController` + monotonic `requestId` + disposal guard, and `bindValue`/`bindChecked` IME/caret/reset synchronization.
  - **Dev-only (dead-code-eliminated when `__LOOM_DEV__ === false`):** `LOOM_RUNTIME_WRITE_IN_COMPUTED`, `LOOM_RUNTIME_WRITE_IN_EFFECT`, dynamic transitive Solid-memo cycle walking (`findUpstreamCycleInSolidMemo`), `LOOM_RUNTIME_ASYNC_BATCH`, `LOOM_RUNTIME_NO_OWNER`, `onCleanup` `LOOM_RUNTIME_DISPOSED_OWNER`, `setSolidDevHooks`, and `installSolidNativeHooks`.

---

## 2. Verified Public API Reference

### 2.1 `@loom-ui/solid` (Browser-Safe Runtime, Capabilities, Resource & Bindings)

All reactive primitives delegate directly to `solid-js@1.9.20` (`createSignal`, `createMemo`, `createEffect`, `batch`, `createRoot`, `onCleanup`, `getOwner`, `runWithOwner`, `untrack`) with `Object.is` default equality and safe function-value handling.

#### Reactive Primitives & Capability Hierarchy

```ts
export interface SolidDevMeta {
  name?: string;
  compilerId?: string;
  location?: SourceLocation;
  staticDeps?: readonly string[];
}

export interface SolidSignalOptions<T> extends SignalOptions<T>, SolidDevMeta {}
export interface SolidComputedOptions<T> extends ComputedOptions<T>, SolidDevMeta {}
export interface SolidEffectOptions extends EffectOptions, SolidDevMeta {}
export interface SolidRootOptions extends RootOptions, SolidDevMeta {}
export interface SolidBindingOptions<T> extends BindingOptions<T>, SolidDevMeta {}
export interface SolidResourceOptions<T> extends ResourceOptions<T>, SolidDevMeta {}

export function signal<T>(initialValue: T, options?: SolidSignalOptions<T>): Writable<T>;
export function computed<T>(fn: () => T, options?: SolidComputedOptions<T>): Computed<T>;
export function effect(fn: () => void | DisposeFn, options?: SolidEffectOptions): DisposeFn;
export function batch<T>(fn: () => T): T;
export function createRoot<T>(fn: (dispose: DisposeFn) => T, options?: SolidRootOptions): T;
export function onCleanup(fn: DisposeFn): void;
export function getOwner(): Owner | null;
export function runWithOwner<T>(owner: Owner | null, fn: () => T): T;
export function untrack<T>(fn: () => T): T;

export function readonly<T>(source: Readable<T>): ReadonlySignal<T>;
export function binding<T>(options: SolidBindingOptions<T>): Binding<T>;

// Seamless interop with existing vanilla SolidJS primitives:
export function fromSolidSignal<T>(pair: Signal<T>, options?: SolidSignalOptions<T>): Writable<T>;
export function fromSolidAccessor<T>(accessor: Accessor<T>, options?: SolidDevMeta): ReadonlySignal<T>;

// Runtime capability predicates:
export function isReadable(value: unknown): value is Readable<unknown>;
export function isWritable(value: unknown): value is Writable<unknown>;
export function isBindable(value: unknown): value is Bindable<unknown>;
```

`Computed<T>` and `ReadonlySignal<T>` intentionally omit `.set()` / `.update()` and fail TypeScript compilation whenever passed to `Writable<T>` or `Bindable<T>` targets.

#### Async `resource()`

```ts
export function resource<TSource, TData>(
  source: () => TSource | null | undefined | false,
  fetcher: (source: TSource, ctx: ResourceFetcherContext) => Promise<TData>,
  options?: SolidResourceOptions<TData>
): Resource<TData>;
```

Built directly on SolidJS primitives, providing:
- Explicit states: `"idle" | "pending" | "success" | "error"` exposed as read-only signals (`res.state`, `res.status`, `res.data`, `res.error`, `res.loading`, `res.requestId`).
- `retainPreviousData` (default `true`) and optional `initialData`.
- `AbortController` cancellation **plus** an independent monotonic `requestId` guard that rejects both stale success resolutions and stale error rejections.
- Owner disposal guard preventing post-unmount state commits and fresh `batch()` commits on async completion (never holding a batch open across `await`).

#### Explicit Two-Way Form Bindings & Branded `rawHtml`

`@loom-ui/solid` augments `solid-js`'s `JSX.Directives` module interface:

```ts
declare module "solid-js" {
  namespace JSX {
    interface Directives {
      bindValue: Bindable<string>;
      bindChecked: Bindable<boolean>;
      applyRawHtml: RawHtmlValue | null | undefined;
    }
  }
}
```

Each directive also supports curried `ref={...}` and direct element calls:

```ts
export type BindValueElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

export function bindValue(target: Bindable<string>, meta?: SolidDevMeta): (el: BindValueElement) => void;
export function bindValue(
  el: BindValueElement,
  target: Bindable<string> | Accessor<Bindable<string>>,
  meta?: SolidDevMeta
): void;

export function bindChecked(target: Bindable<boolean>, meta?: SolidDevMeta): (el: HTMLInputElement) => void;
export function bindChecked(
  el: HTMLInputElement,
  target: Bindable<boolean> | Accessor<Bindable<boolean>>,
  meta?: SolidDevMeta
): void;

export interface RawHtmlValue { readonly html: string; /* private symbol brand */ }
export type RawHtmlInput = RawHtmlValue | null | undefined | Accessor<RawHtmlValue | null | undefined>;

export function rawHtml(html: string): RawHtmlValue;
export function isRawHtmlValue(value: unknown): value is RawHtmlValue;
export function applyRawHtml(value: RawHtmlInput, meta?: SolidDevMeta): (el: Element) => void;
export function applyRawHtml(el: Element, value: RawHtmlInput, meta?: SolidDevMeta): void;
```

Two-way binding behavior matches Loom's full form contract:
- Always-on `LOOM_RUNTIME_READONLY_BINDING` guard rejecting `Computed`/`ReadonlySignal`/plain values at runtime (and `TS2322` at compile time).
- Asymmetric model→DOM `effect` + batched DOM→model event writes (`input`, plus `change` for `<select>` and checkboxes) with redundant-write suppression.
- Focused caret/selection clamping on normalizing `binding({ get, set })` adapters.
- IME composition state machine handling both `compositionend -> input` and `input -> compositionend` browser orderings while deferring external overwrites mid-composition.
- Coalesced native `<button type="reset">` and programmatic `form.reset()` synchronization (including the Blink post-default-action fallback).

### 2.2 `@loom-ui/solid/analyzer` (Node Static Analyzer)

```ts
export interface AnalyzeSolidOptions {
  filename: string;
  rootDir?: string;
  instrument?: boolean;  // default: false (returns original source untouched, map: null)
  sourceMaps?: boolean;  // default: true when instrument: true mutates code
}

export interface SolidAnalyzedNodeRecord {
  compilerId: string;
  kind: "signal" | "computed" | "effect" | "resource" | "binding" | "bindValue" | "bindChecked" | "memo" | "component";
  enclosingSymbol: string;
  target?: string;
  location: SourceLocation;
  staticDeps: string[];
}

export interface SolidAnalyzeResult {
  code: string;
  map: RawSourceMap | null;
  diagnostics: LoomDiagnostic[];
  bindings: SolidAnalyzedNodeRecord[];
}

export function analyzeSolidSource(source: string, options: AnalyzeSolidOptions): SolidAnalyzeResult;
export function formatSolidDiagnostic(diag: LoomDiagnostic): string;
export function toPosixRelativePath(filename: string, rootDir?: string): string;
```

### 2.3 `@loom-ui/solid/vite` (Vite Plugin & Dev Inspect Bridge)

```ts
export interface LoomSolidVitePluginOptions {
  dev?: boolean;              // defaults to Vite command === "serve"
  sourceMaps?: boolean;       // default: true
  include?: RegExp;           // default: /\.[jt]sx$/
  exclude?: RegExp;           // default: /node_modules/
  rootDir?: string;           // defaults to Vite config.root
  failOnError?: boolean;      // default: true
  inspectTimeoutMs?: number;  // default: 5000
  inspectBridge?: boolean;    // default: true (always disabled in build or dev: false)
}

export function loomSolidPlugin(options?: LoomSolidVitePluginOptions): Plugin;
export function createLoomSolidInspectBridge(
  ws: SolidInspectWsLike,
  options?: { timeoutMs?: number }
): LoomSolidInspectBridgeHandle;
```

**Recommended `vite.config.ts`:**

```ts
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { loomSolidPlugin } from "@loom-ui/solid/vite";

export default defineConfig({
  plugins: [loomSolidPlugin(), solid()],
});
```

### 2.4 `@loom-ui/inspect/solid` (Browser-Safe Live SolidJS Inspector)

```ts
export function attachSolidInspector(options?: InspectorOptions): LoomInspector;
export function connectSolidViteInspector(options?: ConnectViteInspectorOptions): LoomInspector;
export const VITE_INSPECT_REQ_EVENT = "loom:inspect:req";
export const VITE_INSPECT_RES_EVENT = "loom:inspect:res";
```

`attachSolidInspector` wires `LoomInspector` to `@loom-ui/solid/internal` (`setSolidDevHooks`, `installSolidNativeHooks`, `onSolidDiagnostic`, `getSolidRuntimeStats`), capturing **both** `@loom-ui/solid` wrappers **and** vanilla `solid-js` (`createSignal`, `createMemo`, `createEffect`, `createRenderEffect`, `createRoot`) via SolidJS 1.9's native `DEV.hooks`—with privacy-by-default (`captureValues: false`), bounded ring-buffer traces (`maxTraceEvents: 500`), and `globalThis.__LOOM_INSPECT__` exposure (`exposeGlobal !== false`).

### 2.5 `loom-inspect` CLI (`@loom-ui/inspect/cli`)

```bash
# Offline static checking (defaults to --framework loom for 100% backwards compatibility)
loom-inspect check <paths...> [--framework loom|solid|auto] [--json] [--root <dir>]

# Live dev-server inspection (works identically against Loom or SolidJS Vite dev servers!)
loom-inspect live --server http://127.0.0.1:4174 status [--json]
loom-inspect live --server http://127.0.0.1:4174 graph [--include-disposed] [--json]
loom-inspect live --server http://127.0.0.1:4174 slice --node <id> [--direction upstream|downstream|both] [--depth <N>] [--json]
loom-inspect live --server http://127.0.0.1:4174 explain --node <id> [--event <seq>] [--json]
loom-inspect live --server http://127.0.0.1:4174 trace [--limit <N>] [--since <seq>] [--json]
loom-inspect live --server http://127.0.0.1:4174 diagnostics [--json]
```

- `--framework solid` runs `analyzeSolidSource` across all discovered `.ts`/`.tsx`/`.jsx` files.
- `--framework auto` inspects each file's imports (`solid-js` or `@loom-ui/solid` → SolidJS analyzer; otherwise Loom compiler), allowing mixed monorepos to check both frameworks in a single command.
- `StaticCheckReport` preserves `schemaVersion: "1.0.0"` and includes optional `framework?: "loom" | "solid" | "auto"`.

---

## 3. All 10 `LOOM_SOLID_*` Static Diagnostic Codes

Every diagnostic carries `schemaVersion: "1.0.0"`, `phase: "compile"`, exact 1-based `SourceLocation`, `relatedIds`, and an actionable `suggestion`:

| Code | Severity | Concrete Trigger | Repair Pattern |
|---|---|---|---|
| `LOOM_SOLID_PARSE_ERROR` | `error` | TypeScript/TSX syntax error in `@babel/parser`. | Fix syntax at the reported `file:line:column`. |
| `LOOM_SOLID_DESTRUCTURED_PROPS` | `warning` | PascalCase component destructures plain Solid props in parameters (`function Card({ title }: Props)`) or top-level body (`const { title } = props`), or uses rest spread (`{ ...rest }`). **Smart capability exemption:** does **not** warn when the prop's TS type (inline or same-file `interface`/`type`/`extends`/`Component<Props>`) is a Loom capability handle (`Readable<T>`, `ReadonlySignal<T>`, `Writable<T>`, `Binding<T>`, `Bindable<T>`, `Computed<T>`, `Resource<T>`, `Accessor<T>`, `Setter<T>`) or callback (`(...) => ...`). | Access plain Solid props via `props.title` inside JSX/memos/effects, use `splitProps(props, [...])` for rest props, **or** pass explicit Loom capability handles (`Readable<T>` / `Writable<T>`) to make destructuring reactivity-safe. |
| `LOOM_SOLID_TOP_LEVEL_READ` | `warning` | Calling a local/module signal or memo getter (`count()`, `doubled()`, `props.count()` typed `Accessor<T>`) or zero-arg `.get()` (`count.get()`, `props.count.get()`) directly at component top level outside JSX, `createMemo`/`computed`, `createEffect`/`createRenderEffect`/`effect`, `resource`, or nested callbacks. | Move the read inside JSX, `createMemo()`/`computed()`, or `createEffect()`/`effect()`, or wrap intentionally static snapshots in `untrack(() => ...)` / `.peek()`. |
| `LOOM_SOLID_RAW_HTML_FORBIDDEN` | `error` | `innerHTML`, `outerHTML`, `dangerouslySetInnerHTML`, `prop:innerHTML`, `attr:outerHTML`, etc. on JSX elements. | Use escaped text interpolation `{text}`, or opt in explicitly with branded `rawHtml(trustedHtml)` + `use:applyRawHtml={rawHtml(...)}`. |
| `LOOM_SOLID_ARRAY_MAP_IN_JSX` | `warning` | Calling `.map(...)` inside a JSX expression container with a callback returning JSX (`{items().map((x) => <li>{x}</li>)}`). Non-JSX `.map()` (e.g. `classes().map(...).join(" ")`) is allowed. | Replace `.map(...)` with Solid's `<For each={...}>` (keyed objects) or `<Index each={...}>` (primitives) to preserve DOM node identity and input focus. |
| `LOOM_SOLID_WRITE_IN_MEMO` | `error` | Calling a tracked Solid signal setter (`setX(...)`) or Loom `.set(...)`/`.update(...)` synchronously inside `createMemo(...)` or `computed(...)` (including inside synchronous `batch()`/`untrack()`, but allowing deferred nested callbacks). | Keep derivations pure; perform state writes in event handlers, actions, or `createEffect()`/`effect()`. |
| `LOOM_SOLID_ASYNC_EFFECT` | `warning` | Passing an `async` function (inline or locally bound) directly to `createEffect(...)`, `createRenderEffect(...)`, `createComputed(...)`, or `effect(...)`. | Replace with `resource(source, fetcher)` from `@loom-ui/solid` for automatic `AbortController` cancellation and stale-response rejection. |
| `LOOM_SOLID_INVALID_BINDING_TARGET` | `error` | Applying `use:bindValue` / `bindValue` / `ref={bindValue(...)}` to an element other than `<input>`, `<textarea>`, or `<select>`; or `use:bindChecked` / `bindChecked` / `ref={bindChecked(...)}` to an element other than `<input>`. | Apply `bindValue` only to `<input>`/`<textarea>`/`<select>` and `bindChecked` only to `<input type="checkbox">`. |
| `LOOM_SOLID_CONFLICTING_BINDING` | `error` | Combining `use:bindValue`/`bindValue` with `value`/`prop:value`/`attr:value` (or `use:bindChecked`/`bindChecked` with `checked`/`prop:checked`/`attr:checked`) on the same element in either order. | Remove the conflicting one-way `value`/`checked` attribute; two-way bindings synchronize the property automatically. |
| `LOOM_SOLID_NON_WRITABLE_BINDING` | `error` | Passing a literal, template literal, function/arrow, binary/unary/conditional/logical expression, `.get()`/`.peek()`/signal getter call, or identifier/typed prop known to come from `createMemo()`, `computed()`, `readonly()`, `fromSolidAccessor()`, `createSignal()` getter, or `resource()` to `use:bindValue` / `use:bindChecked` / `bindValue(...)` / `bindChecked(...)`. | Pass a `Writable<T>` (`signal(...)` or `fromSolidSignal([get, set])`) or an explicit `binding({ get, set })` adapter. |

### How Capability Handles Resolve SolidJS's Props-Destructuring Footgun

In bare SolidJS, destructuring `function Card({ title, count }: Props)` eagerly invokes Solid's prop getters during the single component setup pass, silently breaking reactivity. With `@loom-ui/solid`, passing explicit capability handles makes reactivity part of the value's type rather than an implicit getter on `props`:

```tsx
import type { Readable, Writable } from "@loom-ui/solid";

interface CardProps {
  title: Readable<string>;   // safe to destructure: reactive reads happen at title.get()
  draft: Writable<string>;   // safe to destructure: writable handle passed to use:bindValue={draft}
  onSave: () => void;        // safe to destructure: callback
  rawSubtitle: string;       // NOT a handle -> LOOM_SOLID_DESTRUCTURED_PROPS warning if destructured!
}
```

Destructuring `{ title, draft, onSave }` produces **zero** `LOOM_SOLID_DESTRUCTURED_PROPS` warnings and preserves full fine-grained reactivity; destructuring `{ rawSubtitle }` immediately warns with the exact prop name and line/column.

### Runtime Diagnostics Emitted by `@loom-ui/solid`

`@loom-ui/solid` reuses Loom's exact `LOOM_RUNTIME_*` diagnostic codes (`phase: "runtime"`):
- **Always active (dev & prod):** `LOOM_RUNTIME_READONLY_BINDING` (thrown by `bindValue`/`bindChecked` on non-bindable targets), direct/mutual `LOOM_RUNTIME_CYCLE` (with `details.cyclePath` via the re-entrant `evaluating` guard in `computed()`), and `LOOM_RUNTIME_DISPOSED_OWNER` warnings on `effect`, `createRoot`, and `resource`.
- **Dev-only (stripped when `__LOOM_DEV__ === false`):** `LOOM_RUNTIME_WRITE_IN_COMPUTED`, `LOOM_RUNTIME_WRITE_IN_EFFECT` (effect body and cleanup), dynamic transitive Solid-memo cycle walking (`findUpstreamCycleInSolidMemo`), `LOOM_RUNTIME_ASYNC_BATCH` (warning), `LOOM_RUNTIME_NO_OWNER` (warning), and `onCleanup` `LOOM_RUNTIME_DISPOSED_OWNER` (warning).

---

## 4. Worked SolidJS Debugging Workflow (Test-Verified)

This workflow is verified end-to-end by [`evals/test/solid-debug-workflow.test.ts`](../evals/test/solid-debug-workflow.test.ts) (executed by `npm run eval`).

### Step 1 — Catch 6 SolidJS Defects Offline (`loom-inspect check --framework auto --json`)

Given `BuggyOrderPanel.tsx` containing a destructured plain prop `title: string` (alongside safe `currency: Readable<string>` and `onNotify: () => void`), a top-level `discount()` read, a synchronous `auditCount.update(...)` write inside `createMemo`, a non-writable `computed` passed to `use:bindValue={totalLabel}`, an array `.map(...)` in JSX, and `createEffect(async () => ...)`:

```bash
loom-inspect check src/BuggyOrderPanel.tsx --framework auto --root . --json
```

`--framework auto` detects `"solid-js"` / `"@loom-ui/solid"` imports, runs `analyzeSolidSource`, exits with code `1`, and reports `summary: { errors: 2, warnings: 4, info: 0 }`:

```json
{
  "schemaVersion": "1.0.0",
  "command": "check",
  "framework": "auto",
  "filesChecked": 1,
  "summary": { "errors": 2, "warnings": 4, "info": 0 },
  "diagnostics": [
    {
      "schemaVersion": "1.0.0",
      "code": "LOOM_SOLID_DESTRUCTURED_PROPS",
      "severity": "warning",
      "phase": "compile",
      "message": "Component 'BuggyOrderPanel' destructures reactive Solid prop(s) 'title', which reads them once and breaks reactivity.",
      "location": { "file": "src/BuggyOrderPanel.tsx", "line": 10, "column": 33 }
    },
    { "code": "LOOM_SOLID_TOP_LEVEL_READ", "severity": "warning", "location": { "file": "src/BuggyOrderPanel.tsx", "line": 16, "column": 27 } },
    { "code": "LOOM_SOLID_WRITE_IN_MEMO", "severity": "error", "location": { "file": "src/BuggyOrderPanel.tsx", "line": 20, "column": 5 } },
    { "code": "LOOM_SOLID_ASYNC_EFFECT", "severity": "warning", "location": { "file": "src/BuggyOrderPanel.tsx", "line": 28, "column": 16 } },
    { "code": "LOOM_SOLID_NON_WRITABLE_BINDING", "severity": "error", "location": { "file": "src/BuggyOrderPanel.tsx", "line": 35, "column": 14 } },
    { "code": "LOOM_SOLID_ARRAY_MAP_IN_JSX", "severity": "warning", "location": { "file": "src/BuggyOrderPanel.tsx", "line": 38, "column": 10 } }
  ]
}
```

Notice that `LOOM_SOLID_DESTRUCTURED_PROPS` flags **only** `title`—it intentionally does **not** flag `currency: Readable<string>` or `onNotify: () => void`.

### Step 2 — Capture Runtime Invariant Violations Live

When buggy code bypasses static checks (or TypeScript via `as any`), `attachSolidInspector()` records structured `LOOM_RUNTIME_WRITE_IN_COMPUTED` and `LOOM_RUNTIME_READONLY_BINDING` diagnostics in `inspector.diagnostics()`.

### Step 3 — Repair & Verify Static + Live Causal Traces Across Mixed SolidJS + `@loom-ui/solid`

After converting `title` to `Readable<string>`, removing the memo write, moving reads inside `createMemo`/`computed`/JSX, binding `use:bindValue={couponDraft}` to a `Writable<string>`, replacing `.map(...)` with `<For>`, and replacing `createEffect(async ...)` with `resource(...)`:

1. `loom-inspect check src/FixedOrderPanel.tsx --framework auto --json` exits `0` with `{ errors: 0, warnings: 0, info: 0 }`, `diagnostics: []`, and deterministic `compilerId`s (`c:src/FixedOrderPanel.tsx:FixedOrderPanel:computed:0`, `staticDeps: ["currency", "finalTotal"]`).
2. Live `attachSolidInspector({ captureValues: false })` observes a mixed graph where a vanilla `solid-js` `createSignal("vanillaSubtotal")` feeds a `@loom-ui/solid` `computed("finalTotal")` → `effect("totalEffect")`, while a `@loom-ui/solid` `signal("discountPercent")` feeds a vanilla `solid-js` `createMemo("discountTier")` → `createEffect("tierEffect")`:
   - Writing `discountPercent.set(15)` (10% → 15%): `explain({ node: "discountTier" })` reports `origin: { kind: "signal-write", nodeName: "discountPercent" }` and step `outcome: "unchanged-cutoff"` (early cutoff prevents `tierEffect` from re-running).
   - Writing `discountPercent.set(30)` (15% → 30%): `slice({ node: "tierEffect", direction: "upstream", depth: 2 })` returns **only** `["discountPercent", "discountTier", "tierEffect"]`—excluding the unrelated `unrelatedBanner` / `unrelatedBannerEffect` cluster.
   - Writing `setVanillaSubtotal(250)` (vanilla Solid setter): `explain({ node: "totalEffect" })` traces cleanly across the vanilla-to-Loom boundary (`origin.nodeName === "vanillaSubtotal"` → `finalTotal` → `totalEffect`).
   - Privacy check: `captureValues: false` ensures neither secret coupon values (`"VIP-SECRET-COUPON-999"`) nor `"VIP"` appear anywhere in `graph`, `slice`, `explain`, or `trace`.

---

## 5. Honest Capability & Invariant Matrix

Comparing **Standalone Loom** (`@loom-ui/core` + `@loom-ui/dom` + `@loom-ui/compiler`), **Loom-on-SolidJS** (`@loom-ui/solid` + `loomSolidPlugin` + `vite-plugin-solid`), and **Bare SolidJS 1.9**:

| Dimension | Standalone Loom (`@loom-ui/*`) | Loom-on-SolidJS (`@loom-ui/solid`) | Bare SolidJS `1.9.20` |
|---|---|---|---|
| **Reactive engine & scheduler** | Custom push-pull graph (`@loom-ui/core`) | Delegates directly to `solid-js@1.9.20` | `solid-js@1.9.20` |
| **JSX-to-DOM compiler** | `@loom-ui/compiler` (custom template hoisting) | Solid's `vite-plugin-solid` (untouched!) | `vite-plugin-solid` |
| **DOM event model** | Direct per-element listeners | Solid's delegated events (plus direct listeners only on `bindValue`/`bindChecked` inputs) | Solid's delegated events |
| **Capability types (`Readable` vs. `Writable`/`Binding`, non-writable `Computed`)** | Built-in across all primitives | Full parity (`signal`, `computed`, `readonly`, `binding`, `fromSolidSignal`, `fromSolidAccessor`, strict `JSX.Directives`) | `[Accessor, Setter]` tuples (no `Bindable<T>` directive enforcement) |
| **Props destructuring footgun** | Avoided by passing explicit capability handles | Capability-aware `LOOM_SOLID_DESTRUCTURED_PROPS` warns on plain props while allowing destructured `Readable`/`Writable`/`Binding` handles | Silent reactivity loss unless caught by external ESLint plugins |
| **Static TSX safety diagnostics** | 9 `LOOM_COMPILE_*` codes (`schemaVersion: "1.0.0"`) | 10 `LOOM_SOLID_*` codes (`schemaVersion: "1.0.0"`) via Vite plugin & `loom-inspect check --framework solid\|auto` | None built-in (optional `eslint-plugin-solid`) |
| **Write-in-computed & write-in-effect guards** | **Global & always-on** (dev & prod) | **Dev-only on `@loom-ui/solid` handles** + static `LOOM_SOLID_WRITE_IN_MEMO` on `createMemo`/`computed`. **Honest limit:** cannot globally intercept raw third-party vanilla `createSignal` writes inside arbitrary vanilla `createEffect`/`createMemo` calls | Permitted at runtime (no built-in write guard) |
| **Flush ordering & zombie-child semantics** | Explicit `(ownerDepth, creationOrder)` flush order | SolidJS's native scheduler (glitch-free topological updates; `createEffect` deferred until `createRoot` exits). **Honest limit:** cannot impose custom flush order across arbitrary vanilla Solid graphs | SolidJS's native scheduler |
| **Two-way form bindings (IME, caret clamp, native/programmatic reset, read-only reject)** | `bindValue` / `bindChecked` built-in | Full parity (`use:bindValue`, `use:bindChecked`, curried `ref={...}`, always-on `LOOM_RUNTIME_READONLY_BINDING`) | Manual `value` + `onInput` + custom IME/reset code |
| **Explicit XSS opt-in (`rawHtml`)** | `rawHtml={rawHtml(str)}` + `LOOM_COMPILE_RAW_HTML_FORBIDDEN` | `use:applyRawHtml={rawHtml(str)}` + `LOOM_SOLID_RAW_HTML_FORBIDDEN` | Unbranded `innerHTML` attribute allowed |
| **Async `resource()` cancellation** | `AbortController` + monotonic `requestId` + stale-error rejection + disposal guard | Full parity backed by Solid signals/effects | `createResource` (no built-in `AbortController` or stale-error rejection contract) |
| **Live inspection (`graph`/`slice`/`explain`/`trace` + `/__loom_inspect` CLI)** | `@loom-ui/inspect/browser` + `loomPlugin()` | `@loom-ui/inspect/solid` + `loomSolidPlugin()` — captures **both** `@loom-ui/solid` **and** vanilla `solid-js` via `DEV.hooks` (dev-only, stripped in prod) | Solid Devtools (browser extension; no versioned CLI `slice`/`explain` HTTP bridge) |
| **SSR, streaming, hydration & ecosystem** | Client-only v0.1 (no SSR/router/UI ecosystem) | **Preserved 100%** — compatible with `solid-js` SSR/hydration, SolidStart, `@solidjs/router`, and existing Solid libraries | Full mature ecosystem |

### Key Takeaways on What Transfers vs. What Does Not

1. **Transfers cleanly with near-zero runtime cost:**
   - Static TSX analysis (`LOOM_SOLID_*` in `loomSolidPlugin` and `loom-inspect check --framework solid|auto`) has **zero** production runtime cost.
   - Capability typing (`Readable<T>`, `Writable<T>`, `Binding<T>`, non-writable `Computed<T>`, strict `JSX.Directives`) is largely compile-time, with only tiny runtime wrappers and always-on `LOOM_RUNTIME_READONLY_BINDING` / `rawHtml` brand checks.
   - Live inspection (`@loom-ui/inspect/solid` + `DEV.hooks` + `/__loom_inspect`) strips completely in production when guarded by `import.meta.env.DEV` and `__LOOM_DEV__: false`.
   - `resource()` and `bindValue`/`bindChecked` drop cleanly onto SolidJS while keeping Solid's delegated DOM compilation and ecosystem intact.
2. **Cannot be enforced globally on top of Solid's scheduler:**
   - Arbitrary third-party vanilla `createSignal` setters called inside vanilla `createEffect` or `createMemo` bypass `@loom-ui/solid`'s JS write guards (though static `LOOM_SOLID_WRITE_IN_MEMO` catches same-file `createMemo` writes at build/check time).
   - Solid's internal effect scheduling and flush order remain governed by `solid-js`, not Loom's `(ownerDepth, creationOrder)` queue.

---

## 6. 4-Way Production Benchmark Results (Loom vs. SolidJS + `@loom-ui/solid` vs. Bare SolidJS vs. React 19 + Compiler)

Measured on Windows 10/11 x64 (`AMD Ryzen 7 5800X3D`, `63.9 GB RAM`, Node `v24.3.0`, Playwright Chromium `159.0.8154.6`, Vite `8.4.0`, generated `2026-12-05T11:19:55.442Z`; full distributions in [`benchmarks/RESULTS.md`](../benchmarks/RESULTS.md) and [`benchmarks/results/latest.json`](../benchmarks/results/latest.json)):

- **Verified fair production builds:**
  - `solid-loom` (`SolidJS 1.9.20 + @loom-ui/solid@0.1.0 + loomSolidPlugin({ dev: false }) + vite-plugin-solid@2.11.17`): `index-B-qaAn0Q.js` verified stripped (`0` forbidden dev/inspect tokens across `@loom-ui/inspect`, `__LOOM_INSPECT__`, `installSolidNativeHooks`, `LOOM_RUNTIME_WRITE_IN_COMPUTED`, `LOOM_RUNTIME_WRITE_IN_EFFECT`, `compilerId:`, `c:apps/`, `c:src/`).
  - Standalone `loom` (`index-CpC3DQE0.js`): `0` forbidden dev tokens; `react` (`index-BN_3XKt6.js`): React Compiler active (`125` memo cache slot assignments); `solid` (`index-BVDVuzSL.js`).
  - **Structural verification:** 9/9 pre-timing DOM assertions passed identically across all 4 frameworks (`crossFrameworkOutputIdentical: true`, exact `===` DOM identity preserved).

### Production Bundle Sizes (4-Way)

| Framework | JS (raw) | JS (gzip) | Δ JS gzip vs. Bare SolidJS | CSS (gzip) | Total (gzip) |
|---|---:|---:|---:|---:|---:|
| **Bare SolidJS `1.9.20`** (`solid`) | `17.71 KB` | `7.08 KB` | baseline | `0.61 KB` | `7.69 KB` |
| **SolidJS + `@loom-ui/solid`** (`solid-loom`) | `29.34 KB` | `11.13 KB` | `+4.05 KB (1.57x)` | `0.61 KB` | `11.74 KB` |
| **Standalone Loom `0.1.0`** (`loom`) | `34.53 KB` | `12.05 KB` | `+4.97 KB (1.70x)` | `0.61 KB` | `12.66 KB` |
| **React `19.3.1` + Compiler** (`react`) | `222.45 KB` | `69.28 KB` | `+62.20 KB (9.79x)` | `0.61 KB` | `69.89 KB` |

### Completed Browser Paint Latencies (Median / p90)

| Workload | Standalone Loom | Solid + `@loom-ui/solid` | Bare SolidJS 1.9 | React 19 + Compiler | `solid-loom / solid` | `solid-loom / loom` | `solid-loom / react` |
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

### Retained Memory & Listener Checkpoints (Chromium CDP)

| Framework | Baseline Heap | After 1,000 Mount | After 1,000 Clear (Δ vs. base) | After 30×200 Cycles (Δ vs. base) | DOM Nodes (base → 1k → clear → 30×) | Listeners (base → 1k → clear → 30×) |
|---|---:|---:|---:|---:|---:|---:|
| **Standalone Loom** | `2.18 MB` | `5.76 MB` | `2.31 MB (+130.27 KB)` | `2.39 MB (+216.53 KB)` | `186 → 10186 → 186 → 260` | `44 → 2044 → 44 → 44` |
| **Solid + `@loom-ui/solid`** | `2.08 MB` | `3.64 MB` | `2.13 MB (+47.89 KB)` | `2.27 MB (+193.34 KB)` | `181 → 9181 → 181 → 258` | `38 → 38 → 38 → 38` |
| **Bare SolidJS 1.9** | `2.03 MB` | `3.34 MB` | `2.08 MB (+46.08 KB)` | `2.15 MB (+118.04 KB)` | `181 → 9181 → 181 → 258` | `31 → 31 → 31 → 34` |
| **React 19 + Compiler** | `2.70 MB` | `4.46 MB` | `3.03 MB (+341.55 KB)` | `2.95 MB (+256.00 KB)` | `102 → 9102 → 102 → 180` | `182 → 2182 → 182 → 193` |

**Empirical Verdict of the Tooling-Layer Port:**
- Porting Loom's capabilities and inspection tooling onto SolidJS 1.9 (`solid-loom`) cuts active 1,000-row JS heap by **37%** vs. standalone Loom (`3.64 MB` vs. `5.76 MB`, within `+305.86 KB` of bare SolidJS), eliminates standalone Loom's per-row listener explosion (`38` constant delegated listeners vs. `2,044`), speeds up 1,000-row clear by **42%** (`3.20 ms` vs. `5.50 ms`), stays within statistical tie range (`0.85x–1.07x`) of bare SolidJS across all 10 paint workloads, and shrinks gzipped JS below standalone Loom (`11.13 KB` vs. `12.05 KB`, `+4.05 KB` above bare SolidJS for the capability/IME/form-reset layer)—while keeping SolidJS's entire SSR, hydration, and library ecosystem intact.

