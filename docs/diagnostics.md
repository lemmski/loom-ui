# Loom Structured Diagnostics & Live Inspection

**Schema Version:** `1.0.0` (`LOOM_SCHEMA_VERSION` / `LOOM_INSPECT_SCHEMA_VERSION`)  
**Packages:** `@loom-ui/core`, `@loom-ui/compiler`, `@loom-ui/inspect` (`@loom-ui/inspect`, `@loom-ui/inspect/browser`, `@loom-ui/inspect/cli`)

Loom emits versioned, machine-readable diagnostics and live reactive graph inspection reports designed for both developers and automated tooling. All static check outputs, runtime diagnostics, and live inspection responses conform to `docs/semantics.md` §7 and carry `"schemaVersion": "1.0.0"`.

---

## 1. Versioned JSON Schemas (`schemaVersion: "1.0.0"`)

### 1.1 `LoomDiagnostic` & `LoomRuntimeError`

Every compile-time and runtime diagnostic uses the exact same versioned structure:

```ts
export interface SourceLocation {
  file: string;      // POSIX-normalized relative path when rootDir is provided
  line: number;      // 1-based
  column: number;    // 1-based
  endLine?: number;
  endColumn?: number;
}

export interface LoomDiagnostic {
  schemaVersion: "1.0.0";
  code: LoomCompileCode | LoomRuntimeCode;
  severity: "error" | "warning" | "info";
  phase: "compile" | "runtime";
  message: string;
  location?: SourceLocation;
  relatedIds: string[];
  suggestion: string;
  details?: Record<string, unknown>;
}
```

Runtime errors throw `LoomRuntimeError` (exported from `@loom-ui/core`), where:
- `error.message` begins with `[${diagnostic.code}] ${diagnostic.message}`
- `error.code === diagnostic.code`
- `error.diagnostic` holds the full `LoomDiagnostic` (`phase: "runtime"`)
- Emitting or throwing via `@loom-ui/core/internal`'s diagnostic emitter automatically notifies any attached inspector.

### 1.2 Inspection Response Contracts

All CLI `--json` outputs and `LoomInspector` query results carry `schemaVersion: "1.0.0"` and a `command` discriminator. Runtime contract metadata is also exported programmatically via `LOOM_INSPECT_SCHEMA_CONTRACT` from `@loom-ui/inspect`.

| Command | Response Type | Key Fields |
|---|---|---|
| `check` | `StaticCheckReport` | `{ schemaVersion, command: "check", filesChecked, summary: { errors, warnings, info }, diagnostics, bindings, templates }` |
| `status` | `InspectorStatusReport` | `{ schemaVersion, command: "status", connected, attached, captureValues, maxTraceEvents, totalEvents, droppedEvents, diagnosticCount, stats, bridge?, dev?, connectedClients?, pendingRequests?, timeoutMs? }` |
| `graph` | `GraphSnapshot` | `{ schemaVersion, command: "graph", timestamp, stats, nodes: InspectNode[], edges: InspectEdge[] }` |
| `slice` | `CausalSliceReport` | `{ schemaVersion, command: "slice", target, resolvedTargets, direction, depth, nodes: InspectNode[], edges: InspectEdge[] }` |
| `explain` | `ExplainReport` | `{ schemaVersion, command: "explain", target, eventSeq, origin: ExplainOrigin, chain: ExplainStep[], summary, unknownReasons? }` |
| `trace` | `TraceReport` | `{ schemaVersion, command: "trace", captureValues, maxTraceEvents, totalEvents, droppedEvents, events: TraceEvent[] }` |
| `diagnostics` | `DiagnosticsReport` | `{ schemaVersion, command: "diagnostics", diagnostics: LoomDiagnostic[] }` |

### 1.3 Graph Node & Edge Semantics

- **Node kinds (`InspectNode.kind`):** `"owner" | "signal" | "computed" | "effect" | "binding" | "resource" | "dom"`
- **Node status (`InspectNode.status`):** `"active" | "disposed"` (`graph` hides disposed nodes by default unless `--include-disposed` / `{ includeDisposed: true }` is passed).
- **Edge directions (`InspectEdge = { from, to, kind }`):**
  - `"depends"`: `from` (observer: `computed` / `effect`) depends on `to` (source: `signal` / `computed`).
  - `"binds"`: `from` (consumer or `dom` binding) binds or is driven by `to` (bound `signal` / `binding`, driving `effect`, or `resource`).
  - `"owns"`: `from` (parent `owner`) owns the lifecycle of `to` (child `owner`, `effect`, `resource`, `dom`).

