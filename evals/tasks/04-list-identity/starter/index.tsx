import { signal, type Writable } from "@loom-ui/core";
import type { LoomNode } from "@loom-ui/dom";

export interface TaskItem {
  id: string;
  title: string;
}

export interface TaskListEditorProps {
  items: Writable<TaskItem[]>;
  onDuplicateId?: (id: string) => void;
}

/**
 * Starter implementation (BUGGY): uses unkeyed `.map()` inside JSX so every
 * reorder/edit destroys and recreates all row DOM nodes (breaking `===` identity
 * and focus), and lacks duplicate-key validation both on add and via keyed `<For>`.
 */
export function TaskListEditor(props: TaskListEditorProps): LoomNode {
  const newId = signal("", { name: "newTaskId" });
  const newTitle = signal("", { name: "newTaskTitle" });

  const handleReverse = (): void => {
    props.items.update((list) => [...list].reverse());
  };

  const handleSwapFirstTwo = (): void => {
    props.items.update((list) => {
      if (list.length < 2) return list;
      const copy = [...list];
      const first = copy[0]!;
      copy[0] = copy[1]!;
      copy[1] = first;
      return copy;
    });
  };

  const handleAdd = (): void => {
    const id = newId.peek().trim();
    const title = newTitle.peek().trim();
    if (!id) return;
    // BUG: does not check for duplicate IDs
    props.items.update((list) => [...list, { id, title }]);
    newId.set("");
    newTitle.set("");
  };

  const updateTitle = (index: number, title: string): void => {
    props.items.update((list) =>
      list.map((entry, i) => (i === index ? { ...entry, title } : entry))
    );
  };

  const moveUp = (index: number): void => {
    if (index <= 0) return;
    props.items.update((list) => {
      const copy = [...list];
      const prev = copy[index - 1]!;
      copy[index - 1] = copy[index]!;
      copy[index] = prev;
      return copy;
    });
  };

  const removeAt = (index: number): void => {
    props.items.update((list) => list.filter((_, i) => i !== index));
  };

  return (
    <div data-testid="task-list-editor">
      <div>
        <button type="button" data-testid="reverse-btn" onClick={handleReverse}>
          Reverse
        </button>
        <button type="button" data-testid="swap-first-two-btn" onClick={handleSwapFirstTwo}>
          Swap First Two
        </button>
      </div>
      <div>
        <input data-testid="new-id-input" type="text" bindValue={newId} />
        <input data-testid="new-title-input" type="text" bindValue={newTitle} />
        <button type="button" data-testid="add-item-btn" onClick={handleAdd}>
          Add
        </button>
      </div>
      <p data-testid="duplicate-error" />
      <ul data-testid="task-list">
        {props.items.get().map((entry, idx) => (
          <li data-testid="task-row" data-item-id={entry.id}>
            <span data-testid="task-index">{idx}</span>
            <input
              data-testid="task-title-input"
              type="text"
              value={entry.title}
              onInput={(ev) => updateTitle(idx, (ev.currentTarget as HTMLInputElement).value)}
            />
            <button type="button" data-testid="move-up-btn" onClick={() => moveUp(idx)}>
              Up
            </button>
            <button type="button" data-testid="remove-btn" onClick={() => removeAt(idx)}>
              Remove
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
