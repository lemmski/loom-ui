import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { loomPlugin } from "@loom-ui/compiler/vite";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: rootDir,
  plugins: [loomPlugin({ rootDir })],
  build: {
    outDir: path.resolve(rootDir, "dist"),
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        index: path.resolve(rootDir, "index.html"),
        "profile-editor": path.resolve(rootDir, "profile-editor.html"),
        "data-grid": path.resolve(rootDir, "data-grid.html"),
        "async-search": path.resolve(rootDir, "async-search.html"),
      },
    },
  },
});
