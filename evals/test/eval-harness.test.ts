// @vitest-environment happy-dom
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runStaticCheck } from "@loom-ui/inspect/cli";
import { loadCompiledTsxFile } from "../src/tsx-loader.js";
import {
  verifyValidatedField,
  type OrderDiscountFormComponent,
} from "../tasks/01-validated-field/acceptance.js";
import {
  verifyStaleSearchResult,
  type SearchWidgetComponent,
} from "../tasks/02-stale-search-result/acceptance.js";
import {
  verifyLeakedSubscription,
  type TelemetryHostComponent,
} from "../tasks/03-leaked-subscription/acceptance.js";
import {
  verifyListIdentity,
  type TaskListEditorComponent,
} from "../tasks/04-list-identity/acceptance.js";

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const evalsRoot = path.resolve(thisDir, "..");
const tasksDir = path.join(evalsRoot, "tasks");

function taskFile(taskSlug: string, variant: "starter" | "reference"): string {
  return path.join(tasksDir, taskSlug, variant, "index.tsx");
}

describe("Loom Agent-Evaluation Suite — independent acceptance harness", () => {
  describe("01-validated-field", () => {
    it("starter/ genuinely FAILS the acceptance check (overwrites intermediate draft)", async () => {
      const mod = loadCompiledTsxFile<{ OrderDiscountForm: OrderDiscountFormComponent }>(
        taskFile("01-validated-field", "starter"),
        { rootDir: evalsRoot }
      );
      await expect(verifyValidatedField(mod.exports.OrderDiscountForm)).rejects.toThrow(
        /overwritten|data-valid/i
      );
    });

    it("reference/ PASSES 100% of the exact same acceptance check and static check", async () => {
      const refPath = taskFile("01-validated-field", "reference");
      const checkReport = runStaticCheck([refPath], { rootDir: evalsRoot });
      expect(checkReport.schemaVersion).toBe("1.0.0");
      expect(checkReport.summary).toEqual({ errors: 0, warnings: 0, info: 0 });

      const mod = loadCompiledTsxFile<{ OrderDiscountForm: OrderDiscountFormComponent }>(refPath, {
        rootDir: evalsRoot,
      });
      await verifyValidatedField(mod.exports.OrderDiscountForm);
    });
  });

  describe("02-stale-search-result", () => {
    it("starter/ genuinely FAILS the acceptance check (no abort / stale race)", async () => {
      const mod = loadCompiledTsxFile<{ SearchWidget: SearchWidgetComponent }>(
        taskFile("02-stale-search-result", "starter"),
        { rootDir: evalsRoot }
      );
      await expect(verifyStaleSearchResult(mod.exports.SearchWidget)).rejects.toThrow(
        /aborted|stale/i
      );
    });

    it("reference/ PASSES 100% of the exact same acceptance check and static check", async () => {
      const refPath = taskFile("02-stale-search-result", "reference");
      const checkReport = runStaticCheck([refPath], { rootDir: evalsRoot });
      expect(checkReport.schemaVersion).toBe("1.0.0");
      expect(checkReport.summary).toEqual({ errors: 0, warnings: 0, info: 0 });

      const mod = loadCompiledTsxFile<{ SearchWidget: SearchWidgetComponent }>(refPath, {
        rootDir: evalsRoot,
      });
      await verifyStaleSearchResult(mod.exports.SearchWidget);
    });
  });

  describe("03-leaked-subscription", () => {
    it("starter/ genuinely FAILS the acceptance check (leaks listeners, timers & effects)", async () => {
      const mod = loadCompiledTsxFile<{ TelemetryHost: TelemetryHostComponent }>(
        taskFile("03-leaked-subscription", "starter"),
        { rootDir: evalsRoot }
      );
      await expect(verifyLeakedSubscription(mod.exports.TelemetryHost)).rejects.toThrow(
        /leaked/i
      );
    });

    it("reference/ PASSES 100% of the exact same acceptance check and static check", async () => {
      const refPath = taskFile("03-leaked-subscription", "reference");
      const checkReport = runStaticCheck([refPath], { rootDir: evalsRoot });
      expect(checkReport.schemaVersion).toBe("1.0.0");
      expect(checkReport.summary).toEqual({ errors: 0, warnings: 0, info: 0 });

      const mod = loadCompiledTsxFile<{ TelemetryHost: TelemetryHostComponent }>(refPath, {
        rootDir: evalsRoot,
      });
      await verifyLeakedSubscription(mod.exports.TelemetryHost);
    });
  });

  describe("04-list-identity", () => {
    it("starter/ genuinely FAILS the acceptance check (destroys DOM node identity on reorder)", async () => {
      const mod = loadCompiledTsxFile<{ TaskListEditor: TaskListEditorComponent }>(
        taskFile("04-list-identity", "starter"),
        { rootDir: evalsRoot }
      );
      await expect(verifyListIdentity(mod.exports.TaskListEditor)).rejects.toThrow(
        /identity|focus/i
      );
    });

    it("reference/ PASSES 100% of the exact same acceptance check and static check", async () => {
      const refPath = taskFile("04-list-identity", "reference");
      const checkReport = runStaticCheck([refPath], { rootDir: evalsRoot });
      expect(checkReport.schemaVersion).toBe("1.0.0");
      expect(checkReport.summary).toEqual({ errors: 0, warnings: 0, info: 0 });

      const mod = loadCompiledTsxFile<{ TaskListEditor: TaskListEditorComponent }>(refPath, {
        rootDir: evalsRoot,
      });
      await verifyListIdentity(mod.exports.TaskListEditor);
    });
  });
});
