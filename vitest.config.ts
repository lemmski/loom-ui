import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      {
        find: "@loom-ui/core/internal",
        replacement: path.resolve(rootDir, "packages/core/src/internal.ts"),
      },
      {
        find: "@loom-ui/core",
        replacement: path.resolve(rootDir, "packages/core/src/index.ts"),
      },
      {
        find: "@loom-ui/dom/jsx-runtime",
        replacement: path.resolve(rootDir, "packages/dom/src/jsx-runtime.ts"),
      },
      {
        find: "@loom-ui/dom/jsx-dev-runtime",
        replacement: path.resolve(rootDir, "packages/dom/src/jsx-runtime.ts"),
      },
      {
        find: "@loom-ui/dom",
        replacement: path.resolve(rootDir, "packages/dom/src/index.ts"),
      },
      {
        find: "@loom-ui/compiler/vite",
        replacement: path.resolve(rootDir, "packages/compiler/src/vite.ts"),
      },
      {
        find: "@loom-ui/compiler",
        replacement: path.resolve(rootDir, "packages/compiler/src/index.ts"),
      },
      {
        find: "@loom-ui/inspect/browser",
        replacement: path.resolve(rootDir, "packages/inspect/src/browser.ts"),
      },
      {
        find: "@loom-ui/inspect/cli",
        replacement: path.resolve(rootDir, "packages/inspect/src/cli.ts"),
      },
      {
        find: "@loom-ui/inspect",
        replacement: path.resolve(rootDir, "packages/inspect/src/index.ts"),
      },
    ],
  },
  test: {
    include: [
      "packages/*/test/**/*.test.{ts,tsx}",
      "evals/test/**/*.test.{ts,tsx}",
    ],
    environment: "node",
    passWithNoTests: true,
  },
});
