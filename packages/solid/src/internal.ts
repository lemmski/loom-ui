import { DEV, batch as solidBatch, getOwner as solidGetOwner } from "solid-js";
import {
  LoomRuntimeError,
  type DisposeFn,
  type LoomDiagnostic,
  type LoomRuntimeCode,
  type SourceLocation,
} from "@loom-ui/core";
import {
  createDiagnostic,
  getNodeRuntimeId,
  nextRuntimeId,
  RUNTIME_ID_SYMBOL,
  type ActionInfo,
  type CreateDiagnosticOptions,
  type CreateRuntimeErrorOptions,
  type DevNodeKind,
  type DevNodeMeta,
  type LoomDevHooks,
  type RuntimeDiagnosticListener,
  type RuntimeStats,
} from "@loom-ui/core/internal";

declare const __LOOM_DEV__: boolean | undefined;

/**
 * Compile-time / runtime dev flag for `@loom-ui/solid`.
 *
 * Bundlers configured with `define: { __LOOM_DEV__: "false" }` fold this to
 * `false` and dead-code-eliminate all dev-only invariant checks and hooks.
 */
export const IS_SOLID_DEV: boolean =
  typeof __LOOM_DEV__ !== "undefined" ? Boolean(__LOOM_DEV__) : true;

export {
  createDiagnostic,
  getNodeRuntimeId,
  nextRuntimeId,
  RUNTIME_ID_SYMBOL,
  type ActionInfo,
  type CreateDiagnosticOptions,
  type CreateRuntimeErrorOptions,
  type DevNodeKind,
  type DevNodeMeta,
  type LoomDevHooks,
  type RuntimeDiagnosticListener,
  type RuntimeStats,
};

export interface SolidDevMeta {
  name?: string;
  compilerId?: string;
  location?: SourceLocation;
  staticDeps?: readonly string[];
}

export interface SolidRuntimeStats extends RuntimeStats {
  activeBindings: number;
  activeListeners: number;
}

export const enum SolidExecPhase {
  IDLE = 0,
  COMPUTED = 1,
  EFFECT = 2,
  CLEANUP = 3,
}

export interface SolidExecPhaseSnapshot {
  readonly phase: SolidExecPhase;
  readonly nodeId: string | null;
  readonly nodeName: string | undefined;
  readonly internalWriteDepth: number;
}

export interface SolidDomBindingHandle {
  readonly id: string | null;
  readonly kind: string;
  readonly meta: SolidDevMeta | undefined;
  readonly ownerId: string | null;
  dispose(): void;
}

type SolidDevObject = NonNullable<typeof DEV>;
type SolidHooksObject = SolidDevObject["hooks"];
type SolidOwnerLike = Parameters<NonNullable<SolidHooksObject["afterCreateOwner"]>>[0] & {
  fn?: (prev: unknown) => unknown;
  pure?: boolean;
  user?: boolean;
  sources?: Array<object> | null;
  value?: unknown;
  comparator?: (prev: unknown, next: unknown) => boolean;
  component?: unknown;
};
type SolidSignalLike = Parameters<NonNullable<SolidHooksObject["afterCreateSignal"]>>[0] & {
  graph?: SolidOwnerLike;
};
type SolidSourceMapLike = Parameters<NonNullable<SolidHooksObject["afterRegisterGraph"]>>[0] & {
  observers?: unknown[] | null;
  comparator?: (prev: unknown, next: unknown) => boolean;
  internal?: boolean;
};

interface NativeSignalTrack {
  readonly runtimeId: string;
  readonly node: SolidSignalLike;
  readonly name: string | undefined;
  readonly managed: boolean;
  lastValue: unknown;
  disposed: boolean;
}

interface NativeOwnerTrack {
  readonly runtimeId: string;
  readonly node: SolidOwnerLike;
  readonly kind: DevNodeKind;
  readonly name: string | undefined;
  readonly managed: boolean;
  ownedChildren: Set<NativeOwnerTrack>;
  prevDeps: string[];
  hasEvaluated: boolean;
  lastValue: unknown;
  runCount: number;
  disposed: boolean;
  cleanupAttached: boolean;
}

interface PendingManagedSignal {
  readonly runtimeId: string;
  readonly name: string | undefined;
  captured?: SolidSignalLike;
}

interface PendingManagedOwner {
  readonly runtimeId: string;
  readonly kind: DevNodeKind;
  readonly name: string | undefined;
  readonly onCapture?: (solidNode: object) => void;
  captured?: SolidOwnerLike;
}

interface DevDepFrame {
  readonly observerId: string;
  readonly deps: Set<string>;
}

