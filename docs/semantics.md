# Loom Semantic Specification

**Version:** `1.0.0`  
**Package Scope:** `@loom-ui/*` (`@loom-ui/core`, `@loom-ui/dom`, `@loom-ui/compiler`, `@loom-ui/inspect`)

This document is the authoritative semantic contract for Loom. All runtime packages, the TSX compiler, inspection tooling, examples, benchmarks, and evaluation suites must conform to these rules.

---

## 0. Architectural Scope & Explicit Non-Goals

Loom is an experimental TypeScript compiler-assisted UI library combining explicit fine-grained signals with compile-time static template extraction and targeted DOM bindings.

**Explicit Non-Goals:**
- **No Virtual DOM:** No element tree reconciliation or diffing layer.
- **No Deep Proxies:** Plain JavaScript objects, arrays, `Map`, `Set`, and class instances are never auto-proxied. Only explicit reactive primitives are tracked.
- **No Implicit Two-Way Inverse Inference:** Loom never attempts to invert computed/derived expressions for two-way bindings.
- **No Transaction / Rollback Engine:** `batch()` coalesces observer flushing; it does not provide rollback, snapshot isolation, or atomicity across `await`.
- **No General-Purpose Server-State Manager:** `resource()` does not implement caching, cross-component deduplication, retries, optimistic rollback, or distributed sync.

**Package Responsibilities:**
- `@loom-ui/core`: Reactive graph (`signal`, `computed`, `effect`, `batch`), ownership (`createRoot`, `onCleanup`, `getOwner`, `runWithOwner`, `untrack`), capability adapters (`readonly`, `binding`), async `resource`, structured runtime errors, and dev instrumentation hooks.
- `@loom-ui/dom`: Template cloning, targeted DOM bindings, batched event wiring, `rawHtml`, explicit two-way bindings (`bindValue`, `bindChecked`), `<Show>`, `<For>`, `<ErrorBoundary>`, `mount`, and JSX TypeScript types.
- `@loom-ui/compiler`: Babel-based TSX AST compiler with source maps, static template hoisting, deterministic compiler IDs, structured compile diagnostics, and Vite integration.
- `@loom-ui/inspect`: Versioned diagnostic schema, live reactive graph inspector, causal slice & "explain why X updated" queries, bounded ring-buffer trace, static check CLI, and dev-only CLI-to-runtime transport bridge.

---

## 1. Reactive Core API & Type Contracts (`@loom-ui/core`)

### 1.1 Read vs. Write Capability Hierarchy

```ts
export type DisposeFn = () => void;
export type EqualityFn<T> = (prev: T, next: T) => boolean;

export interface Owner {
  readonly id: string;
  readonly disposed: boolean;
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
```

