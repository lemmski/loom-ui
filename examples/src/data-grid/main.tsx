import { mount } from "@loom-ui/dom";
import { initDevInspector } from "../shared/dev-bridge.js";
import { DataGridApp } from "./DataGridApp.js";

async function start(): Promise<void> {
  if (import.meta.env.DEV) {
    await initDevInspector(import.meta.hot);
  }
  const root = document.getElementById("app");
  if (!root) return;
  mount(() => <DataGridApp />, root);
}

void start();
