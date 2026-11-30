import {
  getDevHooks,
  getNodeRuntimeId,
  IS_DEV,
  nextRuntimeId,
  RUNTIME_ID_SYMBOL,
  stats,
  type ActionInfo,
} from "./dev.js";
import {
  createDiagnostic,
  createRuntimeError,
  emitRuntimeDiagnostic,
  LoomRuntimeError,
} from "./diagnostics.js";
import type {
  Binding,
  BindingOptions,
  Computed,
  ComputedOptions,
  DisposeFn,
  EffectOptions,
  EqualityFn,
  Owner,
  Readable,
  ReadonlySignal,
  RootOptions,
  SignalOptions,
  Writable,
} from "./types.js";

const enum NodeState {
  CLEAN = 0,
  CHECK = 1,
  DIRTY = 2,
}

const enum ExecPhase {
  IDLE = 0,
  COMPUTED = 1,
  EFFECT = 2,
  CLEANUP = 3,
}

export type OwnerErrorHandler = (error: unknown) => boolean | void;

interface TrackingFrame {
  nextDeps: SourceNode[];
  nextDepVersions: number[];
  depSet: Set<SourceNode> | null;
}

interface SourceNode {
  readonly id: string;
  readonly kind: "signal" | "computed";
  readonly name: string | undefined;
  version: number;
  readonly observers: Set<ObserverNode>;
}

interface SignalNode<T> extends SourceNode {
  readonly kind: "signal";
  value: T;
  readonly equals: EqualityFn<T>;
  readonly internal: boolean;
}

interface ComputedNode<T> extends SourceNode {
  readonly kind: "computed";
  readonly fn: () => T;
  readonly equals: EqualityFn<T>;
  state: NodeState;
  initialized: boolean;
  subscribed: boolean;
  hasError: boolean;
  value: T;
  error: unknown;
  evaluating: boolean;
  deps: SourceNode[];
  depVersions: number[];
}

interface EffectNode {
  readonly id: string;
  readonly kind: "effect";
  readonly name: string | undefined;
  readonly fn: () => void | DisposeFn;
  readonly owner: OwnerNode | null;
  readonly ownerDepth: number;
  readonly creationOrder: number;
  state: NodeState;
  queued: boolean;
  disposed: boolean;
  runCount: number;
  runOwner: OwnerNode | null;
  deps: SourceNode[];
  depVersions: number[];
}

type ObserverNode = ComputedNode<unknown> | EffectNode;

interface OwnerNode extends Owner {
  readonly id: string;
  readonly name: string | undefined;
  readonly parent: OwnerNode | null;
  readonly depth: number;
  disposed: boolean;
  children: Set<OwnerNode> | null;
  effects: Set<EffectNode> | null;
  cleanups: DisposeFn[] | null;
  errorHandlers: OwnerErrorHandler[] | null;
  readonly detachedFromParent: boolean;
}

const INTERNAL_SIGNAL_SYMBOL = Symbol.for("loom.internalSignal");

export interface InternalSignal<T> extends Readable<T> {
  readonly [INTERNAL_SIGNAL_SYMBOL]: SignalNode<T>;
}

// --- Min-heap ordered by ascending (ownerDepth, creationOrder) ---

class EffectHeap {
  private readonly items: EffectNode[] = [];

  get size(): number {
    return this.items.length;
  }

  push(node: EffectNode): void {
    this.items.push(node);
    this.siftUp(this.items.length - 1);
  }

  pop(): EffectNode | undefined {
    const len = this.items.length;
    if (len === 0) return undefined;
    const top = this.items[0]!;
    const last = this.items.pop()!;
    if (len > 1) {
      this.items[0] = last;
      this.siftDown(0);
    }
    return top;
  }

  private static compare(a: EffectNode, b: EffectNode): number {
    return a.ownerDepth - b.ownerDepth || a.creationOrder - b.creationOrder;
  }

  private siftUp(index: number): void {
    let i = index;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (EffectHeap.compare(this.items[i]!, this.items[parent]!) < 0) {
        const tmp = this.items[i]!;
        this.items[i] = this.items[parent]!;
        this.items[parent] = tmp;
        i = parent;
      } else {
        break;
      }
    }
  }

  private siftDown(index: number): void {
    const len = this.items.length;
    let i = index;
    while (true) {
      const left = (i << 1) + 1;
      const right = left + 1;
      let smallest = i;
      if (left < len && EffectHeap.compare(this.items[left]!, this.items[smallest]!) < 0) {
        smallest = left;
      }
      if (right < len && EffectHeap.compare(this.items[right]!, this.items[smallest]!) < 0) {
        smallest = right;
      }
      if (smallest !== i) {
        const tmp = this.items[i]!;
        this.items[i] = this.items[smallest]!;
        this.items[smallest] = tmp;
        i = smallest;
      } else {
        break;
      }
    }
  }
}

// --- Global reactive scheduler state ---

let currentOwner: OwnerNode | null = null;
let currentObserver: ObserverNode | null = null;
let currentFrame: TrackingFrame | null = null;
let execPhase: ExecPhase = ExecPhase.IDLE;
let activePhaseNodeId: string | null = null;
let activePhaseNodeName: string | undefined = undefined;
let currentEffectId: string | null = null;

let batchDepth = 0;
let batchSeq = 0;
let currentBatchId: number | null = null;
let isFlushing = false;
let effectCreationSeq = 0;

const evalStack: ComputedNode<unknown>[] = [];
const pendingEffects = new EffectHeap();
const ownerMap = new WeakMap<Owner, OwnerNode>();

function formatNodeLabel(id: string, name: string | undefined): string {
  return name ? `${name} (${id})` : id;
}

