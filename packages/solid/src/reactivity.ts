import {
  createEffect as solidCreateEffect,
  createMemo as solidCreateMemo,
  createRoot as solidCreateRoot,
  createSignal as solidCreateSignal,
  getOwner as solidGetOwner,
  onCleanup as solidOnCleanup,
  runWithOwner as solidRunWithOwner,
  untrack as solidUntrack,
  type Accessor,
  type Owner as SolidOwner,
  type Signal as SolidSignal,
} from "solid-js";
import {
  isBindable,
  isReadable,
  isWritable,
  LoomRuntimeError,
  type Bindable,
  type Binding,
  type BindingOptions,
  type Computed,
  type ComputedOptions,
  type DisposeFn,
  type EffectOptions,
  type EqualityFn,
  type Owner,
  type Readable,
  type ReadonlySignal,
  type RootOptions,
  type SignalOptions,
  type Writable,
} from "@loom-ui/core";
import {
  adjustSolidStats,
  assertSolidCanWrite,
  collectSolidSourcesIds,
  createDiagnostic,
  createSolidRuntimeError,
  emitSolidDiagnostic,
  flushPendingNativeSignalWrites,
  getCurrentSolidBatchId,
  getNodeRuntimeId,
  getSolidDevHooks,
  getSolidExecPhase,
  getSolidObjectRuntimeId,
  IS_SOLID_DEV,
  nextRuntimeId,
  popDevDepFrame,
  popSolidExecPhase,
  pushDevDepFrame,
  pushSolidExecPhase,
  reconcileObserverDeps,
  recordDevDepRead,
  registerSolidObjectId,
  runSolidBatch,
  RUNTIME_ID_SYMBOL,
  setCurrentSolidEffectId,
  SolidExecPhase,
  withDevUntrack,
  withManagedSolidOwner,
  withManagedSolidSignal,
  withSuppressedNativeOwner,
  type SolidDevMeta,
} from "./internal.js";

export { isBindable, isReadable, isWritable };

export interface SolidSignalOptions<T> extends SignalOptions<T>, SolidDevMeta {}
export interface SolidComputedOptions<T> extends ComputedOptions<T>, SolidDevMeta {}
export interface SolidEffectOptions extends EffectOptions, SolidDevMeta {}
export interface SolidRootOptions extends RootOptions, SolidDevMeta {}
export interface SolidBindingOptions<T> extends BindingOptions<T>, SolidDevMeta {}

interface LoomOwnerRecord {
  readonly owner: Owner;
  readonly solidOwner: SolidOwner | null;
  readonly id: string;
  readonly name: string | undefined;
  readonly depth: number;
  disposed: boolean;
}

interface ActiveComputedEval {
  readonly id: string;
  readonly name: string | undefined;
  readonly solidNode: object | null;
}

const solidOwnerToRecord = new WeakMap<SolidOwner, LoomOwnerRecord>();
const loomOwnerToRecord = new WeakMap<Owner, LoomOwnerRecord>();
const computedEvalStack: ActiveComputedEval[] = [];

// Tracks an explicit disposed-owner override during runWithOwner(disposedOwner, fn)
// or per-run effect owner scope so getOwner() matches Loom §1.3 semantics.
let overrideLoomOwner: LoomOwnerRecord | null = null;
let activeEffectCleanupOwner: { id: string; name: string | undefined } | null = null;

function formatLabel(id: string, name: string | undefined): string {
  return name ? `${name} (${id})` : id;
}

function attachSolidOwnerCleanup(solidOwner: SolidOwner, fn: () => void): void {
  const ownerWithCleanups = solidOwner as SolidOwner & { cleanups: (() => void)[] | null };
  if (ownerWithCleanups.cleanups === null || ownerWithCleanups.cleanups === undefined) {
    ownerWithCleanups.cleanups = [fn];
  } else {
    ownerWithCleanups.cleanups.push(fn);
  }
}

function computeSolidOwnerDepth(solidOwner: SolidOwner | null): number {
  let depth = 0;
  let cur = solidOwner?.owner ?? null;
  while (cur !== null) {
    depth += 1;
    cur = cur.owner;
  }
  return depth;
}

