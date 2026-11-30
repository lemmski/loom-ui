import {
  createRoot,
  effect,
  getOwner,
  onCleanup,
  runWithOwner,
  untrack,
  type DisposeFn,
} from "@loom-ui/core";
import { notifyDomUpdate, registerDomBinding } from "./dev.js";
import { isControlNode, LOOM_CONTROL, type DevBindingMeta, type LoomNode } from "./types.js";

export function formatTextValue(value: unknown): string {
  if (value === null || value === undefined || typeof value === "boolean") {
    return "";
  }
  return typeof value === "string" ? value : String(value);
}

export function getOwnerDoc(node: Node): Document {
  return node.ownerDocument ?? document;
}

export function removeNode(node: Node): void {
  const parent = node.parentNode;
  if (parent !== null) {
    parent.removeChild(node);
  }
}

export function removeNodes(nodes: readonly Node[]): void {
  for (let i = 0; i < nodes.length; i++) {
    removeNode(nodes[i]!);
  }
}

export function removeBetweenExclusive(start: Node, end: Node): void {
  let cur = start.nextSibling;
  while (cur !== null && cur !== end) {
    const next = cur.nextSibling;
    removeNode(cur);
    cur = next;
  }
}

export function removeBetweenInclusive(start: Node, end: Node): void {
  let cur: Node | null = start;
  while (cur !== null) {
    const next: Node | null = cur === end ? null : cur.nextSibling;
    removeNode(cur);
    cur = next;
  }
}

export function containsDynamicItem(value: unknown): boolean {
  if (value === null || value === undefined || typeof value !== "object") {
    return typeof value === "function";
  }
  if (isControlNode(value)) {
    return true;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (containsDynamicItem(value[i])) {
        return true;
      }
    }
  }
  return false;
}

export function mountValue(
  parent: Node,
  value: unknown,
  marker: Node | null,
  outNodes?: Node[]
): void {
  if (value === null || value === undefined || typeof value === "boolean") {
    return;
  }

  if (typeof value === "string" || typeof value === "number") {
    const text = getOwnerDoc(parent).createTextNode(String(value));
    parent.insertBefore(text, marker);
    if (outNodes !== undefined) {
      outNodes.push(text);
    }
    return;
  }

  if (isControlNode(value)) {
    value[LOOM_CONTROL](parent, marker);
    return;
  }

  if (typeof value === "function") {
    const doc = getOwnerDoc(parent);
    const anchor = doc.createComment("");
    parent.insertBefore(anchor, marker);
    const owner = getOwner();
    if (owner !== null && !owner.disposed) {
      onCleanup(() => {
        removeNode(anchor);
      });
    } else if (outNodes !== undefined) {
      outNodes.push(anchor);
    }
    insert(parent, value as () => LoomNode, anchor);
    return;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      mountValue(parent, value[i], marker, outNodes);
    }
    return;
  }

  if (typeof Node !== "undefined" && value instanceof Node) {
    if (value.nodeType === 11 /* DOCUMENT_FRAGMENT_NODE */) {
      if (outNodes !== undefined) {
        let child = value.firstChild;
        while (child !== null) {
          outNodes.push(child);
          child = child.nextSibling;
        }
      }
      parent.insertBefore(value, marker);
      return;
    }
    parent.insertBefore(value, marker);
    if (outNodes !== undefined) {
      outNodes.push(value);
    }
    return;
  }

  const fallbackText = getOwnerDoc(parent).createTextNode(String(value));
  parent.insertBefore(fallbackText, marker);
  if (outNodes !== undefined) {
    outNodes.push(fallbackText);
  }
}

export function setText(
  node: Text,
  accessor: () => unknown,
  meta?: DevBindingMeta
): void {
  const owner = getOwner();
  if (owner !== null && owner.disposed) {
    return;
  }

  const binding = registerDomBinding("text", meta);
  let initialized = false;

  effect(
    () => {
      const next = formatTextValue(accessor());
      if (!initialized || node.data !== next) {
        initialized = true;
        if (node.data !== next) {
          node.data = next;
        }
        notifyDomUpdate(binding, next, "text");
      }
    },
    { name: meta?.name ?? "dom:text" }
  );
}

