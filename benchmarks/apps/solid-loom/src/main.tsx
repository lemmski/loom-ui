import { render } from "solid-js/web";
import "../../shared/styles.css";
import { BenchmarkApp } from "./BenchmarkApp.js";

const defaultContainer = document.getElementById("app")!;
let disposeCurrent: (() => void) | null = null;

function mountBench(container: HTMLElement = defaultContainer): void {
  if (disposeCurrent !== null) {
    disposeCurrent();
    disposeCurrent = null;
  }
  disposeCurrent = render(() => <BenchmarkApp />, container);
}

function unmountBench(): void {
  if (disposeCurrent !== null) {
    disposeCurrent();
    disposeCurrent = null;
  }
}

mountBench(defaultContainer);

window.__BENCH__ = {
  framework: "solid-loom",
  readyAt: performance.now(),
  mount: mountBench,
  unmount: unmountBench,
  isMounted: () => disposeCurrent !== null,
};
