import { effect, onCleanup, signal, type Readable } from "@loom-ui/core";
import { addEvent, Show, type LoomNode } from "@loom-ui/dom";

export interface TelemetryHostProps {
  visible: Readable<boolean>;
  status: Readable<string>;
  intervalMs?: number;
  onWindowEvent?: (detail: string) => void;
  onTick?: () => void;
  onStatusObserved?: (status: string) => void;
}

interface TelemetryPanelProps {
  status: Readable<string>;
  intervalMs: number;
  onWindowEvent?: (detail: string) => void;
  onTick?: () => void;
  onStatusObserved?: (status: string) => void;
}

/**
 * Reference solution: every side effect (window listener, interval timer, and
 * reactive effect) is bound to the component's active Owner scope and cleaned
 * up automatically when <Show> hides the panel or the root unmounts.
 */
function TelemetryPanel(props: TelemetryPanelProps): LoomNode {
  const eventCount = signal(0, { name: "telemetryEventCount" });
  const tickCount = signal(0, { name: "telemetryTickCount" });

  // Owner-tracked DOM event listener (removed automatically on cleanup)
  addEvent(window, "loom-telemetry", (ev: Event) => {
    const detail = String((ev as CustomEvent).detail ?? "");
    eventCount.update((n) => n + 1);
    props.onWindowEvent?.(detail);
  });

  // Owner-tracked interval timer
  const timerId = window.setInterval(() => {
    tickCount.update((n) => n + 1);
    props.onTick?.();
  }, props.intervalMs);
  onCleanup(() => {
    window.clearInterval(timerId);
  });

  // Owner-scoped effect (disposed automatically when panel unmounts)
  effect(
    () => {
      const current = props.status.get();
      props.onStatusObserved?.(current);
    },
    { name: "ownedStatusEffect" }
  );

  return (
    <section data-testid="telemetry-panel">
      <span data-testid="telemetry-status">{props.status.get()}</span>
      <span data-testid="telemetry-events">{eventCount.get()}</span>
      <span data-testid="telemetry-ticks">{tickCount.get()}</span>
    </section>
  );
}

export function TelemetryHost(props: TelemetryHostProps): LoomNode {
  const intervalMs = props.intervalMs ?? 50;

  return (
    <div data-testid="telemetry-host">
      <Show
        when={props.visible.get()}
        fallback={<span data-testid="telemetry-hidden">Hidden</span>}
      >
        <TelemetryPanel
          status={props.status}
          intervalMs={intervalMs}
          {...(props.onWindowEvent !== undefined ? { onWindowEvent: props.onWindowEvent } : {})}
          {...(props.onTick !== undefined ? { onTick: props.onTick } : {})}
          {...(props.onStatusObserved !== undefined
            ? { onStatusObserved: props.onStatusObserved }
            : {})}
        />
      </Show>
    </div>
  );
}
