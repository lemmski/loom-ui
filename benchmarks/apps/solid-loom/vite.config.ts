import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { loomSolidPlugin } from "@loom-ui/solid/vite";
import solid from "vite-plugin-solid";

const appDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: appDir,
  base: "./",
  plugins: [
    loomSolidPlugin({ dev: false, sourceMaps: false, inspectBridge: false }),
    solid(),
  ],
  build: {
    outDir: path.resolve(appDir, "../../dist/solid-loom"),
    emptyOutDir: true,
    sourcemap: false,
    target: "es2024",
  },
});
