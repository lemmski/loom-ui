import {
  createRoot,
  effect,
  getOwner,
  isReadable,
  onCleanup,
  runWithOwner,
  untrack,
  type DisposeFn,
  type Readable,
} from "@loom-ui/core";
import {
  createInternalSignal,
  createRuntimeError,
  registerOwnerErrorHandler,
  setInternalSignal,
  type InternalSignal,
} from "@loom-ui/core/internal";
import { notifyDomUpdate, registerDomBinding } from "./dev.js";
import {
  containsDynamicItem,
  getOwnerDoc,
  mountValue,
  removeBetweenExclusive,
  removeBetweenInclusive,
  removeNode,
  removeNodes,
} from "./nodes.js";
import { LOOM_CONTROL, type DevBindingMeta, type LoomControlNode, type LoomNode } from "./types.js";

// --- createBranch ---

export function createBranch(
  condition: () => unknown,
  whenTruthy: () => LoomNode,
  whenFalsy?: () => LoomNode,
  meta?: DevBindingMeta
): LoomControlNode {
  return {
    [LOOM_CONTROL](parent: Node, marker: Node | null): void {
      const outerOwner = getOwner();
      if (outerOwner !== null && outerOwner.disposed) {
        return;
      }

      const doc = getOwnerDoc(parent);
      const anchor = doc.createComment("");
      parent.insertBefore(anchor, marker);

      const binding = registerDomBinding("branch", meta, undefined, false);

      let currentBranch: "none" | "truthy" | "falsy" = "none";
      let branchDispose: DisposeFn | null = null;
      let branchNodes: Node[] = [];
      let disposed = false;

      const clearBranch = (): void => {
        if (branchDispose !== null) {
          const d = branchDispose;
          branchDispose = null;
          d();
        }
        if (branchNodes.length > 0) {
          removeNodes(branchNodes);
          branchNodes = [];
        }
      };

      if (outerOwner !== null) {
        onCleanup(() => {
          disposed = true;
          clearBranch();
          removeNode(anchor);
          binding.dispose();
        });
      }

      effect(
        () => {
          if (disposed) return;
          const isTruthy = Boolean(condition());
          const nextBranch = isTruthy ? "truthy" : "falsy";
          if (nextBranch === currentBranch) {
            return;
          }

          clearBranch();
          currentBranch = nextBranch;

          const factory = isTruthy ? whenTruthy : whenFalsy;
          if (factory !== undefined) {
            runWithOwner(outerOwner, () => {
              createRoot(
                (dispose) => {
                  branchDispose = dispose;
                  try {
                    const node = untrack(() => factory());
                    untrack(() => {
                      mountValue(parent, node, anchor, branchNodes);
                    });
                  } catch (err) {
                    dispose();
                    branchDispose = null;
                    removeNodes(branchNodes);
                    branchNodes = [];
                    currentBranch = "none";
                    throw err;
                  }
                },
                { name: meta?.name ? `${meta.name}:${nextBranch}` : `branch:${nextBranch}` }
              );
            });
          }

          notifyDomUpdate(binding, isTruthy, nextBranch);
        },
        { name: meta?.name ?? "dom:branch" }
      );
    },
  };
}

// --- Show ---

export interface ShowProps<T> {
  when: Readable<T> | (() => T | Readable<T>) | T;
  fallback?: LoomNode | (() => LoomNode);
  children: LoomNode | ((value: Readable<NonNullable<T>>) => LoomNode);
}

function readShowWhen<T>(when: ShowProps<T>["when"]): T {
  const raw = typeof when === "function" ? (when as () => T | Readable<T>)() : when;
  return isReadable(raw) ? (raw as Readable<T>).get() : (raw as T);
}

