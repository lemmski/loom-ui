import { signal, type Readable } from "@loom-ui/core";
import { getRuntimeStats } from "@loom-ui/core/internal";
import { getDomRuntimeStats, mount, type LoomNode } from "@loom-ui/dom";

export interface TelemetryHostProps {
  visible: Readable<boolean>;
  status: Readable<string>;
  intervalMs?: number;
  onWindowEvent?: (detail: string) => void;
  onTick?: () => void;
  onStatusObserved?: (status: string) => void;
}

export type TelemetryHostComponent = (props: TelemetryHostProps) => LoomNode;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

/**
 * Independent automated acceptance check for Task 03 (Leaked Subscription).
 * Tracks real runtime stats (`getRuntimeStats` + `getDomRuntimeStats`),
 * zombie window listeners, and zombie intervals across repeated mount/unmount cycles.
 * Cleans up leaked window listeners/intervals from failing starter fixtures in `finally`
 * so subsequent tests remain isolated.
 */
export async function verifyLeakedSubscription(
  Component: TelemetryHostComponent
): Promise<void> {
  // Wrap window.addEventListener & setInterval purely to track/cleanup leaks after test finishes
  const origAddListener = window.addEventListener.bind(window);
  const origRemoveListener = window.removeEventListener.bind(window);
  const origSetInterval = window.setInterval.bind(window);
  const origClearInterval = window.clearInterval.bind(window);

  const trackedListeners = new Set<{ type: string; listener: EventListenerOrEventListenerObject }>();
  const trackedIntervals = new Set<number>();

  window.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions
  ) => {
    if (listener !== null && type === "loom-telemetry") {
      trackedListeners.add({ type, listener });
    }
    origAddListener(type, listener as EventListenerOrEventListenerObject, options);
  }) as typeof window.addEventListener;

  window.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions
  ) => {
    if (listener !== null && type === "loom-telemetry") {
      for (const entry of trackedListeners) {
        if (entry.type === type && entry.listener === listener) {
          trackedListeners.delete(entry);
          break;
        }
      }
    }
    origRemoveListener(type, listener as EventListenerOrEventListenerObject, options);
  }) as typeof window.removeEventListener;

  window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    const id = origSetInterval(handler, timeout, ...args);
    trackedIntervals.add(id);
    return id;
  }) as typeof window.setInterval;

  window.clearInterval = ((id?: number) => {
    if (id !== undefined) {
      trackedIntervals.delete(id);
    }
    origClearInterval(id);
  }) as typeof window.clearInterval;

  const container = document.createElement("div");
  document.body.appendChild(container);

  const visible = signal(false, { name: "telemetryVisible" });
  const status = signal("healthy", { name: "telemetryStatus" });

  let windowEventsSeen: string[] = [];
  let tickCount = 0;
  let observedStatuses: string[] = [];

  const preMountCore = getRuntimeStats();
  const preMountDom = getDomRuntimeStats();

  const dispose = mount(
    () =>
      Component({
        visible,
        status,
        intervalMs: 15,
        onWindowEvent(detail) {
          windowEventsSeen.push(detail);
        },
        onTick() {
          tickCount += 1;
        },
        onStatusObserved(s) {
          observedStatuses.push(s);
        },
      }),
    container
  );

  try {
    const hiddenBaselineCore = getRuntimeStats();
    const hiddenBaselineDom = getDomRuntimeStats();

    // 1. Mount panel and verify live behavior
    visible.set(true);
    assert(
      container.querySelector('[data-testid="telemetry-panel"]') !== null,
      "Panel should be mounted when visible=true"
    );

    windowEventsSeen = [];
    window.dispatchEvent(new CustomEvent("loom-telemetry", { detail: "ping-1" }));
    assert(
      windowEventsSeen.length === 1 && windowEventsSeen[0] === "ping-1",
      `Expected 1 window event while mounted, got ${JSON.stringify(windowEventsSeen)}`
    );
    assert(
      container.querySelector('[data-testid="telemetry-events"]')?.textContent?.trim() === "1",
      "Displayed event count should update to 1"
    );

    observedStatuses = [];
    status.set("degraded");
    assert(
      observedStatuses.length === 1 && observedStatuses[0] === "degraded",
      `Expected 1 status observation, got ${JSON.stringify(observedStatuses)}`
    );

    const ticksBefore = tickCount;
    await new Promise((r) => setTimeout(r, 40));
    assert(tickCount > ticksBefore, "Expected interval tick while panel is mounted");

    // 2. Repeatedly mount/unmount 5 more cycles
    for (let i = 0; i < 5; i++) {
      visible.set(false);
      visible.set(true);
    }
    visible.set(false);

    assert(
      container.querySelector('[data-testid="telemetry-panel"]') === null,
      "Panel should be unmounted when visible=false"
    );

    // 3. Verify ZERO zombie window listeners, ZERO zombie intervals, ZERO zombie effects
    windowEventsSeen = [];
    window.dispatchEvent(new CustomEvent("loom-telemetry", { detail: "zombie-ping" }));
    assert(
      windowEventsSeen.length === 0,
      `Leaked window listener(s): received ${windowEventsSeen.length} callback(s) after unmount`
    );

    observedStatuses = [];
    status.set("offline");
    assert(
      observedStatuses.length === 0,
      `Leaked status effect(s): observed ${observedStatuses.length} update(s) after unmount`
    );

    const ticksAfterHide = tickCount;
    await new Promise((r) => setTimeout(r, 45));
    assert(
      tickCount === ticksAfterHide,
      `Leaked interval timer(s): fired ${tickCount - ticksAfterHide} tick(s) after unmount`
    );

    // 4. Exact hidden-state runtime + DOM leak stats check
    const afterCyclesCore = getRuntimeStats();
    const afterCyclesDom = getDomRuntimeStats();
    assert(
      afterCyclesCore.activeOwners === hiddenBaselineCore.activeOwners,
      `Leaked owners: expected ${hiddenBaselineCore.activeOwners}, got ${afterCyclesCore.activeOwners}`
    );
    assert(
      afterCyclesCore.activeEffects === hiddenBaselineCore.activeEffects,
      `Leaked effects: expected ${hiddenBaselineCore.activeEffects}, got ${afterCyclesCore.activeEffects}`
    );
    assert(
      afterCyclesCore.activeSubscriptions === hiddenBaselineCore.activeSubscriptions,
      `Leaked subscriptions: expected ${hiddenBaselineCore.activeSubscriptions}, got ${afterCyclesCore.activeSubscriptions}`
    );
    assert(
      afterCyclesCore.activeResources === hiddenBaselineCore.activeResources,
      `Leaked resources: expected ${hiddenBaselineCore.activeResources}, got ${afterCyclesCore.activeResources}`
    );
    assert(
      afterCyclesDom.activeListeners === hiddenBaselineDom.activeListeners,
      `Leaked DOM listeners: expected ${hiddenBaselineDom.activeListeners}, got ${afterCyclesDom.activeListeners}`
    );
    assert(
      afterCyclesDom.activeBindings === hiddenBaselineDom.activeBindings,
      `Leaked DOM bindings: expected ${hiddenBaselineDom.activeBindings}, got ${afterCyclesDom.activeBindings}`
    );

    // 5. Full root disposal returns to exact pre-mount baseline
    dispose();
    const postDisposeCore = getRuntimeStats();
    const postDisposeDom = getDomRuntimeStats();
    assert(
      postDisposeCore.activeOwners === preMountCore.activeOwners &&
        postDisposeCore.activeEffects === preMountCore.activeEffects &&
        postDisposeCore.activeSubscriptions === preMountCore.activeSubscriptions &&
        postDisposeCore.activeResources === preMountCore.activeResources,
      `Core runtime stats did not return to pre-mount baseline: expected ${JSON.stringify(preMountCore)}, got ${JSON.stringify(postDisposeCore)}`
    );
    assert(
      postDisposeDom.activeListeners === preMountDom.activeListeners &&
        postDisposeDom.activeBindings === preMountDom.activeBindings,
      `DOM runtime stats did not return to pre-mount baseline: expected ${JSON.stringify(preMountDom)}, got ${JSON.stringify(postDisposeDom)}`
    );
  } finally {
    dispose();
    for (const id of trackedIntervals) {
      origClearInterval(id);
    }
    for (const entry of trackedListeners) {
      origRemoveListener(entry.type, entry.listener);
    }
    window.addEventListener = origAddListener;
    window.removeEventListener = origRemoveListener;
    window.setInterval = origSetInterval;
    window.clearInterval = origClearInterval;
    container.remove();
  }
}
