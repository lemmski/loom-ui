import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import "../../shared/styles.css";
import { BenchmarkApp } from "./App.js";

const defaultContainer = document.getElementById("app")!;
let currentRoot: Root | null = null;

function mountBench(container: HTMLElement = defaultContainer): void {
  if (currentRoot !== null) {
    flushSync(() => {
      currentRoot!.unmount();
    });
    currentRoot = null;
  }
  const root = createRoot(container);
  flushSync(() => {
    root.render(<BenchmarkApp />);
  });
  currentRoot = root;
}

function unmountBench(): void {
  if (currentRoot !== null) {
    flushSync(() => {
      currentRoot!.unmount();
    });
    currentRoot = null;
  }
}

mountBench(defaultContainer);

window.__BENCH__ = {
  framework: "react",
  readyAt: performance.now(),
  mount: mountBench,
  unmount: unmountBench,
  isMounted: () => currentRoot !== null,
};
