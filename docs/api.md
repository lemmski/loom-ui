# Loom Public API & TSX Reference

**Packages:** `@loom-ui/core`, `@loom-ui/dom`, `@loom-ui/compiler`, `@loom-ui/inspect` (`v0.1.0`)  
**Diagnostic Schema Version:** `1.0.0`  
**Authoritative Semantics:** [semantics.md](./semantics.md)

This reference documents the exact implemented public APIs across all four Loom packages.

---

## 1. `@loom-ui/core`

Fine-grained, push-pull reactive primitives, scope ownership, explicit read/write capabilities, async `resource()`, and structured runtime errors. Zero runtime dependencies.

### 1.1 Capability Types & Guards

```ts
export type DisposeFn = () => void;
export type EqualityFn<T> = (prev: T, next: T) => boolean;

export interface Owner {
  readonly id: string;
  readonly disposed: boolean;
  readonly depth: number;
}

export interface Readable<T> {
  get(): T;
  peek(): T;
}

export interface ReadonlySignal<T> extends Readable<T> {
  readonly set?: never;
  readonly update?: never;
}

export interface Writable<T> extends Readable<T> {
  set(next: T): void;
  update(fn: (prev: T) => T): void;
}

export interface Binding<T> extends Writable<T> {
  readonly kind: "binding";
}

export type Bindable<T> = Writable<T> | Binding<T>;
export type Computed<T> = ReadonlySignal<T>;

export function isReadable(value: unknown): value is Readable<unknown>;
export function isWritable(value: unknown): value is Writable<unknown>;
export function isBindable(value: unknown): value is Bindable<unknown>;
```

- `Computed<T>` and `ReadonlySignal<T>` do **not** satisfy `Writable<T>` or `Bindable<T>` at compile time or runtime (`"set" in c === false`, `"update" in c === false`).
- Plain JS objects, arrays, `Map`, and `Set` inside signals are **never** wrapped in deep proxies.

### 1.2 Reactive Primitives & Ownership

```ts
export interface SignalOptions<T> {
  equals?: EqualityFn<T>; // default: Object.is
  name?: string;
}

export interface ComputedOptions<T> {
  equals?: EqualityFn<T>; // default: Object.is
  name?: string;
}

export interface EffectOptions {
  name?: string;
}

export interface RootOptions {
  name?: string;
}

export interface BindingOptions<T> {
  get: () => T;
  set: (next: T) => void;
  peek?: () => T; // default: () => untrack(options.get)
  name?: string;
}

export function signal<T>(initialValue: T, options?: SignalOptions<T>): Writable<T>;
export function computed<T>(fn: () => T, options?: ComputedOptions<T>): Computed<T>;
export function effect(fn: () => void | DisposeFn, options?: EffectOptions): DisposeFn;
export function batch<T>(fn: () => T): T;
export function createRoot<T>(fn: (dispose: DisposeFn) => T, options?: RootOptions): T;
export function onCleanup(fn: DisposeFn): void;
export function getOwner(): Owner | null;
export function runWithOwner<T>(owner: Owner | null, fn: () => T): T;
export function untrack<T>(fn: () => T): T;
export function readonly<T>(source: Readable<T>): ReadonlySignal<T>;
export function binding<T>(options: BindingOptions<T>): Binding<T>;
```

**Key behavioral guarantees:**
- **Synchronous writes & lazy pull:** `sig.set(next)` updates immediately and flushes observers synchronously outside `batch()`. `comp.get()` and `comp.peek()` always observe live inputs (including inside `batch()`); unobserved `computed`s never run until read and deactivate upstream subscriptions automatically when their last observer unsubscribes.
- **Glitch-free & zombie-child safe:** Diamond DAGs run terminal observers at most once per update/outermost batch, flushing in ascending `(ownerDepth, creationOrder)` order and skipping observers already disposed earlier in the flush.
- **Throw inside `batch()`:** No rollback; `batchDepth` and tracking state restore in `finally`; outermost exit runs an error-isolated flush before rethrowing the original error. Passing an `async` callback emits `LOOM_RUNTIME_ASYNC_BATCH` in dev mode—batching never spans `await`.
- **Write guards & cycles:** Writing synchronously during `computed` throws `LoomRuntimeError` (`LOOM_RUNTIME_WRITE_IN_COMPUTED`); writing synchronously inside an `effect` body or effect cleanup throws `LOOM_RUNTIME_WRITE_IN_EFFECT` (checked before `equals()`, `update(fn)`, and `binding.set`, even inside `untrack()`). Recursive `computed` chains throw `LOOM_RUNTIME_CYCLE` with `diagnostic.details.cyclePath`.
- **Ownership scopes:** Each `effect()` run gets a per-run child `Owner` (disposed LIFO before rerun and on disposal); `computed()` always runs with `currentOwner = null`.