export function getCurrentBatchId(): number | null {
  return currentBatchId;
}

export function getCurrentEffectId(): string | null {
  return currentEffectId;
}

// --- Write guard enforcement (§3.1, §3.2) ---

function assertCanWrite(targetId: string, targetName: string | undefined): void {
  if (execPhase === ExecPhase.IDLE) {
    return;
  }
  const targetLabel = formatNodeLabel(targetId, targetName);
  const activeId = activePhaseNodeId;
  const activeLabel = activeId ? formatNodeLabel(activeId, activePhaseNodeName) : "unknown";
  const relatedIds = activeId ? [activeId, targetId] : [targetId];

  if (execPhase === ExecPhase.COMPUTED) {
    throw createRuntimeError(
      "LOOM_RUNTIME_WRITE_IN_COMPUTED",
      `Cannot write to ${targetLabel} during evaluation of computed ${activeLabel}.`,
      "Computed derivations must not mutate reactive state. Move signal writes to an event handler, user action, or async callback.",
      { relatedIds }
    );
  }

  const contextLabel = execPhase === ExecPhase.CLEANUP ? "effect cleanup" : "effect body";
  throw createRuntimeError(
    "LOOM_RUNTIME_WRITE_IN_EFFECT",
    `Cannot write to ${targetLabel} synchronously inside ${contextLabel} of ${activeLabel}.`,
    "Move state derivations into computed() or trigger writes from event handlers / async callbacks registered by the effect.",
    { relatedIds }
  );
}

// --- Dependency tracking & reconciliation (§2.3) ---

function trackRead(source: SourceNode): void {
  if (currentObserver === null || currentFrame === null) {
    return;
  }
  const frame = currentFrame;
  const deps = frame.nextDeps;
  const len = deps.length;
  if (frame.depSet !== null) {
    if (frame.depSet.has(source)) return;
    frame.depSet.add(source);
  } else {
    for (let i = 0; i < len; i++) {
      if (deps[i] === source) return;
    }
    if (len >= 8) {
      const set = new Set<SourceNode>(deps);
      set.add(source);
      frame.depSet = set;
    }
  }
  deps.push(source);
  frame.nextDepVersions.push(source.version);
}

function activateComputed(comp: ComputedNode<unknown>): void {
  if (comp.subscribed) return;
  comp.subscribed = true;
  const deps = comp.deps;
  for (let i = 0; i < deps.length; i++) {
    const dep = deps[i]!;
    if (!dep.observers.has(comp)) {
      dep.observers.add(comp);
      stats.activeSubscriptions += 1;
      if (dep.kind === "computed" && dep.observers.size === 1) {
        activateComputed(dep as ComputedNode<unknown>);
      }
    }
  }
}

function deactivateComputed(comp: ComputedNode<unknown>): void {
  if (!comp.subscribed) return;
  comp.subscribed = false;
  const deps = comp.deps;
  for (let i = 0; i < deps.length; i++) {
    const dep = deps[i]!;
    if (dep.observers.delete(comp)) {
      stats.activeSubscriptions -= 1;
      if (dep.kind === "computed" && dep.observers.size === 0) {
        deactivateComputed(dep as ComputedNode<unknown>);
      }
    }
  }
}

function unsubscribeAll(observer: ObserverNode): void {
  const prevDeps = observer.deps;
  if (prevDeps.length === 0) return;

  const devHooks = getDevHooks();
  const removedIds = devHooks?.onDepsUpdate ? prevDeps.map((d) => d.id) : null;
  const shouldUnsubscribe = observer.kind === "effect" || observer.subscribed;

  if (shouldUnsubscribe) {
    for (let i = 0; i < prevDeps.length; i++) {
      const dep = prevDeps[i]!;
      if (dep.observers.delete(observer)) {
        stats.activeSubscriptions -= 1;
        if (dep.kind === "computed" && dep.observers.size === 0) {
          deactivateComputed(dep as ComputedNode<unknown>);
        }
      }
    }
    if (observer.kind === "computed") {
      observer.subscribed = false;
    }
  }

  observer.deps = [];
  observer.depVersions = [];

  if (devHooks?.onDepsUpdate && removedIds !== null) {
    devHooks.onDepsUpdate(observer.id, [], [], removedIds);
  }
}

function reconcileDeps(observer: ObserverNode, frame: TrackingFrame, disposed: boolean): void {
  if (disposed) {
    unsubscribeAll(observer);
    return;
  }

  const prevDeps = observer.deps;
  const nextDeps = frame.nextDeps;
  const nextDepVersions = frame.nextDepVersions;
  const devHooks = getDevHooks();
  const trackDevDiff = Boolean(devHooks?.onDepsUpdate);

  // Fast path: identical dependency list in same order.
  if (prevDeps.length === nextDeps.length) {
    let same = true;
    for (let i = 0; i < prevDeps.length; i++) {
      if (prevDeps[i] !== nextDeps[i]) {
        same = false;
        break;
      }
    }
    if (same) {
      observer.depVersions = nextDepVersions;
      return;
    }
  }

  const shouldSubscribe = observer.kind === "effect" || observer.subscribed;
  const addedIds: string[] | null = trackDevDiff ? [] : null;
  const removedIds: string[] | null = trackDevDiff ? [] : null;

  const nextSet = frame.depSet ?? (nextDeps.length > 0 ? new Set<SourceNode>(nextDeps) : null);
  const prevSet = prevDeps.length > 0 ? new Set<SourceNode>(prevDeps) : null;

  for (let i = 0; i < prevDeps.length; i++) {
    const dep = prevDeps[i]!;
    if (nextSet === null || !nextSet.has(dep)) {
      if (shouldSubscribe && dep.observers.delete(observer)) {
        stats.activeSubscriptions -= 1;
        if (dep.kind === "computed" && dep.observers.size === 0) {
          deactivateComputed(dep as ComputedNode<unknown>);
        }
      }
      if (removedIds !== null) removedIds.push(dep.id);
    }
  }

  for (let i = 0; i < nextDeps.length; i++) {
    const dep = nextDeps[i]!;
    if (prevSet === null || !prevSet.has(dep)) {
      if (shouldSubscribe && !dep.observers.has(observer)) {
        dep.observers.add(observer);
        stats.activeSubscriptions += 1;
        if (dep.kind === "computed" && dep.observers.size === 1) {
          activateComputed(dep as ComputedNode<unknown>);
        }
      }
      if (addedIds !== null) addedIds.push(dep.id);
    }
  }

  observer.deps = nextDeps;
  observer.depVersions = nextDepVersions;

  if (devHooks?.onDepsUpdate && addedIds !== null && removedIds !== null) {
    if (addedIds.length > 0 || removedIds.length > 0) {
      devHooks.onDepsUpdate(
        observer.id,
        nextDeps.map((d) => d.id),
        addedIds,
        removedIds
      );
    }
  }
}