export function insert(
  parent: Node,
  value: LoomNode | (() => LoomNode),
  marker: Node | null = null,
  meta?: DevBindingMeta
): void {
  if (typeof value !== "function") {
    mountValue(parent, value, marker);
    return;
  }

  const outerOwner = getOwner();
  if (outerOwner !== null && outerOwner.disposed) {
    return;
  }

  const accessor = value as () => LoomNode;
  const doc = getOwnerDoc(parent);

  // If no explicit marker was passed, pin a dedicated anchor comment node so subsequent
  // sibling inserts on the same parent never race or reorder relative to this slot.
  let ownAnchor: Comment | null = null;
  let effectiveMarker: Node | null = marker;
  if (effectiveMarker === null) {
    ownAnchor = doc.createComment("");
    parent.insertBefore(ownAnchor, null);
    effectiveMarker = ownAnchor;
  }

  const binding = registerDomBinding("insert", meta, undefined, false);

  let singleText: Text | null = null;
  let currentNodes: Node[] = [];
  let childDispose: DisposeFn | null = null;
  let disposed = false;

  const clearDynamic = (): void => {
    if (childDispose !== null) {
      const d = childDispose;
      childDispose = null;
      d();
    }
    if (singleText !== null) {
      removeNode(singleText);
      singleText = null;
    }
    if (currentNodes.length > 0) {
      removeNodes(currentNodes);
      currentNodes = [];
    }
  };

  if (outerOwner !== null) {
    onCleanup(() => {
      disposed = true;
      clearDynamic();
      if (ownAnchor !== null) {
        removeNode(ownAnchor);
        ownAnchor = null;
      }
      binding.dispose();
    });
  }

  effect(
    () => {
      if (disposed) return;

      let next: unknown = accessor();
      while (typeof next === "function") {
        next = (next as () => unknown)();
      }

      if (next === null || next === undefined || typeof next === "boolean") {
        clearDynamic();
        notifyDomUpdate(binding, null, "insert");
        return;
      }

      if (typeof next === "string" || typeof next === "number") {
        const text = String(next);
        if (
          singleText !== null &&
          singleText.parentNode === parent &&
          childDispose === null &&
          currentNodes.length === 0
        ) {
          if (singleText.data !== text) {
            singleText.data = text;
            notifyDomUpdate(binding, text, "insert:text");
          }
          return;
        }
        clearDynamic();
        const textNode = doc.createTextNode(text);
        parent.insertBefore(textNode, effectiveMarker);
        singleText = textNode;
        notifyDomUpdate(binding, text, "insert:text");
        return;
      }

      // Preserve exact same single Node without tearing down/reinserting it.
      if (
        typeof Node !== "undefined" &&
        next instanceof Node &&
        next.nodeType !== 11 &&
        childDispose === null &&
        singleText === null &&
        currentNodes.length === 1 &&
        currentNodes[0] === next &&
        next.parentNode === parent
      ) {
        return;
      }

      clearDynamic();

      const needsChildOwner = containsDynamicItem(next);
      if (needsChildOwner) {
        runWithOwner(outerOwner, () => {
          createRoot(
            (dispose) => {
              childDispose = dispose;
              try {
                untrack(() => {
                  mountValue(parent, next, effectiveMarker, currentNodes);
                });
              } catch (err) {
                dispose();
                childDispose = null;
                removeNodes(currentNodes);
                currentNodes = [];
                throw err;
              }
            },
            { name: meta?.name ? `${meta.name}:slot` : "insert:slot" }
          );
        });
      } else {
        untrack(() => {
          mountValue(parent, next, effectiveMarker, currentNodes);
        });
      }

      notifyDomUpdate(binding, undefined, "insert:node");
    },
    { name: meta?.name ?? "dom:insert" }
  );
}

export function Fragment(props: { children?: LoomNode }): LoomNode {
  return props.children ?? null;
}
