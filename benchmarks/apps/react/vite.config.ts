import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";

const appDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: appDir,
  base: "./",
  plugins: [react(), babel({ presets: [reactCompilerPreset()] })],
  build: {
    outDir: path.resolve(appDir, "../../dist/react"),
    emptyOutDir: true,
    sourcemap: false,
    target: "es2024",
  },
});