// --- Push phase propagation (§2.2) ---

function enqueueEffect(eff: EffectNode): void {
  if (!eff.queued && !eff.disposed) {
    eff.queued = true;
    pendingEffects.push(eff);
  }
}

function markObservers(source: SourceNode, directState: NodeState): void {
  if (source.observers.size === 0) return;

  for (const observer of source.observers) {
    if (observer.kind === "effect") {
      if (observer.disposed) continue;
      if (directState > observer.state) {
        observer.state = directState;
      }
      enqueueEffect(observer);
    } else {
      if (observer.state < directState) {
        observer.state = directState;
        markObservers(observer, NodeState.CHECK);
      }
    }
  }
}

// --- Pull / verify phase (§2.2, §2.3, §3.3) ---

function verifyDependencies(observer: ObserverNode): boolean {
  const deps = observer.deps;
  const depVersions = observer.depVersions;
  for (let i = 0; i < deps.length; i++) {
    const dep = deps[i]!;
    if (dep.kind === "computed") {
      const comp = dep as ComputedNode<unknown>;
      try {
        ensureComputedUpToDate(comp);
      } catch (err) {
        if (err instanceof LoomRuntimeError && err.code === "LOOM_RUNTIME_CYCLE") {
          throw err;
        }
        // A computed dependency threw during update: treat as changed so the
        // observer re-evaluates and observes or catches the error naturally.
        return true;
      }
    }
    if (dep.version !== depVersions[i]) {
      return true;
    }
  }
  return false;
}

function ensureComputedUpToDate<T>(comp: ComputedNode<T>): void {
  if (comp.subscribed && comp.state === NodeState.CLEAN) {
    return;
  }

  if (comp.evaluating) {
    const startIdx = evalStack.indexOf(comp as ComputedNode<unknown>);
    const cycleNodes =
      startIdx >= 0
        ? [...evalStack.slice(startIdx), comp as ComputedNode<unknown>]
        : [comp as ComputedNode<unknown>, comp as ComputedNode<unknown>];
    const cyclePath = cycleNodes.map((n) => formatNodeLabel(n.id, n.name));
    const relatedIds = cycleNodes.map((n) => n.id);
    throw createRuntimeError(
      "LOOM_RUNTIME_CYCLE",
      `Cyclic computed dependency detected: ${cyclePath.join(" -> ")}.`,
      "Break the dependency cycle by deriving both computeds from an upstream source signal or moving state updates to an explicit action.",
      { relatedIds, details: { cyclePath } }
    );
  }

  comp.evaluating = true;
  evalStack.push(comp as ComputedNode<unknown>);

  try {
    if (!comp.subscribed) {
      if (!comp.initialized) {
        comp.state = NodeState.DIRTY;
      } else if (comp.state === NodeState.CLEAN) {
        comp.state = NodeState.CHECK;
      }
    }

    if (comp.state === NodeState.CHECK) {
      const changed = verifyDependencies(comp as ComputedNode<unknown>);
      if (!changed) {
        comp.state = NodeState.CLEAN;
        return;
      }
      comp.state = NodeState.DIRTY;
    }

    if (comp.state === NodeState.DIRTY) {
      evaluateComputed(comp);
    }
  } finally {
    evalStack.pop();
    comp.evaluating = false;
  }
}