### 1.3 Async `resource()`

```ts
export type ResourceStatus = "idle" | "pending" | "success" | "error";

export type ResourceState<T> =
  | { readonly status: "idle"; readonly data: undefined; readonly error: undefined }
  | { readonly status: "pending"; readonly data: T | undefined; readonly error: undefined }
  | { readonly status: "success"; readonly data: T; readonly error: undefined }
  | { readonly status: "error"; readonly data: T | undefined; readonly error: unknown };

export interface ResourceFetcherContext {
  readonly signal: AbortSignal;
  readonly requestId: number;
}

export interface ResourceOptions<T> {
  retainPreviousData?: boolean; // default: true
  initialData?: T;
  name?: string;
}

export interface Resource<T> {
  readonly state: Readable<ResourceState<T>>;
  readonly status: Readable<ResourceStatus>;
  readonly data: Readable<T | undefined>;
  readonly error: Readable<unknown>;
  readonly loading: Readable<boolean>;
  readonly requestId: Readable<number>;
  refetch(): void;
  abort(): void;
  dispose(): void;
}

export function resource<TSource, TData>(
  source: () => TSource | null | undefined | false,
  fetcher: (source: TSource, ctx: ResourceFetcherContext) => Promise<TData>,
  options?: ResourceOptions<TData>
): Resource<TData>;
```

- `null`, `undefined`, and `false` keep/return the resource to `"idle"`; `0` and `""` are active source values.
- Source updates are `Object.is`-memoized; `refetch()` re-evaluates `source()` untracked directly.
- Superseding requests, `abort()`, and owner disposal trigger `AbortController.abort()` **and** increment the monotonic `requestId` so late success and error completions are rejected even when `fetcher` ignores `ctx.signal`.
- Completions commit inside a fresh `batch()`; post-disposal completions perform zero writes.

### 1.4 Structured Errors & Runtime Leak Stats

```ts
// From "@loom-ui/core":
export const LOOM_SCHEMA_VERSION = "1.0.0" as const;
export type DiagnosticSeverity = "error" | "warning" | "info";
export type DiagnosticPhase = "compile" | "runtime";

export interface SourceLocation {
  file: string;
  line: number;   // 1-based
  column: number; // 1-based
  endLine?: number;
  endColumn?: number;
}

export interface LoomDiagnostic {
  schemaVersion: "1.0.0";
  code: LoomDiagnosticCode; // LoomCompileCode | LoomRuntimeCode
  severity: DiagnosticSeverity;
  phase: DiagnosticPhase;
  message: string;
  location?: SourceLocation;
  relatedIds: string[];
  suggestion: string;
  details?: Record<string, unknown>;
}

export class LoomRuntimeError extends Error {
  override readonly name = "LoomRuntimeError";
  readonly code: LoomRuntimeCode;
  readonly diagnostic: LoomDiagnostic;
  constructor(diagnostic: LoomDiagnostic, options?: { cause?: unknown });
}

// From "@loom-ui/core/internal" (testing / tooling / framework integration):
export interface RuntimeStats {
  activeOwners: number;
  activeSignals: number;
  activeComputeds: number;
  activeEffects: number;
  activeSubscriptions: number;
  activeResources: number;
}

export function getRuntimeStats(): RuntimeStats;
```

---

## 2. `@loom-ui/dom`