function createOwnerRecord(
  id: string,
  name: string | undefined,
  depth: number,
  solidOwner: SolidOwner | null,
  initiallyDisposed = false
): LoomOwnerRecord {
  const rec: LoomOwnerRecord = {
    id,
    name,
    depth,
    solidOwner,
    disposed: initiallyDisposed,
    owner: {
      id,
      depth,
      get disposed(): boolean {
        return rec.disposed;
      },
    },
  };
  loomOwnerToRecord.set(rec.owner, rec);
  if (solidOwner !== null) {
    solidOwnerToRecord.set(solidOwner, rec);
  }
  return rec;
}

function getCurrentOwnerRecord(): LoomOwnerRecord | null {
  if (getSolidExecPhase() === SolidExecPhase.COMPUTED) {
    return null;
  }
  if (overrideLoomOwner !== null) {
    return overrideLoomOwner;
  }
  const solidOwner = solidGetOwner();
  if (solidOwner === null) {
    return null;
  }
  const existing = solidOwnerToRecord.get(solidOwner);
  if (existing !== undefined) {
    return existing;
  }
  // Lazily adapt a vanilla solid-js Owner (e.g. from Solid's createRoot or component render).
  const id = getSolidObjectRuntimeId(solidOwner) ?? nextRuntimeId("own");
  const depth = computeSolidOwnerDepth(solidOwner);
  const rec = createOwnerRecord(id, solidOwner.name, depth, solidOwner, false);
  attachSolidOwnerCleanup(solidOwner, () => {
    rec.disposed = true;
  });
  return rec;
}

function buildCycleError(repeatedIdx: number, repeatedId: string, repeatedName: string | undefined): LoomRuntimeError {
  const cycleEntries = [
    ...computedEvalStack.slice(repeatedIdx),
    { id: repeatedId, name: repeatedName, solidNode: null },
  ];
  const cyclePath = cycleEntries.map((e) => formatLabel(e.id, e.name));
  const relatedIds = cycleEntries.map((e) => e.id);
  return createSolidRuntimeError(
    "LOOM_RUNTIME_CYCLE",
    `Cyclic computed dependency detected: ${cyclePath.join(" -> ")}.`,
    "Break the dependency cycle by deriving both computeds from an upstream source signal or moving state updates to an explicit action.",
    { relatedIds, details: { cyclePath } }
  );
}

/**
 * Checks whether a Solid memo computation transitively depends on a computed
 * currently on `computedEvalStack` (catching dynamic cycles even when Solid's
 * PENDING state would otherwise return a cached value).
 */
function findUpstreamCycleInSolidMemo(
  memoNode: object,
  targetId: string,
  targetName: string | undefined
): LoomRuntimeError | null {
  if (computedEvalStack.length === 0) {
    return null;
  }
  const activeBySolidObj = new Map<object, number>();
  for (let i = 0; i < computedEvalStack.length; i++) {
    const entry = computedEvalStack[i]!;
    if (entry.solidNode !== null) {
      activeBySolidObj.set(entry.solidNode, i);
    }
  }
  if (activeBySolidObj.size === 0) {
    return null;
  }

  const visited = new Set<object>();
  const queue: object[] = [memoNode];
  visited.add(memoNode);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const sources = (cur as { sources?: object[] | null }).sources;
    if (!Array.isArray(sources)) {
      continue;
    }
    for (let i = 0; i < sources.length; i++) {
      const src = sources[i];
      if (src === null || src === undefined || typeof src !== "object") {
        continue;
      }
      const matchIdx = activeBySolidObj.get(src);
      if (matchIdx !== undefined) {
        const matched = computedEvalStack[matchIdx]!;
        const cycleEntries = [
          ...computedEvalStack.slice(matchIdx),
          { id: targetId, name: targetName, solidNode: null },
          { id: matched.id, name: matched.name, solidNode: null },
        ];
        const cyclePath = cycleEntries.map((e) => formatLabel(e.id, e.name));
        const relatedIds = cycleEntries.map((e) => e.id);
        return createSolidRuntimeError(
          "LOOM_RUNTIME_CYCLE",
          `Cyclic computed dependency detected: ${cyclePath.join(" -> ")}.`,
          "Break the dependency cycle by deriving both computeds from an upstream source signal or moving state updates to an explicit action.",
          { relatedIds, details: { cyclePath } }
        );
      }
      if (!visited.has(src)) {
        visited.add(src);
        queue.push(src);
      }
    }
  }

  return null;
}

// --- Public Reactive Primitives backed by solid-js ---