function evaluateComputed<T>(comp: ComputedNode<T>): void {
  const prevObserver = currentObserver;
  const prevFrame = currentFrame;
  const prevOwner = currentOwner;
  const prevPhase = execPhase;
  const prevPhaseId = activePhaseNodeId;
  const prevPhaseName = activePhaseNodeName;

  const frame: TrackingFrame = {
    nextDeps: [],
    nextDepVersions: [],
    depSet: null,
  };

  currentObserver = comp as ComputedNode<unknown>;
  currentFrame = frame;
  currentOwner = null;
  execPhase = ExecPhase.COMPUTED;
  activePhaseNodeId = comp.id;
  activePhaseNodeName = comp.name;

  const devHooks = getDevHooks();
  if (devHooks?.onComputedEvalStart) {
    devHooks.onComputedEvalStart(comp.id, currentBatchId);
  }

  const prevValue = comp.value;
  const hadPrevValue = comp.initialized && !comp.hasError;
  let changed = false;
  let earlyCutoff = false;
  let evalError: unknown = undefined;
  let threw = false;

  try {
    const nextValue = comp.fn();
    if (!comp.initialized || comp.hasError) {
      changed = true;
      comp.value = nextValue;
      comp.hasError = false;
      comp.error = undefined;
      comp.version += 1;
    } else if (comp.equals(comp.value, nextValue)) {
      changed = false;
      earlyCutoff = true;
    } else {
      changed = true;
      comp.value = nextValue;
      comp.version += 1;
    }
    comp.initialized = true;
    comp.state = NodeState.CLEAN;
  } catch (err) {
    threw = true;
    evalError = err;
    if (err instanceof LoomRuntimeError && err.code === "LOOM_RUNTIME_CYCLE") {
      comp.state = NodeState.DIRTY;
    } else {
      if (!comp.initialized || !comp.hasError || !Object.is(comp.error, err)) {
        comp.version += 1;
      }
      comp.hasError = true;
      comp.error = err;
      comp.initialized = true;
      comp.state = NodeState.CLEAN;
    }
    throw err;
  } finally {
    reconcileDeps(comp as ComputedNode<unknown>, frame, false);
    currentObserver = prevObserver;
    currentFrame = prevFrame;
    currentOwner = prevOwner;
    execPhase = prevPhase;
    activePhaseNodeId = prevPhaseId;
    activePhaseNodeName = prevPhaseName;

    if (devHooks?.onComputedEvalEnd) {
      devHooks.onComputedEvalEnd({
        computedId: comp.id,
        changed,
        earlyCutoff,
        prevValue: hadPrevValue ? prevValue : undefined,
        nextValue: threw ? undefined : comp.value,
        ...(threw ? { error: evalError } : {}),
        batchId: currentBatchId,
      });
    }
  }
}

// --- Ownership & error boundary dispatch (§1.3, §3.4) ---

function createOwnerNode(
  parent: OwnerNode | null,
  name: string | undefined,
  detachedFromParent: boolean,
  depthOverride?: number
): OwnerNode {
  const id = nextRuntimeId("own");
  const depth = depthOverride ?? (parent !== null ? parent.depth + 1 : 0);
  const node: OwnerNode = {
    id,
    name,
    parent,
    depth,
    disposed: false,
    children: null,
    effects: null,
    cleanups: null,
    errorHandlers: null,
    detachedFromParent,
  };
  ownerMap.set(node, node);

  if (!detachedFromParent && parent !== null) {
    if (parent.children === null) {
      parent.children = new Set<OwnerNode>();
    }
    parent.children.add(node);
  }

  stats.activeOwners += 1;

  const devHooks = getDevHooks();
  if (devHooks?.onNodeCreate) {
    devHooks.onNodeCreate({
      runtimeId: id,
      kind: "owner",
      ...(name !== undefined ? { name } : {}),
      ownerId: parent?.id ?? null,
    });
  }

  return node;
}

export function registerOwnerErrorHandler(owner: Owner, handler: OwnerErrorHandler): DisposeFn {
  const node = ownerMap.get(owner);
  if (!node || node.disposed) {
    return () => {};
  }
  if (node.errorHandlers === null) {
    node.errorHandlers = [];
  }
  node.errorHandlers.push(handler);
  return () => {
    const handlers = node.errorHandlers;
    if (!handlers) return;
    const idx = handlers.lastIndexOf(handler);
    if (idx >= 0) {
      handlers.splice(idx, 1);
    }
  };
}

export function dispatchOwnerError(startOwner: Owner | null, error: unknown): boolean {
  let cur: OwnerNode | null = startOwner ? (ownerMap.get(startOwner) ?? null) : null;
  let currentError = error;

  while (cur !== null) {
    if (!cur.disposed && cur.errorHandlers !== null && cur.errorHandlers.length > 0) {
      const handlers = [...cur.errorHandlers];
      for (let i = handlers.length - 1; i >= 0; i--) {
        const prevObserver = currentObserver;
        const prevFrame = currentFrame;
        const prevOwner = currentOwner;
        const prevPhase = execPhase;
        const prevPhaseId = activePhaseNodeId;
        const prevPhaseName = activePhaseNodeName;

        currentObserver = null;
        currentFrame = null;
        currentOwner = cur;
        execPhase = ExecPhase.IDLE;
        activePhaseNodeId = null;
        activePhaseNodeName = undefined;

        try {
          const handled = handlers[i]!(currentError);
          if (handled !== false) {
            return true;
          }
        } catch (handlerError) {
          currentError = handlerError;
        } finally {
          currentObserver = prevObserver;
          currentFrame = prevFrame;
          currentOwner = prevOwner;
          execPhase = prevPhase;
          activePhaseNodeId = prevPhaseId;
          activePhaseNodeName = prevPhaseName;
        }
      }
    }
    cur = cur.parent;
  }

  return false;
}

