# Loom SSR & Hydration Architecture Note

**Status:** Architectural design note only — **SSR and hydration are NOT implemented in v0.1.**  
**Audit Confirmation:** Verified across `packages/core/src/`, `packages/dom/src/`, `packages/compiler/src/`, and `packages/inspect/src/` that **zero stubbed SSR or hydration APIs** (`renderToString`, `renderToStream`, `hydrate`, `isServer`, etc.) are exported anywhere in `@loom-ui/*`.

This document specifies how SSR and client hydration would be engineered cleanly on top of Loom's semantics, documents explicitly deferred milestones, and provides an honest critique of current v0.1 design decisions that create friction for SSR, hydration, streaming, resumability, or concurrent rendering.

---

## 1. Required Architectural Pillars for Future SSR & Hydration

### 1.1 Request-Local State Isolation

In a multi-request Node.js or WinterCG server, concurrent renders (especially any async render waiting on `resource()` promises) MUST NOT share reactive graph state.

**Target Design:**
- Extract all mutable runtime scheduler state into an explicit `ReactiveContext` instance (`currentOwner`, `currentObserver`, `currentFrame`, `execPhase`, `activePhaseNodeId`, `batchDepth`, `isFlushing`, `evalStack`, `pendingEffects`, `ownerMap`, per-request ID counter).
- Bind `ReactiveContext` to each SSR request via Node's `AsyncLocalStorage<ReactiveContext>` (while keeping a zero-overhead module singleton fast path in browser builds where execution is single-document/single-threaded).
- Create a fresh root `Owner` per SSR request and **unconditionally dispose** it in `finally` once HTML emission completes (or when the client connection aborts), guaranteeing zero cross-request leaks of timers, `AbortController`s, or subscriptions.
- Separate SSR rendering from client side effects: DOM-mutating `effect()`s (`setText`, `setProp`, `addEvent`, `bindValue`) MUST NOT execute on the server; only synchronous template/expression evaluation and SSR-participating `resource()` reads run during the server render pass.

### 1.2 Deterministic Hydration Identifiers

Hydration requires the server and client to match dynamic slots, control-flow ranges, and `resource()` instances identically without relying on session-global counters.

**Target Design:**
- Do **not** use Loom's session-global `runtimeId` (`sig#1`, `own#4` from `packages/core/src/dev.ts:nextRuntimeId`) for hydration—it depends on global process history and concurrent request interleaving.
- Combine Loom's deterministic structural `compilerId` (`c:<relPath>:<symbol>:<kind>:<ordinal>` in `packages/compiler/src/transform.ts:allocCompilerId`) with a **tree-scoped hierarchical hydration cursor** maintained per `ReactiveContext`:
  - Each `createComponent`, `<Show>`, `<For>`, `<ErrorBoundary>`, and dynamic `insert()` pushes a deterministic scope frame (`0`, `1`, `2`, ... within its parent scope).
  - Inside `<For>`, each row pushes its mandatory stable `key(item)` (`h:<parentPath>:k(<key>)`) so keyed rows correlate unambiguously even if data ordering shifts.
- Emit minimal HTML hydration boundary comments only in the SSR compiler target (`<!--$0-->...<!--/$0-->` for multi-node slots, `<Show>`, `<For>`, `<ErrorBoundary>`, and text boundaries where adjacent text nodes would otherwise coalesce during HTML parsing).
- During client hydration (`hydrate(render, container)`), the runtime walks existing DOM nodes using the same deterministic cursor instead of cloning `<template>` elements, adopting existing `Element`/`Text` nodes and attaching reactive bindings and event listeners directly.

### 1.3 Safe State & Resource Serialization

Hydrating async `resource()` state without double-fetching requires transferring resolved server data safely into the HTML document.

**Target Design:**
- **XSS-safe payload embedding:** Embed serialized data inside `<script type="application/json" id="__LOOM_SSR_DATA__">` (never raw `JSON.stringify` inside an executable `<script>` block), escaping `<` -> `\u003c`, `>` -> `\u003e`, `&` -> `\u0026`, raw U+2028 (LINE SEPARATOR) -> `\u2028`, and raw U+2029 (PARAGRAPH SEPARATOR) -> `\u2029` so untrusted user strings containing `</script>` or JS line terminators can never break out of the script tag.
- **Extended value encoding:** Plain JSON drops `undefined`, turns `NaN`/`Infinity`/`-0` into `null`/`0`, and stringifies `Date` objects. Use a compact, explicitly bounded tagged serializer (supporting `undefined`, `NaN`, `Infinity`, `-Infinity`, `-0`, `Date`, `URL`, `Map`, `Set`, `BigInt`, and rejecting non-serializable functions/DOM nodes with a clear SSR diagnostic).
- **`resource()` data handoff:**
  - During SSR, each `resource()` derives its deterministic hydration key from the active scope cursor, registers its in-flight Promise with the request's `SsrContext`, and resolves before finalizing HTML (or flushes as a streaming chunk in a later streaming milestone).
  - Resolved `{ status: "success", data, sourceKey }` (or opt-in serialized error metadata—never leaking raw server stack traces in production!) is written into `__LOOM_SSR_DATA__[hydrationKey]`.
  - During client hydration, `resource()` checks `__LOOM_SSR_DATA__[hydrationKey]` once on mount: if present and its `source()` matches, it seeds `initialData` / `"success"` state directly and skips the duplicate initial network fetch while keeping reactive refetching active on subsequent `source()` changes.