No-VDOM template cloning, targeted DOM bindings, explicit two-way bindings, control flow (`<Show>`, `<For>`, `<ErrorBoundary>`), `mount`, DOM leak counters, and strict JSX types.

### 2.1 TypeScript TSX Configuration

Configure `tsconfig.json` so TypeScript typechecks Loom TSX against `@loom-ui/dom/jsx-runtime` while preserving JSX for `@loom-ui/compiler`:

```json
{
  "compilerOptions": {
    "jsx": "preserve",
    "jsxImportSource": "@loom-ui/dom",
    "lib": ["ES2024", "DOM", "DOM.Iterable"]
  }
}
```

### 2.2 Components & Explicit Prop Semantics

- Every component function runs **once per mounted instance** inside a child `Owner` wrapped in `untrack()`.
- Props are **never** wrapped in hidden getters or proxies:
  - Plain values (`title: string`, `onSave: (v: string) => void`) are setup-time values.
  - Reactive read-only inputs are typed `Readable<T>` (`signal`, `computed`, `readonly(sig)`).
  - Write authority is passed explicitly as `Writable<T>`, `Binding<T>`, or callback setters.
  - Destructuring reactive handles (`function Badge({ count }: { count: Readable<number> })`) preserves reactivity.
  - Calling `.get()` once at component setup top level reads a non-reactive snapshot and triggers compiler warning `LOOM_COMPILE_TOP_LEVEL_GET`; use `.peek()` for intentional snapshots or move `.get()` into JSX / `computed` / `effect`.

### 2.3 TSX Subset

| Feature | TSX Syntax | Runtime Behavior |
|---|---|---|
| Dynamic text | `<span>{count.get()}</span>` | Escaped `Text.data` update (`null`/`undefined`/`boolean` render as `""`). |
| Explicit raw HTML | `<div rawHtml={rawHtml(trusted)} />` | Requires branded `RawHtmlValue` from `rawHtml(html)`. `innerHTML`, `outerHTML`, and `dangerouslySetInnerHTML` are rejected by both TypeScript and `@loom-ui/compiler` (`LOOM_COMPILE_RAW_HTML_FORBIDDEN`). |
| Properties & attributes | `disabled={busy.get()}`, `aria-busy={busy.get()}`, `data-id={id}`, `prop:indeterminate={x.get()}`, `attr:role={r.get()}` | Standard DOM properties (`value`, `checked`, `selectedIndex`, `disabled`, `readOnly`, `tabIndex`, `id`, `indeterminate`, `multiple`, etc.) use `setProp` (skipping `Object.is`-equal writes); HTML/SVG/ARIA/`data-*` attributes use `setAttr` (`null`/`undefined`/`false` removes; `true` sets `""`). |
| Classes | `class={cls.get()}`, `classList={{ active: on.get() }}` | `setClass` handles HTML `className` and SVG `class` attribute; `setClassList` toggles keys cleanly without clobbering static classes. |
| Styles | `style="color: red"`, `style={{ color: c.get(), "--gap": "8px" }}` | `setStyle` supports CSS strings, camelCase/kebab properties, `--*` custom properties, `!important`, and clears removed/nullish keys. |
| Events | `onClick={(e) => ...}`, `on:custom-ev={(e) => ...}` | `addEvent` wraps handlers in `batch()`, tracks active listeners, and removes listeners on `onCleanup`. |
| Refs & Fragments | `ref={(el) => ...}`, `<>...</>` | `ref` runs once on element creation; Fragments emit node arrays without wrapper elements. |
| Spread attributes | `<MyComp {...props} />` (allowed), `<div {...props} />` (forbidden) | Intrinsic DOM spreads are rejected with `LOOM_COMPILE_UNSUPPORTED_SPREAD`. |

### 2.4 Explicit Two-Way Bindings & Numeric Draft Pattern

```tsx
export function bindValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  target: Bindable<string>,
  meta?: DevBindingMeta
): void;

export function bindChecked(
  el: HTMLInputElement,
  target: Bindable<boolean>,
  meta?: DevBindingMeta
): void;
```

