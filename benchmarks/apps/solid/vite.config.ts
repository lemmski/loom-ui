import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

const appDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: appDir,
  base: "./",
  plugins: [solid()],
  build: {
    outDir: path.resolve(appDir, "../../dist/solid"),
    emptyOutDir: true,
    sourcemap: false,
    target: "es2024",
  },
});