function disposeOwnerInner(
  owner: OwnerNode,
  errors: unknown[],
  inEffectCleanup: boolean,
  effectCleanupId: string | null,
  effectCleanupName: string | undefined
): void {
  if (owner.disposed) return;
  owner.disposed = true;

  if (!owner.detachedFromParent && owner.parent !== null && owner.parent.children !== null) {
    owner.parent.children.delete(owner);
  }

  stats.activeOwners -= 1;

  // 1. Dispose child owners in LIFO order.
  const children = owner.children;
  owner.children = null;
  if (children !== null && children.size > 0) {
    const childList = [...children];
    for (let i = childList.length - 1; i >= 0; i--) {
      disposeOwnerInner(childList[i]!, errors, inEffectCleanup, effectCleanupId, effectCleanupName);
    }
  }

  // 2. Dispose owned effects in LIFO order.
  const effects = owner.effects;
  owner.effects = null;
  if (effects !== null && effects.size > 0) {
    const effList = [...effects];
    for (let i = effList.length - 1; i >= 0; i--) {
      disposeEffectInner(effList[i]!, errors);
    }
  }

  // 3. Execute cleanups in LIFO order with error isolation.
  const cleanups = owner.cleanups;
  owner.cleanups = null;
  const caughtCleanupErrors: unknown[] = [];
  if (cleanups !== null && cleanups.length > 0) {
    const prevObserver = currentObserver;
    const prevFrame = currentFrame;
    const prevOwner = currentOwner;
    const prevPhase = execPhase;
    const prevPhaseId = activePhaseNodeId;
    const prevPhaseName = activePhaseNodeName;

    currentObserver = null;
    currentFrame = null;
    currentOwner = null;
    if (inEffectCleanup) {
      execPhase = ExecPhase.CLEANUP;
      activePhaseNodeId = effectCleanupId;
      activePhaseNodeName = effectCleanupName;
    }

    try {
      for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
          cleanups[i]!();
        } catch (err) {
          caughtCleanupErrors.push(err);
        }
      }
    } finally {
      currentObserver = prevObserver;
      currentFrame = prevFrame;
      currentOwner = prevOwner;
      execPhase = prevPhase;
      activePhaseNodeId = prevPhaseId;
      activePhaseNodeName = prevPhaseName;
    }
  }

  owner.errorHandlers = null;

  const devHooks = getDevHooks();
  if (devHooks?.onNodeDispose) {
    devHooks.onNodeDispose(owner.id, "owner");
  }

  // Dispatch cleanup errors AFTER restoring scheduler context & finishing teardown.
  for (let i = 0; i < caughtCleanupErrors.length; i++) {
    const err = caughtCleanupErrors[i];
    if (!(err instanceof LoomRuntimeError)) {
      emitRuntimeDiagnostic(
        createDiagnostic(
          "LOOM_RUNTIME_CLEANUP_ERROR",
          "error",
          "runtime",
          `Error during cleanup of ${formatNodeLabel(owner.id, owner.name)}: ${err instanceof Error ? err.message : String(err)}`,
          "Ensure onCleanup / effect teardown callbacks handle errors safely and do not throw during disposal.",
          { relatedIds: [owner.id] }
        )
      );
    }
    if (!dispatchOwnerError(owner.parent, err)) {
      errors.push(err);
    }
  }
}

function disposeEffectInner(eff: EffectNode, errors: unknown[]): void {
  if (eff.disposed) return;
  eff.disposed = true;

  if (eff.owner !== null && eff.owner.effects !== null) {
    eff.owner.effects.delete(eff);
  }

  unsubscribeAll(eff);
  stats.activeEffects -= 1;

  const runOwner = eff.runOwner;
  eff.runOwner = null;
  if (runOwner !== null) {
    disposeOwnerInner(runOwner, errors, true, eff.id, eff.name);
  }

  const devHooks = getDevHooks();
  if (devHooks?.onNodeDispose) {
    devHooks.onNodeDispose(eff.id, "effect");
  }
}

function disposeOwner(owner: OwnerNode): void {
  const errors: unknown[] = [];
  disposeOwnerInner(owner, errors, false, null, undefined);
  if (errors.length === 1) {
    throw errors[0];
  } else if (errors.length > 1) {
    throw new AggregateError(errors, `${errors.length} errors occurred during scope disposal.`);
  }
}

function disposeEffect(eff: EffectNode): void {
  const errors: unknown[] = [];
  disposeEffectInner(eff, errors);
  if (errors.length === 1) {
    throw errors[0];
  } else if (errors.length > 1) {
    throw new AggregateError(errors, `${errors.length} errors occurred during effect disposal.`);
  }
}

// --- Effect execution & flushing (§2.4, §2.5, §3.2, §3.4) ---

