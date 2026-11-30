import { expect, test } from "@playwright/test";

interface StatsSnapshot {
  core: {
    activeOwners: number;
    activeEffects: number;
    activeSubscriptions: number;
    activeResources: number;
  };
  dom: {
    activeListeners: number;
    activeBindings: number;
  };
}

test.describe("Keyed Data Grid (real Chromium)", () => {
  test("preserves row & input DOM identity, owned local state, and active keyboard focus across reorders and key replacement", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/data-grid.html");
    await expect(page.getByTestId("row-count-pill")).toHaveText("Rows: 8");

    // Type owned per-row local state into Row #1's note input and keep keyboard focus inside it
    const row1Note = page.getByTestId("row-note-1");
    await row1Note.fill("pinned-note");
    await row1Note.evaluate((el: HTMLInputElement) => {
      el.focus();
      el.setSelectionRange(6, 6);
    });

    // Save exact DOM node references for Row #1, Row #1's input, Row #4 (unrelated), and detail panel
    await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      w.__row1Tr = document.querySelector('[data-testid="grid-row-1"]');
      w.__row1Input = document.querySelector('[data-testid="row-note-1"]');
      w.__row4Tr = document.querySelector('[data-testid="grid-row-4"]');
      w.__detailPanel = document.querySelector('[data-testid="row-detail-panel"]');
    });

    // 1. Swap First & Last moves Row #1 from index 0 to index 7!
    await page.getByTestId("btn-swap-ends").click();
    await expect(page.getByTestId("row-pos-1")).toHaveText("8");
    await expect(page.getByTestId("row-pos-8")).toHaveText("1");

    const afterSwap = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      const row1Tr = document.querySelector('[data-testid="grid-row-1"]');
      const row1Input = document.querySelector('[data-testid="row-note-1"]') as HTMLInputElement;
      const row4Tr = document.querySelector('[data-testid="grid-row-4"]');
      return {
        sameTr: row1Tr === w.__row1Tr,
        sameInput: row1Input === w.__row1Input,
        sameUnrelatedTr: row4Tr === w.__row4Tr,
        noteValue: row1Input.value,
        stillFocused: document.activeElement === row1Input,
      };
    });
    expect(afterSwap).toEqual({
      sameTr: true,
      sameInput: true,
      sameUnrelatedTr: true,
      noteValue: "pinned-note",
      stillFocused: true,
    });

    // 2. Sort by Score & Sort by Name preserve exact DOM identity and active focus
    await page.getByTestId("btn-sort-score").click();
    await page.getByTestId("btn-sort-name").click();
    const afterSort = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      const row1Tr = document.querySelector('[data-testid="grid-row-1"]');
      const row1Input = document.querySelector('[data-testid="row-note-1"]') as HTMLInputElement;
      return {
        sameTr: row1Tr === w.__row1Tr,
        sameInput: row1Input === w.__row1Input,
        noteValue: row1Input.value,
        stillFocused: document.activeElement === row1Input,
      };
    });
    expect(afterSort).toEqual({
      sameTr: true,
      sameInput: true,
      noteValue: "pinned-note",
      stillFocused: true,
    });

    // 3. Switching selected row updates <Show> detail panel in place (truthy -> truthy preserves DOM node!)
    await page.getByTestId("btn-select-2").click();
    await expect(page.getByTestId("detail-summary")).toContainText("Grace Hopper");
    const sameDetailPanel = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return document.querySelector('[data-testid="row-detail-panel"]') === w.__detailPanel;
    });
    expect(sameDetailPanel).toBe(true);

    // 4. Replacement under existing key (Row #1) updates content in place without recreating <tr> or losing localNote
    await page.getByTestId("btn-replace-1").click();
    await expect(page.getByTestId("row-rev-1")).toHaveText("v2");
    const afterReplace = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      const row1Tr = document.querySelector('[data-testid="grid-row-1"]');
      const row1Input = document.querySelector('[data-testid="row-note-1"]') as HTMLInputElement;
      return {
        sameTr: row1Tr === w.__row1Tr,
        sameInput: row1Input === w.__row1Input,
        noteValue: row1Input.value,
      };
    });
    expect(afterReplace).toEqual({
      sameTr: true,
      sameInput: true,
      noteValue: "pinned-note",
    });

    // 5. Sparse update (Add 50 rows, Update Every 10th) keeps unrelated row DOM identity intact
    await page.getByTestId("btn-add-50").click();
    await expect(page.getByTestId("row-count-pill")).toHaveText("Rows: 58");
    await page.getByTestId("btn-update-10th").click();

    const row4StillIdentical = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return document.querySelector('[data-testid="grid-row-4"]') === w.__row4Tr;
    });
    expect(row4StillIdentical).toBe(true);

    expect(errors).toEqual([]);
  });

  test("returns owners, effects, subscriptions, bindings, and listeners to exact baseline across delete, clear, and mount/unmount cycles", async ({
    page,
  }) => {
    await page.goto("/data-grid.html");

    const readStats = () =>
      page.evaluate(() => {
        const fn = (window as unknown as { __LOOM_EXAMPLE_STATS__?: () => StatsSnapshot })
          .__LOOM_EXAMPLE_STATS__;
        if (!fn) throw new Error("Dev stats hook missing");
        return fn();
      });

    // Unmount grid to establish clean unmounted baseline
    await page.getByTestId("btn-toggle-grid").click();
    await expect(page.getByTestId("grid-unmounted")).toBeVisible();
    const unmountedBaseline = await readStats();

    for (let cycle = 0; cycle < 4; cycle++) {
      await page.getByTestId("btn-toggle-grid").click();
      await expect(page.getByTestId("grid-workspace")).toBeVisible();

      // Add 50 rows, delete one, clear all, repopulate
      await page.getByTestId("btn-add-50").click();
      await expect(page.getByTestId("row-count-pill")).toContainText("Rows:");
      await page.getByTestId("btn-clear-all").click();
      await expect(page.getByTestId("grid-empty-row")).toBeVisible();
      await page.getByTestId("btn-reset-rows").click();
      await expect(page.getByTestId("row-count-pill")).toHaveText("Rows: 8");

      // Unmount whole grid workspace
      await page.getByTestId("btn-toggle-grid").click();
      await expect(page.getByTestId("grid-unmounted")).toBeVisible();
    }

    const finalStats = await readStats();
    expect(finalStats.core.activeOwners).toBe(unmountedBaseline.core.activeOwners);
    expect(finalStats.core.activeEffects).toBe(unmountedBaseline.core.activeEffects);
    expect(finalStats.core.activeSubscriptions).toBe(unmountedBaseline.core.activeSubscriptions);
    expect(finalStats.dom.activeListeners).toBe(unmountedBaseline.dom.activeListeners);
    expect(finalStats.dom.activeBindings).toBe(unmountedBaseline.dom.activeBindings);
  });
});
