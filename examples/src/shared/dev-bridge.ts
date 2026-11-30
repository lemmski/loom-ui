export interface DevBridgeWindow {
  __LOOM_EXAMPLE_STATS__?: () => {
    core: {
      activeOwners: number;
      activeSignals: number;
      activeComputeds: number;
      activeEffects: number;
      activeSubscriptions: number;
      activeResources: number;
    };
    dom: {
      activeListeners: number;
      activeBindings: number;
    };
  };
}

export async function initDevInspector(hot?: unknown): Promise<void> {
  if (import.meta.env.DEV) {
    const [{ connectViteInspector }, { getRuntimeStats }, { getDomRuntimeStats }] =
      await Promise.all([
        import("@loom-ui/inspect/browser"),
        import("@loom-ui/core/internal"),
        import("@loom-ui/dom"),
      ]);
    connectViteInspector({
      hot: hot as Parameters<typeof connectViteInspector>[0] extends infer O
        ? O extends { hot?: infer H }
          ? H
          : never
        : never,
    });
    (window as unknown as DevBridgeWindow).__LOOM_EXAMPLE_STATS__ = () => ({
      core: getRuntimeStats(),
      dom: getDomRuntimeStats(),
    });
  }
}
