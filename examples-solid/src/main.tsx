import { render } from "solid-js/web";
import { initSolidDevInspector } from "./dev-bridge.js";
import { WorkbenchApp } from "./WorkbenchApp.js";

async function start(): Promise<void> {
  if (import.meta.env.DEV) {
    await initSolidDevInspector(import.meta.hot);
  }
  const root = document.getElementById("app");
  if (!root) return;
  render(() => <WorkbenchApp />, root);
}

void start();
