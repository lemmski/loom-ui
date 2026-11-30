# Task 03: Repair Leaked Window Listeners, Timers & Unowned Effects

## Goal
Repair the resource leaks in `TelemetryHost` (`index.tsx`) so repeatedly mounting and unmounting the conditional `<TelemetryPanel>` leaves zero leaked effects, subscriptions, DOM listeners, window listeners, or timers.

## Seeded Bugs in `starter/index.tsx`
- Registers a `window` `"loom-telemetry"` event listener without removing it on scope disposal.
- Starts a `setInterval` timer without clearing it on scope disposal.
- Creates an unowned reactive `effect` via `runWithOwner(null, ...)` without disposing it on scope disposal.

## Requirements
1. Keep the exported component signature:
   ```ts
   export interface TelemetryHostProps {
     visible: Readable<boolean>;
     status: Readable<string>;
     intervalMs?: number;
     onWindowEvent?: (detail: string) => void;
     onTick?: () => void;
     onStatusObserved?: (status: string) => void;
   }
   export function TelemetryHost(props: TelemetryHostProps): LoomNode;
   ```
2. Render `<div data-testid="telemetry-host">` containing `<Show when={props.visible.get()} fallback={<span data-testid="telemetry-hidden">Hidden</span>}>` mounting `<section data-testid="telemetry-panel">` with:
   - `<span data-testid="telemetry-status">{props.status.get()}</span>`
   - `<span data-testid="telemetry-events">{eventCount.get()}</span>`
   - `<span data-testid="telemetry-ticks">{tickCount.get()}</span>`
3. While `props.visible.get()` is `true`:
   - Dispatching `new CustomEvent("loom-telemetry", { detail })` on `window` increments `eventCount` and calls `props.onWindowEvent?.(String(detail))` exactly once per mounted instance.
   - Each `intervalMs` (default `50`) interval tick increments `tickCount` and calls `props.onTick?.()`.
   - Changes to `props.status` call `props.onStatusObserved?.(props.status.get())`.
4. When `props.visible` transitions `true -> false` (and on root unmount):
   - All `window` listeners, interval timers, and reactive effects MUST be torn down immediately via Loom's ownership and `onCleanup`.
   - After repeated mount/unmount cycles, `getRuntimeStats()` (`activeOwners`, `activeEffects`, `activeSubscriptions`, `activeResources`) and `getDomRuntimeStats()` (`activeListeners`, `activeBindings`) MUST return to their exact baseline counts.
5. Must compile cleanly under `loom-inspect check` with zero errors and zero warnings.
