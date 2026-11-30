import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { loomPlugin } from "@loom-ui/compiler/vite";

const appDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: appDir,
  base: "./",
  plugins: [loomPlugin({ dev: false, sourceMaps: false, inspectBridge: false })],
  build: {
    outDir: path.resolve(appDir, "../../dist/loom"),
    emptyOutDir: true,
    sourcemap: false,
    target: "es2024",
  },
});