const solidStats: SolidRuntimeStats = {
  activeOwners: 0,
  activeSignals: 0,
  activeComputeds: 0,
  activeEffects: 0,
  activeSubscriptions: 0,
  activeResources: 0,
  activeBindings: 0,
  activeListeners: 0,
};

const solidDiagnosticListeners = new Set<RuntimeDiagnosticListener>();
let activeSolidDevHooks: LoomDevHooks | null = null;

// Reactive execution phase & write-guard state (dev-only guards)
let execPhase: SolidExecPhase = SolidExecPhase.IDLE;
let activePhaseNodeId: string | null = null;
let activePhaseNodeName: string | undefined = undefined;
let internalWriteDepth = 0;

// Batch & effect tracking state
let batchDepth = 0;
let batchSeq = 0;
let currentBatchId: number | null = null;
let currentEffectId: string | null = null;

// Dev-mode dynamic dependency tracking stack for @loom-ui/solid wrappers
const devDepStack: DevDepFrame[] = [];
let devUntrackDepth = 0;

// Native SolidJS DEV.hooks bridge state
const solidObjToRuntimeId = new WeakMap<object, string>();
const managedSolidObjects = new WeakSet<object>();
const ownerTrackMap = new WeakMap<object, NativeOwnerTrack>();
const signalTrackMap = new WeakMap<object, NativeSignalTrack>();
const activeNativeFlushers = new Set<() => void>();
let nativeHooksInstalledCount = 0;
let pendingManagedSignal: PendingManagedSignal | null = null;
let pendingManagedOwner: PendingManagedOwner | null = null;
let suppressNextNativeOwner = false;

function formatNodeLabel(id: string, name: string | undefined): string {
  return name ? `${name} (${id})` : id;
}

export function setSolidDevHooks(hooks: LoomDevHooks | null): void {
  if (!IS_SOLID_DEV) {
    activeSolidDevHooks = null;
    return;
  }
  activeSolidDevHooks = hooks;
}

export function getSolidDevHooks(): LoomDevHooks | null {
  return IS_SOLID_DEV ? activeSolidDevHooks : null;
}

export function onSolidDiagnostic(listener: RuntimeDiagnosticListener): DisposeFn {
  solidDiagnosticListeners.add(listener);
  return () => {
    solidDiagnosticListeners.delete(listener);
  };
}

export function emitSolidDiagnostic(diagnostic: LoomDiagnostic): LoomDiagnostic {
  const hooks = getSolidDevHooks();
  if (hooks?.onDiagnostic) {
    try {
      hooks.onDiagnostic(diagnostic);
    } catch {
      // Never allow an inspection listener failure to corrupt runtime state.
    }
  }
  if (solidDiagnosticListeners.size > 0) {
    for (const listener of [...solidDiagnosticListeners]) {
      try {
        listener(diagnostic);
      } catch {
        // Isolate diagnostic listener errors.
      }
    }
  }
  return diagnostic;
}

export function createSolidRuntimeError(
  code: LoomRuntimeCode,
  message: string,
  suggestion: string,
  options?: CreateRuntimeErrorOptions
): LoomRuntimeError {
  const diagnostic = createDiagnostic(code, "error", "runtime", message, suggestion, options);
  emitSolidDiagnostic(diagnostic);
  return new LoomRuntimeError(
    diagnostic,
    options?.cause !== undefined ? { cause: options.cause } : undefined
  );
}

export function getSolidRuntimeStats(): SolidRuntimeStats {
  return {
    activeOwners: solidStats.activeOwners,
    activeSignals: solidStats.activeSignals,
    activeComputeds: solidStats.activeComputeds,
    activeEffects: solidStats.activeEffects,
    activeSubscriptions: solidStats.activeSubscriptions,
    activeResources: solidStats.activeResources,
    activeBindings: solidStats.activeBindings,
    activeListeners: solidStats.activeListeners,
  };
}

export function adjustSolidStats(
  key: keyof SolidRuntimeStats,
  delta: number
): void {
  solidStats[key] += delta;
  if (solidStats[key] < 0) {
    solidStats[key] = 0;
  }
}

export function getCurrentSolidBatchId(): number | null {
  return currentBatchId;
}

export function getCurrentSolidEffectId(): string | null {
  return currentEffectId;
}

export function setCurrentSolidEffectId(effectId: string | null): string | null {
  const prev = currentEffectId;
  currentEffectId = effectId;
  return prev;
}

export function getSolidExecPhase(): SolidExecPhase {
  return execPhase;
}

