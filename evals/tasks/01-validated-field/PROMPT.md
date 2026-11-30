# Task 01: Validated Numeric Draft Field (Discount Percentage)

## Goal
Extend `OrderDiscountForm` in `index.tsx` to add a validated numeric draft field for a discount percentage (`0` to `100`, inclusive) following Loom's explicit draft-text + parse/validate/commit pattern.

## Requirements
1. Keep the exported component signature:
   ```ts
   export interface OrderDiscountFormProps {
     subtotal: number;
     initialDiscount?: number;
     onCommit?: (discountPercent: number, discountedTotal: number) => void;
   }
   export function OrderDiscountForm(props: OrderDiscountFormProps): LoomNode;
   ```
2. Render a `<form data-testid="discount-form">` containing:
   - An `<input data-testid="discount-input" name="discount" type="text" ... />` initialized to `String(props.initialDiscount ?? 0)`.
   - A validation status element `<span data-testid="discount-status" data-valid="true|false">` showing clear validation state (empty string or valid message when valid, non-empty error/incomplete message when invalid/incomplete).
   - A live discounted total element `<span data-testid="discounted-total">` displaying the formatted discounted total (`$${total.toFixed(2)}`) computed from `subtotal` and the current valid/committed discount.
   - A submit button (`<button type="submit" data-testid="submit-btn">`) disabled when the draft is invalid/incomplete, and a native reset button (`<button type="reset" data-testid="reset-btn">`).
3. **Draft Preservation:** Typing intermediate strings `""`, `"-"`, `"."`, `"-."`, and trailing decimals like `"12."` or out-of-range inputs like `"150"` or `"abc"` MUST preserve the user's exact input text in `el.value` without coercing or overwriting it while editing.
4. **Validation Rules:**
   - Valid values are finite numbers in `[0, 100]` (integers or decimals such as `"0"`, `"12.5"`, `"100"`, `"12."` may be classified as `"incomplete"` or parsed only when complete — specifically, `""` is empty/invalid, `"-"`, `"."`, `"-."`, and trailing-dot `"12."` are incomplete/invalid, negative numbers and `> 100` are out-of-range/invalid, and non-numeric strings like `"abc"` are invalid).
   - While invalid/incomplete, `data-valid="false"`, the submit button is disabled, and the live discounted total retains the last committed valid discount (never displaying `NaN`).
   - When valid, `data-valid="true"`, the committed discount updates immediately, and `<span data-testid="discounted-total">` updates live to `$${(subtotal * (1 - discount / 100)).toFixed(2)}`.
5. **Form Reset:** Triggering native `form.reset()` restores the input text, draft signal, validation status, and live discounted total back to `initialDiscount ?? 0`.
6. **Submit:** Submitting when valid calls `props.onCommit?.(committedDiscount, discountedTotal)` and prevents default form navigation.
7. Must compile cleanly under `loom-inspect check` with zero errors and zero warnings.