- **JSX typing:** `bindValue?: Bindable<string>` is valid only on `<input>`, `<textarea>`, and `<select>`. `bindChecked?: Bindable<boolean>` is valid only on `<input>`. Passing `Readable<T>` / `Computed<T>` fails TypeScript compilation; bypassing types at runtime throws `LoomRuntimeError` (`LOOM_RUNTIME_READONLY_BINDING`).
- **Single read effect + batched event write:** Model -> DOM skips redundant assignments (`el.value !== next` / `el.checked !== next`), preserving caret and selection during ordinary typing. External updates to a focused selection-capable control (`textarea` or `<input>` types `text`, `search`, `url`, `tel`, `password`) clamp and restore `selectionStart`/`selectionEnd` safely.
- **`<select>` child ordering:** `@loom-ui/compiler` emits `bindValue` after `<select>`'s children are constructed so `<option>` elements exist before initial value sync.
- **Native `<form>` `reset`:** Bound controls inside a `<form>` coalesce into a single `queueMicrotask` + `batch()` syncing post-reset DOM values back into their targets (skipped when `event.defaultPrevented`).
- **Numeric draft pattern:** Bind a string draft (`const draft = signal("0")`) with `bindValue={draft}`, derive validation via `computed()` preserving intermediate strings (`""`, `"-"`, `"."`, `"-."`, `"12."`), and commit parsed numbers to a separate numeric signal on valid input or blur/submit.

**IME Composition Policy & Manual Testing Boundary:**
- For text `<input>` and `<textarea>`, `bindValue` tracks `compositionstart` / `compositionend` and `event.isComposing`.
- During active composition, `input` events do not write to `target`, and external Model -> DOM writes are deferred until `compositionend`.
- On `compositionend`, finalized text commits inside `batch()` and reconciles any deferred or normalized model value, handling both `input`-before-`compositionend` and `compositionend`-before-`input` event orderings.
- **Manual testing still required:** Automated unit tests (happy-dom synthetic `CompositionEvent`s) and Playwright Chromium CDP tests (`Input.imeSetComposition` / `Input.insertText`) verify Loom's state machine and Blink's pre-edit pipeline, but **do not** cover OS-level candidate windows, dead-key timing, or non-Chromium engines. Real-device manual verification remains required across Windows (Microsoft Pinyin / Japanese IME), macOS (Japanese Romaji / Korean Hangul), Firefox/WebKit, and iOS/Android mobile keyboards.

### 2.5 Control Flow, Mounting & DOM Leak Stats

```ts
export interface ShowProps<T> {
  when: Readable<T> | (() => T | Readable<T>) | T;
  fallback?: LoomNode | (() => LoomNode);
  children: LoomNode | ((value: Readable<NonNullable<T>>) => LoomNode);
}

export interface ForProps<T> {
  each: Readable<readonly T[]> | (() => readonly T[] | Readable<readonly T[]>) | readonly T[];
  key: (item: T) => string | number;
  fallback?: LoomNode | (() => LoomNode);
  children: (item: Readable<T>, index: Readable<number>) => LoomNode;
}

export interface ErrorBoundaryProps {
  fallback: (error: unknown, reset: () => void) => LoomNode;
  children: LoomNode | (() => LoomNode);
}

export interface DomRuntimeStats {
  activeListeners: number;
  activeBindings: number;
}

export function Show<T>(props: ShowProps<T>, meta?: DevBindingMeta): LoomControlNode;
export function For<T>(props: ForProps<T>, meta?: DevBindingMeta): LoomControlNode;
export function ErrorBoundary(props: ErrorBoundaryProps, meta?: DevBindingMeta): LoomControlNode;
export function createBranch(
  condition: () => unknown,
  whenTruthy: () => LoomNode,
  whenFalsy?: () => LoomNode,
  meta?: DevBindingMeta
): LoomControlNode;
export function Fragment(props: { children?: LoomNode }): LoomNode;
export function mount(render: () => LoomNode, container: Element): DisposeFn;
export function rawHtml(html: string): RawHtmlValue;
export function getDomRuntimeStats(): DomRuntimeStats;
```