export function signal<T>(initialValue: T, options?: SolidSignalOptions<T>): Writable<T> {
  const id = nextRuntimeId("sig");
  const equals: EqualityFn<T> = options?.equals ?? Object.is;
  const name = options?.name;
  const ownerRec = getCurrentOwnerRecord();

  const [solidGet, solidSet] = withManagedSolidSignal(id, name, () =>
    solidCreateSignal<T>(initialValue, {
      equals,
      ...(name !== undefined ? { name } : {}),
    })
  );

  adjustSolidStats("activeSignals", 1);

  if (IS_SOLID_DEV) {
    const hooks = getSolidDevHooks();
    if (hooks?.onNodeCreate) {
      hooks.onNodeCreate({
        runtimeId: id,
        kind: "signal",
        ownerId: ownerRec?.id ?? null,
        ...(name !== undefined ? { name } : {}),
        ...(options?.compilerId !== undefined ? { compilerId: options.compilerId } : {}),
        ...(options?.location !== undefined ? { location: options.location } : {}),
      });
    }
  }

  const writeValue = (next: T): void => {
    const prev = solidUntrack(solidGet);
    const changed = !equals(prev, next);

    if (IS_SOLID_DEV) {
      const hooks = getSolidDevHooks();
      if (hooks?.onSignalWrite) {
        hooks.onSignalWrite({
          signalId: id,
          changed,
          prevValue: prev,
          nextValue: next,
          batchId: getCurrentSolidBatchId(),
        });
      }
    }

    if (!changed) {
      return;
    }

    // Always wrap in updater thunk so function-valued signals are stored verbatim.
    solidSet(() => next);
  };

  const handle: Writable<T> = {
    get(): T {
      recordDevDepRead(id);
      return solidGet();
    },
    peek(): T {
      return withDevUntrack(() => solidUntrack(solidGet));
    },
    set(next: T): void {
      assertSolidCanWrite(id, name);
      writeValue(next);
    },
    update(fn: (prev: T) => T): void {
      assertSolidCanWrite(id, name);
      const prev = withDevUntrack(() => solidUntrack(solidGet));
      const next = fn(prev);
      writeValue(next);
    },
  };

  Object.defineProperty(handle, RUNTIME_ID_SYMBOL, {
    value: id,
    enumerable: false,
  });

  return handle;
}