Because both causal edge kinds (`depends` and `binds`) point `downstream -> upstream`, `slice --direction upstream` walks outgoing causal edges to causes, `slice --direction downstream` walks incoming causal edges to dependents, and `owns` edges are included only as induced edges between selected nodes (unless the slice target itself is an `owner`), preventing unrelated sibling subtrees from bloating a causal slice.

---

## 2. All 19 Stable Diagnostic Codes

### 2.1 Compile-Time Diagnostics (`LOOM_COMPILE_*`, `phase: "compile"`)

| Code | Severity | Trigger | Repair Suggestion |
|---|---|---|---|
| `LOOM_COMPILE_PARSE_ERROR` | `error` | TypeScript/TSX syntax parse error in `@babel/parser`. | Fix the syntax error at the reported `file:line:column`. |
| `LOOM_COMPILE_UNSUPPORTED_SPREAD` | `error` | JSX attribute spread on an intrinsic DOM element (`<div {...props} />`). Component prop spreads (`<Card {...props} />`) remain allowed. | Pass explicit static or reactive props/attributes on DOM elements instead of spreading an arbitrary object. |
| `LOOM_COMPILE_RAW_HTML_FORBIDDEN` | `error` | `innerHTML`, `outerHTML`, or `dangerouslySetInnerHTML` used on a JSX element. | Use default HTML-escaped `{text}` interpolation, or explicitly opt in with `rawHtml={rawHtml(trustedHtml)}`. |
| `LOOM_COMPILE_FOR_MISSING_KEY` | `error` | `<For>` rendered without the mandatory `key` prop. | Supply a stable, unique key extractor such as `key={(item) => item.id}`. |
| `LOOM_COMPILE_INVALID_BINDING_TARGET` | `error` | `bindValue` used on an element other than `<input>`, `<textarea>`, or `<select>`; or `bindChecked` used on an element other than `<input>`. | Apply `bindValue` only to `<input>`/`<textarea>`/`<select>` and `bindChecked` only to `<input type="checkbox">`. |
| `LOOM_COMPILE_CONFLICTING_BINDING` | `error` | Both `bindValue` and `value` (or both `bindChecked` and `checked`) set on the same element. | Remove the conflicting one-way `value`/`checked` prop when using `bindValue`/`bindChecked` (use `ref` to set `defaultValue` if needed for native form reset). |
| `LOOM_COMPILE_NON_WRITABLE_BINDING` | `error` | Non-writable expression (literal, binary/conditional/template expression, arrow function, or direct `computed(...)`/`readonly(...)` call) passed to `bindValue`/`bindChecked`. | Pass a `Writable<T>` signal or an explicit `binding({ get, set })` adapter. |
| `LOOM_COMPILE_TOP_LEVEL_GET` | `warning` | Zero-argument `.get()` called directly at the top level of a single-run component function body (outside JSX expressions, `computed`, `effect`, `resource`, `binding`, or nested callbacks). | Move `.get()` inside JSX, `computed()`, or `effect()` for reactive updates, or call `.peek()` for an intentional one-time snapshot. |
| `LOOM_COMPILE_UNSUPPORTED_SYNTAX` | `error` | Unsupported JSX syntax such as unknown XML namespaces (anything other than `prop:`, `attr:`, `on:`) or namespaced element tags. | Use standard HTML/SVG tag names and supported `prop:`, `attr:`, or `on:` directives. |

### 2.2 Runtime Diagnostics (`LOOM_RUNTIME_*`, `phase: "runtime"`)

