import { binding, signal, type Readable, type Writable } from "@loom-ui/core";
import { For, type LoomNode } from "@loom-ui/dom";

export interface TaskItem {
  id: string;
  title: string;
}

export interface TaskListEditorProps {
  items: Writable<TaskItem[]>;
  onDuplicateId?: (id: string) => void;
}

interface TaskRowProps {
  item: Readable<TaskItem>;
  index: Readable<number>;
  items: Writable<TaskItem[]>;
}

function TaskRow(props: TaskRowProps): LoomNode {
  const titleBinding = binding<string>({
    name: "taskRowTitle",
    get: () => props.item.get().title,
    set: (nextTitle: string) => {
      const targetId = props.item.peek().id;
      props.items.update((list) =>
        list.map((entry) => (entry.id === targetId ? { ...entry, title: nextTitle } : entry))
      );
    },
  });

  const handleMoveUp = (): void => {
    const idx = props.index.peek();
    if (idx <= 0) return;
    props.items.update((list) => {
      const copy = [...list];
      const prev = copy[idx - 1]!;
      copy[idx - 1] = copy[idx]!;
      copy[idx] = prev;
      return copy;
    });
  };

  const handleRemove = (): void => {
    const targetId = props.item.peek().id;
    props.items.update((list) => list.filter((entry) => entry.id !== targetId));
  };

  return (
    <li data-testid="task-row" data-item-id={props.item.get().id}>
      <span data-testid="task-index">{props.index.get()}</span>
      <input data-testid="task-title-input" type="text" bindValue={titleBinding} />
      <button type="button" data-testid="move-up-btn" onClick={handleMoveUp}>
        Up
      </button>
      <button type="button" data-testid="remove-btn" onClick={handleRemove}>
        Remove
      </button>
    </li>
  );
}

/**
 * Reference solution: uses keyed `<For each={...} key={(item) => item.id}>` with
 * explicit per-row `binding` + `bindValue` so DOM nodes and active focus stay
 * intact across reorders and in-place edits, while enforcing duplicate-key hygiene.
 */
export function TaskListEditor(props: TaskListEditorProps): LoomNode {
  const newId = signal("", { name: "newTaskId" });
  const newTitle = signal("", { name: "newTaskTitle" });
  const duplicateError = signal("", { name: "duplicateError" });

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

    const exists = props.items.peek().some((entry) => entry.id === id);
    if (exists) {
      duplicateError.set(`Task ID "${id}" already exists. Choose a unique key.`);
      props.onDuplicateId?.(id);
      return;
    }

    duplicateError.set("");
    props.items.update((list) => [...list, { id, title }]);
    newId.set("");
    newTitle.set("");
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
      <p data-testid="duplicate-error">{duplicateError.get()}</p>
      <ul data-testid="task-list">
        <For each={props.items.get()} key={(item) => item.id}>
          {(item, index) => <TaskRow item={item} index={index} items={props.items} />}
        </For>
      </ul>
    </div>
  );
}
