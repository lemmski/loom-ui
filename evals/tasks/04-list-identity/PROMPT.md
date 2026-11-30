# Task 04: Repair Keyed List DOM Identity, Focus Preservation & Duplicate-Key Hygiene

## Goal
Repair `TaskListEditor` (`index.tsx`) so reordering, editing, and adding items preserves exact DOM node identity and active input focus while enforcing duplicate-key hygiene.

## Seeded Bugs in `starter/index.tsx`
- Renders list rows via array `.map()` (destroying and recreating all DOM elements on every list mutation or reorder), breaking `<li>` / `<input>` DOM node `===` identity and dropping focus when items are reordered.
- Fails to guard against duplicate item IDs when adding new rows, and masks duplicate keys in `props.items` instead of surfacing Loom's keyed `<For>` duplicate-key validation (`LOOM_RUNTIME_DUPLICATE_KEY`).

## Requirements
1. Keep the exported component signature:
   ```ts
   export interface TaskItem {
     id: string;
     title: string;
   }
   export interface TaskListEditorProps {
     items: Writable<TaskItem[]>;
     onDuplicateId?: (id: string) => void;
   }
   export function TaskListEditor(props: TaskListEditorProps): LoomNode;
   ```
2. Render `<div data-testid="task-list-editor">` containing:
   - Reorder controls: `<button data-testid="reverse-btn">` (reverses `items`) and `<button data-testid="swap-first-two-btn">` (swaps items 0 and 1).
   - Add-item controls: `<input data-testid="new-id-input" />`, `<input data-testid="new-title-input" />`, `<button data-testid="add-item-btn">`, and `<p data-testid="duplicate-error">`.
   - Keyed list `<ul data-testid="task-list">` rendering each row via `<For each={props.items.get()} key={(item) => item.id}>`:
     - `<li data-testid="task-row" data-item-id={item.get().id}>`
     - `<input data-testid="task-title-input" ... />` editing that row's `title`
     - `<span data-testid="task-index">{index.get()}</span>`
     - `<button data-testid="move-up-btn">` (swaps row with previous row when `index > 0`)
     - `<button data-testid="remove-btn">` (removes row by `id`)
3. **Identity & Focus Preservation:**
   - Reversing, swapping, moving rows, and replacing an item object in `props.items` with the same `id` MUST preserve exact `===` DOM node identity for surviving `<li>` and `<input data-testid="task-title-input">` elements.
   - If a row's `<input data-testid="task-title-input">` is focused (`document.activeElement === inputEl`) before a reorder (`reverse` or `swap`), the exact same `<input>` element MUST remain focused (`document.activeElement === inputEl`) after the reorder.
4. **Duplicate-Key Hygiene:**
   - Adding an item with an `id` that already exists in `props.items` MUST reject the addition, display an error message in `[data-testid="duplicate-error"]`, and invoke `props.onDuplicateId?.(id)`.
   - Directly writing an array containing duplicate `id`s into `props.items` MUST throw `LoomRuntimeError` with code `LOOM_RUNTIME_DUPLICATE_KEY` without corrupting previously committed DOM rows.
5. Must compile cleanly under `loom-inspect check` with zero errors and zero warnings.
