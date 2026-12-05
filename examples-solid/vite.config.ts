import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { loomSolidPlugin } from "@loom-ui/solid/vite";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: rootDir,
  server: {
    port: 4174,
  },
  preview: {
    port: 4174,
  },
  plugins: [loomSolidPlugin({ rootDir }), solid()],
  build: {
    outDir: path.resolve(rootDir, "dist"),
    emptyOutDir: true,
    sourcemap: false,
  },
});