export function pushSolidExecPhase(
  nextPhase: SolidExecPhase,
  nodeId: string | null,
  nodeName: string | undefined
): SolidExecPhaseSnapshot {
  const prev: SolidExecPhaseSnapshot = {
    phase: execPhase,
    nodeId: activePhaseNodeId,
    nodeName: activePhaseNodeName,
    internalWriteDepth,
  };
  execPhase = nextPhase;
  activePhaseNodeId = nodeId;
  activePhaseNodeName = nodeName;
  return prev;
}

export function popSolidExecPhase(prev: SolidExecPhaseSnapshot): void {
  execPhase = prev.phase;
  activePhaseNodeId = prev.nodeId;
  activePhaseNodeName = prev.nodeName;
  internalWriteDepth = prev.internalWriteDepth;
}

export function runWithSolidInternalWrite<T>(fn: () => T): T {
  internalWriteDepth += 1;
  try {
    return fn();
  } finally {
    internalWriteDepth -= 1;
  }
}

export function assertSolidCanWrite(
  targetId: string,
  targetName: string | undefined
): void {
  if (!IS_SOLID_DEV) {
    return;
  }
  if (execPhase === SolidExecPhase.IDLE || internalWriteDepth > 0) {
    return;
  }

  const targetLabel = formatNodeLabel(targetId, targetName);
  const activeId = activePhaseNodeId;
  const activeLabel = activeId ? formatNodeLabel(activeId, activePhaseNodeName) : "unknown";
  const relatedIds = activeId ? [activeId, targetId] : [targetId];

  if (execPhase === SolidExecPhase.COMPUTED) {
    throw createSolidRuntimeError(
      "LOOM_RUNTIME_WRITE_IN_COMPUTED",
      `Cannot write to ${targetLabel} during evaluation of computed ${activeLabel}.`,
      "Computed derivations must not mutate reactive state. Move signal writes to an event handler, user action, or async callback.",
      { relatedIds }
    );
  }

  const contextLabel = execPhase === SolidExecPhase.CLEANUP ? "effect cleanup" : "effect body";
  throw createSolidRuntimeError(
    "LOOM_RUNTIME_WRITE_IN_EFFECT",
    `Cannot write to ${targetLabel} synchronously inside ${contextLabel} of ${activeLabel}.`,
    "Move state derivations into computed() or trigger writes from event handlers / async callbacks registered by the effect.",
    { relatedIds }
  );
}

// --- Dev dependency frame helpers ---

export function pushDevDepFrame(observerId: string): DevDepFrame | null {
  if (!IS_SOLID_DEV) {
    return null;
  }
  const frame: DevDepFrame = {
    observerId,
    deps: new Set<string>(),
  };
  devDepStack.push(frame);
  return frame;
}

export function popDevDepFrame(): DevDepFrame | undefined {
  if (!IS_SOLID_DEV) {
    return undefined;
  }
  return devDepStack.pop();
}

export function recordDevDepRead(sourceId: string): void {
  if (!IS_SOLID_DEV || devUntrackDepth > 0) {
    return;
  }
  const top = devDepStack[devDepStack.length - 1];
  if (top !== undefined) {
    top.deps.add(sourceId);
  }
}

export function withDevUntrack<T>(fn: () => T): T {
  if (!IS_SOLID_DEV) {
    return fn();
  }
  devUntrackDepth += 1;
  try {
    return fn();
  } finally {
    devUntrackDepth -= 1;
  }
}

export function reconcileObserverDeps(
  observerId: string,
  prevDeps: readonly string[],
  nextDeps: readonly string[],
  hooksOverride?: LoomDevHooks | null
): string[] {
  const prevSet = new Set<string>(prevDeps);
  const nextUnique: string[] = [];
  const nextSet = new Set<string>();
  for (let i = 0; i < nextDeps.length; i++) {
    const dep = nextDeps[i]!;
    if (!nextSet.has(dep)) {
      nextSet.add(dep);
      nextUnique.push(dep);
    }
  }

  const added: string[] = [];
  const removed: string[] = [];
  for (let i = 0; i < nextUnique.length; i++) {
    const dep = nextUnique[i]!;
    if (!prevSet.has(dep)) {
      added.push(dep);
    }
  }
  for (let i = 0; i < prevDeps.length; i++) {
    const dep = prevDeps[i]!;
    if (!nextSet.has(dep)) {
      removed.push(dep);
    }
  }

  if (added.length > 0 || removed.length > 0) {
    adjustSolidStats("activeSubscriptions", added.length - removed.length);
    const hooks = hooksOverride !== undefined ? hooksOverride : getSolidDevHooks();
    if (hooks?.onDepsUpdate) {
      hooks.onDepsUpdate(observerId, nextUnique, added, removed);
    }
  }

  return nextUnique;
}