export function Show<T>(props: ShowProps<T>, meta?: DevBindingMeta): LoomControlNode {
  return {
    [LOOM_CONTROL](parent: Node, marker: Node | null): void {
      const outerOwner = getOwner();
      if (outerOwner !== null && outerOwner.disposed) {
        return;
      }

      const doc = getOwnerDoc(parent);
      const anchor = doc.createComment("");
      parent.insertBefore(anchor, marker);

      const binding = registerDomBinding("show", meta, undefined, false);

      let currentBranch: "none" | "truthy" | "falsy" = "none";
      let branchDispose: DisposeFn | null = null;
      let branchNodes: Node[] = [];
      let valueSig: InternalSignal<NonNullable<T>> | null = null;
      let disposed = false;

      const clearBranch = (): void => {
        if (branchDispose !== null) {
          const d = branchDispose;
          branchDispose = null;
          d();
        }
        valueSig = null;
        if (branchNodes.length > 0) {
          removeNodes(branchNodes);
          branchNodes = [];
        }
      };

      if (outerOwner !== null) {
        onCleanup(() => {
          disposed = true;
          clearBranch();
          removeNode(anchor);
          binding.dispose();
        });
      }

      effect(
        () => {
          if (disposed) return;

          const value = readShowWhen(props.when);
          const isTruthy = Boolean(value);

          if (isTruthy) {
            const narrowed = value as NonNullable<T>;
            if (currentBranch === "truthy") {
              // Truthy -> truthy: preserve DOM & Owner, update narrowed signal in place.
              if (valueSig !== null) {
                setInternalSignal(valueSig, narrowed);
              }
              notifyDomUpdate(binding, true, "show:update");
              return;
            }

            clearBranch();
            currentBranch = "truthy";

            const childrenProp = props.children;
            const isRenderFn = typeof childrenProp === "function";
            const nextValueSig = isRenderFn
              ? createInternalSignal<NonNullable<T>>(narrowed, {
                  name: meta?.name ? `${meta.name}:value` : "Show:value",
                })
              : null;
            valueSig = nextValueSig;

            runWithOwner(outerOwner, () => {
              createRoot(
                (dispose) => {
                  branchDispose = dispose;
                  try {
                    const rendered = untrack(() =>
                      isRenderFn
                        ? (childrenProp as (v: Readable<NonNullable<T>>) => LoomNode)(
                            nextValueSig!
                          )
                        : childrenProp
                    );
                    untrack(() => {
                      mountValue(parent, rendered, anchor, branchNodes);
                    });
                  } catch (err) {
                    dispose();
                    branchDispose = null;
                    valueSig = null;
                    removeNodes(branchNodes);
                    branchNodes = [];
                    currentBranch = "none";
                    throw err;
                  }
                },
                { name: meta?.name ? `${meta.name}:truthy` : "Show:truthy" }
              );
            });

            notifyDomUpdate(binding, true, "show:truthy");
            return;
          }

          // Falsy branch
          if (currentBranch === "falsy") {
            return;
          }

          clearBranch();
          currentBranch = "falsy";

          const fallbackProp = props.fallback;
          if (fallbackProp !== undefined) {
            runWithOwner(outerOwner, () => {
              createRoot(
                (dispose) => {
                  branchDispose = dispose;
                  try {
                    const rendered = untrack(() =>
                      typeof fallbackProp === "function"
                        ? (fallbackProp as () => LoomNode)()
                        : fallbackProp
                    );
                    untrack(() => {
                      mountValue(parent, rendered, anchor, branchNodes);
                    });
                  } catch (err) {
                    dispose();
                    branchDispose = null;
                    removeNodes(branchNodes);
                    branchNodes = [];
                    currentBranch = "none";
                    throw err;
                  }
                },
                { name: meta?.name ? `${meta.name}:fallback` : "Show:fallback" }
              );
            });
          }

          notifyDomUpdate(binding, false, "show:falsy");
        },
        { name: meta?.name ?? "dom:Show" }
      );
    },
  };
}

// --- For ---

export interface ForProps<T> {
  each:
    | Readable<readonly T[]>
    | (() => readonly T[] | Readable<readonly T[]>)
    | readonly T[];
  key: (item: T) => string | number;
  fallback?: LoomNode | (() => LoomNode);
  children: (item: Readable<T>, index: Readable<number>) => LoomNode;
}

interface ForRowEntry<T> {
  readonly key: string | number;
  readonly itemSig: InternalSignal<T>;
  readonly indexSig: InternalSignal<number>;
  dispose: DisposeFn;
  nodes: Node[];
  startAnchor: Comment | null;
  endAnchor: Comment | null;
}

function readForEach<T>(each: ForProps<T>["each"]): readonly T[] {
  const raw = typeof each === "function" ? (each as () => readonly T[] | Readable<readonly T[]>)() : each;
  const resolved = isReadable(raw) ? (raw as Readable<readonly T[]>).get() : raw;
  return resolved ?? [];
}