| Code | Severity | Trigger | Repair Suggestion |
|---|---|---|---|
| `LOOM_RUNTIME_WRITE_IN_COMPUTED` | `error` | Calling `.set()` or `.update()` on a `Writable` or `Binding` synchronously inside `computed()` (even inside `untrack()` or with an equal value). | Keep `computed()` pure; move state mutations into event handlers, user actions, or async callbacks. |
| `LOOM_RUNTIME_WRITE_IN_EFFECT` | `error` | Calling `.set()` or `.update()` synchronously inside an `effect()` body or synchronous cleanup callback (even with an equal value). | Derive state with `computed()` instead of chaining effect writes, or write inside an async callback/event listener registered by the effect. |
| `LOOM_RUNTIME_CYCLE` | `error` | A `computed()` transitively reads itself (`A -> B -> ... -> A`). `details.cyclePath` lists the exact cycle nodes. | Break the circular dependency so derivations form a DAG. |
| `LOOM_RUNTIME_READONLY_BINDING` | `error` | A non-writable value (`Computed`, `ReadonlySignal`, or plain value cast via `as any`) is passed to `bindValue` or `bindChecked` at runtime. | Pass a `Writable<T>` signal or an explicit `binding({ get, set })` adapter. |
| `LOOM_RUNTIME_DUPLICATE_KEY` | `error` | Two or more items produce the same key during a `<For>` list update. Committed DOM remains uncorrupted; catchable by `<ErrorBoundary>`. | Ensure every item has a unique, stable key and reject duplicate IDs before committing list state. |
| `LOOM_RUNTIME_NO_OWNER` | `warning` | `onCleanup()` called when `getOwner() === null` (e.g., at module top level or inside `computed()`). The callback is ignored. | Register `onCleanup()` inside `createRoot()`, a component setup body, or an `effect()` body. |
| `LOOM_RUNTIME_DISPOSED_OWNER` | `warning` | Creating an `effect`, `resource`, or calling `onCleanup()` under an already-disposed `Owner` (e.g., via `runWithOwner(disposedOwner, ...)`). | Check `owner.disposed` before scheduling registrations from async callbacks. |
| `LOOM_RUNTIME_ASYNC_BATCH` | `warning` | A `batch()` callback returns a `Promise`/thenable (dev mode warning). | Do not rely on `batch()` staying open across `await`; wrap post-`await` writes in a fresh `batch()`. |
| `LOOM_RUNTIME_EFFECT_ERROR` | `error` | An unhandled error is thrown during an `effect()` execution without a surrounding `<ErrorBoundary>` / owner error handler. | Wrap the failing subtree in `<ErrorBoundary>` or handle expected errors inside the effect. |
| `LOOM_RUNTIME_CLEANUP_ERROR` | `error` | An error is thrown inside an `onCleanup()` callback or returned effect teardown function (remaining cleanups still run). | Guard teardown resources (e.g., null checks or try/catch) so disposal completes cleanly. |

---

## 3. Identity Model, Privacy Defaults & Production Stripping

### 3.1 `compilerId` vs. `runtimeId` Stability Limits

- **`compilerId`** (`c:<posixRelPath>:<enclosingSymbol>:<kind>:<ordinal>`, e.g. `c:src/App.tsx:Counter:text:0`):
  - Deterministic across repeated builds of unchanged source.
  - Shared by all mounted instances of the same component (allowing `slice` to inspect every mounted instance of a template binding).
  - **Stability limit:** Changes if the file is renamed/moved, the enclosing function/component is renamed, or sibling JSX bindings are reordered.
- **`runtimeId`** (`<prefix>#<seq>`: `own#1`, `sig#2`, `comp#3`, `eff#4`, `bind#5`, `res#6`, `dom#7`):
  - Unique per live instance within a single process or browser session, allowing repeated component instances sharing a `compilerId` to be disambiguated cleanly.
  - **Stability limit:** Valid only within the current process/page session and depends on runtime creation/mount order.

### 3.2 Privacy Default (`captureValues: false`) & Bounded Ring Buffer

- **Privacy by default:** `attachInspector()` defaults to `captureValues: false`. Raw signal, computed, resource, and DOM state values are **never** stored, stringified, or retained in trace events or graph nodes—only coarse JS type tags (`"undefined" | "null" | "boolean" | "number" | "bigint" | "string" | "symbol" | "function" | "array" | "object"`) are recorded.
- **Explicit opt-in:** Passing `{ captureValues: true }` records bounded, sanitized string previews (`valuePreview`, max 120 chars, safe against circular references and throwing getters) without retaining live object references.
- **Bounded memory & honest `"unknown"` origins:** Trace events are stored in an O(1) ring buffer (`maxTraceEvents`, default `500`), tracking `totalEvents` and `droppedEvents`. When `explain` cannot determine a causal origin—because the target has not updated, was untracked before attach, or its originating action/batch/write was evicted from the ring buffer—`explain` honestly reports `origin.kind = "unknown"` and populates `unknownReasons` explaining why.