- **`<Show>`:** Compiler thunkifies `when`, `fallback`, and non-function JSX `children`. Switching truthy <-> falsy immediately disposes the inactive branch `Owner` and removes its DOM nodes; truthy -> truthy preserves DOM & `Owner` and updates the render callback's `Readable<NonNullable<T>>` handle in place.
- **`<For>`:** Compiler thunkifies `each` and `fallback`; missing `key` is a compile error (`LOOM_COMPILE_FOR_MISSING_KEY`). Reorders use longest-increasing-subsequence (LIS) minimal DOM moves preserving DOM identity and child state; existing keys receiving new objects update `item: Readable<T>` in place without remounting; duplicate keys are detected before DOM mutation and throw `LoomRuntimeError` (`LOOM_RUNTIME_DUPLICATE_KEY`).
- **`<ErrorBoundary>`:** Compiler thunkifies JSX `children`. Captures both synchronous render errors and reactive update errors inside its subtree, disposes the failed subtree, renders `fallback(error, reset)`, and recovers on `reset()`.
- **Low-level compiler runtime exports:** `template`, `createComponent`, `setText`, `insert`, `setProp`, `setAttr`, `setClass`, `setClassList`, `setStyle`, `setRawHtml`, `addEvent`, `LOOM_CONTROL`, `LoomControlNode`, `LoomNode`, `RawHtmlValue`, `DevBindingMeta`.

---

## 3. `@loom-ui/compiler`

Babel v7 TSX-to-DOM AST compiler with V3 source maps, deterministic `compilerId`s, 9 structured `LOOM_COMPILE_*` diagnostics, and a Vite 8 plugin with a dev-only inspection bridge.

### 3.1 Programmatic Compiler (`@loom-ui/compiler`)

```ts
export interface CompileOptions {
  filename: string;
  rootDir?: string;    // for deterministic posix-relative compilerIds
  dev?: boolean;       // default: false (emits DevBindingMeta only when true)
  sourceMaps?: boolean; // default: true (V3 source map)
}

export interface CompileResult {
  code: string;
  map: RawSourceMap | null;
  diagnostics: LoomDiagnostic[];
  bindings: CompiledBindingRecord[];
  templates: CompiledTemplateRecord[];
}

export function compileLoom(source: string, options: CompileOptions): CompileResult;
export function formatDiagnostic(diag: LoomDiagnostic): string;
export function toPosixRelativePath(filename: string, rootDir?: string): string;
```

### 3.2 Vite Plugin (`@loom-ui/compiler/vite`)

```ts
export interface LoomVitePluginOptions {
  dev?: boolean;            // default: command === "serve"
  sourceMaps?: boolean;     // default: true
  include?: RegExp;         // default: /\.[jt]sx$/
  exclude?: RegExp;         // default: /node_modules/
  rootDir?: string;         // default: Vite config.root
  inspectTimeoutMs?: number; // default: 5000
  inspectBridge?: boolean;  // default: true (dev serve only; never in build)
}

export function loomPlugin(options?: LoomVitePluginOptions): Plugin;
export function createLoomInspectBridge(
  ws: InspectWsLike,
  options?: { timeoutMs?: number }
): LoomInspectBridgeHandle;
```

**Dev vs. Production Build Stripping:**
- Runs with `enforce: "pre"` and injects `define: { __LOOM_DEV__: JSON.stringify(resolvedDev) }`.
- In production (`vite build`, `dev: false`): emits **zero** `DevBindingMeta` arguments, sets `__LOOM_DEV__` to `false` for dead-code elimination, and never registers the `/__loom_inspect` middleware.
- Core safety guards (`LOOM_RUNTIME_WRITE_IN_COMPUTED`, `LOOM_RUNTIME_WRITE_IN_EFFECT`, `LOOM_RUNTIME_CYCLE`, `LOOM_RUNTIME_READONLY_BINDING`, `LOOM_RUNTIME_DUPLICATE_KEY`, glitch-free scheduling, and stale async rejection) remain active in production.

---

## 4. `@loom-ui/inspect`

Versioned (`schemaVersion: "1.0.0"`) static checker, live reactive graph inspector, causal `slice` / `explain` queries, bounded privacy-first ring-buffer trace, browser dev bridge, and `loom-inspect` CLI.