function needsRowAnchors(value: unknown): boolean {
  if (value === null || value === undefined || typeof value === "boolean") {
    return true;
  }
  if (containsDynamicItem(value)) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.length === 0;
  }
  return false;
}

function getRowFirstNode<T>(row: ForRowEntry<T>): Node | null {
  if (row.startAnchor !== null) {
    return row.startAnchor;
  }
  return row.nodes.length > 0 ? row.nodes[0]! : null;
}

type AtomicMoveParent = Node & {
  moveBefore?: (node: Node, child: Node | null) => void;
};

function moveSingleNodeBefore(parent: Node, node: Node, beforeNode: Node): void {
  const atomicParent = parent as AtomicMoveParent;
  if (typeof atomicParent.moveBefore === "function" && node.parentNode === parent) {
    try {
      atomicParent.moveBefore(node, beforeNode);
      return;
    } catch {
      // Fall through to insertBefore with focus/selection preservation.
    }
  }

  const doc = parent.ownerDocument;
  const activeEl =
    doc !== null && doc.activeElement !== null && node.contains(doc.activeElement)
      ? (doc.activeElement as HTMLElement)
      : null;

  let selStart: number | null = null;
  let selEnd: number | null = null;
  if (activeEl !== null && "selectionStart" in activeEl) {
    try {
      selStart = (activeEl as HTMLInputElement).selectionStart;
      selEnd = (activeEl as HTMLInputElement).selectionEnd;
    } catch {
      selStart = null;
      selEnd = null;
    }
  }

  parent.insertBefore(node, beforeNode);

  if (activeEl !== null && doc !== null && doc.activeElement !== activeEl) {
    try {
      activeEl.focus({ preventScroll: true });
      if (selStart !== null && selEnd !== null && "setSelectionRange" in activeEl) {
        (activeEl as HTMLInputElement).setSelectionRange(selStart, selEnd);
      }
    } catch {
      // Ignore focus/selection restoration errors on non-focusable elements.
    }
  }
}

function moveRowBefore<T>(parent: Node, row: ForRowEntry<T>, beforeNode: Node): void {
  if (row.startAnchor !== null && row.endAnchor !== null) {
    let cur: Node | null = row.startAnchor;
    while (cur !== null) {
      const next: Node | null = cur === row.endAnchor ? null : cur.nextSibling;
      moveSingleNodeBefore(parent, cur, beforeNode);
      cur = next;
    }
    return;
  }
  for (let i = 0; i < row.nodes.length; i++) {
    moveSingleNodeBefore(parent, row.nodes[i]!, beforeNode);
  }
}

function disposeRow<T>(row: ForRowEntry<T>): void {
  row.dispose();
  if (row.startAnchor !== null && row.endAnchor !== null) {
    removeBetweenInclusive(row.startAnchor, row.endAnchor);
    row.startAnchor = null;
    row.endAnchor = null;
  } else if (row.nodes.length > 0) {
    removeNodes(row.nodes);
  }
  row.nodes.length = 0;
}

function computeLisPositions(sources: Int32Array): number[] {
  const n = sources.length;
  const predecessors = new Int32Array(n);
  const tails: number[] = [];

  for (let i = 0; i < n; i++) {
    const val = sources[i]!;
    if (val < 0) continue;

    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sources[tails[mid]!]! < val) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    if (lo > 0) {
      predecessors[i] = tails[lo - 1]!;
    }
    if (lo === tails.length) {
      tails.push(i);
    } else {
      tails[lo] = i;
    }
  }

  let len = tails.length;
  const result = new Array<number>(len);
  if (len === 0) return result;

  let cur = tails[len - 1]!;
  while (len > 0) {
    result[--len] = cur;
    cur = predecessors[cur]!;
  }
  return result;
}