### 3.3 Production Stripping

- `@loom-ui/compiler`'s Vite plugin (`loomPlugin()`) sets `dev = command === "serve"` and defines `__LOOM_DEV__ = false` in production builds (`vite build`).
- Production compilation emits **zero** `DevBindingMeta` arguments and does not register the `/__loom_inspect` dev middleware.
- Applications must guard the browser bridge behind `if (import.meta.env.DEV)` so production bundles never import `@loom-ui/inspect` or define `globalThis.__LOOM_INSPECT__`:
  ```ts
  if (import.meta.env.DEV) {
    const { connectViteInspector } = await import("@loom-ui/inspect/browser");
    connectViteInspector({ hot: import.meta.hot });
  }
  ```
- Core semantic safety checks (`LOOM_RUNTIME_WRITE_IN_COMPUTED`, `LOOM_RUNTIME_WRITE_IN_EFFECT`, `LOOM_RUNTIME_CYCLE`, `LOOM_RUNTIME_READONLY_BINDING`, `LOOM_RUNTIME_DUPLICATE_KEY`, glitch-free scheduling, and stale async rejection) remain active in production via O(1) guard flags so production semantics never diverge from development.

---

## 4. `loom-inspect` CLI & Live Dev Bridge

### 4.1 Offline Static Check

```bash
loom-inspect check <paths...> [--json] [--root <dir>]
```

Recursively discovers `.ts`, `.tsx`, and `.jsx` files (skipping `node_modules`, `dist`, `.git`, and `.d.ts`), runs `@loom-ui/compiler` offline without executing application code, outputs human-readable or `--json` (`StaticCheckReport`), and exits with code `1` if any `error` diagnostic is found (`0` for clean or warning-only checks).

### 4.2 Live Runtime Inspection

In development mode (`vite serve`), `loomPlugin()` exposes `/__loom_inspect` on the Vite dev server and relays queries to connected browser clients over Vite's HMR WebSocket (`loom:inspect:req` / `loom:inspect:res`):

```bash
loom-inspect live --server http://localhost:5173 status [--json]
loom-inspect live --server http://localhost:5173 graph [--include-disposed] [--json]
loom-inspect live --server http://localhost:5173 slice --node <id> [--direction upstream|downstream|both] [--depth <N>] [--json]
loom-inspect live --server http://localhost:5173 explain --node <id> [--event <seq>] [--json]
loom-inspect live --server http://localhost:5173 trace [--limit <N>] [--since <seq>] [--json]
loom-inspect live --server http://localhost:5173 diagnostics [--json]
```

`<id>` accepts a `runtimeId` (`dom#15`), a `compilerId` (`c:src/App.tsx:Counter:text:0`), or a primitive `name` (`discountTier`).

---

## 5. Worked Debugging Workflow (Test-Verified)

This walkthrough is backed by an automated end-to-end test in `evals/test/debug-workflow.test.ts` (executed by `npm run eval`) running Loom's real `@loom-ui/compiler`, `@loom-ui/core`, `@loom-ui/dom`, and `@loom-ui/inspect` tools against `evals/src/debug-workflow/buggy.tsx` and `evals/src/debug-workflow/fixed.tsx`. Every JSON snippet below was captured directly from running those tools.

### Problem Statement

An `<InvoicePreview>` component (`evals/src/debug-workflow/buggy.tsx`) displays a discount tier badge (`"Standard"` vs `"VIP"` when `discountPercent >= 20`) and a live `finalTotal`. It passes `tsc --noEmit` cleanly, yet:
1. The tier badge never updates when the user clicks `+5%`.
2. Mounting the component throws a runtime error while computing `finalTotal`.

