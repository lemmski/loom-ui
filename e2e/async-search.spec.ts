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

function parseStatCount(text: string | null): number {
  const match = text?.match(/(\d+)/);
  return match ? Number(match[1]) : -1;
}

test.describe("Async Search (real Chromium)", () => {
  test("rejects out-of-order stale success AND stale error responses and increments abort count", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/async-search.html");
    await expect(page.getByTestId("resource-status")).toHaveText("success");
    await expect(page.getByTestId("results-query-label")).toContainText("signal");

    // 1. Out-of-order stale SUCCESS race (slow 260ms unabortable vs fast 25ms)
    const settledBefore1 = parseStatCount(await page.getByTestId("stat-settled").textContent());
    const abortedBefore1 = parseStatCount(await page.getByTestId("stat-aborted").textContent());

    await page.getByTestId("btn-race-stale-success").click();
    // Fast winner arrives first
    await expect(page.getByTestId("results-query-label")).toContainText("fresh-fast-winner");
    await expect(page.getByTestId("resource-status")).toHaveText("success");

    // Wait until BOTH backend promises (including the late stale one!) have settled
    await expect
      .poll(async () => parseStatCount(await page.getByTestId("stat-settled").textContent()))
      .toBeGreaterThanOrEqual(settledBefore1 + 2);

    // Late stale success MUST NOT overwrite the newer fresh results!
    await expect(page.getByTestId("results-query-label")).toContainText("fresh-fast-winner");
    await expect(page.getByTestId("resource-status")).toHaveText("success");
    const abortedAfter1 = parseStatCount(await page.getByTestId("stat-aborted").textContent());
    expect(abortedAfter1).toBeGreaterThan(abortedBefore1);

    // 2. Out-of-order stale ERROR race (slow 260ms unabortable rejection vs fast 25ms success)
    const settledBefore2 = parseStatCount(await page.getByTestId("stat-settled").textContent());
    const abortedBefore2 = parseStatCount(await page.getByTestId("stat-aborted").textContent());

    await page.getByTestId("btn-race-stale-error").click();
    await expect(page.getByTestId("results-query-label")).toContainText("fresh-after-error");
    await expect(page.getByTestId("resource-status")).toHaveText("success");

    // Wait until late stale rejection settles in backend
    await expect
      .poll(async () => parseStatCount(await page.getByTestId("stat-settled").textContent()))
      .toBeGreaterThanOrEqual(settledBefore2 + 2);

    // Late stale error MUST NOT overwrite success or show an error banner!
    await expect(page.getByTestId("resource-status")).toHaveText("success");
    await expect(page.getByTestId("error-banner")).toHaveCount(0);
    await expect(page.getByTestId("results-query-label")).toContainText("fresh-after-error");
    const abortedAfter2 = parseStatCount(await page.getByTestId("stat-aborted").textContent());
    expect(abortedAfter2).toBeGreaterThan(abortedBefore2);

    expect(errors).toEqual([]);
  });

  test("honors retainPreviousData true vs false, manual refetch/abort, and zero post-disposal commits when unmounted mid-flight", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/async-search.html");
    await expect(page.getByTestId("resource-status")).toHaveText("success");

    // 1. With retainPreviousData: true, slow query keeps prior results visible while pending
    await page.getByTestId("input-delay").fill("260");
    await page.getByTestId("input-query").fill("computed");
    await expect(page.getByTestId("resource-status")).toHaveText("pending");
    await expect(page.getByTestId("stale-banner")).toBeVisible();
    await expect(page.getByTestId("results-container")).toBeVisible();
    await expect(page.getByTestId("resource-status")).toHaveText("success");
    await expect(page.getByTestId("results-query-label")).toContainText("computed");

    // 2. Toggle retainPreviousData: false -> remounts widget and clears results while pending
    await page.getByTestId("checkbox-retain").uncheck();
    await expect(page.getByTestId("retain-mode-pill")).toHaveText("retainPreviousData: false");
    await expect(page.getByTestId("resource-status")).toHaveText("success");

    await page.getByTestId("input-query").fill("resource");
    await expect(page.getByTestId("resource-status")).toHaveText("pending");
    await expect(page.getByTestId("loading-empty-state")).toBeVisible();
    await expect(page.getByTestId("results-container")).toHaveCount(0);
    await expect(page.getByTestId("resource-status")).toHaveText("success");
    await expect(page.getByTestId("results-query-label")).toContainText("resource");

    // 3. Manual abort while pending transitions to idle and increments abort count
    await page.getByTestId("input-delay").fill("400");
    const abortsBeforeManual = parseStatCount(await page.getByTestId("stat-aborted").textContent());
    await page.getByTestId("btn-refetch").click();
    await expect(page.getByTestId("resource-status")).toHaveText("pending");
    await page.getByTestId("btn-abort").click();
    await expect(page.getByTestId("resource-status")).toHaveText("idle");
    await expect
      .poll(async () => parseStatCount(await page.getByTestId("stat-aborted").textContent()))
      .toBeGreaterThan(abortsBeforeManual);

    // 4. Mid-flight unmount: start unabortable slow request, unmount widget immediately,
    // wait for backend completion -> ZERO post-disposal UI commits and activeResources === 0!
    const settledBeforeUnmount = parseStatCount(
      await page.getByTestId("stat-settled").textContent()
    );
    const abortsBeforeUnmount = parseStatCount(
      await page.getByTestId("stat-aborted").textContent()
    );

    await page.getByTestId("btn-start-slow").click();
    await expect(page.getByTestId("resource-status")).toHaveText("pending");

    await page.getByTestId("btn-toggle-widget").click();
    await expect(page.getByTestId("widget-unmounted")).toBeVisible();

    const commitsAtUnmount = parseStatCount(await page.getByTestId("stat-commits").textContent());

    // Wait for late unabortable backend promise to resolve AFTER unmount
    await expect
      .poll(async () => parseStatCount(await page.getByTestId("stat-settled").textContent()))
      .toBeGreaterThan(settledBeforeUnmount);

    // Give microtasks a beat to confirm zero late commits occur
    await page.waitForTimeout(50);

    const commitsAfterLateResolve = parseStatCount(
      await page.getByTestId("stat-commits").textContent()
    );
    expect(commitsAfterLateResolve).toBe(commitsAtUnmount);

    const abortsAfterUnmount = parseStatCount(
      await page.getByTestId("stat-aborted").textContent()
    );
    expect(abortsAfterUnmount).toBeGreaterThan(abortsBeforeUnmount);

    const stats = await page.evaluate(() => {
      const fn = (window as unknown as { __LOOM_EXAMPLE_STATS__?: () => StatsSnapshot })
        .__LOOM_EXAMPLE_STATS__;
      return fn ? fn() : null;
    });
    expect(stats?.core.activeResources).toBe(0);
    expect(errors).toEqual([]);
  });
});
