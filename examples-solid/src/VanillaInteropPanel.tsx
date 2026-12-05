import { batch, createEffect, createMemo, createSignal, type JSX } from "solid-js";

/**
 * Pure vanilla `solid-js` widget — intentionally uses ZERO `@loom-ui/solid` wrappers!
 * Demonstrates that `@loom-ui/inspect/solid` (`installSolidNativeHooks`) captures
 * vanilla `createSignal`, `createMemo`, and `createEffect` nodes via SolidJS 1.9's
 * native `DEV.hooks` in the exact same live inspection graph as `@loom-ui/solid`.
 */
export function VanillaInteropPanel(): JSX.Element {
  const [vanillaCount, setVanillaCount] = createSignal(3, { name: "vanillaCount" });
  const [vanillaStep, setVanillaStep] = createSignal(2, { name: "vanillaStep" });

  const vanillaProduct = createMemo(() => vanillaCount() * vanillaStep(), undefined, {
    name: "vanillaProduct",
  });

  const vanillaParity = createMemo(() => (vanillaProduct() % 2 === 0 ? "even" : "odd"), undefined, {
    name: "vanillaParity",
  });

  let statusNode: HTMLSpanElement | undefined;
  let effectRuns = 0;

  createEffect(
    () => {
      const product = vanillaProduct();
      const parity = vanillaParity();
      effectRuns += 1;
      if (statusNode !== undefined) {
        statusNode.textContent = `Observed product=${product} (${parity}) · runs=${effectRuns}`;
      }
    },
    undefined,
    { name: "vanillaEffect" }
  );

  const increment = (): void => {
    setVanillaCount((c) => c + vanillaStep());
  };

  const bumpStep = (): void => {
    setVanillaStep((s) => (s >= 5 ? 1 : s + 1));
  };

  const resetAll = (): void => {
    batch(() => {
      setVanillaCount(3);
      setVanillaStep(2);
    });
  };

  return (
    <section class="card" id="interop-panel" data-testid="interop-panel">
      <h2 class="card-title">
        <span>4. Vanilla SolidJS Interop</span>
        <span class="pill ok">DEV.hooks Native</span>
      </h2>
      <p class="section-subtitle">
        Zero <code>@loom-ui/solid</code> wrappers — uses plain <code>createSignal</code>,{" "}
        <code>createMemo</code>, and <code>createEffect</code> directly from{" "}
        <code>&quot;solid-js&quot;</code>, captured automatically by{" "}
        <code>loom-inspect live</code>.
      </p>

      <div class="interop-metrics">
        <div class="metric-box">
          <span class="metric-label">vanillaCount</span>
          <span class="metric-value" data-testid="vanilla-count">
            {vanillaCount()}
          </span>
        </div>
        <div class="metric-box">
          <span class="metric-label">vanillaProduct</span>
          <span class="metric-value" data-testid="vanilla-product">
            {vanillaProduct()}
          </span>
        </div>
        <div class="metric-box">
          <span class="metric-label">vanillaParity</span>
          <span class="metric-value" data-testid="vanilla-parity">
            {vanillaParity()}
          </span>
        </div>
      </div>

      <div class="btn-row" style={{ "margin-bottom": "12px" }}>
        <button type="button" class="primary" data-testid="btn-vanilla-inc" onClick={increment}>
          Increment (+{vanillaStep()})
        </button>
        <button type="button" data-testid="btn-vanilla-step" onClick={bumpStep}>
          Cycle Step (step={vanillaStep()})
        </button>
        <button type="button" data-testid="btn-vanilla-reset" onClick={resetAll}>
          Reset Vanilla
        </button>
      </div>

      <div class="panel-inset">
        <div class="field-hint">Native SolidJS Effect Output</div>
        <span class="mono" data-testid="vanilla-effect-log" ref={statusNode}>
          Waiting for initial effect...
        </span>
      </div>
    </section>
  );
}
