import { LoomRuntimeError, signal, type Writable } from "@loom-ui/core";
import { mount, type LoomNode } from "@loom-ui/dom";

export interface TaskItem {
  id: string;
  title: string;
}

export interface TaskListEditorProps {
  items: Writable<TaskItem[]>;
  onDuplicateId?: (id: string) => void;
}

export type TaskListEditorComponent = (props: TaskListEditorProps) => LoomNode;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function setInput(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * Independent automated acceptance check for Task 04 (Keyed List Identity & Focus).
 * Runs identically against both `starter/index.tsx` and `reference/index.tsx`.
 */
export async function verifyListIdentity(
  Component: TaskListEditorComponent
): Promise<void> {
  const container = document.createElement("div");
  document.body.appendChild(container);

  const items = signal<TaskItem[]>(
    [
      { id: "a", title: "Alpha" },
      { id: "b", title: "Beta" },
      { id: "c", title: "Gamma" },
    ],
    { name: "taskItems" }
  );
  const duplicatesCaught: string[] = [];

  const dispose = mount(
    () =>
      Component({
        items,
        onDuplicateId(id) {
          duplicatesCaught.push(id);
        },
      }),
    container
  );

  const getRows = (): HTMLLIElement[] =>
    Array.from(container.querySelectorAll<HTMLLIElement>('[data-testid="task-row"]'));
  const getRowById = (id: string): HTMLLIElement | null =>
    container.querySelector<HTMLLIElement>(`[data-testid="task-row"][data-item-id="${id}"]`);
  const getRowInput = (row: HTMLLIElement): HTMLInputElement => {
    const input = row.querySelector<HTMLInputElement>('[data-testid="task-title-input"]');
    assert(input !== null, "Missing input[data-testid=task-title-input] in row");
    return input;
  };

  try {
    const rowA = getRowById("a");
    const rowB = getRowById("b");
    const rowC = getRowById("c");
    assert(rowA && rowB && rowC, "Initial rows a, b, c must be mounted");

    const inputA = getRowInput(rowA);
    const inputB = getRowInput(rowB);
    const inputC = getRowInput(rowC);

    // 1. Focus row A's input (which WILL move during swap & reverse!) and verify identity + focus
    inputA.focus();
    assert(document.activeElement === inputA, "Precondition: inputA must be focused");

    const swapBtn = container.querySelector<HTMLButtonElement>('[data-testid="swap-first-two-btn"]');
    assert(swapBtn !== null, "Missing swap-first-two-btn");
    swapBtn.click();

    const rowsAfterSwap = getRows();
    assert(
      rowsAfterSwap.map((r) => r.getAttribute("data-item-id")).join(",") === "b,a,c",
      `Expected order b,a,c after swap, got ${rowsAfterSwap.map((r) => r.getAttribute("data-item-id")).join(",")}`
    );
    assert(rowsAfterSwap[0] === rowB, "Row B DOM <li> identity was destroyed on swap");
    assert(rowsAfterSwap[1] === rowA, "Row A DOM <li> identity was destroyed on swap");
    assert(rowsAfterSwap[2] === rowC, "Row C DOM <li> identity was destroyed on swap");
    assert(getRowInput(rowsAfterSwap[1]!) === inputA, "Row A <input> identity was destroyed on swap");
    assert(
      document.activeElement === inputA,
      "Active focus on inputA was lost during swap reorder"
    );

    // 2. Reverse list and verify exact DOM identity + focus preservation + updated indices
    const reverseBtn = container.querySelector<HTMLButtonElement>('[data-testid="reverse-btn"]');
    assert(reverseBtn !== null, "Missing reverse-btn");
    reverseBtn.click();

    const rowsAfterReverse = getRows();
    assert(
      rowsAfterReverse.map((r) => r.getAttribute("data-item-id")).join(",") === "c,a,b",
      `Expected order c,a,b after reverse`
    );
    assert(rowsAfterReverse[0] === rowC, "Row C DOM identity lost on reverse");
    assert(rowsAfterReverse[1] === rowA, "Row A DOM identity lost on reverse");
    assert(rowsAfterReverse[2] === rowB, "Row B DOM identity lost on reverse");
    assert(getRowInput(rowsAfterReverse[0]!) === inputC, "Row C <input> identity lost on reverse");
    assert(getRowInput(rowsAfterReverse[2]!) === inputB, "Row B <input> identity lost on reverse");
    assert(document.activeElement === inputA, "Active focus on inputA was lost during reverse");
    assert(
      rowsAfterReverse[0]!.querySelector('[data-testid="task-index"]')?.textContent?.trim() === "0" &&
        rowsAfterReverse[2]!.querySelector('[data-testid="task-index"]')?.textContent?.trim() === "2",
      "Row index indicators must update cleanly after reorder"
    );

    // 3. In-place item replacement updates title WITHOUT recreating DOM node
    items.update((list) =>
      list.map((entry) => (entry.id === "b" ? { id: "b", title: "Beta Revised" } : entry))
    );
    assert(getRowById("b") === rowB, "In-place item update recreated row B <li>");
    assert(getRowInput(rowB) === inputB, "In-place item update recreated row B <input>");
    assert(inputB.value === "Beta Revised", `Expected inputB value "Beta Revised", got "${inputB.value}"`);

    // 4. Editing via row input updates signal without recreating row
    setInput(inputA, "Alpha Edited");
    assert(getRowById("a") === rowA, "Editing row A recreated <li>");
    assert(
      items.peek().find((e) => e.id === "a")?.title === "Alpha Edited",
      "Editing inputA must update items signal"
    );

    // 5. Duplicate-key hygiene in UI add form
    const newIdInput = container.querySelector<HTMLInputElement>('[data-testid="new-id-input"]');
    const newTitleInput = container.querySelector<HTMLInputElement>('[data-testid="new-title-input"]');
    const addBtn = container.querySelector<HTMLButtonElement>('[data-testid="add-item-btn"]');
    const dupErr = container.querySelector<HTMLElement>('[data-testid="duplicate-error"]');
    assert(newIdInput && newTitleInput && addBtn && dupErr, "Missing add-item controls");

    setInput(newIdInput, "a");
    setInput(newTitleInput, "Duplicate Alpha");
    addBtn.click();

    assert(
      items.peek().length === 3,
      `Duplicate ID "a" must be rejected on add, but list length became ${items.peek().length}`
    );
    assert(
      duplicatesCaught.includes("a"),
      'Expected onDuplicateId("a") callback to be called on duplicate add'
    );
    assert(
      (dupErr.textContent ?? "").trim().length > 0,
      "Expected non-empty duplicate error message in [data-testid=duplicate-error]"
    );

    // 6. Direct duplicate-key write into `items` must trigger LOOM_RUNTIME_DUPLICATE_KEY without corrupting DOM
    let runtimeErr: unknown = null;
    try {
      items.set([
        { id: "dup", title: "First" },
        { id: "dup", title: "Second" },
      ]);
    } catch (err) {
      runtimeErr = err;
    }

    assert(
      runtimeErr instanceof LoomRuntimeError &&
        runtimeErr.code === "LOOM_RUNTIME_DUPLICATE_KEY",
      `Expected LoomRuntimeError(LOOM_RUNTIME_DUPLICATE_KEY) on direct duplicate keys, got ${String(runtimeErr)}`
    );
    // Previously committed DOM rows MUST remain intact (uncorrupted!)
    assert(
      getRows().map((r) => r.getAttribute("data-item-id")).join(",") === "c,a,b",
      "Committed DOM rows must remain uncorrupted after LOOM_RUNTIME_DUPLICATE_KEY"
    );
  } finally {
    dispose();
    container.remove();
  }
}