```tsx
// evals/src/debug-workflow/buggy.tsx (excerpt)
export function BuggyInvoicePreview(props: InvoicePreviewProps): LoomNode {
  const auditCount = signal(0, { name: "auditCount" });

  // Bug A: top-level .get() snapshot inside single-run component setup
  const tierLabel = props.discountPercent.get() >= 20 ? "VIP" : "Standard";

  // Bug B: forbidden signal write during computed evaluation
  const finalTotal = computed(
    () => {
      auditCount.update((n) => n + 1);
      return props.subtotal * (1 - props.discountPercent.get() / 100);
    },
    { name: "finalTotal" }
  );
  // ...
}
```

### Step 1 — Diagnose Bug A Offline with `loom-inspect check --json`

Running:

```bash
loom-inspect check evals/src/debug-workflow/buggy.tsx --root evals --json
```

immediately flags the top-level `.get()` snapshot at line 23 (`LOOM_COMPILE_TOP_LEVEL_GET`) and also shows `staticDeps: []` on the tier-badge binding (`c:src/debug-workflow/buggy.tsx:BuggyInvoicePreview:insert:0`), proving it has zero reactive dependencies:

```json
{
  "schemaVersion": "1.0.0",
  "command": "check",
  "filesChecked": 1,
  "summary": {
    "errors": 0,
    "warnings": 1,
    "info": 0
  },
  "diagnostics": [
    {
      "schemaVersion": "1.0.0",
      "code": "LOOM_COMPILE_TOP_LEVEL_GET",
      "severity": "warning",
      "phase": "compile",
      "message": "Calling 'props.discountPercent.get()' at the top level of component 'BuggyInvoicePreview' reads a non-reactive one-time snapshot because Loom components run once untracked.",
      "relatedIds": [
        "BuggyInvoicePreview",
        "props.discountPercent"
      ],
      "suggestion": "Move 'props.discountPercent.get()' inside JSX, computed(), or effect() for reactive updates, or replace it with 'props.discountPercent.peek()' for an intentional one-time snapshot.",
      "location": {
        "file": "src/debug-workflow/buggy.tsx",
        "line": 23,
        "column": 21,
        "endLine": 23,
        "endColumn": 48
      },
      "details": {
        "component": "BuggyInvoicePreview",
        "receiver": "props.discountPercent"
      }
    }
  ],
  "bindings": [
    {
      "compilerId": "c:src/debug-workflow/buggy.tsx:BuggyInvoicePreview:insert:0",
      "kind": "insert",
      "enclosingSymbol": "BuggyInvoicePreview",
      "location": {
        "file": "src/debug-workflow/buggy.tsx",
        "line": 36,
        "column": 38,
        "endLine": 36,
        "endColumn": 49
      },
      "staticDeps": []
    },
    {
      "compilerId": "c:src/debug-workflow/buggy.tsx:BuggyInvoicePreview:text:0",
      "kind": "text",
      "enclosingSymbol": "BuggyInvoicePreview",
      "location": {
        "file": "src/debug-workflow/buggy.tsx",
        "line": 37,
        "column": 39,
        "endLine": 37,
        "endColumn": 74
      },
      "staticDeps": [
        "finalTotal"
      ]
    },
    {
      "compilerId": "c:src/debug-workflow/buggy.tsx:BuggyInvoicePreview:event:0",
      "kind": "event",
      "enclosingSymbol": "BuggyInvoicePreview",
      "location": {
        "file": "src/debug-workflow/buggy.tsx",
        "line": 41,
        "column": 9,
        "endLine": 41,
        "endColumn": 67
      },
      "staticDeps": [],
      "target": "click"
    }
  ],
  "templates": [
    {
      "compilerId": "c:src/debug-workflow/buggy.tsx:BuggyInvoicePreview:tmpl:0",
      "id": "_tmpl$0",
      "html": "<section data-testid=\"invoice-preview\"><span data-testid=\"tier-badge\"></span><span data-testid=\"final-total\"> </span><button type=\"button\" data-testid=\"add-5-btn\">+5%</button></section>",
      "enclosingSymbol": "BuggyInvoicePreview",
      "location": {
        "file": "src/debug-workflow/buggy.tsx",
        "line": 35,
        "column": 5,
        "endLine": 45,
        "endColumn": 15
      }
    }
  ]
}
```

### Step 2 — Diagnose Bug B Live with `diagnostics`