### 4.1 Programmatic Inspector (`@loom-ui/inspect`, browser-safe)

```ts
export const LOOM_INSPECT_SCHEMA_VERSION = "1.0.0" as const;

export interface InspectorOptions {
  maxTraceEvents?: number; // default: 500
  captureValues?: boolean; // default: false (omits raw state values; records valueType tags only)
  exposeGlobal?: boolean;  // default: true (sets globalThis.__LOOM_INSPECT__)
}

export interface LoomInspector {
  readonly schemaVersion: "1.0.0";
  readonly attached: boolean;
  readonly captureValues: boolean;
  readonly maxTraceEvents: number;
  status(): InspectorStatusReport;
  graph(options?: GraphQueryOptions): GraphSnapshot;
  slice(options: SliceQueryOptions): CausalSliceReport;
  explain(options: ExplainQueryOptions): ExplainReport;
  trace(options?: TraceQueryOptions): TraceReport;
  diagnostics(): DiagnosticsReport;
  clearTrace(): void;
  clearDiagnostics(): void;
  handleRequest(request: InspectRequest): InspectResponseData;
  detach(): void;
}

export function attachInspector(options?: InspectorOptions): LoomInspector;
```

### 4.2 Browser Vite Dev Bridge (`@loom-ui/inspect/browser`)

```ts
export interface ConnectViteInspectorOptions extends InspectorOptions {
  hot?: ViteHotContext; // pass Vite's import.meta.hot
}

export function connectViteInspector(options?: ConnectViteInspectorOptions): LoomInspector;
```

Always guard browser attachment so production bundles never import `@loom-ui/inspect`:

```ts
if (import.meta.env.DEV) {
  const { connectViteInspector } = await import("@loom-ui/inspect/browser");
  connectViteInspector({ hot: import.meta.hot });
}
```

### 4.3 `loom-inspect` CLI (`@loom-ui/inspect/cli`)

```bash
# Offline static compilation & diagnostic check (exits 1 if any error diagnostic exists)
loom-inspect check <paths...> [--json] [--root <dir>]

# Live queries against a running Vite dev server's /__loom_inspect bridge
loom-inspect live --server <url> status [--json]
loom-inspect live --server <url> graph [--include-disposed] [--json]
loom-inspect live --server <url> slice --node <id> [--direction upstream|downstream|both] [--depth <N>] [--json]
loom-inspect live --server <url> explain --node <id> [--event <seq>] [--json]
loom-inspect live --server <url> trace [--limit <N>] [--since <seq>] [--json]
loom-inspect live --server <url> diagnostics [--json]
```

Programmatic CLI exports from `@loom-ui/inspect/cli`: `runCli`, `runStaticCheck`, `collectSourceFiles`, `normalizeInspectEndpoint`, `formatStaticCheckHuman`, `formatLiveReportHuman`.

---

## 5. Workspace Verification Commands

Run from the repository root:

| Command | Purpose |
|---|---|
| `npm run build` | Build `@loom-ui/core`, `@loom-ui/dom`, `@loom-ui/compiler`, and `@loom-ui/inspect` via `tsc -b`. |
| `npm run typecheck` | Typecheck root configs, `packages/*/test/**`, and `e2e/**` via `tsc --noEmit`. |
| `npm run typecheck:workspaces` | Full workspace build + typecheck across all packages, tests, `examples`, `benchmarks` (`loom`/`react`/`solid`), and `evals`. |
| `npm test` | Run all Vitest unit and eval test suites (`vitest run`). |
| `npm run test:e2e` | Run Playwright real-Chromium E2E tests against the example apps (`playwright test`). |
| `npm run examples:dev` / `npm run examples:build` | Serve or production-build the three example apps (`profile-editor`, `data-grid`, `async-search`). |
| `npm run bench` | Run the production-build Chromium benchmark harness comparing Loom, React 19 + React Compiler, and SolidJS 1.9. |
| `npm run eval` | Run the agent evaluation acceptance suite (`evals`) verifying starter failures and reference passes. |