export function computed<T>(fn: () => T, options?: SolidComputedOptions<T>): Computed<T> {
  const id = nextRuntimeId("comp");
  const equals: EqualityFn<T> = options?.equals ?? Object.is;
  const name = options?.name;

  const ownerRec = getCurrentOwnerRecord();
  const creationSolidOwner =
    getSolidExecPhase() === SolidExecPhase.COMPUTED ? null : (ownerRec?.solidOwner ?? solidGetOwner());

  let memoAccessor: Accessor<T> | null = null;
  let solidMemoNode: object | null = null;
  let detachUnownedRoot: DisposeFn | null = null;
  let evaluating = false;
  let hasValue = false;
  let lastValue: T | undefined = undefined;
  let prevDeps: string[] = [];
  let disposed = false;

  adjustSolidStats("activeComputeds", 1);

  if (IS_SOLID_DEV) {
    const hooks = getSolidDevHooks();
    if (hooks?.onNodeCreate) {
      hooks.onNodeCreate({
        runtimeId: id,
        kind: "computed",
        ownerId: ownerRec?.id ?? null,
        ...(name !== undefined ? { name } : {}),
        ...(options?.compilerId !== undefined ? { compilerId: options.compilerId } : {}),
        ...(options?.location !== undefined ? { location: options.location } : {}),
        ...(options?.staticDeps !== undefined ? { staticDeps: options.staticDeps } : {}),
      });
    }
  }

  const cleanupComputed = (): void => {
    if (disposed) return;
    disposed = true;
    if (detachUnownedRoot !== null) {
      const fnDispose = detachUnownedRoot;
      detachUnownedRoot = null;
      fnDispose();
    }
    if (prevDeps.length > 0) {
      prevDeps = reconcileObserverDeps(id, prevDeps, []);
    }
    adjustSolidStats("activeComputeds", -1);
    if (IS_SOLID_DEV) {
      const hooks = getSolidDevHooks();
      hooks?.onNodeDispose?.(id, "computed");
    }
  };

  if (creationSolidOwner !== null && !(ownerRec?.disposed)) {
    attachSolidOwnerCleanup(creationSolidOwner, cleanupComputed);
  }

  const evaluate = (): T => {
    if (evaluating) {
      const idx = computedEvalStack.findIndex((e) => e.id === id);
      throw buildCycleError(idx >= 0 ? idx : computedEvalStack.length, id, name);
    }

    evaluating = true;
    const evalEntry: ActiveComputedEval = { id, name, solidNode: solidMemoNode };
    computedEvalStack.push(evalEntry);
    const prevPhase = pushSolidExecPhase(SolidExecPhase.COMPUTED, id, name);
    pushDevDepFrame(id);

    if (IS_SOLID_DEV) {
      flushPendingNativeSignalWrites();
    }
    const hooks = IS_SOLID_DEV ? getSolidDevHooks() : null;
    if (hooks?.onComputedEvalStart) {
      hooks.onComputedEvalStart(id, getCurrentSolidBatchId());
    }

    const prevVal = hasValue ? lastValue : undefined;
    let nextVal: T | undefined = undefined;
    let threw = false;
    let evalError: unknown = undefined;

    try {
      nextVal = fn();
      return nextVal;
    } catch (err) {
      threw = true;
      evalError = err;
      throw err;
    } finally {
      const poppedFrame = popDevDepFrame();
      if (IS_SOLID_DEV) {
        const nextDeps: string[] = [];
        if (poppedFrame !== undefined) {
          for (const d of poppedFrame.deps) {
            nextDeps.push(d);
          }
        }
        const solidSourceIds = collectSolidSourcesIds(solidMemoNode);
        for (let i = 0; i < solidSourceIds.length; i++) {
          nextDeps.push(solidSourceIds[i]!);
        }
        prevDeps = reconcileObserverDeps(id, prevDeps, nextDeps);
      }

      popSolidExecPhase(prevPhase);
      computedEvalStack.pop();
      evaluating = false;

      let changed = false;
      let earlyCutoff = false;
      if (!threw) {
        if (!hasValue) {
          changed = true;
          hasValue = true;
          lastValue = nextVal as T;
        } else if (equals(prevVal as T, nextVal as T)) {
          changed = false;
          earlyCutoff = true;
        } else {
          changed = true;
          lastValue = nextVal as T;
        }
      }

      const endHooks = IS_SOLID_DEV ? getSolidDevHooks() : null;
      if (endHooks?.onComputedEvalEnd) {
        endHooks.onComputedEvalEnd({
          computedId: id,
          changed,
          earlyCutoff,
          prevValue: prevVal,
          nextValue: threw ? undefined : (nextVal as T),
          ...(threw ? { error: evalError } : {}),
          batchId: getCurrentSolidBatchId(),
        });
      }
    }
  };

  const ensureMemo = (): Accessor<T> => {
    if (memoAccessor !== null) {
      return memoAccessor;
    }

    const createBackingMemo = (): Accessor<T> =>
      withManagedSolidOwner(
        id,
        "computed",
        name,
        (node) => {
          solidMemoNode = node;
        },
        () =>
          solidCreateMemo<T, undefined, T | undefined>(evaluate, undefined, {
            equals,
            ...(name !== undefined ? { name } : {}),
          })
      );

    let created: Accessor<T>;
    try {
      if (creationSolidOwner !== null && !disposed && !(ownerRec?.disposed)) {
        const result = solidRunWithOwner(creationSolidOwner, createBackingMemo);
        if (result === undefined) {
          throw new Error(`Failed to initialize computed ${formatLabel(id, name)}.`);
        }
        created = result;
      } else {
        created = withSuppressedNativeOwner(() =>
          solidCreateRoot((d) => {
            detachUnownedRoot = d;
            return createBackingMemo();
          }, null)
        );
      }
    } catch (err) {
      solidMemoNode = null;
      if (detachUnownedRoot !== null) {
        const stop = detachUnownedRoot;
        detachUnownedRoot = null;
        stop();
      }
      throw err;
    }

    memoAccessor = created;
    return created;
  };

  const checkCycleBeforeRead = (): void => {
    if (evaluating) {
      const idx = computedEvalStack.findIndex((e) => e.id === id);
      throw buildCycleError(idx >= 0 ? idx : computedEvalStack.length, id, name);
    }
    if (IS_SOLID_DEV && computedEvalStack.length > 0 && solidMemoNode !== null) {
      const cycleErr = findUpstreamCycleInSolidMemo(solidMemoNode, id, name);
      if (cycleErr !== null) {
        throw cycleErr;
      }
    }
  };

  const handle: Computed<T> = {
    get(): T {
      checkCycleBeforeRead();
      const acc = ensureMemo();
      recordDevDepRead(id);
      return acc();
    },
    peek(): T {
      checkCycleBeforeRead();
      const acc = ensureMemo();
      return withDevUntrack(() => solidUntrack(acc));
    },
  };

  Object.defineProperty(handle, RUNTIME_ID_SYMBOL, {
    value: id,
    enumerable: false,
  });

  return handle;
}