Mounting `BuggyInvoicePreview` with `attachInspector()` captures the exact runtime error in `inspector.diagnostics()` (or `loom-inspect live --server <url> diagnostics --json`), naming both the offending computed (`comp#4`, `finalTotal`) and the mutated signal (`sig#3`, `auditCount`):

```json
{
  "schemaVersion": "1.0.0",
  "command": "diagnostics",
  "diagnostics": [
    {
      "schemaVersion": "1.0.0",
      "code": "LOOM_RUNTIME_WRITE_IN_COMPUTED",
      "severity": "error",
      "phase": "runtime",
      "message": "Cannot write to auditCount (sig#3) during evaluation of computed finalTotal (comp#4).",
      "relatedIds": [
        "comp#4",
        "sig#3"
      ],
      "suggestion": "Computed derivations must not mutate reactive state. Move signal writes to an event handler, user action, or async callback."
    }
  ]
}
```

### Step 3 — Targeted Repair (`evals/src/debug-workflow/fixed.tsx`)

1. Derive `discountTier` inside a pure `computed()` instead of reading `.get()` at setup top level.
2. Remove the forbidden `auditCount.update(...)` write inside `finalTotal`.

Re-running `loom-inspect check evals/src/debug-workflow/fixed.tsx --root evals --json` confirms `0` errors, `0` warnings, and static dependency `["discountTier"]` on the tier-badge binding (`c:src/debug-workflow/fixed.tsx:FixedInvoicePreview:insert:0`).

### Step 4 — Verify Behavior & Causal Propagation with Live `slice`, `explain`, and `trace`

#### 4a. Observing Early Equality Cutoff (`+5%`: `10% -> 15%`)

Clicking `+5%` updates `finalTotal` (`$180.00 -> $170.00`), while `discountTier` re-evaluates `"Standard" -> "Standard"` and cuts off downstream DOM updates. Querying `explain --node discountTier --json`:

```json
{
  "schemaVersion": "1.0.0",
  "command": "explain",
  "target": {
    "runtimeId": "comp#13",
    "kind": "computed",
    "status": "active",
    "updateCount": 2,
    "createdAtSeq": 3,
    "name": "discountTier",
    "ownerId": "own#12",
    "lastUpdatedSeq": 22,
    "valueType": "string"
  },
  "eventSeq": 22,
  "origin": {
    "kind": "dom-event",
    "eventSeq": 20,
    "batchId": 1,
    "nodeId": "dom#21",
    "nodeName": "FixedInvoicePreview.click",
    "compilerId": "c:src/debug-workflow/fixed.tsx:FixedInvoicePreview:event:0",
    "eventName": "click",
    "label": "DOM event \"click\" (FixedInvoicePreview.click)"
  },
  "chain": [
    {
      "seq": 19,
      "kind": "batch:start",
      "outcome": "started",
      "detail": "Batch #1 started"
    },
    {
      "seq": 20,
      "kind": "action",
      "nodeId": "dom#21",
      "nodeName": "FixedInvoicePreview.click",
      "compilerId": "c:src/debug-workflow/fixed.tsx:FixedInvoicePreview:event:0",
      "nodeKind": "dom",
      "outcome": "started",
      "detail": "DOM event \"click\" dispatched (FixedInvoicePreview.click)"
    },
    {
      "seq": 21,
      "kind": "signal:write",
      "nodeId": "sig#11",
      "nodeName": "discountPercent",
      "nodeKind": "signal",
      "outcome": "changed",
      "valueType": "number",
      "detail": "Signal discountPercent (sig#11) written (number)"
    },
    {
      "seq": 22,
      "kind": "computed:eval",
      "nodeId": "comp#13",
      "nodeName": "discountTier",
      "nodeKind": "computed",
      "outcome": "unchanged-cutoff",
      "valueType": "string",
      "detail": "Computed discountTier (comp#13) re-evaluated with equal output (early cutoff)"
    }
  ],
  "summary": "discountTier (comp#13) re-evaluated at event #22 due to DOM event \"click\" (FixedInvoicePreview.click), produced an equal value, and cut off downstream propagation (early cutoff)."
}
```

#### 4b. Minimal Causal `slice` Around the Tier DOM Binding (`+15%`: `15% -> 30%`)

