import { createRoot, getOwner, runWithOwner, untrack, type Owner } from "@loom-ui/core";
import { insert } from "./nodes.js";
import { isControlNode, LOOM_CONTROL, type DevBindingMeta, type LoomNode } from "./types.js";

function bindItemToOwner(item: unknown, owner: Owner): LoomNode {
  if (typeof item === "function") {
    const fn = item as () => LoomNode;
    return {
      [LOOM_CONTROL](parent: Node, marker: Node | null): void {
        runWithOwner(owner, () => {
          insert(parent, fn, marker);
        });
      },
    };
  }
  return bindControlNodesToOwner(item as LoomNode, owner);
}

export function bindControlNodesToOwner(node: LoomNode, owner: Owner | null): LoomNode {
  if (owner === null || node === null || node === undefined || typeof node !== "object") {
    return node;
  }

  if (isControlNode(node)) {
    const mountFn = node[LOOM_CONTROL];
    return {
      [LOOM_CONTROL](parent: Node, marker: Node | null): void {
        runWithOwner(owner, () => {
          mountFn(parent, marker);
        });
      },
    };
  }

  if (Array.isArray(node)) {
    let changed = false;
    const out = new Array<LoomNode>(node.length);
    for (let i = 0; i < node.length; i++) {
      const item = node[i];
      const bound = bindItemToOwner(item, owner);
      if (bound !== item) {
        changed = true;
      }
      out[i] = bound;
    }
    return changed ? out : node;
  }

  return node;
}

export function createComponent<P extends Record<string, unknown>>(
  comp: (props: P) => LoomNode,
  props: P,
  meta?: DevBindingMeta
): LoomNode {
  const name = meta?.name ?? (comp.name || "Component");
  return createRoot(
    (dispose) => {
      const compOwner = getOwner();
      try {
        const result = untrack(() => comp(props));
        return bindControlNodesToOwner(result, compOwner);
      } catch (err) {
        dispose();
        throw err;
      }
    },
    { name }
  );
}