export function effect(fn: () => void | DisposeFn, options?: SolidEffectOptions): DisposeFn {
  const parentRec = getCurrentOwnerRecord();
  if (parentRec !== null && parentRec.disposed) {
    emitSolidDiagnostic(
      createDiagnostic(
        "LOOM_RUNTIME_DISPOSED_OWNER",
        "warning",
        "runtime",
        `Cannot register effect under already-disposed owner ${formatLabel(parentRec.id, parentRec.name)}.`,
        "Guard async callbacks with owner.disposed before registering reactive effects.",
        { relatedIds: [parentRec.id] }
      )
    );
    return () => {};
  }

  const id = nextRuntimeId("eff");
  const name = options?.name;
  const parentSolidOwner = parentRec?.solidOwner ?? solidGetOwner();

  let solidEffectNode: object | null = null;
  let disposeWrapperRoot: DisposeFn | null = null;
  let prevDeps: string[] = [];
  let runCount = 0;
  let disposed = false;

  adjustSolidStats("activeEffects", 1);

  if (IS_SOLID_DEV) {
    const hooks = getSolidDevHooks();
    if (hooks?.onNodeCreate) {
      hooks.onNodeCreate({
        runtimeId: id,
        kind: "effect",
        ownerId: parentRec?.id ?? null,
        ...(name !== undefined ? { name } : {}),
        ...(options?.compilerId !== undefined ? { compilerId: options.compilerId } : {}),
        ...(options?.location !== undefined ? { location: options.location } : {}),
        ...(options?.staticDeps !== undefined ? { staticDeps: options.staticDeps } : {}),
      });
    }
  }

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    const stop = disposeWrapperRoot;
    disposeWrapperRoot = null;
    if (stop !== null) {
      stop();
    }
    if (prevDeps.length > 0) {
      prevDeps = reconcileObserverDeps(id, prevDeps, []);
    }
    adjustSolidStats("activeEffects", -1);
    if (IS_SOLID_DEV) {
      const hooks = getSolidDevHooks();
      hooks?.onNodeDispose?.(id, "effect");
    }
  };

  disposeWrapperRoot = withSuppressedNativeOwner(() =>
    solidCreateRoot(
      (rootDispose) => {
        withManagedSolidOwner(
          id,
          "effect",
          name,
          (node) => {
            solidEffectNode = node;
          },
          () => {
            solidCreateEffect(
              () => {
                if (disposed) {
                  return;
                }
                runCount += 1;
                const currentRun = runCount;

                const effectSolidOwner = solidGetOwner();
                const runOwnerRec = createOwnerRecord(
                  id,
                  name,
                  (parentRec?.depth ?? 0) + 1,
                  effectSolidOwner,
                  false
                );
                if (effectSolidOwner !== null) {
                  solidOnCleanup(() => {
                    runOwnerRec.disposed = true;
                  });
                }

                const prevOverrideOwner = overrideLoomOwner;
                const prevCleanupOwner = activeEffectCleanupOwner;
                const prevPhase = pushSolidExecPhase(SolidExecPhase.EFFECT, id, name);
                const prevEffectId = setCurrentSolidEffectId(id);
                pushDevDepFrame(id);

                overrideLoomOwner = runOwnerRec;
                activeEffectCleanupOwner = { id, name };

                if (IS_SOLID_DEV) {
                  flushPendingNativeSignalWrites();
                }
                const hooks = IS_SOLID_DEV ? getSolidDevHooks() : null;
                if (hooks?.onEffectRunStart) {
                  hooks.onEffectRunStart(id, currentRun, getCurrentSolidBatchId());
                }

                let threw = false;
                let runError: unknown = undefined;

                try {
                  const teardown = fn();
                  if (typeof teardown === "function") {
                    const effId = id;
                    const effName = name;
                    let teardownRan = false;
                    solidOnCleanup(() => {
                      if (teardownRan) return;
                      teardownRan = true;
                      const prevCleanupPhase = pushSolidExecPhase(
                        SolidExecPhase.CLEANUP,
                        effId,
                        effName
                      );
                      try {
                        teardown();
                      } finally {
                        popSolidExecPhase(prevCleanupPhase);
                      }
                    });
                  }
                } catch (err) {
                  threw = true;
                  runError = err;
                  throw err;
                } finally {
                  const poppedFrame = popDevDepFrame();
                  if (IS_SOLID_DEV) {
                    const nextDeps: string[] = [];
                    if (poppedFrame !== undefined) {
                      for (const d of poppedFrame.deps) {
                        nextDeps.push(d);
                      }
                    }
                    const solidSourceIds = collectSolidSourcesIds(solidEffectNode);
                    for (let i = 0; i < solidSourceIds.length; i++) {
                      nextDeps.push(solidSourceIds[i]!);
                    }
                    prevDeps = reconcileObserverDeps(id, prevDeps, nextDeps);
                  }

                  setCurrentSolidEffectId(prevEffectId);
                  popSolidExecPhase(prevPhase);
                  overrideLoomOwner = prevOverrideOwner;
                  activeEffectCleanupOwner = prevCleanupOwner;

                  const endHooks = IS_SOLID_DEV ? getSolidDevHooks() : null;
                  if (endHooks?.onEffectRunEnd) {
                    endHooks.onEffectRunEnd({
                      effectId: id,
                      runCount: currentRun,
                      ...(threw ? { error: runError } : {}),
                      batchId: getCurrentSolidBatchId(),
                    });
                  }
                }
              },
              undefined,
              { ...(name !== undefined ? { name } : {}) }
            );
          }
        );

        return rootDispose;
      },
      parentSolidOwner
    )
  );

  if (parentSolidOwner !== null) {
    attachSolidOwnerCleanup(parentSolidOwner, dispose);
  }

  return dispose;
}