Clicking `+15%` transitions `discountTier` from `"Standard"` to `"VIP"`. Querying `slice --node c:src/debug-workflow/fixed.tsx:FixedInvoicePreview:insert:0 --direction upstream --depth 3 --json` returns **only** the 4 nodes causally feeding the tier badge (omitting unrelated sibling computed `finalTotal` and button bindings):

```json
{
  "schemaVersion": "1.0.0",
  "command": "slice",
  "target": "c:src/debug-workflow/fixed.tsx:FixedInvoicePreview:insert:0",
  "resolvedTargets": [
    "dom#15"
  ],
  "direction": "upstream",
  "depth": 3,
  "nodes": [
    {
      "runtimeId": "sig#11",
      "kind": "signal",
      "status": "active",
      "updateCount": 2,
      "createdAtSeq": 1,
      "name": "discountPercent",
      "valueType": "number",
      "lastUpdatedSeq": 31
    },
    {
      "runtimeId": "comp#13",
      "kind": "computed",
      "status": "active",
      "updateCount": 3,
      "createdAtSeq": 3,
      "name": "discountTier",
      "ownerId": "own#12",
      "lastUpdatedSeq": 32,
      "valueType": "string"
    },
    {
      "runtimeId": "dom#15",
      "kind": "dom",
      "status": "active",
      "updateCount": 2,
      "createdAtSeq": 5,
      "compilerId": "c:src/debug-workflow/fixed.tsx:FixedInvoicePreview:insert:0",
      "name": "FixedInvoicePreview.insert",
      "location": {
        "file": "src/debug-workflow/fixed.tsx",
        "line": 29,
        "column": 38,
        "endLine": 29,
        "endColumn": 58
      },
      "ownerId": "own#12",
      "staticDeps": [
        "discountTier"
      ],
      "bindingKind": "insert",
      "lastUpdatedSeq": 35,
      "valueType": "string"
    },
    {
      "runtimeId": "eff#16",
      "kind": "effect",
      "status": "active",
      "updateCount": 2,
      "createdAtSeq": 6,
      "name": "FixedInvoicePreview.insert",
      "ownerId": "own#12",
      "lastUpdatedSeq": 36
    }
  ],
  "edges": [
    {
      "from": "dom#15",
      "to": "eff#16",
      "kind": "binds"
    },
    {
      "from": "comp#13",
      "to": "sig#11",
      "kind": "depends"
    },
    {
      "from": "eff#16",
      "to": "comp#13",
      "kind": "depends"
    }
  ]
}
```

#### 4c. Full End-to-End Causal `explain` on the Tier DOM Binding

Querying `explain --node c:src/debug-workflow/fixed.tsx:FixedInvoicePreview:insert:0 --json` reconstructs the exact chain from the originating `click` event (`event:1`) through `discountPercent` (`sig#11`), `discountTier` (`comp#13`), the driving effect (`eff#16`), and the DOM update (`dom#15`)—with raw values omitted by default (`valueType` only):