export function For<T>(props: ForProps<T>, meta?: DevBindingMeta): LoomControlNode {
  return {
    [LOOM_CONTROL](parent: Node, marker: Node | null): void {
      const outerOwner = getOwner();
      if (outerOwner !== null && outerOwner.disposed) {
        return;
      }

      const doc = getOwnerDoc(parent);
      const anchor = doc.createComment("");
      parent.insertBefore(anchor, marker);

      const binding = registerDomBinding("for", meta, undefined, false);

      let currentRows: ForRowEntry<T>[] = [];
      const rowMap = new Map<string | number, ForRowEntry<T>>();
      let fallbackDispose: DisposeFn | null = null;
      let fallbackNodes: Node[] = [];
      let showingFallback = false;
      let disposed = false;

      const clearFallback = (): void => {
        if (!showingFallback) return;
        showingFallback = false;
        if (fallbackDispose !== null) {
          const d = fallbackDispose;
          fallbackDispose = null;
          d();
        }
        if (fallbackNodes.length > 0) {
          removeNodes(fallbackNodes);
          fallbackNodes = [];
        }
      };

      const clearAllRows = (): void => {
        for (let i = currentRows.length - 1; i >= 0; i--) {
          disposeRow(currentRows[i]!);
        }
        currentRows = [];
        rowMap.clear();
      };

      const mountRow = (
        key: string | number,
        item: T,
        index: number,
        beforeNode: Node
      ): ForRowEntry<T> => {
        const itemSig = createInternalSignal<T>(item, {
          name: meta?.name ? `${meta.name}:item[${String(key)}]` : `For:item[${String(key)}]`,
        });
        const indexSig = createInternalSignal<number>(index, {
          name: meta?.name ? `${meta.name}:index[${String(key)}]` : `For:index[${String(key)}]`,
        });

        let rowDispose: DisposeFn = () => {};
        const nodes: Node[] = [];
        let startAnchor: Comment | null = null;
        let endAnchor: Comment | null = null;

        runWithOwner(outerOwner, () => {
          createRoot(
            (dispose) => {
              rowDispose = dispose;
              try {
                const rendered = untrack(() => props.children(itemSig, indexSig));
                if (needsRowAnchors(rendered)) {
                  startAnchor = doc.createComment("");
                  endAnchor = doc.createComment("");
                  parent.insertBefore(startAnchor, beforeNode);
                  parent.insertBefore(endAnchor, beforeNode);
                  untrack(() => {
                    mountValue(parent, rendered, endAnchor, nodes);
                  });
                } else {
                  untrack(() => {
                    mountValue(parent, rendered, beforeNode, nodes);
                  });
                }
              } catch (err) {
                dispose();
                if (startAnchor !== null && endAnchor !== null) {
                  removeBetweenInclusive(startAnchor, endAnchor);
                } else {
                  removeNodes(nodes);
                }
                throw err;
              }
            },
            { name: meta?.name ? `${meta.name}:row[${String(key)}]` : `For:row[${String(key)}]` }
          );
        });

        return {
          key,
          itemSig,
          indexSig,
          dispose: rowDispose,
          nodes,
          startAnchor,
          endAnchor,
        };
      };

      if (outerOwner !== null) {
        onCleanup(() => {
          disposed = true;
          clearAllRows();
          clearFallback();
          removeNode(anchor);
          binding.dispose();
        });
      }

      effect(
        () => {
          if (disposed) return;

          const list = readForEach(props.each);
          const nextLen = list.length;

          // 1. Validate keys & detect duplicates BEFORE any DOM/owner/signal mutation!
          const nextKeys = new Array<string | number>(nextLen);
          const seenKeys = new Map<string | number, number>();

          for (let i = 0; i < nextLen; i++) {
            const k = props.key(list[i]!);
            const firstIdx = seenKeys.get(k);
            if (firstIdx !== undefined) {
              const listId = binding.id ?? meta?.compilerId ?? meta?.name ?? "For";
              throw createRuntimeError(
                "LOOM_RUNTIME_DUPLICATE_KEY",
                `Duplicate key ${JSON.stringify(k)} in <For> list "${listId}" at indices ${firstIdx} and ${i}.`,
                "Ensure the key function returns a unique string or number for every item in the list.",
                {
                  ...(meta?.location !== undefined ? { location: meta.location } : {}),
                  relatedIds:
                    binding.id !== null
                      ? [binding.id]
                      : meta?.compilerId !== undefined
                        ? [meta.compilerId]
                        : [],
                  details: {
                    key: k,
                    firstIndex: firstIdx,
                    duplicateIndex: i,
                    indices: [firstIdx, i],
                    listId,
                  },
                }
              );
            }
            seenKeys.set(k, i);
            nextKeys[i] = k;
          }

          // 2. Empty list handling & fallback.
          if (nextLen === 0) {
            if (currentRows.length > 0) {
              clearAllRows();
            }
            if (props.fallback !== undefined && !showingFallback) {
              showingFallback = true;
              const fallbackProp = props.fallback;
              runWithOwner(outerOwner, () => {
                createRoot(
                  (dispose) => {
                    fallbackDispose = dispose;
                    try {
                      const rendered = untrack(() =>
                        typeof fallbackProp === "function"
                          ? (fallbackProp as () => LoomNode)()
                          : fallbackProp
                      );
                      untrack(() => {
                        mountValue(parent, rendered, anchor, fallbackNodes);
                      });
                    } catch (err) {
                      dispose();
                      fallbackDispose = null;
                      removeNodes(fallbackNodes);
                      fallbackNodes = [];
                      showingFallback = false;
                      throw err;
                    }
                  },
                  { name: meta?.name ? `${meta.name}:fallback` : "For:fallback" }
                );
              });
            }
            notifyDomUpdate(binding, 0, "for:empty");
            return;
          }

          if (showingFallback) {
            clearFallback();
          }

          // 3. Fast path: initial mount when currently empty.
          if (currentRows.length === 0) {
            const created = new Array<ForRowEntry<T>>(nextLen);
            for (let i = 0; i < nextLen; i++) {
              const key = nextKeys[i]!;
              const row = mountRow(key, list[i]!, i, anchor);
              created[i] = row;
              rowMap.set(key, row);
            }
            currentRows = created;
            notifyDomUpdate(binding, nextLen, "for:mount");
            return;
          }

          // 4. Immediately dispose & remove deleted keys; record dense surviving old indices.
          const oldIndexByKey = new Map<string | number, number>();
          let survivingOrder = 0;
          for (let i = 0; i < currentRows.length; i++) {
            const row = currentRows[i]!;
            if (!seenKeys.has(row.key)) {
              disposeRow(row);
              rowMap.delete(row.key);
            } else {
              oldIndexByKey.set(row.key, survivingOrder++);
            }
          }

          // 5. Update surviving rows' item & index signals in place; build LIS source sequence.
          const nextRows = new Array<ForRowEntry<T>>(nextLen);
          const sources = new Int32Array(nextLen);
          let moved = false;
          let maxOldIdx = -1;

          for (let i = 0; i < nextLen; i++) {
            const key = nextKeys[i]!;
            const existing = rowMap.get(key);
            if (existing !== undefined) {
              const oldIdx = oldIndexByKey.get(key)!;
              sources[i] = oldIdx;
              if (oldIdx < maxOldIdx) {
                moved = true;
              } else {
                maxOldIdx = oldIdx;
              }
              setInternalSignal(existing.itemSig, list[i]!);
              setInternalSignal(existing.indexSig, i);
              nextRows[i] = existing;
            } else {
              sources[i] = -1;
            }
          }

          // 6. Compute LIS of surviving positions for minimal DOM moves.
          const lis = moved ? computeLisPositions(sources) : [];
          let lisPtr = lis.length - 1;

          // 7. Backward placement pass: mount new rows and move only non-LIS existing rows.
          let nextSibling: Node = anchor;
          for (let i = nextLen - 1; i >= 0; i--) {
            if (sources[i] === -1) {
              const key = nextKeys[i]!;
              const newRow = mountRow(key, list[i]!, i, nextSibling);
              nextRows[i] = newRow;
              rowMap.set(key, newRow);
              nextSibling = getRowFirstNode(newRow) ?? nextSibling;
            } else {
              const existing = nextRows[i]!;
              if (moved) {
                if (lisPtr >= 0 && lis[lisPtr] === i) {
                  lisPtr -= 1;
                } else {
                  moveRowBefore(parent, existing, nextSibling);
                }
              }
              nextSibling = getRowFirstNode(existing) ?? nextSibling;
            }
          }

          currentRows = nextRows;
          notifyDomUpdate(binding, nextLen, "for:reconcile");
        },
        { name: meta?.name ?? "dom:For" }
      );
    },
  };
}