export function batch<T>(fn: () => T): T {
  return runSolidBatch(fn);
}

export function createRoot<T>(fn: (dispose: DisposeFn) => T, options?: SolidRootOptions): T {
  const parentRec = getCurrentOwnerRecord();
  const name = options?.name;

  if (parentRec !== null && parentRec.disposed) {
    emitSolidDiagnostic(
      createDiagnostic(
        "LOOM_RUNTIME_DISPOSED_OWNER",
        "warning",
        "runtime",
        `createRoot() called under already-disposed owner ${formatLabel(parentRec.id, parentRec.name)}.`,
        "Create detached roots with runWithOwner(null, () => createRoot(...)) or guard against owner.disposed.",
        { relatedIds: [parentRec.id] }
      )
    );
    const deadId = nextRuntimeId("own");
    const deadRec = createOwnerRecord(deadId, name, 0, null, true);
    const prevOverride = overrideLoomOwner;
    overrideLoomOwner = deadRec;
    try {
      return fn(() => {});
    } finally {
      overrideLoomOwner = prevOverride;
    }
  }

  const id = nextRuntimeId("own");
  const depth = parentRec !== null ? parentRec.depth + 1 : 0;
  const parentSolidOwner = parentRec?.solidOwner ?? null;

  return withManagedSolidOwner(id, "owner", name, undefined, () =>
    solidCreateRoot(
      (solidDispose) => {
        const currentSolidOwner = solidGetOwner();
        const rec = createOwnerRecord(id, name, depth, currentSolidOwner, false);
        if (currentSolidOwner !== null) {
          registerSolidObjectId(currentSolidOwner, id, true);
        }

        adjustSolidStats("activeOwners", 1);

        if (IS_SOLID_DEV) {
          const hooks = getSolidDevHooks();
          if (hooks?.onNodeCreate) {
            hooks.onNodeCreate({
              runtimeId: id,
              kind: "owner",
              ownerId: parentRec?.id ?? null,
              ...(name !== undefined ? { name } : {}),
              ...(options?.compilerId !== undefined ? { compilerId: options.compilerId } : {}),
              ...(options?.location !== undefined ? { location: options.location } : {}),
            });
          }
        }

        const markDisposed = (): void => {
          if (rec.disposed) {
            return;
          }
          rec.disposed = true;
          adjustSolidStats("activeOwners", -1);
          if (IS_SOLID_DEV) {
            const hooks = getSolidDevHooks();
            hooks?.onNodeDispose?.(id, "owner");
          }
        };

        const dispose: DisposeFn = () => {
          if (rec.disposed) {
            return;
          }
          solidDispose();
          markDisposed();
        };

        solidOnCleanup(markDisposed);
        if (parentSolidOwner !== null) {
          attachSolidOwnerCleanup(parentSolidOwner, dispose);
        }

        const prevOverride = overrideLoomOwner;
        overrideLoomOwner = rec;
        try {
          return fn(dispose);
        } finally {
          overrideLoomOwner = prevOverride;
        }
      },
      parentSolidOwner
    )
  );
}

