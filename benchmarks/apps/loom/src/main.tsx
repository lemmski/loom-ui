import { mount } from "@loom-ui/dom";
import type { DisposeFn } from "@loom-ui/core";
import "../../shared/styles.css";
import { BenchmarkApp } from "./App.js";

const defaultContainer = document.getElementById("app")!;
let disposeCurrent: DisposeFn | null = null;

function mountBench(container: HTMLElement = defaultContainer): void {
  if (disposeCurrent !== null) {
    disposeCurrent();
    disposeCurrent = null;
  }
  disposeCurrent = mount(() => <BenchmarkApp />, container);
}

function unmountBench(): void {
  if (disposeCurrent !== null) {
    disposeCurrent();
    disposeCurrent = null;
  }
}

mountBench(defaultContainer);

window.__BENCH__ = {
  framework: "loom",
  readyAt: performance.now(),
  mount: mountBench,
  unmount: unmountBench,
  isMounted: () => disposeCurrent !== null,
};