```json
{
  "schemaVersion": "1.0.0",
  "command": "explain",
  "target": {
    "runtimeId": "dom#15",
    "kind": "dom",
    "status": "active",
    "updateCount": 2,
    "createdAtSeq": 5,
    "compilerId": "c:src/debug-workflow/fixed.tsx:FixedInvoicePreview:insert:0",
    "name": "FixedInvoicePreview.insert",
    "location": {
      "file": "src/debug-workflow/fixed.tsx",
      "line": 29,
      "column": 38,
      "endLine": 29,
      "endColumn": 58
    },
    "ownerId": "own#12",
    "staticDeps": [
      "discountTier"
    ],
    "bindingKind": "insert",
    "lastUpdatedSeq": 35,
    "valueType": "string"
  },
  "eventSeq": 35,
  "origin": {
    "kind": "dom-event",
    "eventSeq": 30,
    "batchId": 2,
    "nodeId": "dom#22",
    "nodeName": "FixedInvoicePreview.click",
    "compilerId": "c:src/debug-workflow/fixed.tsx:FixedInvoicePreview:event:1",
    "eventName": "click",
    "label": "DOM event \"click\" (FixedInvoicePreview.click)"
  },
  "chain": [
    {
      "seq": 29,
      "kind": "batch:start",
      "outcome": "started",
      "detail": "Batch #2 started"
    },
    {
      "seq": 30,
      "kind": "action",
      "nodeId": "dom#22",
      "nodeName": "FixedInvoicePreview.click",
      "compilerId": "c:src/debug-workflow/fixed.tsx:FixedInvoicePreview:event:1",
      "nodeKind": "dom",
      "outcome": "started",
      "detail": "DOM event \"click\" dispatched (FixedInvoicePreview.click)"
    },
    {
      "seq": 31,
      "kind": "signal:write",
      "nodeId": "sig#11",
      "nodeName": "discountPercent",
      "nodeKind": "signal",
      "outcome": "changed",
      "valueType": "number",
      "detail": "Signal discountPercent (sig#11) written (number)"
    },
    {
      "seq": 32,
      "kind": "computed:eval",
      "nodeId": "comp#13",
      "nodeName": "discountTier",
      "nodeKind": "computed",
      "outcome": "changed",
      "valueType": "string",
      "detail": "Computed discountTier (comp#13) updated (string)"
    },
    {
      "seq": 36,
      "kind": "effect:run",
      "nodeId": "eff#16",
      "nodeName": "FixedInvoicePreview.insert",
      "nodeKind": "effect",
      "outcome": "executed",
      "detail": "Effect FixedInvoicePreview.insert (eff#16) executed (run #2)"
    },
    {
      "seq": 35,
      "kind": "dom:update",
      "nodeId": "dom#15",
      "nodeName": "FixedInvoicePreview.insert",
      "compilerId": "c:src/debug-workflow/fixed.tsx:FixedInvoicePreview:insert:0",
      "nodeKind": "dom",
      "outcome": "updated",
      "valueType": "string",
      "detail": "DOM binding FixedInvoicePreview.insert (dom#15) [insert] updated (insert:text)"
    }
  ],
  "summary": "FixedInvoicePreview.insert (dom#15) updated at event #35 via 6 causal steps originating from DOM event \"click\" (FixedInvoicePreview.click)."
}
```

#### 4d. Privacy-Preserving Bounded `trace` (`captureValues: false`)

Querying `trace --limit 6 --json` confirms raw state values (`"VIP"`, `"$140.00"`) are never stored unless `captureValues: true` is explicitly enabled:

```json
{
  "schemaVersion": "1.0.0",
  "command": "trace",
  "captureValues": false,
  "maxTraceEvents": 500,
  "totalEvents": 42,
  "droppedEvents": 0,
  "events": [
    {
      "seq": 37,
      "timestamp": 1796023880301,
      "kind": "computed:eval",
      "nodeId": "comp#14",
      "nodeKind": "computed",
      "nodeName": "finalTotal",
      "changed": true,
      "earlyCutoff": false,
      "batchId": 2,
      "triggerEventSeq": 30,
      "valueType": "number",
      "prevValueType": "number"
    },
    {
      "seq": 38,
      "timestamp": 1796023880301,
      "kind": "node:dispose",
      "nodeId": "own#23",
      "nodeKind": "owner",
      "nodeName": "FixedInvoicePreview.text:run",
      "batchId": 2
    },
    {
      "seq": 39,
      "timestamp": 1796023880301,
      "kind": "node:create",
      "nodeId": "own#25",
      "nodeKind": "owner",
      "nodeName": "FixedInvoicePreview.text:run",
      "batchId": 2
    },
    {
      "seq": 40,
      "timestamp": 1796023880301,
      "kind": "dom:update",
      "nodeId": "dom#18",
      "nodeKind": "dom",
      "bindingKind": "text",
      "nodeName": "FixedInvoicePreview.text",
      "compilerId": "c:src/debug-workflow/fixed.tsx:FixedInvoicePreview:text:0",
      "detail": "text",
      "batchId": 2,
      "triggerEventSeq": 30,
      "valueType": "string"
    },
    {
      "seq": 41,
      "timestamp": 1796023880301,
      "kind": "effect:run",
      "nodeId": "eff#19",
      "nodeKind": "effect",
      "nodeName": "FixedInvoicePreview.text",
      "runCount": 3,
      "batchId": 2,
      "triggerEventSeq": 30
    },
    {
      "seq": 42,
      "timestamp": 1796023880301,
      "kind": "batch:end",
      "batchId": 2,
      "batchDepth": 0
    }
  ]
}
```