// --- ErrorBoundary ---

export interface ErrorBoundaryProps {
  fallback: (error: unknown, reset: () => void) => LoomNode;
  children: LoomNode | (() => LoomNode);
}

type BoundaryState =
  | { readonly kind: "ok"; readonly version: number }
  | { readonly kind: "error"; readonly error: unknown; readonly version: number };

export function ErrorBoundary(
  props: ErrorBoundaryProps,
  meta?: DevBindingMeta
): LoomControlNode {
  return {
    [LOOM_CONTROL](parent: Node, marker: Node | null): void {
      const outerOwner = getOwner();
      if (outerOwner !== null && outerOwner.disposed) {
        return;
      }

      const doc = getOwnerDoc(parent);
      const startMarker = doc.createComment("");
      const endMarker = doc.createComment("");
      parent.insertBefore(startMarker, marker);
      parent.insertBefore(endMarker, marker);

      const binding = registerDomBinding("errorBoundary", meta, undefined, false);

      let version = 0;
      const stateSig = createInternalSignal<BoundaryState>(
        { kind: "ok", version: 0 },
        { name: meta?.name ? `${meta.name}:state` : "ErrorBoundary:state" }
      );

      let activeDispose: DisposeFn | null = null;
      let disposed = false;

      const clearActive = (): void => {
        if (activeDispose !== null) {
          const d = activeDispose;
          activeDispose = null;
          d();
        }
        removeBetweenExclusive(startMarker, endMarker);
      };

      const reset = (): void => {
        if (disposed) return;
        version += 1;
        setInternalSignal(stateSig, { kind: "ok", version });
      };

      const handleSubtreeError = (error: unknown): boolean => {
        if (disposed) return false;
        clearActive();
        version += 1;
        setInternalSignal(stateSig, { kind: "error", error, version });
        return true;
      };

      const mountFallback = (error: unknown): void => {
        runWithOwner(outerOwner, () => {
          createRoot(
            (dispose) => {
              activeDispose = dispose;
              try {
                const fbNode = untrack(() => props.fallback(error, reset));
                untrack(() => {
                  mountValue(parent, fbNode, endMarker);
                });
              } catch (err) {
                dispose();
                activeDispose = null;
                removeBetweenExclusive(startMarker, endMarker);
                throw err;
              }
            },
            { name: meta?.name ? `${meta.name}:fallback` : "ErrorBoundary:fallback" }
          );
        });
      };

      if (outerOwner !== null) {
        onCleanup(() => {
          disposed = true;
          clearActive();
          removeNode(startMarker);
          removeNode(endMarker);
          binding.dispose();
        });
      }

      effect(
        () => {
          const state = stateSig.get();
          if (disposed) return;

          clearActive();

          if (state.kind === "ok") {
            let hadSyncError = false;
            let syncError: unknown = undefined;

            runWithOwner(outerOwner, () => {
              createRoot(
                (dispose) => {
                  activeDispose = dispose;
                  const contentOwner = getOwner();
                  if (contentOwner !== null) {
                    registerOwnerErrorHandler(contentOwner, handleSubtreeError);
                  }
                  try {
                    const result = untrack(() =>
                      typeof props.children === "function"
                        ? (props.children as () => LoomNode)()
                        : props.children
                    );
                    untrack(() => {
                      mountValue(parent, result, endMarker);
                    });
                  } catch (err) {
                    hadSyncError = true;
                    syncError = err;
                  }
                },
                { name: meta?.name ? `${meta.name}:content` : "ErrorBoundary:content" }
              );
            });

            if (hadSyncError) {
              clearActive();
              mountFallback(syncError);
              notifyDomUpdate(binding, "error", "errorBoundary:syncError");
              return;
            }

            notifyDomUpdate(binding, "ok", "errorBoundary:ok");
            return;
          }

          mountFallback(state.error);
          notifyDomUpdate(binding, "error", "errorBoundary:error");
        },
        { name: meta?.name ?? "dom:ErrorBoundary" }
      );
    },
  };
}

// --- mount ---

export function mount(render: () => LoomNode, container: Element): DisposeFn {
  let disposeRoot: DisposeFn = () => {};
  let disposed = false;
  const mountedNodes: Node[] = [];

  runWithOwner(null, () => {
    createRoot(
      (dispose) => {
        disposeRoot = dispose;
        onCleanup(() => {
          removeNodes(mountedNodes);
          mountedNodes.length = 0;
        });
        try {
          const rootNode = untrack(() => render());
          untrack(() => {
            mountValue(container, rootNode, null, mountedNodes);
          });
        } catch (err) {
          disposed = true;
          dispose();
          throw err;
        }
      },
      { name: "mount" }
    );
  });

  return () => {
    if (disposed) return;
    disposed = true;
    disposeRoot();
  };
}
