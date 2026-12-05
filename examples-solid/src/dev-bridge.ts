import type { SolidRuntimeStats } from "@loom-ui/solid/internal";

export interface SolidDevBridgeWindow {
  __LOOM_SOLID_EXAMPLE_STATS__?: () => SolidRuntimeStats;
}

export async function initSolidDevInspector(hot?: unknown): Promise<void> {
  if (import.meta.env.DEV) {
    const [{ connectSolidViteInspector }, { getSolidRuntimeStats }] = await Promise.all([
      import("@loom-ui/inspect/solid"),
      import("@loom-ui/solid/internal"),
    ]);
    connectSolidViteInspector({
      hot: hot as Parameters<typeof connectSolidViteInspector>[0] extends infer O
        ? O extends { hot?: infer H }
          ? H
          : never
        : never,
    });
    (window as unknown as SolidDevBridgeWindow).__LOOM_SOLID_EXAMPLE_STATS__ = () =>
      getSolidRuntimeStats();
  }
}