function runEffect(eff: EffectNode, unhandledErrors: unknown[]): void {
  if (eff.disposed) return;

  // 1. Run previous run's cleanups & dispose nested run-scoped children first.
  const prevRunOwner = eff.runOwner;
  eff.runOwner = null;
  if (prevRunOwner !== null) {
    const cleanupErrors: unknown[] = [];
    disposeOwnerInner(prevRunOwner, cleanupErrors, true, eff.id, eff.name);
    if (cleanupErrors.length > 0) {
      for (const err of cleanupErrors) {
        unhandledErrors.push(err);
      }
      if (eff.disposed) return;
    }
  }

  if (eff.disposed) return;

  // 2. Create fresh per-run child Owner so getOwner() is non-null inside effect (§1.3).
  const runOwner = createOwnerNode(
    eff.owner,
    eff.name ? `${eff.name}:run` : undefined,
    true,
    eff.ownerDepth + 1
  );
  eff.runOwner = runOwner;

  const prevObserver = currentObserver;
  const prevFrame = currentFrame;
  const prevOwner = currentOwner;
  const prevPhase = execPhase;
  const prevPhaseId = activePhaseNodeId;
  const prevPhaseName = activePhaseNodeName;
  const prevEffectId = currentEffectId;

  const frame: TrackingFrame = {
    nextDeps: [],
    nextDepVersions: [],
    depSet: null,
  };

  eff.state = NodeState.CLEAN;
  eff.runCount += 1;
  currentObserver = eff;
  currentFrame = frame;
  currentOwner = runOwner;
  execPhase = ExecPhase.EFFECT;
  activePhaseNodeId = eff.id;
  activePhaseNodeName = eff.name;
  currentEffectId = eff.id;

  const devHooks = getDevHooks();
  if (devHooks?.onEffectRunStart) {
    devHooks.onEffectRunStart(eff.id, eff.runCount, currentBatchId);
  }

  let runError: unknown = undefined;
  let threw = false;

  try {
    const teardown = eff.fn();
    if (typeof teardown === "function") {
      if (runOwner.disposed) {
        teardown();
      } else {
        if (runOwner.cleanups === null) {
          runOwner.cleanups = [];
        }
        // Push last so LIFO runs returned teardown before earlier onCleanup callbacks (§3.4).
        runOwner.cleanups.push(teardown);
      }
    }
  } catch (err) {
    threw = true;
    runError = err;
  } finally {
    reconcileDeps(eff, frame, eff.disposed);
    currentObserver = prevObserver;
    currentFrame = prevFrame;
    currentOwner = prevOwner;
    execPhase = prevPhase;
    activePhaseNodeId = prevPhaseId;
    activePhaseNodeName = prevPhaseName;
    currentEffectId = prevEffectId;

    if (devHooks?.onEffectRunEnd) {
      devHooks.onEffectRunEnd({
        effectId: eff.id,
        runCount: eff.runCount,
        ...(threw ? { error: runError } : {}),
        batchId: currentBatchId,
      });
    }

    // If effect disposed itself during execution, tear down its runOwner cleanly.
    if (eff.disposed && eff.runOwner !== null) {
      const selfDisposeOwner = eff.runOwner;
      eff.runOwner = null;
      disposeOwnerInner(selfDisposeOwner, unhandledErrors, true, eff.id, eff.name);
    }
  }

  // Dispatch caught error AFTER scheduler context & deps have been restored.
  if (threw) {
    if (!dispatchOwnerError(eff.owner, runError)) {
      if (!(runError instanceof LoomRuntimeError)) {
        emitRuntimeDiagnostic(
          createDiagnostic(
            "LOOM_RUNTIME_EFFECT_ERROR",
            "error",
            "runtime",
            `Unhandled error in effect ${formatNodeLabel(eff.id, eff.name)}: ${runError instanceof Error ? runError.message : String(runError)}`,
            "Wrap the failing subtree in <ErrorBoundary> or handle the error inside the effect.",
            { relatedIds: [eff.id] }
          )
        );
      }
      unhandledErrors.push(runError);
    }
  }
}

function flushEffects(suppressRethrow: boolean): void {
  if (isFlushing || pendingEffects.size === 0) {
    return;
  }

  isFlushing = true;
  const unhandledErrors: unknown[] = [];

  try {
    while (pendingEffects.size > 0) {
      const eff = pendingEffects.pop()!;
      eff.queued = false;

      // Zombie-child disposal skip (§2.4).
      if (eff.disposed) {
        continue;
      }

      if (eff.state === NodeState.CHECK) {
        let changed = false;
        try {
          changed = verifyDependencies(eff);
        } catch (err) {
          if (!dispatchOwnerError(eff.owner, err)) {
            if (!(err instanceof LoomRuntimeError)) {
              emitRuntimeDiagnostic(
                createDiagnostic(
                  "LOOM_RUNTIME_EFFECT_ERROR",
                  "error",
                  "runtime",
                  `Unhandled error verifying dependencies of effect ${formatNodeLabel(eff.id, eff.name)}: ${err instanceof Error ? err.message : String(err)}`,
                  "Fix the failing upstream computed or wrap the subtree in <ErrorBoundary>.",
                  { relatedIds: [eff.id] }
                )
              );
            }
            unhandledErrors.push(err);
          }
          eff.state = NodeState.CLEAN;
          continue;
        }

        if (eff.disposed) {
          continue;
        }
        if (!changed) {
          eff.state = NodeState.CLEAN;
          continue;
        }
        eff.state = NodeState.DIRTY;
      }

      if (eff.disposed) {
        continue;
      }

      if (eff.state === NodeState.DIRTY) {
        runEffect(eff, unhandledErrors);
      }
    }
  } finally {
    isFlushing = false;
  }

  if (!suppressRethrow && unhandledErrors.length > 0) {
    if (unhandledErrors.length === 1) {
      throw unhandledErrors[0];
    }
    throw new AggregateError(
      unhandledErrors,
      `${unhandledErrors.length} unhandled errors occurred during reactive flush.`
    );
  }
}

// --- Internal signal write mechanism (strictly @loom-ui/core/internal) ---

function writeSignalNode<T>(node: SignalNode<T>, next: T): void {
  const prev = node.value;
  const changed = !node.equals(prev, next);

  if (changed) {
    node.value = next;
    node.version += 1;
  }

  const devHooks = getDevHooks();
  if (devHooks?.onSignalWrite) {
    devHooks.onSignalWrite({
      signalId: node.id,
      changed,
      prevValue: prev,
      nextValue: next,
      batchId: currentBatchId,
    });
  }

  if (!changed) {
    return;
  }

  markObservers(node, NodeState.DIRTY);

  if (batchDepth === 0 && !isFlushing) {
    flushEffects(false);
  }
}

export function createInternalSignal<T>(
  initialValue: T,
  options?: SignalOptions<T>
): InternalSignal<T> {
  const id = nextRuntimeId("sig");
  const node: SignalNode<T> = {
    id,
    kind: "signal",
    name: options?.name,
    value: initialValue,
    equals: options?.equals ?? Object.is,
    version: 0,
    observers: new Set<ObserverNode>(),
    internal: true,
  };

  stats.activeSignals += 1;

  const devHooks = getDevHooks();
  if (devHooks?.onNodeCreate) {
    devHooks.onNodeCreate({
      runtimeId: id,
      kind: "signal",
      ...(options?.name !== undefined ? { name: options.name } : {}),
      ownerId: currentOwner?.id ?? null,
    });
  }

  const handle: InternalSignal<T> = {
    get(): T {
      trackRead(node);
      return node.value;
    },
    peek(): T {
      return node.value;
    },
    [INTERNAL_SIGNAL_SYMBOL]: node,
  };
  Object.defineProperty(handle, RUNTIME_ID_SYMBOL, {
    value: id,
    enumerable: false,
  });

  return handle;
}

