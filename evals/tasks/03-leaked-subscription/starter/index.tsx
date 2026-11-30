import { effect, runWithOwner, signal, type Readable } from "@loom-ui/core";
import { Show, type LoomNode } from "@loom-ui/dom";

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
 * Starter implementation (BUGGY): leaks window listener, interval timer,
 * and an unowned reactive effect every time <Show> mounts/unmounts the panel.
 */
function TelemetryPanel(props: TelemetryPanelProps): LoomNode {
  const eventCount = signal(0, { name: "telemetryEventCount" });
  const tickCount = signal(0, { name: "telemetryTickCount" });

  // BUG 1: window listener is never removed on cleanup
  const handleTelemetry: EventListener = (ev: Event) => {
    const detail = String((ev as CustomEvent).detail ?? "");
    eventCount.update((n) => n + 1);
    props.onWindowEvent?.(detail);
  };
  window.addEventListener("loom-telemetry", handleTelemetry);

  // BUG 2: interval timer is never cleared on cleanup
  window.setInterval(() => {
    tickCount.update((n) => n + 1);
    props.onTick?.();
  }, props.intervalMs);

  // BUG 3: unowned effect is detached from component Owner and never disposed
  runWithOwner(null, () => {
    effect(
      () => {
        const current = props.status.get();
        props.onStatusObserved?.(current);
      },
      { name: "leakedStatusEffect" }
    );
  });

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
