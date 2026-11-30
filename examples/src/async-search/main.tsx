import { mount } from "@loom-ui/dom";
import { initDevInspector } from "../shared/dev-bridge.js";
import { AsyncSearchApp } from "./AsyncSearchApp.js";

async function start(): Promise<void> {
  if (import.meta.env.DEV) {
    await initDevInspector(import.meta.hot);
  }
  const root = document.getElementById("app");
  if (!root) return;
  mount(() => <AsyncSearchApp />, root);
}

void start();