export function onCleanup(fn: DisposeFn): void {
  const ownerRec = getCurrentOwnerRecord();
  if (ownerRec === null) {
    if (IS_SOLID_DEV) {
      emitSolidDiagnostic(
        createDiagnostic(
          "LOOM_RUNTIME_NO_OWNER",
          "warning",
          "runtime",
          "onCleanup() called with no active Owner scope; the cleanup callback will never run.",
          "Call onCleanup() inside createRoot(), an effect() body, or runWithOwner(owner, ...)."
        )
      );
    }
    return;
  }

  if (ownerRec.disposed) {
    if (IS_SOLID_DEV) {
      emitSolidDiagnostic(
        createDiagnostic(
          "LOOM_RUNTIME_DISPOSED_OWNER",
          "warning",
          "runtime",
          `onCleanup() called under already-disposed owner ${formatLabel(ownerRec.id, ownerRec.name)}.`,
          "Check owner.disposed before registering cleanups from asynchronous callbacks.",
          { relatedIds: [ownerRec.id] }
        )
      );
    }
    return;
  }

  const cleanupEffectCtx = activeEffectCleanupOwner;
  let cleanupRan = false;
  const wrapped: DisposeFn =
    IS_SOLID_DEV && cleanupEffectCtx !== null
      ? () => {
          if (cleanupRan) return;
          cleanupRan = true;
          const prevPhase = pushSolidExecPhase(
            SolidExecPhase.CLEANUP,
            cleanupEffectCtx.id,
            cleanupEffectCtx.name
          );
          try {
            fn();
          } finally {
            popSolidExecPhase(prevPhase);
          }
        }
      : fn;

  if (ownerRec.solidOwner !== null) {
    attachSolidOwnerCleanup(ownerRec.solidOwner, wrapped);
  } else {
    solidOnCleanup(wrapped);
  }
}

export function getOwner(): Owner | null {
  const rec = getCurrentOwnerRecord();
  return rec !== null ? rec.owner : null;
}

export function runWithOwner<T>(owner: Owner | null, fn: () => T): T {
  const prevOverride = overrideLoomOwner;
  if (owner === null) {
    overrideLoomOwner = null;
    try {
      return solidRunWithOwner(null, fn) as T;
    } finally {
      overrideLoomOwner = prevOverride;
    }
  }

  const rec = loomOwnerToRecord.get(owner) ?? null;
  if (rec === null || rec.solidOwner === null || rec.disposed) {
    overrideLoomOwner = rec;
    try {
      return solidRunWithOwner(null, fn) as T;
    } finally {
      overrideLoomOwner = prevOverride;
    }
  }

  overrideLoomOwner = rec;
  try {
    return solidRunWithOwner(rec.solidOwner, fn) as T;
  } finally {
    overrideLoomOwner = prevOverride;
  }
}

export function untrack<T>(fn: () => T): T {
  return withDevUntrack(() => solidUntrack(fn));
}

export function readonly<T>(source: Readable<T>): ReadonlySignal<T> {
  const targetId = getNodeRuntimeId(source);
  const handle: ReadonlySignal<T> = {
    get(): T {
      return source.get();
    },
    peek(): T {
      return source.peek();
    },
  };
  if (targetId !== undefined) {
    Object.defineProperty(handle, RUNTIME_ID_SYMBOL, {
      value: targetId,
      enumerable: false,
    });
  }
  return handle;
}

export function binding<T>(options: SolidBindingOptions<T>): Binding<T> {
  const id = nextRuntimeId("bind");
  const name = options.name;
  const peekFn = options.peek ?? (() => untrack(options.get));
  const ownerRec = getCurrentOwnerRecord();

  if (IS_SOLID_DEV) {
    const hooks = getSolidDevHooks();
    if (hooks?.onNodeCreate) {
      hooks.onNodeCreate({
        runtimeId: id,
        kind: "binding",
        ownerId: ownerRec?.id ?? null,
        ...(name !== undefined ? { name } : {}),
        ...(options.compilerId !== undefined ? { compilerId: options.compilerId } : {}),
        ...(options.location !== undefined ? { location: options.location } : {}),
      });
    }
  }

  const handle: Binding<T> = {
    kind: "binding",
    get(): T {
      return options.get();
    },
    peek(): T {
      return peekFn();
    },
    set(next: T): void {
      assertSolidCanWrite(id, name);
      options.set(next);
    },
    update(fn: (prev: T) => T): void {
      assertSolidCanWrite(id, name);
      const next = fn(peekFn());
      options.set(next);
    },
  };

  Object.defineProperty(handle, RUNTIME_ID_SYMBOL, {
    value: id,
    enumerable: false,
  });

  return handle;
}