export function setInternalSignal<T>(sig: InternalSignal<T>, next: T): void {
  const node = sig[INTERNAL_SIGNAL_SYMBOL];
  writeSignalNode(node, next);
}

// --- Public core primitives (§1, §2) ---

export function signal<T>(initialValue: T, options?: SignalOptions<T>): Writable<T> {
  const id = nextRuntimeId("sig");
  const node: SignalNode<T> = {
    id,
    kind: "signal",
    name: options?.name,
    value: initialValue,
    equals: options?.equals ?? Object.is,
    version: 0,
    observers: new Set<ObserverNode>(),
    internal: false,
  };

  stats.activeSignals += 1;

  const devHooks = getDevHooks();
  if (devHooks?.onNodeCreate) {
    devHooks.onNodeCreate({
      runtimeId: id,
      kind: "signal",
      ...(options?.name !== undefined ? { name: options.name } : {}),
      ownerId: currentOwner?.id ?? null,
    });
  }

  const handle: Writable<T> = {
    get(): T {
      trackRead(node);
      return node.value;
    },
    peek(): T {
      return node.value;
    },
    set(next: T): void {
      assertCanWrite(node.id, node.name);
      writeSignalNode(node, next);
    },
    update(fn: (prev: T) => T): void {
      assertCanWrite(node.id, node.name);
      const next = fn(node.value);
      writeSignalNode(node, next);
    },
  };
  Object.defineProperty(handle, RUNTIME_ID_SYMBOL, {
    value: id,
    enumerable: false,
  });

  return handle;
}

export function computed<T>(fn: () => T, options?: ComputedOptions<T>): Computed<T> {
  const id = nextRuntimeId("comp");
  const node: ComputedNode<T> = {
    id,
    kind: "computed",
    name: options?.name,
    fn,
    equals: options?.equals ?? Object.is,
    state: NodeState.DIRTY,
    initialized: false,
    subscribed: false,
    hasError: false,
    value: undefined as T,
    error: undefined,
    evaluating: false,
    version: 0,
    observers: new Set<ObserverNode>(),
    deps: [],
    depVersions: [],
  };

  stats.activeComputeds += 1;

  const devHooks = getDevHooks();
  if (devHooks?.onNodeCreate) {
    devHooks.onNodeCreate({
      runtimeId: id,
      kind: "computed",
      ...(options?.name !== undefined ? { name: options.name } : {}),
      ownerId: currentOwner?.id ?? null,
    });
  }

  const handle: Computed<T> = {
    get(): T {
      try {
        ensureComputedUpToDate(node);
      } catch (err) {
        if (!(err instanceof LoomRuntimeError && err.code === "LOOM_RUNTIME_CYCLE")) {
          trackRead(node);
        }
        throw err;
      }
      trackRead(node);
      if (node.hasError) {
        throw node.error;
      }
      return node.value;
    },
    peek(): T {
      const prevObserver = currentObserver;
      const prevFrame = currentFrame;
      currentObserver = null;
      currentFrame = null;
      try {
        ensureComputedUpToDate(node);
      } finally {
        currentObserver = prevObserver;
        currentFrame = prevFrame;
      }
      if (node.hasError) {
        throw node.error;
      }
      return node.value;
    },
  };
  Object.defineProperty(handle, RUNTIME_ID_SYMBOL, {
    value: id,
    enumerable: false,
  });

  return handle;
}

export function effect(fn: () => void | DisposeFn, options?: EffectOptions): DisposeFn {
  const parentOwner = currentOwner;
  if (parentOwner !== null && parentOwner.disposed) {
    emitRuntimeDiagnostic(
      createDiagnostic(
        "LOOM_RUNTIME_DISPOSED_OWNER",
        "warning",
        "runtime",
        `Cannot register effect under already-disposed owner ${formatNodeLabel(parentOwner.id, parentOwner.name)}.`,
        "Guard async callbacks with owner.disposed before registering reactive effects.",
        { relatedIds: [parentOwner.id] }
      )
    );
    return () => {};
  }

  const id = nextRuntimeId("eff");
  effectCreationSeq += 1;

  const eff: EffectNode = {
    id,
    kind: "effect",
    name: options?.name,
    fn,
    owner: parentOwner,
    ownerDepth: parentOwner !== null ? parentOwner.depth : 0,
    creationOrder: effectCreationSeq,
    state: NodeState.DIRTY,
    queued: false,
    disposed: false,
    runCount: 0,
    runOwner: null,
    deps: [],
    depVersions: [],
  };

  if (parentOwner !== null) {
    if (parentOwner.effects === null) {
      parentOwner.effects = new Set<EffectNode>();
    }
    parentOwner.effects.add(eff);
  }

  stats.activeEffects += 1;

  const devHooks = getDevHooks();
  if (devHooks?.onNodeCreate) {
    devHooks.onNodeCreate({
      runtimeId: id,
      kind: "effect",
      ...(options?.name !== undefined ? { name: options.name } : {}),
      ownerId: parentOwner?.id ?? null,
    });
  }

  enqueueEffect(eff);
  if (batchDepth === 0 && !isFlushing) {
    flushEffects(false);
  }

  return () => {
    disposeEffect(eff);
  };
}