### 1.4 Hydration Mismatch Detection & Structured Diagnostics

Silent DOM/cursor drift during hydration causes catastrophic bugs (attaching event handlers or text bindings to the wrong sibling nodes).

**Target Design:**
- Add a structured runtime diagnostic code `LOOM_RUNTIME_HYDRATION_MISMATCH` (`schemaVersion: "1.0.0"`, `phase: "runtime"`, `severity: "error"` in dev / recoverable warning in prod) containing:
  - `compilerId` and deterministic `hydrationKey`,
  - `location` (in dev builds),
  - `details`: `{ expectedTag, actualNodeType, actualTag, expectedAnchor, path }`,
  - `suggestion`: concrete causes (nondeterministic `Date.now()` / `Math.random()` during render, invalid HTML nesting such as `<div>` inside `<p>`, browser extension DOM mutations, or stale client bundle).
- **Safe fallback recovery:** When a mismatch is detected at a component, `<Show>`, `<For>`, or `<ErrorBoundary>` boundary, abort cursor adoption inside that boundary, remove the mismatched server nodes between the boundary's start/end markers, and cleanly client-mount the boundary using the normal `template()` path. Never continue positional `.firstChild`/`.nextSibling` traversal past a mismatched node.

### 1.5 Preserving Pre-Hydration User Input

Users frequently type into `<input>`/`<textarea>`, click checkboxes, or change `<select>` options in server-rendered HTML **before** JavaScript finishes downloading and hydrating.

**Target Design:**
- During client hydration, `bindValue` and `bindChecked` MUST NOT blindly overwrite DOM form controls with SSR initial signal values:
  1. **Dirty-DOM detection at bind time:**
     - Text `<input>` / `<textarea>`: if `el.value !== el.defaultValue`, the user edited the control pre-hydration.
     - Checkbox `<input>`: if `el.checked !== el.defaultChecked`, the user toggled it pre-hydration.
     - `<select>`: compare currently selected `<option>`(s) against `option.defaultSelected`.
     - If `document.activeElement === el` (including active IME composition before hydration completes), preserve focus, caret/selection range, and any in-progress composition buffer without writing `el.value`.
  2. **DOM -> Model reconciliation:** When pre-hydration user input is detected, reconcile **DOM -> Model** inside a single `batch()` (`target.set(el.value)` / `target.set(el.checked)`) *before* activating the Model -> DOM sync effect so downstream `computed()` validations and totals immediately reflect what the user already typed.
  3. **Optional pre-hydration event replay:** Because a user might edit a field back to its `defaultValue` or click a non-form button before hydration, an optional tiny inline pre-hydration script may mark interacted controls (`data-loom-dirty="1"`) or queue click intents for explicit replay; the base contract guarantees at minimum never clobbering diverged form controls.

---

## 2. Explicitly Deferred Milestones

The following capabilities are **intentionally deferred** beyond Loom v0.1 and are not partially stubbed:
- **SSR & Hydration runtime/compiler targets** (`renderToString`, `hydrate`, SSR compiler mode).
- **Streaming SSR** (`renderToStream`, out-of-order HTML chunk flushing, `<Suspense>` boundaries).
- **Resumability** (zero-hydration lazy closure/signal serialization).
- **Routing & Server Functions** (file/data routers, loaders, RPC actions, form progressive enhancement).
- **Concurrent / Interruptible Rendering** (time-slicing, offscreen/speculative reactive worlds).
- **Component Kit & Styling System** (accessible UI primitives, CSS-in-JS/atomic CSS toolchain).
- **Plugin Ecosystem** (third-party compiler/runtime extension hooks beyond `loomPlugin`).

---

## 3. Honest Critique of Current v0.1 Design Decisions

Inspecting Loom's actual implemented code in `packages/core/src/`, `packages/dom/src/`, and `packages/compiler/src/` reveals concrete architectural choices that optimize v0.1 simplicity and client-side speed at the direct expense of future SSR, hydration, streaming, resumability, or concurrent rendering:

1. **Module-level mutable scheduler globals (`packages/core/src/graph.ts`, `packages/core/src/dev.ts`, `packages/dom/src/dev.ts`, `packages/dom/src/two-way.ts`):**
   - `packages/core/src/graph.ts` holds 15 module-level mutable variables (`currentOwner`, `currentObserver`, `currentFrame`, `execPhase`, `activePhaseNodeId`, `activePhaseNodeName`, `currentEffectId`, `batchDepth`, `batchSeq`, `currentBatchId`, `isFlushing`, `effectCreationSeq`, `evalStack`, `pendingEffects`, `ownerMap`).
   - `packages/core/src/dev.ts` holds process-global `runtimeIdSeq`, `activeDevHooks`, and `stats`; `packages/dom/src/dev.ts` holds global `activeListeners`/`activeBindings`; `packages/dom/src/two-way.ts` holds a module-level `formResetStates` `WeakMap`.
   - **Impact:** Multi-request concurrent SSR in Node.js cannot safely import `@loom-ui/core` as-is; every read/write/batch/owner entry point must first be refactored to route through a request-local `ReactiveContext` (`AsyncLocalStorage`), which adds a small lookup cost on server paths unless split between browser and server entrypoints.

2. **Single-target client DOM compiler & positional `.firstChild`/`.nextSibling` navigation (`packages/compiler/src/transform.ts`, `packages/dom/src/template.ts`):**
   - `packages/compiler/src/transform.ts` exclusively lowers JSX into hoisted `template("...")` calls plus rigid `.firstChild` / `.nextSibling` traversal chains.
   - `packages/dom/src/template.ts` directly calls global `document.createElement("template")` and caches `(cachedDoc, cachedNode)` in module closure scope; `packages/dom/src/nodes.ts:getOwnerDoc` falls back to global `document`.
   - **Impact:** Supporting SSR requires building a second compiler codegen mode (string/template-literal concatenation with HTML escaping and hydration markers) and a hydration-capable client codegen/runtime mode that walks server DOM with mismatch verification. Positional `.firstChild`/`.nextSibling` traversal is also fragile against HTML5 parser normalization (e.g., implicit `<tbody>` insertion inside `<table><tr>...</tr></table>`, or browser text-node merging across adjacent dynamic text slots if comment separators are omitted).

3. **Unmarked runtime comment anchors & closure-tracked node arrays (`packages/dom/src/control-flow.ts`, `packages/dom/src/nodes.ts`):**
   - `createBranch`, `Show`, `For`, `ErrorBoundary`, and `insert` dynamically create bare `doc.createComment("")` anchors at mount time and track owned DOM nodes in private JS arrays (`branchNodes`, `currentRows`, `currentNodes`, `mountedNodes`).
   - **Impact:** Because anchors carry no hydration IDs and `mountValue` always inserts freshly created nodes via `parent.insertBefore`, hydration cannot simply reuse current control-flow functions—each control-flow primitive will require a hydration adoption path that scans existing DOM ranges between matched server-emitted start/end markers before switching to normal live mutations.

4. **Single-run lexical closures make Qwik-style resumability infeasible (`packages/dom/src/component.ts`, `packages/dom/src/bindings.ts`):**
   - `createComponent` executes component functions once inside `untrack()`, creating local `signal()`, `computed()`, and event handler closures (`addEvent(el, "click", () => ...)`) captured in ordinary JavaScript lexical environments.
   - **Impact:** While this model fits **traditional SSR + fine-grained hydration** well, it cannot support **resumability** (deserializing and waking arbitrary event handlers/signals on demand without re-executing component setup functions) without a fundamental compiler rewrite to extract and serialize every lexical closure boundary.

5. **Eager initial `effect()` execution and immediate `resource()` fetches (`packages/core/src/graph.ts`, `packages/core/src/resource.ts`):**
   - Outside `batch()`, `effect()` synchronously runs its initial execution on creation, and `resource()` immediately creates `stopEffect` which kicks off `fetcher()` synchronously during component setup.
   - **Impact:** On the server, executing DOM-binding `effect()`s would crash or waste work, while skipping all `effect()`s naively would prevent `resource()` from discovering its initial `source()` and launching server-side data fetches. SSR requires decoupling `resource()` source discovery from client-only `effect()` scheduling (or running `resource` in an explicit SSR discovery mode that calls `source()` once without creating long-lived reactive subscriptions).

6. **Mount-time DOM overwrite in `bindValue` and `bindChecked` (`packages/dom/src/two-way.ts`):**
   - Both `bindValue` (lines 278–293) and `bindChecked` (lines 441–450) immediately attach a Model -> DOM `effect` that runs synchronously on mount and assigns `el.value = next` / `el.checked = next` whenever the DOM differs from the signal.
   - **Impact:** Without a hydration mode flag on `bindValue`/`bindChecked`, hydrating a server-rendered form would immediately overwrite any text or checkbox toggle the user entered before JS loaded.

7. **In-place synchronous signal mutations preclude concurrent/interruptible rendering (`packages/core/src/graph.ts`, `docs/semantics.md` §2.4–§2.5):**
   - `writeSignalNode` mutates `node.value` synchronously in place with no rollback, no snapshot isolation, and synchronous terminal observer flushing at outermost `batch()` exit.
   - **Impact:** This deliberate design keeps Loom fast, predictable, and free of VDOM/fiber overhead, but means React-style interruptible concurrent rendering (computing a speculative background render for a transition while keeping interactive inputs reading old signal values) cannot be added incrementally—it would require replacing in-place signal values with branched/versioned signal worlds and an async priority scheduler.
