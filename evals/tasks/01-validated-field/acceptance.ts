import { mount, type LoomNode } from "@loom-ui/dom";

export interface OrderDiscountFormProps {
  subtotal: number;
  initialDiscount?: number;
  onCommit?: (discountPercent: number, discountedTotal: number) => void;
}

export type OrderDiscountFormComponent = (props: OrderDiscountFormProps) => LoomNode;

function setInputValue(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function assertNonNull<T>(value: T | null | undefined, message: string): asserts value is T {
  if (value === null || value === undefined) {
    throw new Error(message);
  }
}

function check(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

/**
 * Independent automated acceptance check for Task 01 (Validated Numeric Draft Field).
 * Runs identically against both `starter/index.tsx` and `reference/index.tsx`.
 */
export async function verifyValidatedField(
  Component: OrderDiscountFormComponent
): Promise<void> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const commits: Array<{ discount: number; total: number }> = [];

  const dispose = mount(
    () =>
      Component({
        subtotal: 200,
        initialDiscount: 10,
        onCommit(discount, total) {
          commits.push({ discount, total });
        },
      }),
    container
  );

  try {
    // Allow post-mount microtasks (e.g. native form reset attachment after DOM insertion) to settle
    await Promise.resolve();

    const form = container.querySelector<HTMLFormElement>('[data-testid="discount-form"]');
    const input = container.querySelector<HTMLInputElement>('[data-testid="discount-input"]');
    const status = container.querySelector<HTMLElement>('[data-testid="discount-status"]');
    const output = container.querySelector<HTMLElement>('[data-testid="discounted-total"]');
    const submitBtn = container.querySelector<HTMLButtonElement>('[data-testid="submit-btn"]');

    assertNonNull(form, "Missing form[data-testid=discount-form]");
    assertNonNull(input, "Missing input[data-testid=discount-input]");
    assertNonNull(status, "Missing [data-testid=discount-status]");
    assertNonNull(output, "Missing [data-testid=discounted-total]");
    assertNonNull(submitBtn, "Missing button[data-testid=submit-btn]");

    // Initial render
    check(input.value === "10", `Expected initial input value "10", got "${input.value}"`);
    check(
      output.textContent?.trim() === "$180.00",
      `Expected initial discounted total "$180.00", got "${output.textContent}"`
    );
    check(
      status.getAttribute("data-valid") === "true",
      `Expected initial data-valid="true", got "${status.getAttribute("data-valid")}"`
    );

    // Intermediate drafts MUST be preserved verbatim without clobbering input.value
    for (const draft of ["", "-", ".", "-.", "12."]) {
      setInputValue(input, draft);
      check(input.value === draft, `Draft "${draft}" was overwritten to "${input.value}"`);
      check(
        status.getAttribute("data-valid") === "false",
        `Draft "${draft}" should mark data-valid="false"`
      );
      check(
        (status.textContent ?? "").trim().length > 0,
        `Draft "${draft}" should display a non-empty validation message`
      );
      check(submitBtn.disabled === true, `Submit button should be disabled for draft "${draft}"`);
      check(
        output.textContent?.trim() === "$180.00",
        `Discounted total should preserve last valid value "$180.00" while editing "${draft}", got "${output.textContent}"`
      );
    }

    // Complete decimal draft updates total live
    setInputValue(input, "12.5");
    check(input.value === "12.5", `Expected input "12.5", got "${input.value}"`);
    check(status.getAttribute("data-valid") === "true", `Expected valid state for "12.5"`);
    check(submitBtn.disabled === false, "Submit button should be enabled for valid draft");
    check(
      output.textContent?.trim() === "$175.00",
      `Expected discounted total "$175.00" for 12.5%, got "${output.textContent}"`
    );

    // Out-of-range and non-numeric drafts preserve input and mark invalid
    for (const bad of ["150", "-5", "abc"]) {
      setInputValue(input, bad);
      check(input.value === bad, `Invalid draft "${bad}" was overwritten to "${input.value}"`);
      check(
        status.getAttribute("data-valid") === "false",
        `Invalid draft "${bad}" should mark data-valid="false"`
      );
      check(submitBtn.disabled === true, `Submit should be disabled for "${bad}"`);
      check(
        output.textContent?.trim() === "$175.00",
        `Discounted total should retain "$175.00" during invalid input "${bad}", got "${output.textContent}"`
      );
    }

    // Valid value + submit
    setInputValue(input, "25");
    check(
      output.textContent?.trim() === "$150.00",
      `Expected "$150.00", got "${output.textContent}"`
    );
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    check(commits.length === 1, `Expected 1 commit, got ${commits.length}`);
    check(commits[0]!.discount === 25 && commits[0]!.total === 150, "Commit payload mismatch");

    // Native form reset restores initial discount (10 -> $180.00) and valid state
    setInputValue(input, "bad");
    check(status.getAttribute("data-valid") === "false", "Expected invalid state before reset");

    form.reset();
    await Promise.resolve();
    await Promise.resolve();

    check(input.value === "10", `Expected input.value to reset to "10", got "${input.value}"`);
    check(
      status.getAttribute("data-valid") === "true",
      `Expected valid state after reset, got "${status.getAttribute("data-valid")}"`
    );
    check(
      output.textContent?.trim() === "$180.00",
      `Expected discounted total "$180.00" after reset, got "${output.textContent}"`
    );
  } finally {
    dispose();
    container.remove();
  }
}