/**
 * Wraps an existing SolidJS `[Accessor<T>, Setter<T>]` signal pair as a Loom
 * `Writable<T>` capability handle (with `Object.is` default equality, dev write
 * guards, and inspector metadata support).
 */
export function fromSolidSignal<T>(
  pair: SolidSignal<T>,
  options?: SolidSignalOptions<T>
): Writable<T> {
  const [solidGet, solidSet] = pair;
  const id = nextRuntimeId("sig");
  const equals: EqualityFn<T> = options?.equals ?? Object.is;
  const name = options?.name;
  const ownerRec = getCurrentOwnerRecord();

  adjustSolidStats("activeSignals", 1);

  if (IS_SOLID_DEV) {
    const hooks = getSolidDevHooks();
    if (hooks?.onNodeCreate) {
      hooks.onNodeCreate({
        runtimeId: id,
        kind: "signal",
        ownerId: ownerRec?.id ?? null,
        ...(name !== undefined ? { name } : {}),
        ...(options?.compilerId !== undefined ? { compilerId: options.compilerId } : {}),
        ...(options?.location !== undefined ? { location: options.location } : {}),
      });
    }
  }

  const writeValue = (next: T): void => {
    const prev = withDevUntrack(() => solidUntrack(solidGet));
    const changed = !equals(prev, next);

    if (IS_SOLID_DEV) {
      const hooks = getSolidDevHooks();
      if (hooks?.onSignalWrite) {
        hooks.onSignalWrite({
          signalId: id,
          changed,
          prevValue: prev,
          nextValue: next,
          batchId: getCurrentSolidBatchId(),
        });
      }
    }

    if (!changed) {
      return;
    }

    solidSet(() => next);
  };

  const handle: Writable<T> = {
    get(): T {
      recordDevDepRead(id);
      return solidGet();
    },
    peek(): T {
      return withDevUntrack(() => solidUntrack(solidGet));
    },
    set(next: T): void {
      assertSolidCanWrite(id, name);
      writeValue(next);
    },
    update(fn: (prev: T) => T): void {
      assertSolidCanWrite(id, name);
      const prev = withDevUntrack(() => solidUntrack(solidGet));
      const next = fn(prev);
      writeValue(next);
    },
  };

  Object.defineProperty(handle, RUNTIME_ID_SYMBOL, {
    value: id,
    enumerable: false,
  });

  return handle;
}

/**
 * Wraps an existing SolidJS `Accessor<T>` (signal getter, `createMemo`, or
 * reactive props getter `() => props.count`) as a `ReadonlySignal<T>`.
 */
export function fromSolidAccessor<T>(
  accessor: Accessor<T>,
  options?: SolidDevMeta
): ReadonlySignal<T> {
  const existingId = getNodeRuntimeId(accessor);
  const id = existingId ?? nextRuntimeId("comp");
  const ownerRec = getCurrentOwnerRecord();

  if (existingId === undefined && IS_SOLID_DEV) {
    const hooks = getSolidDevHooks();
    if (hooks?.onNodeCreate) {
      hooks.onNodeCreate({
        runtimeId: id,
        kind: "computed",
        ownerId: ownerRec?.id ?? null,
        ...(options?.name !== undefined ? { name: options.name } : {}),
        ...(options?.compilerId !== undefined ? { compilerId: options.compilerId } : {}),
        ...(options?.location !== undefined ? { location: options.location } : {}),
        ...(options?.staticDeps !== undefined ? { staticDeps: options.staticDeps } : {}),
      });
    }
  }

  const handle: ReadonlySignal<T> = {
    get(): T {
      recordDevDepRead(id);
      return accessor();
    },
    peek(): T {
      return withDevUntrack(() => solidUntrack(accessor));
    },
  };

  Object.defineProperty(handle, RUNTIME_ID_SYMBOL, {
    value: id,
    enumerable: false,
  });

  return handle;
}