- **`Readable<T>`**:
  - `get()` returns the current value and subscribes the active reactive tracking context (if any).
  - `peek()` returns the current value **without** subscribing the active tracking context. On a stale `computed`, `peek()` lazily re-evaluates the `computed` so the returned value is always current (the `computed`'s own re-evaluation still tracks its own dependencies normally).
- **`Writable<T>`**:
  - `set(next)` writes `next` if `!equals(prev, next)`.
  - `update(fn)` reads `prev = peek()`, computes `next = fn(prev)`, and calls `set(next)`. If `fn` throws, no write occurs.
- **`Computed<T>` / `ReadonlySignal<T>`**:
  - MUST NOT satisfy `Writable<T>` at compile time (`set?: never; update?: never`) or runtime (no `set` or `update` properties on the returned object).
- **`readonly<T>(source: Readable<T>): ReadonlySignal<T>`**:
  - Returns a read-only facade exposing only `get()` and `peek()` (and retaining internal dev-inspection identity linkage to `source`), removing write capability at both compile time and runtime.
- **`binding<T>(options: BindingOptions<T>): Binding<T>`**:
  - Explicit two-way adapter:
    ```ts
    export interface BindingOptions<T> {
      get: () => T;
      set: (next: T) => void;
      peek?: () => T; // defaults to () => untrack(options.get)
      name?: string;
    }
    ```
  - `update(fn)` calls `set(fn(peek()))`. Requires an explicit `set` callback; never infers inverses.

### 1.2 Core Primitive Signatures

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
export function resource<TSource, TData>(
  source: () => TSource | null | undefined | false,
  fetcher: (source: TSource, ctx: ResourceFetcherContext) => Promise<TData>,
  options?: ResourceOptions<TData>
): Resource<TData>;
```

### 1.3 Ownership vs. Mutation Authority

Loom strictly separates **lifecycle ownership** from **mutation authority**:
- **Ownership (`Owner` scopes)** governs resource lifetime. `createRoot` creates an `Owner` scope (attached as a child of `getOwner()` if one is active, unless detached via `runWithOwner(null, () => createRoot(...))`). Root scopes have `depth = 0`; child scopes have `depth = parent.depth + 1`. Disposing an `Owner` recursively disposes child owners (LIFO), disposes owned effects and `resource` instances, runs registered `onCleanup` callbacks (LIFO), and marks `owner.disposed = true`. Disposal is idempotent.
- **`currentOwner` inside `effect` vs. `computed`:**
  - Each `effect(fn)` execution runs inside a dedicated **per-run child `Owner`** (`depth = effectOwnerDepth + 1`; `0` if the effect is unowned), so `getOwner()` is always non-null inside an `effect` body and nested `effect` / `createRoot` / `resource` / `onCleanup` registrations automatically dispose before the next rerun and on effect disposal.
  - `computed(fn)` always executes with `currentOwner = null` (never inheriting a transient reader's `Owner`), because lazy derivations may be pulled from arbitrary scopes. Calling `onCleanup` inside `computed` emits `LOOM_RUNTIME_NO_OWNER` and is ignored.
- **Mutation Authority (`Writable<T>` / `Binding<T>`)** is an explicit object capability passed through function parameters or props. Signals are standalone heap values not bound to an owner's lifetime; a child component may receive `Readable<T>` (read-only) or `Writable<T>` / `Binding<T>` (write capability) to parent-owned state without owning the parent's scope.
- **Unowned `effect` vs. unowned `onCleanup`:**
  - `effect(fn)` called when `getOwner() === null` is permitted and managed manually via its returned `DisposeFn`.
  - `onCleanup(fn)` called when `getOwner() === null` (and outside an active effect) cannot run automatically: Loom emits warning diagnostic `LOOM_RUNTIME_NO_OWNER` and ignores `fn`.
  - Registering an `effect` or `onCleanup` under an already-disposed `Owner` (e.g., via `runWithOwner(disposedOwner, ...)`) emits warning diagnostic `LOOM_RUNTIME_DISPOSED_OWNER` and immediately disposes/discards the registration so no subscriptions leak.
- **`untrack(fn)`** suspends read-dependency tracking only; it preserves `getOwner()` and does **not** disable write-in-computed or write-in-effect guards.

### 1.4 Explicit Signals Only (No Deep Proxies)

Plain objects, arrays, maps, sets, and class instances stored in a `signal<T>` are stored by reference without proxying. In-place mutation of nested properties (e.g. `user.peek().name = "Ada"`) does **not** notify dependents. Reactive updates require writing a new value (`user.update(u => ({ ...u, name: "Ada" }))`) or modeling nested mutable fields as explicit inner signals (`{ id: number; label: Writable<string> }`).

---

## 2. Scheduling, Propagation & Batching

### 2.1 Synchronous Writes, Equality & Computed Reads

- `signal.set(next)` enforces the active-phase write guard (§3.1–§3.2) **before** checking `equals(prev, next)` (default `Object.is`: `NaN` equals `NaN`; `+0` differs from `-0`). If the write is permitted and `equals(prev, next)` returns `true`, `set` is a complete no-op.
- `signal.update(fn)` and `binding.update(fn)` enforce the write guard **before** invoking `fn(prev)`; `binding.set(next)` enforces the write guard **before** invoking `options.set(next)`. Thus even equal-value writes (`sig.set(sig.peek())`) inside `computed` or synchronous `effect` bodies/cleanups are rejected.
- Otherwise, `signal` updates its stored value synchronously, increments its version, and marks downstream nodes stale.
- `signal.get()` and `signal.peek()` immediately return the new value, including inside a `batch()`.
- `computed.get()` and `computed.peek()` always observe current upstream values synchronously, **including inside an active `batch()`**.

### 2.2 Lazy Push-Pull Graph, Early Cutoff & Glitch-Free Diamonds

Loom implements a push-pull state machine (`CLEAN`, `CHECK`, `DIRTY`) with versioned edges:
1. **Push phase (on signal write):**
   - Direct `computed` dependents become `DIRTY`; transitive `computed` dependents become `CHECK`.
   - Direct `effect` dependents become `DIRTY` and are queued for flush; transitive `effect` dependents become `CHECK` and are queued for flush.
   - **Lazy invalidation:** No `computed` executes during the push phase. Unobserved `computed` nodes never recompute until read.
2. **Pull / verify phase (on `computed.get()` / `computed.peek()` or during effect flush):**
   - A `CHECK` node verifies its recorded dependencies in order; if a `computed` dependency re-evaluates and produces an equal value (`equals(prev, next) === true`), its output version does not advance (**early cutoff**), and downstream `CHECK` nodes return to `CLEAN` without re-evaluating.
   - If any dependency's version advanced, the node transitions to `DIRTY` and re-evaluates.
3. **Glitch-Free Diamond Guarantee:**
   - For any DAG (e.g., `S -> A`, `S -> B`, `A & B -> C`, `A & B & C -> E`), terminal observers (`effect`, DOM bindings) flush only after the entire downstream cone is marked, and every `computed` resolves all its upstream dependencies before returning. Terminal observers and `computed` derivations never observe inconsistent intermediate states, and an effect runs at most once per top-level write or outermost batch.

### 2.3 Dynamic Dependency Tracking & Obsolete Pruning

- On each execution of a `computed` or `effect`, its dependency list is reconciled against the exact signals/computeds read via `.get()` during that run.
- Any dependency from a prior run that is no longer read (e.g., an inactive branch of `cond.get() ? a.get() : b.get()`) is **unsubscribed immediately** upon completion of that run. Future writes to pruned dependencies do not invalidate or wake the observer and do not retain strong references.
- **On throw during evaluation:** Dependencies read up to the throw point remain subscribed (so fixing a faulty upstream input can re-trigger recovery), while unread dependencies from prior runs are pruned. For `computed`, the thrown error is cached against the current dependency versions: re-reading while dependencies are unchanged re-throws the cached error without re-running; changing any tracked dependency marks the `computed` dirty again.

### 2.4 Flush Timing, Nested Batches & Event Handlers

- **Flush ordering & zombie-child disposal skip:**
  - Queued terminal observers flush in ascending **`(ownerDepth, creationOrder)`** order (outer/parent `Owner` scopes always execute before descendant scopes, tie-broken by monotonic creation order; unowned effects have `ownerDepth = 0`).
  - Immediately before executing each queued observer, the scheduler checks whether it has already been **disposed** (e.g., because an outer `<Show>` or `<For>` ran earlier in the same flush and disposed the child's `Owner`). Already-disposed observers are skipped silently, preventing zombie-child crashes on shared signals.
  - Newly created effects scheduled during an active flush are drained in the same flush cycle respecting `(ownerDepth, creationOrder)` before the flush returns.
- **Outside a batch (`batchDepth === 0`):** A `signal.set()` that changes value completes push and synchronously flushes all queued terminal observers before `set()` returns.
- **Initial `effect(fn)` run:**
  - When `batchDepth === 0 && !isFlushing`, `effect(fn)` runs its initial execution synchronously before returning.
  - When `batchDepth > 0 || isFlushing`, `effect(fn)` registers under the active owner and queues its initial run into the pending flush queue so it runs before the outermost `batch` or active flush completes (unless disposed beforehand), never observing half-committed batch state.
- **Inside a batch (`batchDepth > 0`):** Terminal observer flushing is deferred until the **outermost** `batch()` exits (`batchDepth` transitions `1 -> 0`). Nested `batch()` calls increment/decrement `batchDepth` without flushing on inner exits.
- **DOM event handlers:** Compiler-generated and `@loom-ui/dom` event handlers execute inside `batch(() => handler(event))`.
- **Non-guarantees of `batch()`:**
  - `batch` provides **no rollback**, **no snapshot isolation**, and **no atomicity across `await`**.
  - Passing an `async` function to `batch()` closes the batch synchronously at the first `await`; writes after `await` execute unbatched unless wrapped in another `batch()`. In dev mode, returning a thenable from `batch(fn)` emits warning diagnostic `LOOM_RUNTIME_ASYNC_BATCH`.

### 2.5 Exact Throw-Inside-Batch & Flush Error Behavior

1. **Throw inside `batch(fn)`:**
   - **No rollback:** All signal writes executed prior to the throw remain committed.
   - **Reliable restoration:** `finally` unconditionally decrements `batchDepth` and restores tracking/owner/execution state.
   - **Outermost flush before rethrow:** If `batchDepth` reaches `0` and pending dirty observers exist from writes committed prior to the throw, Loom runs an **error-isolated flush** before rethrowing the original error `err`:
     - Each queued observer runs inside its own error-isolation wrapper; if an observer throws, the error is routed to its nearest `<ErrorBoundary>` / owner error handler (or reported via the runtime diagnostic reporter if unhandled), and remaining queued observers still execute.
     - `isFlushing` is unconditionally reset to `false` in `finally`.
     - The original batch error `err` is then rethrown without being masked by secondary flush errors.
   - If the throw occurs in an *inner* nested batch (`batchDepth > 0` after decrement), flushing remains deferred until the outermost batch exits (whether caught by an outer `try/catch` or unwinding through outer `finally`).
2. **Throw inside an effect during a normal (non-throwing) flush:**
   - The error is routed to the nearest active `<ErrorBoundary>` / owner error handler.
   - Remaining queued observers still finish flushing (error-isolated flushing) and `isFlushing` resets in `finally`.
   - Every unhandled effect error emits diagnostic `LOOM_RUNTIME_EFFECT_ERROR`. After the flush finishes cleanly, if one unhandled error occurred, it is rethrown; if multiple unhandled errors occurred, an `AggregateError` containing them is thrown.

---

## 3. Runtime Enforcement & Purity Limits

### 3.1 Forbidden Writes During `computed` Evaluation

Calling `set()` or `update()` on any `Writable<T>` or `Binding<T>` synchronously during `computed` evaluation:
- Is **rejected before equality checks, `update` callbacks, `binding` setters, or signal mutation** (including equal-value writes such as `sig.set(sig.peek())`; value remains unchanged).
- Throws `LoomRuntimeError` with code `LOOM_RUNTIME_WRITE_IN_COMPUTED`, including target ID/name, active `computed` ID/name, source location (when available), and a repair suggestion.
- Applies even inside `untrack(...)` nested within a `computed`.

### 3.2 Forbidden Synchronous Writes Inside `effect` Bodies

Calling `set()` or `update()` on any `Writable<T>` or `Binding<T>` synchronously during an `effect` body or synchronous cleanup execution:
- Is **rejected before equality checks, `update` callbacks, `binding` setters, or signal mutation** (including equal-value writes).
- Throws `LoomRuntimeError` with code `LOOM_RUNTIME_WRITE_IN_EFFECT`, including target ID/name, active `effect` ID/name, source location, and repair suggestion.
- **Explicitly permitted:** Asynchronous callbacks/listeners *registered* by an effect (DOM event listeners, timers, `requestAnimationFrame`, observers, `Promise` callbacks, `resource` async completions) run after the effect body exits and may write signals normally.
- **Internal framework boundary:** Internal `@loom-ui/core` / `@loom-ui/dom` primitives (`<Show>` updating its narrowed value signal, `<For>` updating per-key row item/index signals, and `resource` transitioning internal state) use a non-public internal-write hook scoped exclusively to internal signals; user callbacks invoked during reconciliation (e.g., `<For>`'s `key` function, component setup, `fetcher`) never inherit this privilege.

### 3.3 Cyclic `computed` Detection

If evaluating a `computed` transitively reads itself (`A -> B -> ... -> A`):
- Immediately throws `LoomRuntimeError` with code `LOOM_RUNTIME_CYCLE`, containing the exact `cyclePath: string[]` (ordered node IDs/names from the repeated node back to itself) and repair suggestion.
- Evaluation stack and tracking context unwind cleanly via `finally`.

### 3.4 Cleanup & Context Recovery

- Cleanup callbacks registered via `onCleanup(fn)` and the optional teardown function returned from `effect(fn)` run in **LIFO order** (returned teardown runs first, followed by `onCleanup` callbacks in reverse registration order).
- Effect cleanups execute **before** every re-execution of that effect and **upon** effect or owner disposal.
- Cleanup exceptions are isolated so all remaining cleanups execute; unhandled cleanup errors emit `LOOM_RUNTIME_CLEANUP_ERROR`.
- Every `computed`, `effect`, `untrack`, `runWithOwner`, and `batch` frame restores `currentObserver`, `currentOwner`, `evaluationStack`, `executionPhase`, and `batchDepth` in `finally`, guaranteeing full scheduler recovery after exceptions.

### 3.5 Honest Purity Limits

Loom enforces **reactive graph integrity** (blocking signal writes in `computed` and synchronous `effect` bodies, blocking cycles, preserving glitch-freedom, and cleaning up reactive scopes). Loom **cannot** statically or dynamically prove arbitrary JavaScript pure: mutations to ordinary closure variables, module globals, `Map`/`Set`, DOM nodes, `localStorage`, `Date.now()`, `Math.random()`, or network calls inside a `computed` are outside the reactive runtime's interception boundary and remain the developer's responsibility.

---

## 4. Compiler-Assisted DOM Renderer & TSX Subset

### 4.1 Compilation Pipeline (`@loom-ui/compiler`)

- Uses `@babel/parser` (`typescript`, `jsx`), `@babel/traverse`, `@babel/types`, and `@babel/generator` to perform real AST-to-AST compilation with V3 source maps.
- Static HTML subtrees are hoisted to module-level `template("...")` declarations and instantiated via `<template>.content.cloneNode(true)`.
- Dynamic slots are resolved via direct child/sibling navigation (`firstChild`/`nextSibling`) and bound to targeted `@loom-ui/dom` helpers—no Virtual DOM.
- TypeScript projects use `"jsx": "preserve"` with `@loom-ui/dom`'s `JSX` types so `tsc --noEmit` typechecks TSX strictly while `@loom-ui/compiler` transforms JSX for runtime execution.

### 4.2 Single-Run Components & Explicit Prop Semantics

- Components are ordinary TypeScript functions returning `LoomNode`. Each component executes **once per mounted instance**, wrapped in `untrack(...)` so top-level setup reads never attach to an enclosing control-flow effect.
- **Props have no hidden getter/proxy transformation (ordinary user components):**
  - **Ordinary props** (`title: string`, `initial: number`, `onSave: (v: string) => void`) are setup-time values.
  - **Reactive read props** are explicitly typed as `Readable<T>` (`signal`, `computed`, `readonly(sig)`).
  - **Editing authority props** are explicitly typed as `Writable<T>` or `Binding<T>` (or explicit setter callbacks).
  - **Destructuring preserves handles:** `function View({ count }: { count: Readable<number> })` keeps `count` reactive because `count` is the handle itself.
  - **Calling `.get()` once produces a non-reactive snapshot:** Reading `const initial = props.count.get()` at top level of a component body is non-reactive. Use `.peek()` for intentional snapshots; calling `.get()` directly at top level of a component body outside JSX reactive expressions, `computed`, or `effect` emits compiler warning `LOOM_COMPILE_TOP_LEVEL_GET`.
  - **Built-in control-flow exception:** The three compiler-recognized control-flow primitives `<Show>`, `<For>`, and `<ErrorBoundary>` (§4.3.7–§4.3.9) are transformed by `@loom-ui/compiler` so their reactive/lazy props (`when`, `each`, `fallback`, and non-function JSX `children`) are wrapped in thunks (`() => ...`) automatically; they remain lazy even inside single-run `untrack()`ed components.

### 4.3 Documented TSX Subset (`@loom-ui/dom`)

1. **Text & Raw HTML:**
   - `{expr}` text interpolations update `Text.data` directly and are **HTML-escaped by default**. `null`, `undefined`, and `boolean` render as `""`.
   - `innerHTML`, `outerHTML`, and `dangerouslySetInnerHTML` are **forbidden at compile time** (`LOOM_COMPILE_RAW_HTML_FORBIDDEN`).
   - Raw HTML requires explicit opt-in via the branded helper `rawHtml(html: string): RawHtmlValue` passed to the `rawHtml` prop (`<div rawHtml={rawHtml(trustedHtml)} />`).
2. **Properties & Attributes:**
   - Standard DOM properties (`value`, `checked`, `selectedIndex`, `disabled`, `readOnly`, `tabIndex`, `id`, etc.) bind to DOM properties; attributes (`aria-*`, `data-*`, `role`, `href`, `src`, `type`, `placeholder`, `name`, `for`/`htmlFor`, etc.) bind via `setAttribute` / `removeAttribute` (removing when `null`/`undefined`, toggling boolean attributes when `false`).
   - Explicit `prop:name={...}` and `attr:name={...}` prefixes override default classification.
3. **`class` & `classList`:**
   - `class={expr}` sets `el.className` (or `setAttribute("class", ...)` for SVG).
   - `classList={{ active: flag.get() }}` calls `el.classList.toggle(key, Boolean(val))` per key without overwriting static classes in `class`.
4. **`style`:**
   - Accepts a CSS string or an object (`Record<string, string | number | null | undefined>`), setting custom `--*` properties via `setProperty` and standard properties via `el.style`, clearing properties removed or set to `null`/`undefined`.
5. **Event Handlers:**
   - `onClick`, `onInput`, `onChange`, `onSubmit`, `onKeyDown`, `onBlur`, etc. (and `on:custom-event`) attach listeners via `addEventListener`, run handlers inside `batch()`, and remove listeners on owner disposal.
6. **Refs & Fragments:**
   - `ref={(el) => ...}` runs once after element creation.
   - Fragments (`<>...</>`) emit node arrays / `DocumentFragment` without wrapper elements.
7. **Built-In Control Flow & Conditional Branches (`<Show>`, Ternary, Logical-`&&`):**
   - `<Show>`, `<For>`, and `<ErrorBoundary>` are compiler-recognized built-in control-flow elements whose reactive/lazy props are thunkified (`() => ...`) by `@loom-ui/compiler`:
     - `<Show>`: compiles `when` -> `() => expr`, `fallback` -> `() => fallbackExpr`, and non-function JSX `children` -> `() => childrenExpr` (function children stay a function).
     - `<For>`: compiles `each` -> `() => expr` and `fallback` -> `() => fallbackExpr` (`key` and render-function `children` are already functions).
     - `<ErrorBoundary>`: compiles non-function JSX `children` -> `() => childrenExpr` (`fallback` is `(error, reset) => LoomNode`).
     - At runtime in `@loom-ui/dom`, `Show` and `For` also accept `Readable<T>` or `() => T` directly for ergonomic non-compiled usage.
   - **`<Show when={cond} fallback={fb}>`:**
     - Supports either JSX children (`<Child />`) or a render function `(value: Readable<NonNullable<T>>) => LoomNode` (consistent with `<For>`'s `Readable<T>` row item).
     - **Falsy -> truthy / truthy -> falsy:** Switching between falsy and truthy immediately disposes the previous branch's `Owner` scope (cleaning up effects, listeners, subscriptions, and owned `resource`s), removes its DOM nodes, and instantiates the newly active branch inside a fresh `Owner` scope. Inactive branches are never instantiated.
     - **Truthy -> truthy (`!Object.is(prev, next)` while both are truthy):** Preserves the mounted branch's DOM nodes and `Owner` scope (no dispose/recreate); for render-function children, `<Show>` updates the narrowed `value: Readable<NonNullable<T>>` signal in place via the internal signal write hook so downstream bindings reading `value.get()` update finely without remounting child state.
   - **JSX ternary (`cond ? <A /> : <B />`) and logical-`&&` (`cond && <A />`):** Compile to lazy anchored conditional branches keyed on truthiness (`Boolean(cond)`) with identical immediate branch disposal semantics.
8. **Keyed Lists (`<For>`):**
   ```tsx
   <For each={items.get()} key={(item) => item.id} fallback={<Empty />}>
     {(item: Readable<Item>, index: Readable<number>) => <Row item={item} index={index} />}
   </For>
   ```
   - `key: (item: T) => string | number` is **mandatory** (missing `key` is compile error `LOOM_COMPILE_FOR_MISSING_KEY`).
   - **Reorder identity preservation:** Surviving keys keep their exact DOM nodes, `Owner` scope, and owned child state; DOM nodes are reordered in place with minimal moves, updating only `index` signals where indices changed.
   - **In-place item replacement:** When an existing key receives a new item object (`!Object.is(prev, next)`), `<For>` updates that key's internal `item` signal in place **without** recreating DOM nodes or disposing child state.
   - **Removal disposal:** Removed keys immediately dispose their `Owner` scopes and remove their DOM nodes.
   - **Duplicate key detection:** If two or more entries yield the same key in one list update, `<For>` emits diagnostic `LOOM_RUNTIME_DUPLICATE_KEY` (with the duplicate key, indices, and list ID) and throws `LoomRuntimeError` (`LOOM_RUNTIME_DUPLICATE_KEY`), leaving previously committed DOM uncorrupted (catchable by `<ErrorBoundary>`).
9. **Mounting & Error Boundaries:**
   - `mount(render: () => LoomNode, container: Element): DisposeFn` mounts inside a new root `Owner` (running `render` untracked) and returns an idempotent `dispose()` that tears down the owner and removes mounted DOM nodes.
   - `<ErrorBoundary fallback={(error, reset) => LoomNode}>{children}</ErrorBoundary>` (with compiler-thunkified JSX `children`) captures synchronous render errors and reactive update errors inside its owned subtree, disposes the failed subtree cleanly, renders `fallback`, and allows recovery via `reset()`.

### 4.4 Static vs. Runtime Dependencies & Unsupported Syntax

- **Compiler-static:** HTML template structure, DOM traversal paths, static literal elision (no effect created for static literals), binding kind classification (`text`, `prop`, `attr`, `classList`, `style`, `event`, `bindValue`, `bindChecked`, `rawHtml`, `Show`, `For`, `ErrorBoundary`), and deterministic `compilerId` assignment.
- **Runtime-dynamic:** Actual signal-to-observer edges (including conditional branches, helper functions, and polymorphic `Readable<T>` handles), equality cutoffs, and obsolete dependency pruning.
- **Unsupported syntax -> structured compile diagnostics:**
  - Intrinsic element spread `<div {...props} />` -> `LOOM_COMPILE_UNSUPPORTED_SPREAD` (component prop spreads `<Comp {...props} />` remain ordinary JS object spread).
  - `innerHTML` / `outerHTML` / `dangerouslySetInnerHTML` -> `LOOM_COMPILE_RAW_HTML_FORBIDDEN`.
  - `<For>` without `key` -> `LOOM_COMPILE_FOR_MISSING_KEY`.
  - `bindValue` / `bindChecked` on invalid element -> `LOOM_COMPILE_INVALID_BINDING_TARGET`.
  - `bindValue` + `value` or `bindChecked` + `checked` on the same element -> `LOOM_COMPILE_CONFLICTING_BINDING`.
  - Literal or non-writable expression in `bindValue` / `bindChecked` -> `LOOM_COMPILE_NON_WRITABLE_BINDING`.
  - Unsupported JSX syntax (e.g., unknown XML namespaces) -> `LOOM_COMPILE_UNSUPPORTED_SYNTAX`.
  - All other valid TypeScript/JavaScript outside JSX compiles with ordinary JS semantics.

---

## 5. Explicit Two-Way Bindings

### 5.1 API & Compile/Runtime Safety

- **`bindValue={target}`** on `<input>`, `<textarea>`, `<select>`: requires `Bindable<string>` (`Writable<string> | Binding<string>`).
- **`bindChecked={target}`** on `<input>` (checkboxes): requires `Bindable<boolean>` (`Writable<boolean> | Binding<boolean>`).
- Passing `Readable<T>`, `Computed<T>`, or `readonly(sig)` fails TypeScript compilation. Bypassing types (e.g. `as any`) throws `LoomRuntimeError` with code `LOOM_RUNTIME_READONLY_BINDING` at runtime.
- Loom never infers inverses for derived expressions; transformed bindings require an explicit `binding({ get, set })` adapter.

### 5.2 Asymmetric Read + Event-Driven Batched Write

Two-way bindings **never** use two competing reactive effects:
1. **Model -> DOM (one reactive effect):** Reads `target.get()`. Writes `el.value` / `el.checked` **only when different** (`el.value !== next` / `el.checked !== next`), eliminating redundant DOM mutations.
2. **DOM -> Model (event listener):** Listens to `"input"` (and `"change"` for `<select>` and checkboxes), executing `batch(() => target.set(el.value))` (or `el.checked`).
3. **Initialization order on `<select>`:** `bindValue` initializes after the `<select>` element's children are constructed so `<option>` elements exist before the initial `el.value` sync.

Because DOM -> Model updates the signal to match `el.value`, the subsequent Model -> DOM check sees `el.value === next` and performs no DOM write, preserving caret and selection stability on ordinary typing.

### 5.3 External Updates While Editing & Selection Preservation

When an external write changes `target` to `next !== el.value` while the input is focused (`document.activeElement === el`) and **not** in active IME composition:
- `el.value` is updated to `next` so DOM never silently diverges from authoritative state.
- For selection-capable text controls (`textarea` and `<input>` types `text`, `search`, `url`, `tel`, `password`), previous `selectionStart`/`selectionEnd` are preserved clamped to `[0, next.length]` when valid (guarded against `InvalidStateError` on unsupported input types such as `number` or `email`).

### 5.4 IME Composition Policy & Testing Limitations

For text `<input>` and `<textarea>` using `bindValue`:
- `compositionstart` sets `isComposing = true`; `compositionend` sets `isComposing = false`.
- While `isComposing === true` (or `event.isComposing === true`):
  - `input` events do **not** call `target.set(...)`.
  - Model -> DOM writes are **deferred** so external updates cannot break an in-progress composition buffer.
- On `compositionend`:
  - `isComposing` clears to `false`.
  - The finalized `el.value` is committed via `batch(() => target.set(el.value))` if different from `target.peek()`.
  - Any deferred Model -> DOM normalization/update then reconciles against `el.value`.
- **Testing limitation:** Synthetic `CompositionEvent`/`InputEvent` tests in happy-dom verify Loom's JS state machine across both `input`-before-`compositionend` and `compositionend`-before-`input` orderings, and Playwright Chromium CDP (`Input.imeSetComposition`, `Input.insertText`) exercises Blink's composition pipeline (Chromium-only), but neither can replicate OS-level IME candidate windows, focus races, or platform-specific dead-key timing.

### 5.5 Native Form `reset` Handling

When a bound element belongs to a `<form>` (`el.form`), Loom registers a cleanup-tracked `"reset"` listener on `el.form`. When `reset` fires without `event.defaultPrevented`, all bound controls belonging to that form coalesce into a single `queueMicrotask` + `batch()` (guarded by disposal) that syncs each control's post-reset DOM `value`/`checked` back into its `Bindable<T>`. Custom model-driven reset handlers may call `event.preventDefault()` in `onReset` and update signals directly.

### 5.6 Numeric Editing Pattern (Draft Text + Parse/Validate/Commit)

Numeric fields use a string draft signal bound via `bindValue={draft}` paired with a `computed` parser/validator and an explicit numeric commit target:
- `draft: Writable<string>` preserves intermediate editing strings verbatim: `""`, `"-"`, `"."`, `"-."`, and trailing decimals like `"12."`.
- `parsed: Computed<NumericParseResult>` classifies `{ ok: true, value: number } | { ok: false, reason: "empty" | "incomplete" | "invalid" }`.
- Authoritative numeric state (`committed: Writable<number>`) updates only on valid input or explicit commit (`onBlur`/`onSubmit`), never fighting the user's keystrokes or caret.

---

## 6. Async Resource Primitive (`resource`)

### 6.1 Typed States & `retainPreviousData` Policy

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
```

- **Source activation & deduplication:** `source` is tracked through an internal `Object.is`-memoized derivation so unrelated upstream changes producing an `Object.is`-equal source value do not trigger redundant refetches. When `source()` returns `null`, `undefined`, or `false`, any active request is aborted, the monotonic version increments, and state transitions to `{ status: "idle", data: undefined, error: undefined }`. All other values (including `0` and `""`) trigger a fetch.
- **`refetch()` & `abort()`:** Calling `refetch()` re-evaluates `source()` untracked; if inactive (`null`/`undefined`/`false`), it is a no-op, otherwise it aborts any in-flight request, increments `version`, and starts a new fetch. Calling `abort()` aborts any in-flight request, increments `version`, and transitions `"pending"` state to `{ status: "idle", data: undefined, error: undefined }`.
- **`retainPreviousData` (default `true`):**
  - When `true`, entering `"pending"` or `"error"` retains the last successful `data` value (`prevData`), allowing stale-while-revalidating UI without blank flicker.
  - When `false`, entering `"pending"` or `"error"` resets `data` to `undefined`.
- **`initialData`:** Seeds `prevData` and initial state `{ status: "success", data: initialData, error: undefined }` until an active source begins fetching.

### 6.2 Cancellation, Monotonic Version Guard & Disposal Safety

- Each fetch allocates a new `AbortController` and increments an independent per-resource monotonic `version` integer (`requestId`).
- Source change, `refetch()`, `abort()`, or `dispose()` immediately calls `controller.abort()` **and** increments `version`.
- **Stale completion rejection:** When any promise fulfills **or** rejects, if `capturedVersion !== currentVersion` or `disposed === true`, the completion is silently discarded (zero state writes, zero unhandled rejections)—even when the fetcher ignores `ctx.signal`.
- **Disposal guard:** A `resource` created within an `Owner` automatically registers `onCleanup(() => res.dispose())`. Post-disposal completions never mutate signals or trigger observers.
- **Synchronous throws in `fetcher`:** Caught and converted into an error state transition for that `requestId` (if still current).
- **Async boundary & batching:** No `batch()` is ever held open across `await`. When a current completion resolves or rejects, the resulting state update enters a fresh `batch()` so `state`, `status`, `data`, `error`, and `loading` update atomically.
- **Narrow scope:** `resource` does not implement caching, request deduplication, retries, optimistic rollback, or distributed sync.

---

## 7. Structured Diagnostics & Inspection

### 7.1 Versioned JSON Schema (`schemaVersion: "1.0.0"`)

All diagnostics, CLI outputs, and live inspection responses carry `"schemaVersion": "1.0.0"`.

```ts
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

export type LoomCompileCode =
  | "LOOM_COMPILE_PARSE_ERROR"
  | "LOOM_COMPILE_UNSUPPORTED_SPREAD"
  | "LOOM_COMPILE_RAW_HTML_FORBIDDEN"
  | "LOOM_COMPILE_FOR_MISSING_KEY"
  | "LOOM_COMPILE_INVALID_BINDING_TARGET"
  | "LOOM_COMPILE_CONFLICTING_BINDING"
  | "LOOM_COMPILE_NON_WRITABLE_BINDING"
  | "LOOM_COMPILE_TOP_LEVEL_GET"
  | "LOOM_COMPILE_UNSUPPORTED_SYNTAX";

export type LoomRuntimeCode =
  | "LOOM_RUNTIME_WRITE_IN_COMPUTED"
  | "LOOM_RUNTIME_WRITE_IN_EFFECT"
  | "LOOM_RUNTIME_CYCLE"
  | "LOOM_RUNTIME_READONLY_BINDING"
  | "LOOM_RUNTIME_DUPLICATE_KEY"
  | "LOOM_RUNTIME_NO_OWNER"
  | "LOOM_RUNTIME_DISPOSED_OWNER"
  | "LOOM_RUNTIME_ASYNC_BATCH"
  | "LOOM_RUNTIME_EFFECT_ERROR"
  | "LOOM_RUNTIME_CLEANUP_ERROR";

export type LoomDiagnosticCode = LoomCompileCode | LoomRuntimeCode;

export interface LoomDiagnostic {
  schemaVersion: "1.0.0";
  code: LoomDiagnosticCode;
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
```

- `LoomRuntimeError` is exported from `@loom-ui/core` and used by all runtime packages (`@loom-ui/core`, `@loom-ui/dom`, `@loom-ui/inspect`).
- `error.message` includes `[${diagnostic.code}] ${diagnostic.message}`, `error.code === diagnostic.code`, and `error.diagnostic` carries the exact `schemaVersion: "1.0.0"` diagnostic object (`phase: "runtime"`).
- Constructing or throwing a runtime error via `@loom-ui/core`'s diagnostic emitter automatically notifies any attached runtime diagnostic listener / inspector.

### 7.2 Stable Diagnostic Codes

| Code | Phase | Severity | Trigger |
|---|---|---|---|
| `LOOM_COMPILE_PARSE_ERROR` | compile | error | TypeScript/TSX syntax parse failure |
| `LOOM_COMPILE_UNSUPPORTED_SPREAD` | compile | error | Spread attribute on intrinsic DOM element |
| `LOOM_COMPILE_RAW_HTML_FORBIDDEN` | compile | error | `innerHTML` / `outerHTML` / `dangerouslySetInnerHTML` used |
| `LOOM_COMPILE_FOR_MISSING_KEY` | compile | error | `<For>` without required `key` prop |
| `LOOM_COMPILE_INVALID_BINDING_TARGET` | compile | error | `bindValue`/`bindChecked` on unsupported element |
| `LOOM_COMPILE_CONFLICTING_BINDING` | compile | error | `bindValue`+`value` or `bindChecked`+`checked` conflict |
| `LOOM_COMPILE_NON_WRITABLE_BINDING` | compile | error | Non-writable/literal expression in `bindValue`/`bindChecked` |
| `LOOM_COMPILE_TOP_LEVEL_GET` | compile | warning | `.get()` called directly at component setup top level |
| `LOOM_COMPILE_UNSUPPORTED_SYNTAX` | compile | error | Unsupported JSX syntax (e.g., unknown XML namespace) |
| `LOOM_RUNTIME_WRITE_IN_COMPUTED` | runtime | error | Signal write during `computed` evaluation |
| `LOOM_RUNTIME_WRITE_IN_EFFECT` | runtime | error | Synchronous signal write during `effect` body/cleanup |
| `LOOM_RUNTIME_CYCLE` | runtime | error | Recursive/cyclic `computed` evaluation (includes `cyclePath`) |
| `LOOM_RUNTIME_READONLY_BINDING` | runtime | error | Read-only target passed to `bindValue`/`bindChecked` |
| `LOOM_RUNTIME_DUPLICATE_KEY` | runtime | error | Duplicate key detected in `<For>` reconciliation |
| `LOOM_RUNTIME_NO_OWNER` | runtime | warning | `onCleanup` called outside any active owner/effect |
| `LOOM_RUNTIME_DISPOSED_OWNER` | runtime | warning | Effect/cleanup registered under an already-disposed owner |
| `LOOM_RUNTIME_ASYNC_BATCH` | runtime | warning | `batch()` callback returned a Promise/thenable |
| `LOOM_RUNTIME_EFFECT_ERROR` | runtime | error | Unhandled error thrown during effect execution |
| `LOOM_RUNTIME_CLEANUP_ERROR` | runtime | error | Error thrown during cleanup execution |

### 7.3 Identity Model & Stability Limits

- **Compiler ID (`compilerId`):** Deterministic structural identifier `c:<posixRelPath>:<enclosingSymbol>:<kind>:<ordinal>` (e.g., `c:src/App.tsx:Counter:bind:0`). Identical across repeated builds of unchanged source. **Stability limit:** changes when files are renamed, sibling JSX expressions/bindings are reordered, or enclosing symbols are renamed.
- **Runtime Instance ID (`runtimeId`):** Unique monotonic per-session identifier `<kind>#<seq>` (`sig#1`, `comp#2`, `eff#3`, `own#4`, `res#5`, `dom#6`). Links optionally to `compilerId` and user `name` so multiple mounted instances of one component share a `compilerId` while holding distinct `runtimeId`s. **Stability limit:** valid only within a single process/page session and depends on runtime mount order.

### 7.4 Static Check vs. Live Runtime Inspection & Bridge

- **Static CLI (`loom-inspect check <paths...> [--json]`):** Runs `@loom-ui/compiler` offline without executing app code; outputs `{ schemaVersion: "1.0.0", diagnostics, bindings, templates }`.
- **Live Runtime Inspector (`@loom-ui/inspect`):**
  - Attaches via `attachInspector(options)` (registered on `globalThis.__LOOM_INSPECT__` in dev browser sessions).
  - **CLI-to-Runtime Bridge:**
    1. **Vite Dev Server HTTP Bridge:** In dev mode only, `@loom-ui/compiler`'s Vite plugin exposes `/__loom_inspect` (JSON-over-HTTP), relaying queries to connected browser clients over Vite's HMR WebSocket (`loom:inspect:req` / `loom:inspect:res`) so `loom-inspect live --server http://localhost:<port> <cmd> --json` inspects live running browser state directly from the terminal.
    2. **Direct/Headless Bridge:** Programmatic `LoomInspector` API and Playwright page evaluation against `window.__LOOM_INSPECT__` using the identical versioned JSON schema.
- **Inspection Queries:**
  - `graph`: Full snapshot of live nodes (`runtimeId`, `compilerId`, `name`, `kind`, `location`, `status`) and edges (`depends`, `owns`, `binds`).
  - `slice --node <id> [--direction upstream|downstream|both] [--depth N]`: Minimal causal subgraph around a target node.
  - `explain --node <id> [--event <traceId>]`: Ordered causal propagation chain explaining why `X` updated (originating write/event/batch, intermediate `computed` nodes, equality outcomes, edge changes).
  - `trace`: Bounded ring buffer (`maxTraceEvents`, default `500`) of structured reactive events. **State values are omitted by default (`captureValues: false`)**—only metadata and JS `typeof` tags are recorded unless explicitly enabled via `captureValues: true`.

### 7.5 Production Build Stripping

- Compiler dev instrumentation (`compilerId`, source locations, dev inspector registration, dev-only warnings) is gated by `dev: boolean` (false in production builds) and compile-time `__LOOM_DEV__` dead-code elimination.
- Production builds MUST NOT import `@loom-ui/inspect` or register `globalThis.__LOOM_INSPECT__`, incurring zero tracing or registry overhead.
- Core semantic safety checks (`LOOM_RUNTIME_WRITE_IN_COMPUTED`, `LOOM_RUNTIME_WRITE_IN_EFFECT`, `LOOM_RUNTIME_CYCLE`, `LOOM_RUNTIME_READONLY_BINDING`, `LOOM_RUNTIME_DUPLICATE_KEY`, glitch-free scheduling, and stale async rejection) remain active in production via O(1) guard flags so production semantics never silently diverge from development.
