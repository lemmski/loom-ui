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

test.describe("Profile Editor (real Chromium)", () => {
  test("targeted updates preserve unrelated DOM node identity, validates numeric draft, escapes HTML, and handles submit/reset", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/profile-editor.html");
    await expect(page.getByTestId("summary-line")).toContainText("Ada Lovelace");

    // Capture exact DOM node references for unrelated nodes before editing
    await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      w.__unrelatedStatic = document.querySelector('[data-testid="static-unrelated-card"]');
      w.__bioPreview = document.querySelector('[data-testid="bio-preview"]');
      w.__roleSelect = document.querySelector('[data-testid="select-role"]');
    });

    // 1. Text input edit updates summary while preserving unrelated DOM references (===)
    const nameInput = page.getByTestId("input-display-name");
    await nameInput.fill("Katherine Johnson");
    await expect(page.getByTestId("summary-line")).toContainText("Katherine Johnson");
    await expect(page.getByTestId("dirty-badge")).toHaveText("Unsaved changes");

    const identityPreserved = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return (
        w.__unrelatedStatic === document.querySelector('[data-testid="static-unrelated-card"]') &&
        w.__bioPreview === document.querySelector('[data-testid="bio-preview"]') &&
        w.__roleSelect === document.querySelector('[data-testid="select-role"]')
      );
    });
    expect(identityPreserved).toBe(true);

    // 2. Explicit normalizing binding() adapter normalizes handle and reconciles rejected chars
    const handleInput = page.getByTestId("input-handle");
    await handleInput.fill("  KJ_Orbital!! ");
    await expect(handleInput).toHaveValue("@kj_orbital");
    await expect(page.getByTestId("summary-line")).toContainText("@kj_orbital");

    // Typing a rejected character keeps model unchanged and reconciles DOM immediately
    await handleInput.click();
    await handleInput.press("$");
    await expect(handleInput).toHaveValue("@kj_orbital");

    // 3. Textarea HTML escaping: <script> & <img onerror> render strictly as text
    const bioInput = page.getByTestId("input-bio");
    const xssPayload = `<script>window.__XSS=1</script><img src="x" onerror="window.__XSS=2">`;
    await bioInput.fill(xssPayload);
    await expect(page.getByTestId("bio-preview")).toHaveText(xssPayload);
    const xssCheck = await page.evaluate(() => {
      const preview = document.querySelector('[data-testid="bio-preview"]')!;
      return {
        scripts: preview.querySelectorAll("script").length,
        imgs: preview.querySelectorAll("img").length,
        xssVar: (window as unknown as Record<string, unknown>).__XSS ?? null,
      };
    });
    expect(xssCheck).toEqual({ scripts: 0, imgs: 0, xssVar: null });

    // 4. Select & Checkbox bindings
    await page.getByTestId("select-role").selectOption("researcher");
    await expect(page.getByTestId("summary-line")).toContainText("Systems Researcher");

    const alertsCheckbox = page.getByTestId("checkbox-alerts");
    await alertsCheckbox.uncheck();
    await expect(page.getByTestId("alerts-pill")).toHaveText("Alerts: Off");

    // 5. Numeric draft preserves intermediate "", "-", ".", "-.", "12." without fighting typing
    const rateInput = page.getByTestId("input-hourly-rate");
    for (const draft of ["", "-", ".", "-.", "12."]) {
      await rateInput.fill(draft);
      await expect(rateInput).toHaveValue(draft);
      await expect(page.getByTestId("draft-pill")).toHaveText(`Draft: "${draft}"`);
      // Committed domain rate stays unchanged while draft is incomplete/invalid!
      await expect(page.getByTestId("committed-rate-pill")).toHaveText("$125/hr");
      await expect(page.getByTestId("btn-submit")).toBeDisabled();
    }

    await rateInput.fill("185.5");
    await rateInput.blur();
    await expect(page.getByTestId("committed-rate-pill")).toHaveText("$185.5/hr");
    await expect(page.getByTestId("btn-submit")).toBeEnabled();

    // 6. Submit form and verify committed payload
    await page.getByTestId("btn-submit").click();
    const payloadText = await page.getByTestId("committed-payload").textContent();
    const parsedPayload = JSON.parse(payloadText ?? "{}") as Record<string, unknown>;
    expect(parsedPayload.displayName).toBe("Katherine Johnson");
    expect(parsedPayload.handle).toBe("@kj_orbital");
    expect(parsedPayload.role).toBe("researcher");
    expect(parsedPayload.emailAlerts).toBe(false);
    expect(parsedPayload.hourlyRate).toBe(185.5);

    // 7. Native <form> reset coalesces controls back to HTML defaults
    await page.getByTestId("btn-native-reset").click();
    await expect(nameInput).toHaveValue("Ada Lovelace");
    await expect(handleInput).toHaveValue("@ada_lovelace");
    await expect(bioInput).toHaveValue(
      "Building compiler-assisted reactive UI with explicit signals."
    );
    await expect(page.getByTestId("select-role")).toHaveValue("engineer");
    await expect(alertsCheckbox).toBeChecked();
    await expect(rateInput).toHaveValue("125");
    await expect(page.getByTestId("summary-line")).toContainText(
      "Ada Lovelace (@ada_lovelace) · Staff Engineer"
    );
    await expect(page.getByTestId("bio-preview")).toHaveText(
      "Building compiler-assisted reactive UI with explicit signals."
    );
    await expect(page.getByTestId("alerts-pill")).toHaveText("Alerts: On");
    await expect(page.getByTestId("draft-pill")).toHaveText('Draft: "125"');
    await expect(page.getByTestId("dirty-badge")).toHaveText("Clean");

    // 8. Programmatic reset clears committed payload and restores all signals
    await nameInput.fill("Temp Edit");
    await page.getByTestId("btn-programmatic-reset").click();
    await expect(nameInput).toHaveValue("Ada Lovelace");
    await expect(page.getByTestId("no-submit-yet")).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("preserves and clamps caret on external updates while focused, and follows IME composition policy via Chromium CDP", async ({
    page,
  }) => {
    await page.goto("/profile-editor.html");

    const nameInput = page.getByTestId("input-display-name");
    await nameInput.click();
    await nameInput.evaluate((el: HTMLInputElement) => {
      el.focus();
      el.setSelectionRange(2, 6);
    });

    // External update to "Grace Hopper" (len 12) preserves selection (2, 6) and focus
    await page.getByTestId("btn-external-update").click();
    await expect(nameInput).toHaveValue("Grace Hopper");
    const selAfterLong = await nameInput.evaluate((el: HTMLInputElement) => ({
      focused: document.activeElement === el,
      start: el.selectionStart,
      end: el.selectionEnd,
    }));
    expect(selAfterLong).toEqual({ focused: true, start: 2, end: 6 });

    // External update to "Ada" (len 3) clamps selection (2, 6) -> (2, 3) and keeps focus
    await page.getByTestId("btn-external-short").click();
    await expect(nameInput).toHaveValue("Ada");
    const selAfterShort = await nameInput.evaluate((el: HTMLInputElement) => ({
      focused: document.activeElement === el,
      start: el.selectionStart,
      end: el.selectionEnd,
    }));
    expect(selAfterShort).toEqual({ focused: true, start: 2, end: 3 });

    // Chromium CDP IME composition test: preedit text must NOT commit until finalized!
    await nameInput.fill("Loom ");
    await nameInput.evaluate((el: HTMLInputElement) => {
      el.focus();
      el.setSelectionRange(5, 5);
    });
    await expect(page.getByTestId("summary-line")).toContainText("Loom ");

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", {
      text: "にほん",
      selectionStart: 3,
      selectionEnd: 3,
    });

    // While composing, input contains preedit text, but reactive summary MUST NOT have committed it yet!
    await expect(nameInput).toHaveValue("Loom にほん");
    const summaryDuringComposition = await page.getByTestId("summary-line").textContent();
    expect(summaryDuringComposition).not.toContain("にほん");

    // Finalize composition via insertText -> commits cleanly to reactive model!
    await cdp.send("Input.insertText", { text: "日本" });
    await expect(nameInput).toHaveValue("Loom 日本");
    await expect(page.getByTestId("summary-line")).toContainText("Loom 日本");
    await cdp.detach();
  });

  test("disposes conditional <Show> subtree cleanly across repeated mount/unmount cycles with zero leaks", async ({
    page,
  }) => {
    await page.goto("/profile-editor.html");
    await expect(page.getByTestId("summary-line")).toContainText("Ada Lovelace");

    const readStats = () =>
      page.evaluate(() => {
        const fn = (window as unknown as { __LOOM_EXAMPLE_STATS__?: () => StatsSnapshot })
          .__LOOM_EXAMPLE_STATS__;
        if (!fn) throw new Error("Dev stats hook missing");
        return fn();
      });

    const baseline = await readStats();
    const toggle = page.getByTestId("checkbox-advanced");

    for (let i = 0; i < 6; i++) {
      await toggle.check();
      await expect(page.getByTestId("advanced-panel")).toBeVisible();
      await page.getByTestId("advanced-ping-btn").click();

      const whileOpen = await readStats();
      expect(whileOpen.core.activeOwners).toBeGreaterThan(baseline.core.activeOwners);
      expect(whileOpen.dom.activeListeners).toBeGreaterThan(baseline.dom.activeListeners);

      await toggle.uncheck();
      await expect(page.getByTestId("advanced-panel")).toHaveCount(0);
    }

    const after = await readStats();
    expect(after.core.activeOwners).toBe(baseline.core.activeOwners);
    expect(after.core.activeEffects).toBe(baseline.core.activeEffects);
    expect(after.core.activeSubscriptions).toBe(baseline.core.activeSubscriptions);
    expect(after.dom.activeListeners).toBe(baseline.dom.activeListeners);
    expect(after.dom.activeBindings).toBe(baseline.dom.activeBindings);
  });
});