// --- Batch & action wrappers backed by solid-js batch ---

function isThenable(value: unknown): boolean {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

export function runSolidBatch<T>(fn: () => T, origin?: string): T {
  const isOutermost = batchDepth === 0;
  batchDepth += 1;
  const depth = batchDepth;
  const prevBatchId = currentBatchId;
  const myBatchId = isOutermost ? ++batchSeq : currentBatchId!;
  currentBatchId = myBatchId;

  const hooks = getSolidDevHooks();
  if (IS_SOLID_DEV && hooks?.onBatchStart) {
    hooks.onBatchStart(myBatchId, depth, origin);
  }

  let batchError: unknown = undefined;
  let threw = false;

  try {
    const result = solidBatch(fn);
    if (IS_SOLID_DEV && isThenable(result)) {
      emitSolidDiagnostic(
        createDiagnostic(
          "LOOM_RUNTIME_ASYNC_BATCH",
          "warning",
          "runtime",
          "batch() callback returned a Promise/thenable; batch() only coalesces synchronous updates before the first await.",
          "Wrap post-await state updates in a separate batch() call instead of passing an async function to batch()."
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
    if (IS_SOLID_DEV && batchDepth === 0) {
      flushPendingNativeSignalWrites();
    }
    const endHooks = getSolidDevHooks();
    if (IS_SOLID_DEV && endHooks?.onBatchEnd) {
      endHooks.onBatchEnd(myBatchId, batchDepth, threw ? batchError : undefined);
    }
    currentBatchId = batchDepth === 0 ? null : prevBatchId;
  }
}

export function runSolidAction<T>(info: ActionInfo, fn: () => T): T {
  return runSolidBatch(() => {
    const hooks = getSolidDevHooks();
    if (IS_SOLID_DEV && hooks?.onAction) {
      hooks.onAction({
        ...info,
        batchId: currentBatchId,
      });
    }
    return fn();
  }, info.name);
}

// --- DOM binding dev helpers ---

export function registerSolidDomBinding(
  bindingKind: string,
  ownerId: string | null,
  meta?: SolidDevMeta,
  targetId?: string
): SolidDomBindingHandle {
  adjustSolidStats("activeBindings", 1);

  let bindingId: string | null = null;
  if (IS_SOLID_DEV) {
    const hooks = getSolidDevHooks();
    if (hooks !== null) {
      bindingId = nextRuntimeId("dom");
      if (hooks.onNodeCreate) {
        hooks.onNodeCreate({
          runtimeId: bindingId,
          kind: "dom",
          bindingKind,
          ownerId,
          ...(meta?.name !== undefined ? { name: meta.name } : {}),
          ...(meta?.compilerId !== undefined ? { compilerId: meta.compilerId } : {}),
          ...(meta?.location !== undefined ? { location: meta.location } : {}),
          ...(meta?.staticDeps !== undefined ? { staticDeps: meta.staticDeps } : {}),
          ...(targetId !== undefined ? { targetId } : {}),
        });
      }
    }
  }

  let disposed = false;
  return {
    id: bindingId,
    kind: bindingKind,
    meta,
    ownerId,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      adjustSolidStats("activeBindings", -1);
      if (IS_SOLID_DEV && bindingId !== null) {
        const hooks = getSolidDevHooks();
        if (hooks?.onNodeDispose) {
          hooks.onNodeDispose(bindingId, "dom");
        }
      }
    },
  };
}

export function notifySolidDomUpdate(
  handle: SolidDomBindingHandle,
  value?: unknown,
  detail?: string
): void {
  if (!IS_SOLID_DEV || handle.id === null) {
    return;
  }
  const hooks = getSolidDevHooks();
  if (!hooks?.onDomUpdate) {
    return;
  }
  hooks.onDomUpdate({
    bindingId: handle.id,
    bindingKind: handle.kind,
    ...(handle.meta?.compilerId !== undefined ? { compilerId: handle.meta.compilerId } : {}),
    ...(handle.meta?.location !== undefined ? { location: handle.meta.location } : {}),
    ownerId: handle.ownerId,
    effectId: currentEffectId,
    ...(detail !== undefined ? { detail } : {}),
    ...(value !== undefined ? { value } : {}),
    batchId: currentBatchId,
  });
}

// --- Managed SolidJS object bridging (zero-duplicate native interop) ---

export function registerSolidObjectId(
  solidObj: object,
  runtimeId: string,
  managed: boolean
): void {
  solidObjToRuntimeId.set(solidObj, runtimeId);
  if (managed) {
    managedSolidObjects.add(solidObj);
  }
}

export function getSolidObjectRuntimeId(solidObj: object | null | undefined): string | undefined {
  if (solidObj === null || solidObj === undefined || typeof solidObj !== "object") {
    return undefined;
  }
  return solidObjToRuntimeId.get(solidObj);
}

export function collectSolidSourcesIds(solidComputation: object | null | undefined): string[] {
  if (solidComputation === null || solidComputation === undefined) {
    return [];
  }
  const sources = (solidComputation as SolidOwnerLike).sources;
  if (!Array.isArray(sources) || sources.length === 0) {
    return [];
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < sources.length; i++) {
    const src = sources[i];
    if (src === null || src === undefined || typeof src !== "object") {
      continue;
    }
    const id = solidObjToRuntimeId.get(src);
    if (id !== undefined && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function captureManagedSignalObject(
  signalObj: SolidSourceMapLike,
  pending: PendingManagedSignal
): void {
  pending.captured = signalObj as SolidSignalLike;
  solidObjToRuntimeId.set(signalObj, pending.runtimeId);
  managedSolidObjects.add(signalObj);
}

function captureManagedOwnerObject(
  ownerObj: SolidOwnerLike,
  pending: PendingManagedOwner
): void {
  pending.captured = ownerObj;
  solidObjToRuntimeId.set(ownerObj, pending.runtimeId);
  managedSolidObjects.add(ownerObj);
  const track: NativeOwnerTrack = {
    runtimeId: pending.runtimeId,
    node: ownerObj,
    kind: pending.kind,
    name: pending.name ?? ownerObj.name,
    managed: true,
    ownedChildren: new Set<NativeOwnerTrack>(),
    prevDeps: [],
    hasEvaluated: false,
    lastValue: undefined,
    runCount: 0,
    disposed: false,
    cleanupAttached: false,
  };
  ownerTrackMap.set(ownerObj, track);
  pending.onCapture?.(ownerObj);
}

export function withManagedSolidSignal<T>(
  runtimeId: string,
  name: string | undefined,
  fn: () => T
): T {
  if (!IS_SOLID_DEV || DEV === undefined) {
    return fn();
  }
  const prevPending = pendingManagedSignal;
  const pending: PendingManagedSignal = { runtimeId, name };
  pendingManagedSignal = pending;

  // If native hooks are not currently installed, briefly capture the SignalState
  // so future vanilla Solid observers still link to this signal's runtimeId.
  if (nativeHooksInstalledCount === 0) {
    const prevReg = DEV.hooks.afterRegisterGraph;
    const prevSig = DEV.hooks.afterCreateSignal;
    DEV.hooks.afterRegisterGraph = (value) => {
      if (pendingManagedSignal === pending) {
        pendingManagedSignal = null;
        captureManagedSignalObject(value as SolidSourceMapLike, pending);
      }
      prevReg?.(value);
    };
    DEV.hooks.afterCreateSignal = (sig) => {
      if (pendingManagedSignal === pending) {
        pendingManagedSignal = null;
        captureManagedSignalObject(sig as SolidSourceMapLike, pending);
      }
      prevSig?.(sig);
    };
    try {
      return fn();
    } finally {
      DEV.hooks.afterRegisterGraph = prevReg;
      DEV.hooks.afterCreateSignal = prevSig;
      if (pendingManagedSignal === pending) {
        pendingManagedSignal = prevPending;
      }
    }
  }

  try {
    return fn();
  } finally {
    if (pendingManagedSignal === pending) {
      pendingManagedSignal = prevPending;
    }
  }
}

export function withSuppressedNativeOwner<T>(fn: () => T): T {
  if (!IS_SOLID_DEV || DEV === undefined) {
    return fn();
  }
  const prev = suppressNextNativeOwner;
  suppressNextNativeOwner = true;
  try {
    return fn();
  } finally {
    suppressNextNativeOwner = prev;
  }
}

export function withManagedSolidOwner<T>(
  runtimeId: string,
  kind: DevNodeKind,
  name: string | undefined,
  onCapture: ((solidNode: object) => void) | undefined,
  fn: () => T
): T {
  if (!IS_SOLID_DEV || DEV === undefined) {
    return fn();
  }
  const prevPending = pendingManagedOwner;
  const pending: PendingManagedOwner = {
    runtimeId,
    kind,
    name,
    ...(onCapture !== undefined ? { onCapture } : {}),
  };
  pendingManagedOwner = pending;

  if (nativeHooksInstalledCount === 0) {
    const prevOwnerHook = DEV.hooks.afterCreateOwner;
    DEV.hooks.afterCreateOwner = (owner) => {
      if (pendingManagedOwner === pending) {
        pendingManagedOwner = null;
        captureManagedOwnerObject(owner as SolidOwnerLike, pending);
      }
      prevOwnerHook?.(owner);
    };
    try {
      return fn();
    } finally {
      DEV.hooks.afterCreateOwner = prevOwnerHook;
      if (pendingManagedOwner === pending) {
        pendingManagedOwner = prevPending;
      }
    }
  }

  try {
    return fn();
  } finally {
    if (pendingManagedOwner === pending) {
      pendingManagedOwner = prevPending;
    }
  }
}

// --- Native SolidJS DEV.hooks integration ---

export function hasSolidNativeDevHooks(): boolean {
  return IS_SOLID_DEV && DEV !== undefined && DEV.hooks !== undefined;
}

export function flushPendingNativeSignalWrites(): void {
  if (!IS_SOLID_DEV || activeNativeFlushers.size === 0) {
    return;
  }
  for (const flush of activeNativeFlushers) {
    flush();
  }
}

function disposeNativeOwnedChildren(parent: NativeOwnerTrack, hooks: LoomDevHooks): void {
  if (parent.ownedChildren.size === 0) {
    return;
  }
  const children = [...parent.ownedChildren];
  parent.ownedChildren.clear();
  for (let i = children.length - 1; i >= 0; i--) {
    disposeNativeOwnerTrack(children[i]!, hooks);
  }
}

function disposeNativeOwnerTrack(track: NativeOwnerTrack, hooks: LoomDevHooks): void {
  if (track.disposed) {
    return;
  }
  track.disposed = true;
  disposeNativeOwnedChildren(track, hooks);

  if (!track.managed) {
    if (track.prevDeps.length > 0) {
      reconcileObserverDeps(track.runtimeId, track.prevDeps, [], hooks);
      track.prevDeps = [];
    }
    if (track.kind === "owner") {
      adjustSolidStats("activeOwners", -1);
    } else if (track.kind === "computed") {
      adjustSolidStats("activeComputeds", -1);
    } else if (track.kind === "effect") {
      adjustSolidStats("activeEffects", -1);
    }
    hooks.onNodeDispose?.(track.runtimeId, track.kind);
  }
}

function attachSolidCleanup(owner: SolidOwnerLike, fn: () => void): void {
  if (owner.cleanups === null || owner.cleanups === undefined) {
    owner.cleanups = [fn];
  } else {
    owner.cleanups.push(fn);
  }
}

/**
 * Installs listeners onto SolidJS 1.9's native `DEV.hooks` (`afterCreateSignal`,
 * `afterCreateOwner`, `afterRegisterGraph`, `afterUpdate`), safely chaining any
 * pre-existing hooks and restoring them on dispose.
 *
 * Captures vanilla `solid-js` `createSignal`, `createMemo`, `createEffect`,
 * `createRenderEffect`, and `createRoot` graphs into `LoomDevHooks`, while
 * deduplicating nodes already managed by `@loom-ui/solid` wrappers and bridging
 * dependency edges seamlessly across both APIs.
 *
 * Note on environments:
 * - In Vite browser dev builds (`browser` + `development` export conditions) and
 *   Vitest configured with `resolve.conditions: ["development", "browser"]`,
 *   `solid-js` loads `dist/dev.js` and exposes `DEV.hooks`.
 * - In production bundles (`dist/solid.js`) or Node SSR (`dist/server.js`),
 *   `DEV` is `undefined`; `installSolidNativeHooks` safely becomes a no-op.
 */
export function installSolidNativeHooks(hooks: LoomDevHooks): DisposeFn {
  if (!IS_SOLID_DEV || DEV === undefined || DEV.hooks === undefined) {
    return () => {};
  }

  let disposed = false;
  const solidHooks = DEV.hooks;
  const prevAfterCreateSignal = solidHooks.afterCreateSignal;
  const prevAfterCreateOwner = solidHooks.afterCreateOwner;
  const prevAfterRegisterGraph = solidHooks.afterRegisterGraph;
  const prevAfterUpdate = solidHooks.afterUpdate;

  const sessionSignals = new Set<NativeSignalTrack>();
  const flushSessionSignals = (): void => {
    if (disposed || sessionSignals.size === 0) {
      return;
    }
    if (!hooks.onSignalWrite) {
      for (const track of sessionSignals) {
        if (!track.disposed) {
          track.lastValue = track.node.value;
        }
      }
      return;
    }
    for (const track of sessionSignals) {
      if (track.disposed || track.managed) {
        continue;
      }
      const nextValue = track.node.value;
      const prevValue = track.lastValue;
      const eq = track.node.comparator ?? Object.is;
      if (!eq(prevValue, nextValue)) {
        track.lastValue = nextValue;
        hooks.onSignalWrite({
          signalId: track.runtimeId,
          changed: true,
          prevValue,
          nextValue,
          batchId: currentBatchId,
        });
      }
    }
  };

  nativeHooksInstalledCount += 1;
  activeNativeFlushers.add(flushSessionSignals);

  const ensureParentDisposalCleanup = (parentTrack: NativeOwnerTrack): void => {
    if (parentTrack.cleanupAttached) {
      return;
    }
    parentTrack.cleanupAttached = true;
    const isRoot = typeof parentTrack.node.fn !== "function";
    attachSolidCleanup(parentTrack.node, () => {
      parentTrack.cleanupAttached = false;
      if (disposed) return;
      if (isRoot) {
        disposeNativeOwnerTrack(parentTrack, hooks);
      } else {
        // Computation recompute or disposal: Solid cleans all `owned` children.
        disposeNativeOwnedChildren(parentTrack, hooks);
      }
    });
  };

  const registerNativeSignal = (raw: SolidSourceMapLike): void => {
    if (disposed || raw === null || typeof raw !== "object") {
      return;
    }
    if (raw.internal === true) {
      return;
    }

    // Consume pending @loom-ui/solid managed signal alias first so we never duplicate.
    if (pendingManagedSignal !== null) {
      const pending = pendingManagedSignal;
      pendingManagedSignal = null;
      captureManagedSignalObject(raw, pending);
      return;
    }

    if (managedSolidObjects.has(raw) || signalTrackMap.has(raw) || solidObjToRuntimeId.has(raw)) {
      return;
    }

    const sig = raw as SolidSignalLike;
    const runtimeId = nextRuntimeId("sig");
    const name = typeof sig.name === "string" && sig.name.length > 0 ? sig.name : undefined;
    const ownerObj = sig.graph ?? (solidGetOwner() as SolidOwnerLike | null);
    const ownerId = getSolidObjectRuntimeId(ownerObj) ?? null;

    const track: NativeSignalTrack = {
      runtimeId,
      node: sig,
      name,
      managed: false,
      lastValue: sig.value,
      disposed: false,
    };

    solidObjToRuntimeId.set(sig, runtimeId);
    signalTrackMap.set(sig, track);
    sessionSignals.add(track);
    adjustSolidStats("activeSignals", 1);

    hooks.onNodeCreate?.({
      runtimeId,
      kind: "signal",
      ...(name !== undefined ? { name } : {}),
      ownerId,
    });
  };

  const registerNativeOwner = (rawOwner: SolidOwnerLike): void => {
    if (disposed || rawOwner === null || typeof rawOwner !== "object") {
      return;
    }

    if (suppressNextNativeOwner) {
      suppressNextNativeOwner = false;
      managedSolidObjects.add(rawOwner);
      return;
    }

    // Consume pending @loom-ui/solid managed owner/computation alias first.
    if (pendingManagedOwner !== null) {
      const pending = pendingManagedOwner;
      pendingManagedOwner = null;
      captureManagedOwnerObject(rawOwner, pending);
      return;
    }

    if (managedSolidObjects.has(rawOwner) || ownerTrackMap.has(rawOwner)) {
      return;
    }

    const isComputation = typeof rawOwner.fn === "function";
    const kind: DevNodeKind = !isComputation
      ? "owner"
      : rawOwner.pure === true
        ? "computed"
        : "effect";
    const prefix = kind === "owner" ? "own" : kind === "computed" ? "comp" : "eff";
    const runtimeId = nextRuntimeId(prefix);
    const name =
      typeof rawOwner.name === "string" && rawOwner.name.length > 0 ? rawOwner.name : undefined;
    const parentSolid = rawOwner.owner as SolidOwnerLike | null;
    const parentTrack = parentSolid !== null ? ownerTrackMap.get(parentSolid) : undefined;
    const ownerId = parentTrack?.runtimeId ?? getSolidObjectRuntimeId(parentSolid) ?? null;

    const track: NativeOwnerTrack = {
      runtimeId,
      node: rawOwner,
      kind,
      name,
      managed: false,
      ownedChildren: new Set<NativeOwnerTrack>(),
      prevDeps: [],
      hasEvaluated: false,
      lastValue: undefined,
      runCount: 0,
      disposed: false,
      cleanupAttached: false,
    };

    solidObjToRuntimeId.set(rawOwner, runtimeId);
    ownerTrackMap.set(rawOwner, track);

    if (parentTrack !== undefined) {
      parentTrack.ownedChildren.add(track);
      ensureParentDisposalCleanup(parentTrack);
    }

    if (kind === "owner") {
      adjustSolidStats("activeOwners", 1);
      ensureParentDisposalCleanup(track);
    } else if (kind === "computed") {
      adjustSolidStats("activeComputeds", 1);
    } else {
      adjustSolidStats("activeEffects", 1);
    }

    hooks.onNodeCreate?.({
      runtimeId,
      kind,
      ...(name !== undefined ? { name } : {}),
      ownerId,
    });

    if (isComputation && typeof rawOwner.fn === "function") {
      const origFn = rawOwner.fn;
      rawOwner.fn = (prevArg: unknown): unknown => {
        if (disposed) {
          return origFn(prevArg);
        }

        // Flush pending vanilla signal mutations first so causal traces see
        // signal:write before downstream computed:eval / effect:run.
        flushSessionSignals();

        if (kind === "computed") {
          hooks.onComputedEvalStart?.(runtimeId, currentBatchId);
          const prevVal = track.hasEvaluated ? track.lastValue : undefined;
          let nextVal: unknown = undefined;
          let threw = false;
          let evalError: unknown = undefined;
          try {
            nextVal = origFn(prevArg);
            return nextVal;
          } catch (err) {
            threw = true;
            evalError = err;
            throw err;
          } finally {
            const nextDeps = collectSolidSourcesIds(rawOwner);
            track.prevDeps = reconcileObserverDeps(runtimeId, track.prevDeps, nextDeps, hooks);
            ensureParentDisposalCleanup(track);

            let changed = false;
            let earlyCutoff = false;
            if (!threw) {
              if (!track.hasEvaluated) {
                changed = true;
                track.hasEvaluated = true;
                track.lastValue = nextVal;
              } else {
                const eq = rawOwner.comparator ?? Object.is;
                if (eq(prevVal, nextVal)) {
                  changed = false;
                  earlyCutoff = true;
                } else {
                  changed = true;
                  track.lastValue = nextVal;
                }
              }
            }
            hooks.onComputedEvalEnd?.({
              computedId: runtimeId,
              changed,
              earlyCutoff,
              prevValue: prevVal,
              nextValue: threw ? undefined : nextVal,
              ...(threw ? { error: evalError } : {}),
              batchId: currentBatchId,
            });
          }
        } else {
          track.runCount += 1;
          const runCount = track.runCount;
          const prevEffId = currentEffectId;
          currentEffectId = runtimeId;
          hooks.onEffectRunStart?.(runtimeId, runCount, currentBatchId);
          let threw = false;
          let runError: unknown = undefined;
          try {
            return origFn(prevArg);
          } catch (err) {
            threw = true;
            runError = err;
            throw err;
          } finally {
            const nextDeps = collectSolidSourcesIds(rawOwner);
            track.prevDeps = reconcileObserverDeps(runtimeId, track.prevDeps, nextDeps, hooks);
            ensureParentDisposalCleanup(track);
            currentEffectId = prevEffId;
            hooks.onEffectRunEnd?.({
              effectId: runtimeId,
              runCount,
              ...(threw ? { error: runError } : {}),
              batchId: currentBatchId,
            });
          }
        }
      };
    }
  };

  solidHooks.afterRegisterGraph = (sourceMapValue) => {
    registerNativeSignal(sourceMapValue as SolidSourceMapLike);
    prevAfterRegisterGraph?.(sourceMapValue);
  };

  solidHooks.afterCreateSignal = (sig) => {
    registerNativeSignal(sig as SolidSourceMapLike);
    prevAfterCreateSignal?.(sig);
  };

  solidHooks.afterCreateOwner = (owner) => {
    registerNativeOwner(owner as SolidOwnerLike);
    prevAfterCreateOwner?.(owner);
  };

  solidHooks.afterUpdate = () => {
    if (!disposed) {
      flushSessionSignals();
    }
    prevAfterUpdate?.();
  };

  return () => {
    if (disposed) {
      return;
    }
    disposed = true;
    nativeHooksInstalledCount = Math.max(0, nativeHooksInstalledCount - 1);
    activeNativeFlushers.delete(flushSessionSignals);
    sessionSignals.clear();
    solidHooks.afterCreateSignal = prevAfterCreateSignal;
    solidHooks.afterCreateOwner = prevAfterCreateOwner;
    solidHooks.afterRegisterGraph = prevAfterRegisterGraph;
    solidHooks.afterUpdate = prevAfterUpdate;
  };
}