export function batch<T>(fn: () => T): T {
  const isOutermost = batchDepth === 0;
  batchDepth += 1;
  const prevBatchId = currentBatchId;
  const batchId = isOutermost ? ++batchSeq : currentBatchId!;
  currentBatchId = batchId;

  const devHooks = getDevHooks();
  if (devHooks?.onBatchStart) {
    devHooks.onBatchStart(batchId, batchDepth);
  }

  let threw = false;
  let batchError: unknown = undefined;

  try {
    const result = fn();
    if (
      IS_DEV &&
      result !== null &&
      (typeof result === "object" || typeof result === "function") &&
      typeof (result as { then?: unknown }).then === "function"
    ) {
      emitRuntimeDiagnostic(
        createDiagnostic(
          "LOOM_RUNTIME_ASYNC_BATCH",
          "warning",
          "runtime",
          "batch() callback returned a Promise or thenable. Batching is strictly synchronous and does not span across await.",
          "Perform async operations outside batch(), then wrap post-await signal updates in a new batch()."
        )
      );
    }
    return result;
  } catch (err) {
    threw = true;
    batchError = err;
    throw err;
  } finally {
    batchDepth -= 1;
    const endingBatchId = currentBatchId;
    if (batchDepth === 0) {
      try {
        flushEffects(threw);
      } finally {
        const endHooks = getDevHooks();
        if (endHooks?.onBatchEnd && endingBatchId !== null) {
          endHooks.onBatchEnd(endingBatchId, 0, threw ? batchError : undefined);
        }
        currentBatchId = null;
      }
    } else {
      const endHooks = getDevHooks();
      if (endHooks?.onBatchEnd && endingBatchId !== null) {
        endHooks.onBatchEnd(endingBatchId, batchDepth, threw ? batchError : undefined);
      }
      currentBatchId = prevBatchId;
    }
  }
}

export function runAction<T>(info: ActionInfo, fn: () => T): T {
  return batch(() => {
    const devHooks = getDevHooks();
    if (devHooks?.onAction) {
      devHooks.onAction({
        ...info,
        batchId: currentBatchId,
      });
    }
    return fn();
  });
}

export function createRoot<T>(fn: (dispose: DisposeFn) => T, options?: RootOptions): T {
  const parent = currentOwner;
  if (parent !== null && parent.disposed) {
    emitRuntimeDiagnostic(
      createDiagnostic(
        "LOOM_RUNTIME_DISPOSED_OWNER",
        "warning",
        "runtime",
        `createRoot() called under already-disposed owner ${formatNodeLabel(parent.id, parent.name)}.`,
        "Create detached roots with runWithOwner(null, () => createRoot(...)) or guard against owner.disposed.",
        { relatedIds: [parent.id] }
      )
    );
    const deadOwner = createOwnerNode(null, options?.name, true, 0);
    disposeOwner(deadOwner);
    const prevOwner = currentOwner;
    currentOwner = deadOwner;
    try {
      return fn(() => {});
    } finally {
      currentOwner = prevOwner;
    }
  }

  const owner = createOwnerNode(parent, options?.name, false);
  const dispose: DisposeFn = () => {
    disposeOwner(owner);
  };

  const prevOwner = currentOwner;
  currentOwner = owner;
  try {
    return fn(dispose);
  } finally {
    currentOwner = prevOwner;
  }
}

export function onCleanup(fn: DisposeFn): void {
  const owner = currentOwner;
  if (owner === null) {
    emitRuntimeDiagnostic(
      createDiagnostic(
        "LOOM_RUNTIME_NO_OWNER",
        "warning",
        "runtime",
        "onCleanup() called with no active Owner scope; the cleanup callback will never run.",
        "Call onCleanup() inside createRoot(), an effect() body, or runWithOwner(owner, ...)."
      )
    );
    return;
  }
  if (owner.disposed) {
    emitRuntimeDiagnostic(
      createDiagnostic(
        "LOOM_RUNTIME_DISPOSED_OWNER",
        "warning",
        "runtime",
        `onCleanup() called under already-disposed owner ${formatNodeLabel(owner.id, owner.name)}.`,
        "Check owner.disposed before registering cleanups from asynchronous callbacks.",
        { relatedIds: [owner.id] }
      )
    );
    return;
  }
  if (owner.cleanups === null) {
    owner.cleanups = [];
  }
  owner.cleanups.push(fn);
}

export function getOwner(): Owner | null {
  return currentOwner;
}

export function runWithOwner<T>(owner: Owner | null, fn: () => T): T {
  const node = owner === null ? null : (ownerMap.get(owner) ?? null);
  const prevOwner = currentOwner;
  currentOwner = node;
  try {
    return fn();
  } finally {
    currentOwner = prevOwner;
  }
}

export function untrack<T>(fn: () => T): T {
  const prevObserver = currentObserver;
  const prevFrame = currentFrame;
  currentObserver = null;
  currentFrame = null;
  try {
    return fn();
  } finally {
    currentObserver = prevObserver;
    currentFrame = prevFrame;
  }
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

export function binding<T>(options: BindingOptions<T>): Binding<T> {
  const id = nextRuntimeId("bind");
  const name = options.name;
  const peekFn = options.peek ?? (() => untrack(options.get));

  const devHooks = getDevHooks();
  if (devHooks?.onNodeCreate) {
    devHooks.onNodeCreate({
      runtimeId: id,
      kind: "binding",
      ...(name !== undefined ? { name } : {}),
      ownerId: currentOwner?.id ?? null,
    });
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
      assertCanWrite(id, name);
      options.set(next);
    },
    update(fn: (prev: T) => T): void {
      assertCanWrite(id, name);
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
