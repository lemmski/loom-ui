/**
 * Live runtime reactive & DOM graph inspection engine for `@loom-ui/inspect`.
 *
 * Attaches to `@loom-ui/core/internal`'s `setDevHooks(...)` and `onRuntimeDiagnostic(...)`,
 * maintains a live graph of owners/signals/computeds/effects/bindings/resources/DOM bindings,
 * captures a bounded ring-buffer trace (omitting raw values by default for privacy/safety),
 * and serves `status`, `graph`, `slice`, `explain`, `trace`, and `diagnostics` queries.
 *
 * Browser-safe: zero Node built-ins or compiler runtime imports.
 */

import type { LoomDiagnostic } from "@loom-ui/core";
import {
  getDevHooks,
  getRuntimeStats,
  onRuntimeDiagnostic,
  setDevHooks,
  type ActionEvent,
  type ComputedEvalEndEvent,
  type DevNodeKind,
  type DevNodeMeta,
  type DomUpdateEvent,
  type EffectRunEndEvent,
  type LoomDevHooks,
  type ResourceStateEvent,
  type RuntimeStats,
  type SignalWriteEvent,
} from "@loom-ui/core/internal";
import { TraceRingBuffer } from "./ring-buffer.js";
import {
  LOOM_INSPECT_SCHEMA_VERSION,
  type CausalSliceReport,
  type DiagnosticsReport,
  type ExplainOrigin,
  type ExplainQueryOptions,
  type ExplainReport,
  type ExplainStep,
  type ExplainStepOutcome,
  type GraphQueryOptions,
  type GraphSnapshot,
  type InspectCommand,
  type InspectEdge,
  type InspectEdgeKind,
  type InspectNode,
  type InspectNodeKind,
  type InspectorOptions,
  type InspectorStatusReport,
  type InspectRequest,
  type InspectResponseData,
  type LoomInspector,
  type SliceDirection,
  type SliceQueryOptions,
  type TraceEvent,
  type TraceQueryOptions,
  type TraceReport,
} from "./schemas.js";
import { formatValuePreview, getValueType } from "./value-format.js";

const DEFAULT_MAX_TRACE_EVENTS = 500;
const MAX_BATCH_CONTEXTS = 2000;

declare global {
  // eslint-disable-next-line no-var
  var __LOOM_INSPECT__: LoomInspector | undefined;
}

interface ActiveEvalFrame {
  nodeId: string;
  startSeq: number;
  addedDeps: string[];
  removedDeps: string[];
}

interface BatchContext {
  rootBatchId: number;
  startSeq: number;
  origin?: string;
  actionSeq?: number;
  actionEventName?: string;
  actionNodeId?: string;
  actionCompilerId?: string;
  actionLabel?: string;
  resourceSeq?: number;
  resourceId?: string;
  writeSeqs: number[];
  nonResourceWriteSeqs: number[];
}

interface PendingAction {
  seq: number;
  name: string;
  eventName?: string;
  nodeId?: string;
  compilerId?: string;
}

interface UnbatchedWave {
  triggerSeq: number;
  actionSeq?: number;
  actionEventName?: string;
  actionNodeId?: string;
  actionCompilerId?: string;
  actionLabel?: string;
  writeSeq: number;
  signalId: string;
}

interface InternalEventMeta {
  enclosingEffectId?: string;
  runStartSeq?: number;
  rootBatchId?: number;
}

function inferKindFromRuntimeId(runtimeId: string): InspectNodeKind {
  if (runtimeId.startsWith("own#")) return "owner";
  if (runtimeId.startsWith("sig#")) return "signal";
  if (runtimeId.startsWith("comp#")) return "computed";
  if (runtimeId.startsWith("eff#")) return "effect";
  if (runtimeId.startsWith("bind#")) return "binding";
  if (runtimeId.startsWith("res#")) return "resource";
  if (runtimeId.startsWith("dom#")) return "dom";
  return "signal";
}

function cloneNode(node: InspectNode): InspectNode {
  return {
    ...node,
    ...(node.location !== undefined ? { location: { ...node.location } } : {}),
    ...(node.staticDeps !== undefined ? { staticDeps: [...node.staticDeps] } : {}),
  };
}

function addSetMapEdge(map: Map<string, Set<string>>, from: string, to: string): void {
  let set = map.get(from);
  if (set === undefined) {
    set = new Set<string>();
    map.set(from, set);
  }
  set.add(to);
}

function removeSetMapEdge(map: Map<string, Set<string>>, from: string, to: string): void {
  const set = map.get(from);
  if (set !== undefined) {
    set.delete(to);
    if (set.size === 0) {
      map.delete(from);
    }
  }
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

function nodeLabel(node: InspectNode | undefined, fallbackId?: string): string {
  const id = node?.runtimeId ?? fallbackId ?? "unknown";
  if (node?.name) {
    return `${node.name} (${id})`;
  }
  if (node?.compilerId) {
    return `${id} [${node.compilerId}]`;
  }
  return id;
}

function isValidCommand(cmd: unknown): cmd is InspectCommand {
  return (
    cmd === "status" ||
    cmd === "graph" ||
    cmd === "slice" ||
    cmd === "explain" ||
    cmd === "trace" ||
    cmd === "diagnostics"
  );
}

function isValidDirection(direction: unknown): direction is SliceDirection {
  return direction === "upstream" || direction === "downstream" || direction === "both";
}

function sortNodesDeterministic(list: InspectNode[]): InspectNode[] {
  return list.sort((a, b) => {
    if (a.createdAtSeq !== b.createdAtSeq) {
      return a.createdAtSeq - b.createdAtSeq;
    }
    return a.runtimeId.localeCompare(b.runtimeId);
  });
}

function sortEdgesDeterministic(list: InspectEdge[]): InspectEdge[] {
  return list.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
    if (a.from !== b.from) return a.from.localeCompare(b.from);
    return a.to.localeCompare(b.to);
  });
}

export interface InspectorRuntimeAdapter {
  /** Installs `LoomDevHooks` on the target runtime and returns a cleanup function. */
  attachHooks(hooks: LoomDevHooks): () => void;
  /** Subscribes to structured runtime diagnostics and returns an unsubscribe function. */
  subscribeDiagnostics(listener: (diagnostic: LoomDiagnostic) => void): () => void;
  /** Returns current live runtime statistics for `status()` and `graph()`. */
  getStats(): RuntimeStats;
}

/**
 * Creates a live `@loom-ui/inspect` inspector backed by an explicit runtime adapter
 * (used by both Loom's `@loom-ui/core/internal` and SolidJS's `@loom-ui/solid/internal`).
 */
export function createInspectorWithAdapter(
  adapter: InspectorRuntimeAdapter,
  options?: InspectorOptions
): LoomInspector {
  const maxTraceEvents = options?.maxTraceEvents ?? DEFAULT_MAX_TRACE_EVENTS;
  const captureValues = options?.captureValues ?? false;
  const exposeGlobal = options?.exposeGlobal ?? true;

  const traceBuffer = new TraceRingBuffer<TraceEvent>(maxTraceEvents);
  const eventMetaMap = new Map<number, InternalEventMeta>();
  const recordedDiagnostics: LoomDiagnostic[] = [];

  // Live & disposed nodes keyed by runtimeId
  const nodes = new Map<string, InspectNode>();

  // Active edges
  const dependsEdges = new Map<string, Set<string>>(); // observer -> deps
  const reverseDependsEdges = new Map<string, Set<string>>(); // dep -> observers
  const bindsEdges = new Map<string, Set<string>>(); // consumer/dom -> source/effect
  const reverseBindsEdges = new Map<string, Set<string>>(); // source/effect -> consumers/dom
  const ownsEdges = new Map<string, Set<string>>(); // owner -> children
  const parentOwner = new Map<string, string>(); // child -> owner

  // Historical causal edges retained for explain() even after pruning or disposal
  const historicalDepends = new Map<string, Set<string>>();
  const historicalBinds = new Map<string, Set<string>>();

  // Resource internal signals linked to their resource node
  const resourceInternalSignals = new Set<string>();
  // Nodes created inside an active effect/batch flush (e.g. <Show>/<For> dynamic children)
  const createdInsideFlush = new Set<string>();

  // Execution & causal tracking state
  let seqCounter = 0;
  let isAttached = true;
  const activeComputedStack: ActiveEvalFrame[] = [];
  const activeEffectStack: ActiveEvalFrame[] = [];
  const activeBatchStack: Array<{ batchId: number; rootBatchId: number }> = [];
  const batchesById = new Map<number, BatchContext>();
  let pendingAction: PendingAction | null = null;
  let activeUnbatchedWave: UnbatchedWave | null = null;
  let lastSignalWriteInBatch: { signalId: string; seq: number; rootBatchId: number | null } | null = null;
  const lastWriteSeqBySignal = new Map<string, number>();

  const nextSeq = (): number => {
    seqCounter += 1;
    return seqCounter;
  };

  const pruneAuxiliaryState = (): void => {
    const oldest = traceBuffer.oldestSeq;
    if (oldest !== null && eventMetaMap.size > maxTraceEvents + 64) {
      for (const seq of eventMetaMap.keys()) {
        if (seq < oldest) {
          eventMetaMap.delete(seq);
        }
      }
    }
    if (batchesById.size > MAX_BATCH_CONTEXTS) {
      const oldestKeep = oldest ?? seqCounter;
      for (const [bId, ctx] of batchesById.entries()) {
        if (ctx.startSeq < oldestKeep && !activeBatchStack.some((b) => b.batchId === bId || b.rootBatchId === ctx.rootBatchId)) {
          batchesById.delete(bId);
        }
      }
    }
  };

  const pushTrace = (
    eventWithoutSeq: Omit<TraceEvent, "seq" | "timestamp">,
    meta?: InternalEventMeta
  ): TraceEvent => {
    const seq = nextSeq();
    const event: TraceEvent = {
      seq,
      timestamp: Date.now(),
      ...eventWithoutSeq,
    };
    traceBuffer.push(event);
    if (meta !== undefined) {
      eventMetaMap.set(seq, meta);
    }
    pruneAuxiliaryState();
    return event;
  };

  const ensureNode = (
    runtimeId: string,
    fallbackKind?: InspectNodeKind,
    partial?: Partial<InspectNode>
  ): InspectNode => {
    let existing = nodes.get(runtimeId);
    if (existing === undefined) {
      existing = {
        runtimeId,
        kind: fallbackKind ?? inferKindFromRuntimeId(runtimeId),
        status: "active",
        updateCount: 0,
        createdAtSeq: 0,
      };
      nodes.set(runtimeId, existing);
    }
    if (partial !== undefined) {
      if (partial.name !== undefined && existing.name === undefined) existing.name = partial.name;
      if (partial.compilerId !== undefined && existing.compilerId === undefined) {
        existing.compilerId = partial.compilerId;
      }
      if (partial.location !== undefined && existing.location === undefined) {
        existing.location = partial.location;
      }
      if (partial.ownerId !== undefined && existing.ownerId === undefined) {
        existing.ownerId = partial.ownerId;
      }
      if (partial.bindingKind !== undefined && existing.bindingKind === undefined) {
        existing.bindingKind = partial.bindingKind;
      }
      if (partial.staticDeps !== undefined && existing.staticDeps === undefined) {
        existing.staticDeps = [...partial.staticDeps];
      }
    }
    return existing;
  };

  const linkOwns = (ownerId: string, childId: string): void => {
    if (ownerId === childId) return;
    addSetMapEdge(ownsEdges, ownerId, childId);
    parentOwner.set(childId, ownerId);
  };

  const linkBinds = (fromId: string, toId: string): void => {
    if (fromId === toId) return;
    addSetMapEdge(bindsEdges, fromId, toId);
    addSetMapEdge(reverseBindsEdges, toId, fromId);
    addSetMapEdge(historicalBinds, fromId, toId);
  };

  const getActiveRootBatch = (): BatchContext | undefined => {
    const rootEntry = activeBatchStack[0];
    if (rootEntry === undefined) {
      return undefined;
    }
    return batchesById.get(rootEntry.rootBatchId);
  };

  const resolveBatchContext = (batchId: number | null): BatchContext | undefined => {
    if (batchId !== null) {
      const direct = batchesById.get(batchId);
      if (direct !== undefined) {
        return direct;
      }
    }
    return getActiveRootBatch();
  };

  const getCausalAncestors = (
    startId: string,
    includeHistorical: boolean
  ): Set<string> => {
    const visited = new Set<string>();
    const queue: string[] = [startId];
    visited.add(startId);

    while (queue.length > 0) {
      const curr = queue.shift()!;
      const depSets = includeHistorical
        ? [
            dependsEdges.get(curr),
            bindsEdges.get(curr),
            historicalDepends.get(curr),
            historicalBinds.get(curr),
          ]
        : [dependsEdges.get(curr), bindsEdges.get(curr)];

      for (const set of depSets) {
        if (set === undefined) continue;
        for (const next of set) {
          if (!visited.has(next)) {
            visited.add(next);
            queue.push(next);
          }
        }
      }
    }
    return visited;
  };

  const findLatestUpstreamWriteSeq = (nodeId: string, afterSeq?: number): number | undefined => {
    const ancestors = getCausalAncestors(nodeId, true);
    ancestors.delete(nodeId);
    let best: number | undefined = undefined;
    for (const ancId of ancestors) {
      const writeSeq = lastWriteSeqBySignal.get(ancId);
      if (writeSeq === undefined) continue;
      if (afterSeq !== undefined && writeSeq <= afterSeq) continue;
      if (best === undefined || writeSeq > best) {
        best = writeSeq;
      }
    }
    return best;
  };

  const recordDiagnostic = (diagnostic: LoomDiagnostic): void => {
    if (!isAttached) return;
    recordedDiagnostics.push(diagnostic);
    const activeBatch = getActiveRootBatch();
    pushTrace({
      kind: "diagnostic",
      diagnosticCode: diagnostic.code,
      diagnosticSeverity: diagnostic.severity,
      detail: diagnostic.message,
      ...(diagnostic.relatedIds[0] !== undefined ? { nodeId: diagnostic.relatedIds[0] } : {}),
      ...(activeBatch !== undefined ? { batchId: activeBatch.rootBatchId } : {}),
    });
  };

  const hooks: LoomDevHooks = {
    onNodeCreate(meta: DevNodeMeta): void {
      const seq = nextSeq();
      const node: InspectNode = {
        runtimeId: meta.runtimeId,
        kind: meta.kind,
        status: "active",
        updateCount: 0,
        createdAtSeq: seq,
        ...(meta.compilerId !== undefined ? { compilerId: meta.compilerId } : {}),
        ...(meta.name !== undefined ? { name: meta.name } : {}),
        ...(meta.location !== undefined ? { location: { ...meta.location } } : {}),
        ...(meta.ownerId !== undefined && meta.ownerId !== null ? { ownerId: meta.ownerId } : {}),
        ...(meta.staticDeps !== undefined ? { staticDeps: [...meta.staticDeps] } : {}),
        ...(meta.bindingKind !== undefined ? { bindingKind: meta.bindingKind } : {}),
      };
      nodes.set(meta.runtimeId, node);

      if (meta.ownerId !== undefined && meta.ownerId !== null) {
        linkOwns(meta.ownerId, meta.runtimeId);
      }
      if (meta.targetId !== undefined && meta.targetId.length > 0) {
        linkBinds(meta.runtimeId, meta.targetId);
      }

      const activeBatch = getActiveRootBatch();
      if (activeBatch !== undefined || activeEffectStack.length > 0) {
        createdInsideFlush.add(meta.runtimeId);
      }
      const event: TraceEvent = {
        seq,
        timestamp: Date.now(),
        kind: "node:create",
        nodeId: meta.runtimeId,
        nodeKind: meta.kind,
        ...(meta.name !== undefined ? { nodeName: meta.name } : {}),
        ...(meta.compilerId !== undefined ? { compilerId: meta.compilerId } : {}),
        ...(meta.bindingKind !== undefined ? { bindingKind: meta.bindingKind } : {}),
        ...(activeBatch !== undefined ? { batchId: activeBatch.rootBatchId } : {}),
      };
      traceBuffer.push(event);
      pruneAuxiliaryState();
    },

    onNodeDispose(runtimeId: string, kind: DevNodeKind): void {
      const node = ensureNode(runtimeId, kind);
      const activeBatch = getActiveRootBatch();
      const event = pushTrace({
        kind: "node:dispose",
        nodeId: runtimeId,
        nodeKind: kind,
        ...(node.name !== undefined ? { nodeName: node.name } : {}),
        ...(node.compilerId !== undefined ? { compilerId: node.compilerId } : {}),
        ...(activeBatch !== undefined ? { batchId: activeBatch.rootBatchId } : {}),
      });

      node.status = "disposed";
      node.disposedAtSeq = event.seq;

      // Remove active outgoing depends edges on disposal (historicalDepends retains them for explain)
      const activeDeps = dependsEdges.get(runtimeId);
      if (activeDeps !== undefined) {
        for (const depId of activeDeps) {
          removeSetMapEdge(reverseDependsEdges, depId, runtimeId);
        }
        dependsEdges.delete(runtimeId);
      }
    },

    onDepsUpdate(
      observerId: string,
      depIds: readonly string[],
      addedIds: readonly string[],
      removedIds: readonly string[]
    ): void {
      ensureNode(observerId);

      // Update active dependency edges
      const prevSet = dependsEdges.get(observerId);
      if (prevSet !== undefined) {
        for (const oldDep of prevSet) {
          removeSetMapEdge(reverseDependsEdges, oldDep, observerId);
        }
      }
      const nextSet = new Set<string>(depIds);
      if (nextSet.size > 0) {
        dependsEdges.set(observerId, nextSet);
        for (const depId of nextSet) {
          ensureNode(depId);
          addSetMapEdge(reverseDependsEdges, depId, observerId);
          addSetMapEdge(historicalDepends, observerId, depId);
        }
      } else {
        dependsEdges.delete(observerId);
      }

      // Attach added/removed deps to active computed/effect frame
      const topComp = activeComputedStack[activeComputedStack.length - 1];
      if (topComp !== undefined && topComp.nodeId === observerId) {
        if (addedIds.length > 0) topComp.addedDeps.push(...addedIds);
        if (removedIds.length > 0) topComp.removedDeps.push(...removedIds);
        return;
      }
      const topEff = activeEffectStack[activeEffectStack.length - 1];
      if (topEff !== undefined && topEff.nodeId === observerId) {
        if (addedIds.length > 0) topEff.addedDeps.push(...addedIds);
        if (removedIds.length > 0) topEff.removedDeps.push(...removedIds);
      }
    },

    onAction(info: ActionEvent): void {
      const batchCtx = resolveBatchContext(info.batchId);
      const event = pushTrace(
        {
          kind: "action",
          origin: info.name,
          ...(info.eventName !== undefined ? { eventName: info.eventName } : {}),
          ...(info.bindingId !== undefined ? { nodeId: info.bindingId } : {}),
          ...(info.compilerId !== undefined ? { compilerId: info.compilerId } : {}),
          ...(batchCtx !== undefined ? { batchId: batchCtx.rootBatchId } : {}),
          detail: info.eventName ? `${info.name} (${info.eventName})` : info.name,
        },
        batchCtx !== undefined ? { rootBatchId: batchCtx.rootBatchId } : undefined
      );

      if (batchCtx !== undefined) {
        if (batchCtx.actionSeq === undefined) {
          batchCtx.actionSeq = event.seq;
          batchCtx.actionLabel = info.name;
          if (info.eventName !== undefined) batchCtx.actionEventName = info.eventName;
          if (info.bindingId !== undefined) batchCtx.actionNodeId = info.bindingId;
          if (info.compilerId !== undefined) batchCtx.actionCompilerId = info.compilerId;
        }
      } else {
        pendingAction = {
          seq: event.seq,
          name: info.name,
          ...(info.eventName !== undefined ? { eventName: info.eventName } : {}),
          ...(info.bindingId !== undefined ? { nodeId: info.bindingId } : {}),
          ...(info.compilerId !== undefined ? { compilerId: info.compilerId } : {}),
        };
      }
    },

    onBatchStart(batchId: number, depth: number, origin?: string): void {
      const existingRoot = activeBatchStack[0];
      const rootBatchId = existingRoot !== undefined ? existingRoot.rootBatchId : batchId;

      const event = pushTrace(
        {
          kind: "batch:start",
          batchId: rootBatchId,
          batchDepth: depth,
          ...(origin !== undefined ? { origin } : {}),
        },
        { rootBatchId }
      );

      if (existingRoot === undefined) {
        activeUnbatchedWave = null;
        const ctx: BatchContext = {
          rootBatchId: batchId,
          startSeq: event.seq,
          ...(origin !== undefined ? { origin } : {}),
          writeSeqs: [],
          nonResourceWriteSeqs: [],
        };
        if (pendingAction !== null) {
          ctx.actionSeq = pendingAction.seq;
          ctx.actionLabel = pendingAction.name;
          if (pendingAction.eventName !== undefined) ctx.actionEventName = pendingAction.eventName;
          if (pendingAction.nodeId !== undefined) ctx.actionNodeId = pendingAction.nodeId;
          if (pendingAction.compilerId !== undefined) ctx.actionCompilerId = pendingAction.compilerId;
          pendingAction = null;
        }
        batchesById.set(batchId, ctx);
        activeBatchStack.push({ batchId, rootBatchId: batchId });
      } else {
        const rootCtx = batchesById.get(existingRoot.rootBatchId);
        if (rootCtx !== undefined) {
          batchesById.set(batchId, rootCtx);
        }
        activeBatchStack.push({ batchId, rootBatchId: existingRoot.rootBatchId });
      }
    },

    onBatchEnd(batchId: number, depth: number, error?: unknown): void {
      const batchCtx = resolveBatchContext(batchId);
      const rootBatchId = batchCtx?.rootBatchId ?? batchId;

      pushTrace(
        {
          kind: "batch:end",
          batchId: rootBatchId,
          batchDepth: depth,
          ...(error !== undefined ? { errorMessage: formatErrorMessage(error) } : {}),
        },
        { rootBatchId }
      );

      // Pop matching frame from activeBatchStack
      for (let i = activeBatchStack.length - 1; i >= 0; i--) {
        if (activeBatchStack[i]?.batchId === batchId) {
          activeBatchStack.splice(i, 1);
          break;
        }
      }
      if (activeBatchStack.length === 0) {
        lastSignalWriteInBatch = null;
        pendingAction = null;
      }
    },

    onSignalWrite(info: SignalWriteEvent): void {
      const node = ensureNode(info.signalId, "signal");
      const valueType = getValueType(info.nextValue);
      const prevValueType = getValueType(info.prevValue);
      const valuePreview = captureValues ? formatValuePreview(info.nextValue) : undefined;
      const prevValuePreview = captureValues ? formatValuePreview(info.prevValue) : undefined;

      const batchCtx = resolveBatchContext(info.batchId);
      const insideUnbatchedFlush =
        batchCtx === undefined &&
        activeEffectStack.length > 0 &&
        activeUnbatchedWave !== null;
      const triggerEventSeq =
        batchCtx !== undefined
          ? (batchCtx.actionSeq ?? batchCtx.resourceSeq ?? batchCtx.startSeq)
          : insideUnbatchedFlush
            ? activeUnbatchedWave!.triggerSeq
            : pendingAction?.seq;

      const event = pushTrace(
        {
          kind: "signal:write",
          nodeId: info.signalId,
          nodeKind: node.kind,
          ...(node.name !== undefined ? { nodeName: node.name } : {}),
          ...(node.compilerId !== undefined ? { compilerId: node.compilerId } : {}),
          changed: info.changed,
          ...(batchCtx !== undefined ? { batchId: batchCtx.rootBatchId } : {}),
          ...(triggerEventSeq !== undefined ? { triggerEventSeq } : {}),
          valueType,
          prevValueType,
          ...(valuePreview !== undefined ? { valuePreview } : {}),
          ...(prevValuePreview !== undefined ? { prevValuePreview } : {}),
        },
        batchCtx !== undefined ? { rootBatchId: batchCtx.rootBatchId } : undefined
      );

      node.valueType = valueType;
      if (valuePreview !== undefined) {
        node.valuePreview = valuePreview;
      } else {
        delete node.valuePreview;
      }
      if (info.changed) {
        node.updateCount += 1;
        node.lastUpdatedSeq = event.seq;
        lastWriteSeqBySignal.set(info.signalId, event.seq);
      }

      if (batchCtx !== undefined) {
        batchCtx.writeSeqs.push(event.seq);
        if (!resourceInternalSignals.has(info.signalId)) {
          batchCtx.nonResourceWriteSeqs.push(event.seq);
        }
        lastSignalWriteInBatch = {
          signalId: info.signalId,
          seq: event.seq,
          rootBatchId: batchCtx.rootBatchId,
        };
      } else if (!insideUnbatchedFlush) {
        // Top-level unbatched signal write: starts a new synchronous propagation wave
        const action = pendingAction;
        pendingAction = null;
        if (info.changed) {
          activeUnbatchedWave = {
            triggerSeq: action?.seq ?? event.seq,
            ...(action !== null
              ? {
                  actionSeq: action.seq,
                  actionLabel: action.name,
                  ...(action.eventName !== undefined ? { actionEventName: action.eventName } : {}),
                  ...(action.nodeId !== undefined ? { actionNodeId: action.nodeId } : {}),
                  ...(action.compilerId !== undefined ? { actionCompilerId: action.compilerId } : {}),
                }
              : {}),
            writeSeq: event.seq,
            signalId: info.signalId,
          };
        }
        lastSignalWriteInBatch = {
          signalId: info.signalId,
          seq: event.seq,
          rootBatchId: null,
        };
      } else {
        // Internal signal write (e.g. <Show>/<For>/resource) inside an active unbatched flush
        lastSignalWriteInBatch = {
          signalId: info.signalId,
          seq: event.seq,
          rootBatchId: null,
        };
      }
    },

    onComputedEvalStart(computedId: string, _batchId: number | null): void {
      ensureNode(computedId, "computed");
      activeComputedStack.push({
        nodeId: computedId,
        startSeq: seqCounter,
        addedDeps: [],
        removedDeps: [],
      });
    },

    onComputedEvalEnd(info: ComputedEvalEndEvent): void {
      const frame = activeComputedStack.pop();
      const node = ensureNode(info.computedId, "computed");
      const prevLastUpdatedSeq = node.lastUpdatedSeq;
      const isInitialEval = node.updateCount === 0;

      const valueType = info.error === undefined ? getValueType(info.nextValue) : undefined;
      const prevValueType = getValueType(info.prevValue);
      const valuePreview =
        captureValues && info.error === undefined ? formatValuePreview(info.nextValue) : undefined;
      const prevValuePreview = captureValues ? formatValuePreview(info.prevValue) : undefined;

      const batchCtx = resolveBatchContext(info.batchId);
      let triggerEventSeq: number | undefined;
      let origin: string | undefined;

      const minAfterSeq = Math.max(prevLastUpdatedSeq ?? 0, node.createdAtSeq);
      const canUseUnbatchedWave =
        activeUnbatchedWave !== null &&
        (!isInitialEval ||
          createdInsideFlush.has(info.computedId) ||
          activeEffectStack.length > 0 ||
          node.createdAtSeq <= activeUnbatchedWave.writeSeq);

      if (batchCtx !== undefined) {
        triggerEventSeq =
          batchCtx.actionSeq ??
          batchCtx.writeSeqs[0] ??
          batchCtx.resourceSeq ??
          batchCtx.startSeq;
      } else if (
        canUseUnbatchedWave &&
        getCausalAncestors(info.computedId, true).has(activeUnbatchedWave!.signalId)
      ) {
        triggerEventSeq = activeUnbatchedWave!.triggerSeq;
      } else {
        const upstreamWriteSeq = findLatestUpstreamWriteSeq(info.computedId, minAfterSeq);
        if (upstreamWriteSeq !== undefined) {
          triggerEventSeq = upstreamWriteSeq;
        } else if (isInitialEval) {
          origin = "initial";
        }
      }

      const addedDeps = frame && frame.addedDeps.length > 0 ? [...frame.addedDeps] : undefined;
      const removedDeps = frame && frame.removedDeps.length > 0 ? [...frame.removedDeps] : undefined;

      const event = pushTrace(
        {
          kind: "computed:eval",
          nodeId: info.computedId,
          nodeKind: "computed",
          ...(node.name !== undefined ? { nodeName: node.name } : {}),
          ...(node.compilerId !== undefined ? { compilerId: node.compilerId } : {}),
          changed: info.changed,
          earlyCutoff: info.earlyCutoff,
          ...(addedDeps !== undefined ? { addedDeps } : {}),
          ...(removedDeps !== undefined ? { removedDeps } : {}),
          ...(batchCtx !== undefined ? { batchId: batchCtx.rootBatchId } : {}),
          ...(triggerEventSeq !== undefined ? { triggerEventSeq } : {}),
          ...(origin !== undefined ? { origin } : {}),
          ...(valueType !== undefined ? { valueType } : {}),
          prevValueType,
          ...(valuePreview !== undefined ? { valuePreview } : {}),
          ...(prevValuePreview !== undefined ? { prevValuePreview } : {}),
          ...(info.error !== undefined ? { errorMessage: formatErrorMessage(info.error) } : {}),
        },
        {
          ...(frame !== undefined ? { runStartSeq: frame.startSeq } : {}),
          ...(batchCtx !== undefined ? { rootBatchId: batchCtx.rootBatchId } : {}),
        }
      );

      node.updateCount += 1;
      node.lastUpdatedSeq = event.seq;
      if (valueType !== undefined) {
        node.valueType = valueType;
      }
      if (valuePreview !== undefined) {
        node.valuePreview = valuePreview;
      } else {
        delete node.valuePreview;
      }
    },

    onEffectRunStart(effectId: string, _runCount: number, _batchId: number | null): void {
      ensureNode(effectId, "effect");
      activeEffectStack.push({
        nodeId: effectId,
        startSeq: seqCounter,
        addedDeps: [],
        removedDeps: [],
      });
    },

    onEffectRunEnd(info: EffectRunEndEvent): void {
      const frame = activeEffectStack.pop();
      const node = ensureNode(info.effectId, "effect");
      const prevLastUpdatedSeq = node.lastUpdatedSeq;
      const batchCtx = resolveBatchContext(info.batchId);

      let triggerEventSeq: number | undefined;
      let origin: string | undefined;

      const minAfterSeq = Math.max(prevLastUpdatedSeq ?? 0, node.createdAtSeq);
      const isInitialTopLevelRun =
        info.runCount === 1 && !createdInsideFlush.has(info.effectId) && batchCtx === undefined;

      if (batchCtx !== undefined) {
        triggerEventSeq =
          batchCtx.actionSeq ??
          batchCtx.writeSeqs[0] ??
          batchCtx.resourceSeq ??
          batchCtx.startSeq;
      } else if (isInitialTopLevelRun) {
        origin = "initial";
      } else if (
        activeUnbatchedWave !== null &&
        (info.runCount > 1 || createdInsideFlush.has(info.effectId))
      ) {
        // Verify causal relationship or check if an ancestor was written in this wave
        const ancestors = getCausalAncestors(info.effectId, true);
        if (ancestors.has(activeUnbatchedWave.signalId)) {
          triggerEventSeq = activeUnbatchedWave.triggerSeq;
        } else {
          const upstreamWriteSeq = findLatestUpstreamWriteSeq(info.effectId, minAfterSeq);
          if (upstreamWriteSeq !== undefined) {
            triggerEventSeq = upstreamWriteSeq;
          } else if (info.runCount === 1) {
            origin = "initial";
          }
        }
      } else if (info.runCount === 1) {
        origin = "initial";
      } else {
        const upstreamWriteSeq = findLatestUpstreamWriteSeq(info.effectId, minAfterSeq);
        if (upstreamWriteSeq !== undefined) {
          triggerEventSeq = upstreamWriteSeq;
        }
      }

      const addedDeps = frame && frame.addedDeps.length > 0 ? [...frame.addedDeps] : undefined;
      const removedDeps = frame && frame.removedDeps.length > 0 ? [...frame.removedDeps] : undefined;

      const event = pushTrace(
        {
          kind: "effect:run",
          nodeId: info.effectId,
          nodeKind: "effect",
          ...(node.name !== undefined ? { nodeName: node.name } : {}),
          ...(node.compilerId !== undefined ? { compilerId: node.compilerId } : {}),
          runCount: info.runCount,
          ...(addedDeps !== undefined ? { addedDeps } : {}),
          ...(removedDeps !== undefined ? { removedDeps } : {}),
          ...(batchCtx !== undefined ? { batchId: batchCtx.rootBatchId } : {}),
          ...(triggerEventSeq !== undefined ? { triggerEventSeq } : {}),
          ...(origin !== undefined ? { origin } : {}),
          ...(info.error !== undefined ? { errorMessage: formatErrorMessage(info.error) } : {}),
        },
        {
          ...(frame !== undefined ? { runStartSeq: frame.startSeq } : {}),
          ...(batchCtx !== undefined ? { rootBatchId: batchCtx.rootBatchId } : {}),
        }
      );

      node.updateCount += 1;
      node.lastUpdatedSeq = event.seq;
    },

    onResourceState(info: ResourceStateEvent): void {
      const node = ensureNode(info.resourceId, "resource");
      const batchCtx = getActiveRootBatch();

      // If resource transitioned synchronously inside its watch effect, link resource -> watch effect
      const activeEffect = activeEffectStack[activeEffectStack.length - 1];
      if (activeEffect !== undefined) {
        linkBinds(info.resourceId, activeEffect.nodeId);
      }

      // Link resource's internal state signal to the resource node so slice/explain traverse cleanly
      if (
        lastSignalWriteInBatch !== null &&
        lastSignalWriteInBatch.rootBatchId === (batchCtx?.rootBatchId ?? null)
      ) {
        const stateSigId = lastSignalWriteInBatch.signalId;
        const stateSigNode = nodes.get(stateSigId);
        const looksLikeResourceState =
          stateSigNode?.name?.endsWith(":state") === true ||
          (batchCtx !== undefined && batchCtx.writeSeqs.length <= 2);
        if (looksLikeResourceState) {
          resourceInternalSignals.add(stateSigId);
          linkBinds(stateSigId, info.resourceId);
          // Reclassify that write as resource-internal rather than an external signal write
          if (batchCtx !== undefined) {
            const idx = batchCtx.nonResourceWriteSeqs.indexOf(lastSignalWriteInBatch.seq);
            if (idx !== -1) {
              batchCtx.nonResourceWriteSeqs.splice(idx, 1);
            }
          }
        }
      }

      const valueType = info.hasData ? getValueType(info.data) : undefined;
      const valuePreview =
        captureValues && info.hasData ? formatValuePreview(info.data) : undefined;

      const triggerEventSeq =
        batchCtx !== undefined
          ? (batchCtx.actionSeq ?? batchCtx.nonResourceWriteSeqs[0] ?? batchCtx.startSeq)
          : activeUnbatchedWave?.triggerSeq;

      const event = pushTrace(
        {
          kind: "resource:state",
          nodeId: info.resourceId,
          nodeKind: "resource",
          ...(node.name !== undefined ? { nodeName: node.name } : {}),
          resourceStatus: info.status,
          requestId: info.requestId,
          ...(batchCtx !== undefined ? { batchId: batchCtx.rootBatchId } : {}),
          ...(triggerEventSeq !== undefined ? { triggerEventSeq } : {}),
          ...(valueType !== undefined ? { valueType } : {}),
          ...(valuePreview !== undefined ? { valuePreview } : {}),
          ...(info.hasError ? { errorMessage: formatErrorMessage(info.error) } : {}),
          detail: `status=${info.status} requestId=${info.requestId}`,
        },
        batchCtx !== undefined ? { rootBatchId: batchCtx.rootBatchId } : undefined
      );

      if (batchCtx !== undefined && batchCtx.resourceSeq === undefined) {
        batchCtx.resourceSeq = event.seq;
        batchCtx.resourceId = info.resourceId;
      }

      node.resourceStatus = info.status;
      node.updateCount += 1;
      node.lastUpdatedSeq = event.seq;
      if (valueType !== undefined) {
        node.valueType = valueType;
      }
      if (valuePreview !== undefined) {
        node.valuePreview = valuePreview;
      }
    },

    onDomUpdate(info: DomUpdateEvent): void {
      const node = ensureNode(info.bindingId, "dom", {
        bindingKind: info.bindingKind,
        ...(info.compilerId !== undefined ? { compilerId: info.compilerId } : {}),
        ...(info.location !== undefined ? { location: info.location } : {}),
        ...(info.ownerId !== undefined && info.ownerId !== null ? { ownerId: info.ownerId } : {}),
      });
      if (info.ownerId !== undefined && info.ownerId !== null) {
        linkOwns(info.ownerId, info.bindingId);
      }

      const activeEffect = activeEffectStack[activeEffectStack.length - 1];
      const enclosingEffectId =
        info.effectId !== undefined && info.effectId !== null
          ? info.effectId
          : activeEffect?.nodeId;

      if (enclosingEffectId !== undefined) {
        linkBinds(info.bindingId, enclosingEffectId);
      }

      const batchCtx = resolveBatchContext(info.batchId);
      let triggerEventSeq: number | undefined;
      let origin: string | undefined;

      if (batchCtx !== undefined) {
        triggerEventSeq =
          batchCtx.actionSeq ??
          batchCtx.writeSeqs[0] ??
          batchCtx.resourceSeq ??
          batchCtx.startSeq;
      } else if (activeUnbatchedWave !== null) {
        const ancestors = getCausalAncestors(info.bindingId, true);
        if (
          ancestors.has(activeUnbatchedWave.signalId) ||
          (enclosingEffectId !== undefined &&
            getCausalAncestors(enclosingEffectId, true).has(activeUnbatchedWave.signalId))
        ) {
          triggerEventSeq = activeUnbatchedWave.triggerSeq;
        } else if (node.updateCount === 0) {
          origin = "initial";
        }
      } else if (node.updateCount === 0) {
        origin = "initial";
      }

      const hasValue = "value" in info && info.value !== undefined;
      const valueType = hasValue ? getValueType(info.value) : undefined;
      const valuePreview =
        captureValues && hasValue ? formatValuePreview(info.value) : undefined;

      const event = pushTrace(
        {
          kind: "dom:update",
          nodeId: info.bindingId,
          nodeKind: "dom",
          bindingKind: info.bindingKind,
          ...(node.name !== undefined ? { nodeName: node.name } : {}),
          ...(info.compilerId !== undefined
            ? { compilerId: info.compilerId }
            : node.compilerId !== undefined
              ? { compilerId: node.compilerId }
              : {}),
          ...(info.detail !== undefined ? { detail: info.detail } : {}),
          ...(batchCtx !== undefined ? { batchId: batchCtx.rootBatchId } : {}),
          ...(triggerEventSeq !== undefined ? { triggerEventSeq } : {}),
          ...(origin !== undefined ? { origin } : {}),
          ...(valueType !== undefined ? { valueType } : {}),
          ...(valuePreview !== undefined ? { valuePreview } : {}),
        },
        {
          ...(enclosingEffectId !== undefined ? { enclosingEffectId } : {}),
          ...(batchCtx !== undefined ? { rootBatchId: batchCtx.rootBatchId } : {}),
        }
      );

      node.updateCount += 1;
      node.lastUpdatedSeq = event.seq;
      if (valueType !== undefined) {
        node.valueType = valueType;
      }
      if (valuePreview !== undefined) {
        node.valuePreview = valuePreview;
      }
    },
  };

  const detachHooks = adapter.attachHooks(hooks);
  const unsubscribeDiagnostics = adapter.subscribeDiagnostics(recordDiagnostic);

  // ---- Query implementations ----

  const resolveNodes = (query: string, includeDisposed: boolean): InspectNode[] => {
    // 1. Exact runtimeId match (always returned even if disposed, since caller named the exact instance)
    const exact = nodes.get(query);
    if (exact !== undefined) {
      return [exact];
    }

    // 2. Exact compilerId match (may match multiple repeated component instances)
    const byCompilerId: InspectNode[] = [];
    for (const node of nodes.values()) {
      if (node.compilerId === query) {
        byCompilerId.push(node);
      }
    }
    if (byCompilerId.length > 0) {
      if (includeDisposed) return byCompilerId;
      const active = byCompilerId.filter((n) => n.status === "active");
      return active.length > 0 ? active : byCompilerId;
    }

    // 3. Exact name match
    const byName: InspectNode[] = [];
    for (const node of nodes.values()) {
      if (node.name === query) {
        byName.push(node);
      }
    }
    if (byName.length > 0) {
      if (includeDisposed) return byName;
      const active = byName.filter((n) => n.status === "active");
      return active.length > 0 ? active : byName;
    }

    return [];
  };

  const collectInducedEdges = (nodeIdSet: Set<string>): InspectEdge[] => {
    const edges: InspectEdge[] = [];
    const seen = new Set<string>();

    const pushUnique = (from: string, to: string, kind: InspectEdgeKind): void => {
      if (!nodeIdSet.has(from) || !nodeIdSet.has(to)) return;
      const key = `${kind}|${from}|${to}`;
      if (seen.has(key)) return;
      seen.add(key);
      edges.push({ from, to, kind });
    };

    for (const id of nodeIdSet) {
      const deps = dependsEdges.get(id);
      if (deps !== undefined) {
        for (const dep of deps) pushUnique(id, dep, "depends");
      }
      const binds = bindsEdges.get(id);
      if (binds !== undefined) {
        for (const src of binds) pushUnique(id, src, "binds");
      }
      const owned = ownsEdges.get(id);
      if (owned !== undefined) {
        for (const child of owned) pushUnique(id, child, "owns");
      }
    }

    return sortEdgesDeterministic(edges);
  };

  const buildGraph = (queryOptions?: GraphQueryOptions): GraphSnapshot => {
    const includeDisposed = queryOptions?.includeDisposed ?? false;
    const selectedNodes: InspectNode[] = [];
    const selectedIds = new Set<string>();

    for (const node of nodes.values()) {
      if (includeDisposed || node.status === "active") {
        selectedNodes.push(cloneNode(node));
        selectedIds.add(node.runtimeId);
      }
    }

    return {
      schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
      command: "graph",
      timestamp: Date.now(),
      stats: adapter.getStats(),
      nodes: sortNodesDeterministic(selectedNodes),
      edges: collectInducedEdges(selectedIds),
    };
  };

  const buildSlice = (queryOptions: SliceQueryOptions): CausalSliceReport => {
    const direction: SliceDirection = queryOptions.direction ?? "both";
    const depth = Math.max(0, Math.floor(queryOptions.depth ?? 3));
    const includeDisposed = queryOptions.includeDisposed ?? false;

    const matched = resolveNodes(queryOptions.node, includeDisposed);
    const resolvedTargets = matched.map((n) => n.runtimeId);

    if (matched.length === 0) {
      return {
        schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
        command: "slice",
        target: queryOptions.node,
        resolvedTargets: [],
        direction,
        depth,
        nodes: [],
        edges: [],
      };
    }

    const included = new Set<string>(resolvedTargets);

    const canIncludeNode = (id: string): boolean => {
      const n = nodes.get(id);
      if (n === undefined) return false;
      return includeDisposed || n.status === "active" || included.has(id);
    };

    // Upstream BFS (causes of target)
    if (direction === "upstream" || direction === "both") {
      const visitedUp = new Map<string, number>();
      const queue: Array<{ id: string; dist: number; ownerWalk: boolean }> = [];
      for (const target of matched) {
        visitedUp.set(target.runtimeId, 0);
        queue.push({ id: target.runtimeId, dist: 0, ownerWalk: target.kind === "owner" });
      }

      while (queue.length > 0) {
        const current = queue.shift()!;
        if (current.dist >= depth) continue;

        const nextCandidates: Array<{ id: string; ownerWalk: boolean }> = [];
        const deps = dependsEdges.get(current.id);
        if (deps !== undefined) {
          for (const dep of deps) nextCandidates.push({ id: dep, ownerWalk: false });
        }
        const binds = bindsEdges.get(current.id);
        if (binds !== undefined) {
          for (const src of binds) nextCandidates.push({ id: src, ownerWalk: false });
        }
        if (current.ownerWalk) {
          const parent = parentOwner.get(current.id);
          if (parent !== undefined) {
            nextCandidates.push({ id: parent, ownerWalk: true });
          }
        }

        for (const cand of nextCandidates) {
          if (!canIncludeNode(cand.id)) continue;
          const nextDist = current.dist + 1;
          const prevDist = visitedUp.get(cand.id);
          if (prevDist === undefined || nextDist < prevDist) {
            visitedUp.set(cand.id, nextDist);
            included.add(cand.id);
            queue.push({ id: cand.id, dist: nextDist, ownerWalk: cand.ownerWalk });
          }
        }
      }
    }

    // Downstream BFS (effects/dependents of target)
    if (direction === "downstream" || direction === "both") {
      const visitedDown = new Map<string, number>();
      const queue: Array<{ id: string; dist: number; ownerWalk: boolean }> = [];
      for (const target of matched) {
        visitedDown.set(target.runtimeId, 0);
        queue.push({ id: target.runtimeId, dist: 0, ownerWalk: target.kind === "owner" });
      }

      while (queue.length > 0) {
        const current = queue.shift()!;
        if (current.dist >= depth) continue;

        const nextCandidates: Array<{ id: string; ownerWalk: boolean }> = [];
        const observers = reverseDependsEdges.get(current.id);
        if (observers !== undefined) {
          for (const obs of observers) nextCandidates.push({ id: obs, ownerWalk: false });
        }
        const boundBy = reverseBindsEdges.get(current.id);
        if (boundBy !== undefined) {
          for (const consumer of boundBy) nextCandidates.push({ id: consumer, ownerWalk: false });
        }
        if (current.ownerWalk) {
          const owned = ownsEdges.get(current.id);
          if (owned !== undefined) {
            for (const child of owned) {
              const childNode = nodes.get(child);
              nextCandidates.push({
                id: child,
                ownerWalk: childNode?.kind === "owner",
              });
            }
          }
        }

        for (const cand of nextCandidates) {
          if (!canIncludeNode(cand.id)) continue;
          const nextDist = current.dist + 1;
          const prevDist = visitedDown.get(cand.id);
          if (prevDist === undefined || nextDist < prevDist) {
            visitedDown.set(cand.id, nextDist);
            included.add(cand.id);
            queue.push({ id: cand.id, dist: nextDist, ownerWalk: cand.ownerWalk });
          }
        }
      }
    }

    const sliceNodes: InspectNode[] = [];
    for (const id of included) {
      const n = nodes.get(id);
      if (n !== undefined) {
        sliceNodes.push(cloneNode(n));
      }
    }

    return {
      schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
      command: "slice",
      target: queryOptions.node,
      resolvedTargets,
      direction,
      depth,
      nodes: sortNodesDeterministic(sliceNodes),
      edges: collectInducedEdges(included),
    };
  };

  const toExplainStep = (ev: TraceEvent): ExplainStep => {
    const node = ev.nodeId !== undefined ? nodes.get(ev.nodeId) : undefined;
    const label = nodeLabel(node, ev.nodeId);

    let outcome: ExplainStepOutcome | undefined;
    let detail: string;

    switch (ev.kind) {
      case "action": {
        outcome = "started";
        detail = ev.eventName
          ? `DOM event "${ev.eventName}" dispatched (${ev.origin ?? label})`
          : `Action "${ev.origin ?? label}" triggered`;
        break;
      }
      case "batch:start": {
        outcome = "started";
        detail = `Batch #${ev.batchId ?? "?"} started`;
        break;
      }
      case "batch:end": {
        outcome = ev.errorMessage ? "error" : "ended";
        detail = ev.errorMessage
          ? `Batch #${ev.batchId ?? "?"} ended with error: ${ev.errorMessage}`
          : `Batch #${ev.batchId ?? "?"} ended`;
        break;
      }
      case "signal:write": {
        outcome = ev.changed === false ? "unchanged-cutoff" : "changed";
        const previewPart =
          ev.valuePreview !== undefined
            ? ` = ${ev.valuePreview}`
            : ev.valueType !== undefined
              ? ` (${ev.valueType})`
              : "";
        detail =
          ev.changed === false
            ? `Signal ${label} write skipped (equal value${previewPart})`
            : `Signal ${label} written${previewPart}`;
        break;
      }
      case "computed:eval": {
        if (ev.errorMessage !== undefined) {
          outcome = "error";
          detail = `Computed ${label} threw: ${ev.errorMessage}`;
        } else if (ev.earlyCutoff === true || ev.changed === false) {
          outcome = "unchanged-cutoff";
          detail = `Computed ${label} re-evaluated with equal output (early cutoff)`;
        } else {
          outcome = "changed";
          const previewPart =
            ev.valuePreview !== undefined
              ? ` -> ${ev.valuePreview}`
              : ev.valueType !== undefined
                ? ` (${ev.valueType})`
                : "";
          detail = `Computed ${label} updated${previewPart}`;
        }
        break;
      }
      case "effect:run": {
        outcome = ev.errorMessage !== undefined ? "error" : "executed";
        detail =
          ev.errorMessage !== undefined
            ? `Effect ${label} run #${ev.runCount ?? "?"} threw: ${ev.errorMessage}`
            : `Effect ${label} executed (run #${ev.runCount ?? "?"})`;
        break;
      }
      case "dom:update": {
        outcome = "updated";
        const kindPart = ev.bindingKind ? ` [${ev.bindingKind}]` : "";
        const extraPart = ev.detail ? ` (${ev.detail})` : "";
        detail = `DOM binding ${label}${kindPart} updated${extraPart}`;
        break;
      }
      case "resource:state": {
        outcome = ev.resourceStatus === "error" ? "error" : "transitioned";
        detail = `Resource ${label} transitioned to "${ev.resourceStatus ?? "unknown"}" (request #${ev.requestId ?? "?"})`;
        break;
      }
      case "diagnostic": {
        outcome = ev.diagnosticSeverity === "error" ? "error" : "executed";
        detail = `Diagnostic ${ev.diagnosticCode ?? ""}: ${ev.detail ?? ""}`;
        break;
      }
      case "node:create": {
        outcome = "started";
        detail = `Node ${label} created`;
        break;
      }
      case "node:dispose": {
        outcome = "ended";
        detail = `Node ${label} disposed`;
        break;
      }
    }

    const depParts: string[] = [];
    if (ev.addedDeps !== undefined && ev.addedDeps.length > 0) {
      depParts.push(`+deps: ${ev.addedDeps.join(", ")}`);
    }
    if (ev.removedDeps !== undefined && ev.removedDeps.length > 0) {
      depParts.push(`-deps: ${ev.removedDeps.join(", ")}`);
    }
    if (depParts.length > 0) {
      detail = `${detail} (${depParts.join("; ")})`;
    }

    return {
      seq: ev.seq,
      kind: ev.kind,
      ...(ev.nodeId !== undefined ? { nodeId: ev.nodeId } : {}),
      ...(ev.nodeName !== undefined
        ? { nodeName: ev.nodeName }
        : node?.name !== undefined
          ? { nodeName: node.name }
          : {}),
      ...(ev.compilerId !== undefined
        ? { compilerId: ev.compilerId }
        : node?.compilerId !== undefined
          ? { compilerId: node.compilerId }
          : {}),
      ...(ev.nodeKind !== undefined
        ? { nodeKind: ev.nodeKind }
        : node !== undefined
          ? { nodeKind: node.kind }
          : {}),
      ...(outcome !== undefined ? { outcome } : {}),
      ...(ev.addedDeps !== undefined && ev.addedDeps.length > 0
        ? { addedDeps: [...ev.addedDeps] }
        : {}),
      ...(ev.removedDeps !== undefined && ev.removedDeps.length > 0
        ? { removedDeps: [...ev.removedDeps] }
        : {}),
      ...(ev.valueType !== undefined ? { valueType: ev.valueType } : {}),
      ...(ev.valuePreview !== undefined ? { valuePreview: ev.valuePreview } : {}),
      detail,
    };
  };

  const buildExplain = (queryOptions: ExplainQueryOptions): ExplainReport => {
    const matched = resolveNodes(queryOptions.node, true);
    if (matched.length === 0) {
      const reason = `No node matching "${queryOptions.node}" was found in the runtime graph.`;
      return {
        schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
        command: "explain",
        target: null,
        eventSeq: queryOptions.event ?? null,
        origin: {
          kind: "unknown",
          eventSeq: null,
          label: "Target node not found",
        },
        chain: [],
        summary: reason,
        unknownReasons: [reason],
      };
    }

    // Select specific instance if multiple matched (e.g. repeated component instances)
    let targetNode: InspectNode = matched[0]!;
    if (matched.length > 1) {
      if (queryOptions.event !== undefined) {
        const ev = traceBuffer.findBySeq(queryOptions.event);
        const byEvent = ev?.nodeId ? matched.find((n) => n.runtimeId === ev.nodeId) : undefined;
        if (byEvent !== undefined) {
          targetNode = byEvent;
        }
      } else {
        // Prefer active node with most recent update
        const sorted = [...matched].sort((a, b) => {
          if (a.status !== b.status) return a.status === "active" ? -1 : 1;
          return (b.lastUpdatedSeq ?? -1) - (a.lastUpdatedSeq ?? -1);
        });
        targetNode = sorted[0]!;
      }
    }

    const allRetained = traceBuffer.toArray();
    const isUpdateEventFor = (ev: TraceEvent, id: string): boolean =>
      ev.nodeId === id &&
      (ev.kind === "signal:write" ||
        ev.kind === "computed:eval" ||
        ev.kind === "effect:run" ||
        ev.kind === "dom:update" ||
        ev.kind === "resource:state");

    const unknownReasons: string[] = [];

    // Locate anchor event
    let anchorEvent: TraceEvent | undefined;
    let cutoffOnlyWaveEvent: TraceEvent | undefined;

    if (queryOptions.event !== undefined) {
      const requested = traceBuffer.findBySeq(queryOptions.event);
      if (requested === undefined) {
        const reason = traceBuffer.isEvicted(queryOptions.event)
          ? `Requested event #${queryOptions.event} was evicted from the trace ring buffer (maxTraceEvents=${maxTraceEvents}, droppedEvents=${traceBuffer.droppedEvents}, oldestRetainedSeq=${traceBuffer.oldestSeq ?? "none"}).`
          : `Requested event #${queryOptions.event} was not found in the retained trace buffer.`;
        unknownReasons.push(reason);
        return {
          schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
          command: "explain",
          target: cloneNode(targetNode),
          eventSeq: queryOptions.event,
          origin: {
            kind: "unknown",
            eventSeq: null,
            label: "Unknown (requested event unavailable in trace buffer)",
          },
          chain: [],
          summary: `Cannot explain ${nodeLabel(targetNode)} at event #${queryOptions.event}: ${reason}`,
          unknownReasons,
        };
      }

      if (requested.nodeId === targetNode.runtimeId) {
        anchorEvent = requested;
      } else {
        // Caller passed an upstream event seq (e.g., a signal:write) — find whether target ran in that wave
        const matchInWave = allRetained.find(
          (ev) =>
            ev.seq >= requested.seq &&
            isUpdateEventFor(ev, targetNode.runtimeId) &&
            ((requested.batchId !== undefined && ev.batchId === requested.batchId) ||
              ev.triggerEventSeq === requested.seq ||
              (requested.triggerEventSeq !== undefined &&
                ev.triggerEventSeq === requested.triggerEventSeq))
        );
        if (matchInWave !== undefined) {
          anchorEvent = matchInWave;
        } else {
          cutoffOnlyWaveEvent = requested;
        }
      }
    } else {
      // Find latest update event for targetNode in retained buffer
      for (let i = allRetained.length - 1; i >= 0; i--) {
        const ev = allRetained[i]!;
        if (isUpdateEventFor(ev, targetNode.runtimeId)) {
          anchorEvent = ev;
          break;
        }
      }
    }

    // Special case: caller asked about an upstream event where target did NOT update (e.g. equality cutoff)
    if (anchorEvent === undefined && cutoffOnlyWaveEvent !== undefined) {
      const ancestors = getCausalAncestors(targetNode.runtimeId, true);
      const waveEvents = allRetained.filter((ev) => {
        if (ev.seq < cutoffOnlyWaveEvent.seq) {
          return (
            cutoffOnlyWaveEvent.batchId !== undefined &&
            ev.batchId === cutoffOnlyWaveEvent.batchId &&
            (ev.kind === "action" || ev.kind === "batch:start")
          );
        }
        const sameWave =
          ev.seq === cutoffOnlyWaveEvent.seq ||
          (cutoffOnlyWaveEvent.batchId !== undefined &&
            ev.batchId === cutoffOnlyWaveEvent.batchId) ||
          ev.triggerEventSeq === cutoffOnlyWaveEvent.seq ||
          (cutoffOnlyWaveEvent.triggerEventSeq !== undefined &&
            ev.triggerEventSeq === cutoffOnlyWaveEvent.triggerEventSeq);
        if (!sameWave) return false;
        if (ev.kind === "action" || ev.kind === "batch:start") return true;
        return ev.nodeId !== undefined && ancestors.has(ev.nodeId);
      });

      const cutoffEval = waveEvents.find(
        (ev) => ev.kind === "computed:eval" && (ev.earlyCutoff === true || ev.changed === false)
      );
      const chain = waveEvents.map(toExplainStep);
      const origin = inferOriginFromWave(waveEvents, cutoffOnlyWaveEvent, undefined);

      if (cutoffEval !== undefined) {
        const cutoffNode = cutoffEval.nodeId ? nodes.get(cutoffEval.nodeId) : undefined;
        return {
          schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
          command: "explain",
          target: cloneNode(targetNode),
          eventSeq: cutoffOnlyWaveEvent.seq,
          origin,
          chain,
          summary: `${nodeLabel(targetNode)} did not update at event #${cutoffOnlyWaveEvent.seq} because upstream computed ${nodeLabel(cutoffNode, cutoffEval.nodeId)} evaluated to an equal value (early cutoff).`,
        };
      }

      const reason = `${nodeLabel(targetNode)} did not update in causal wave #${cutoffOnlyWaveEvent.seq}.`;
      unknownReasons.push(reason);
      return {
        schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
        command: "explain",
        target: cloneNode(targetNode),
        eventSeq: cutoffOnlyWaveEvent.seq,
        origin,
        chain,
        summary: reason,
        unknownReasons,
      };
    }

    // No update event retained for targetNode
    if (anchorEvent === undefined) {
      let reason: string;
      if (targetNode.lastUpdatedSeq !== undefined && traceBuffer.isEvicted(targetNode.lastUpdatedSeq)) {
        reason = `Target's last update event #${targetNode.lastUpdatedSeq} was evicted from the trace ring buffer (maxTraceEvents=${maxTraceEvents}, droppedEvents=${traceBuffer.droppedEvents}, oldestRetainedSeq=${traceBuffer.oldestSeq ?? "none"}).`;
      } else if (targetNode.lastUpdatedSeq !== undefined) {
        reason = `Target's last update event #${targetNode.lastUpdatedSeq} is no longer in the trace buffer (trace may have been cleared).`;
      } else {
        reason = `No update events have been recorded for ${nodeLabel(targetNode)} since the inspector attached.`;
      }
      unknownReasons.push(reason);
      return {
        schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
        command: "explain",
        target: cloneNode(targetNode),
        eventSeq: null,
        origin: {
          kind: "unknown",
          eventSeq: null,
          label: "Unknown (no retained update event for target)",
        },
        chain: [],
        summary: `Cannot explain ${nodeLabel(targetNode)}: ${reason}`,
        unknownReasons,
      };
    }

    // Build causal relevant node set (target + enclosing effect if DOM + all causal ancestors)
    const relevantNodes = getCausalAncestors(targetNode.runtimeId, true);
    const anchorMeta = eventMetaMap.get(anchorEvent.seq);
    let enclosingEffectEvent: TraceEvent | undefined;

    if (anchorEvent.kind === "dom:update" && anchorMeta?.enclosingEffectId !== undefined) {
      const effId = anchorMeta.enclosingEffectId;
      for (const anc of getCausalAncestors(effId, true)) {
        relevantNodes.add(anc);
      }
      // Find enclosing effect:run whose [runStartSeq, seq] spans anchorEvent.seq
      enclosingEffectEvent = allRetained.find((ev) => {
        if (ev.kind !== "effect:run" || ev.nodeId !== effId) return false;
        const meta = eventMetaMap.get(ev.seq);
        const start = meta?.runStartSeq ?? ev.seq;
        return ev.seq >= anchorEvent.seq && start <= anchorEvent.seq;
      });
    }

    // Determine effective wave metadata (DOM updates inherit from enclosing effect if needed)
    const effectiveBatchId = anchorEvent.batchId ?? enclosingEffectEvent?.batchId;
    const effectiveTriggerSeq = anchorEvent.triggerEventSeq ?? enclosingEffectEvent?.triggerEventSeq;
    const effectiveOriginHint = anchorEvent.origin ?? enclosingEffectEvent?.origin;
    const batchCtx = effectiveBatchId !== undefined ? batchesById.get(effectiveBatchId) : undefined;

    // Check for evicted origin events!
    let originEvicted = false;
    if (batchCtx !== undefined) {
      const expectedOriginSeq =
        batchCtx.actionSeq ?? batchCtx.startSeq;
      if (traceBuffer.isEvicted(expectedOriginSeq)) {
        originEvicted = true;
        unknownReasons.push(
          `Originating batch/action event #${expectedOriginSeq} for batch #${batchCtx.rootBatchId} was evicted from the trace ring buffer (maxTraceEvents=${maxTraceEvents}, droppedEvents=${traceBuffer.droppedEvents}, oldestRetainedSeq=${traceBuffer.oldestSeq ?? "none"}).`
        );
      }
      const evictedWrites = batchCtx.writeSeqs.filter((s) => traceBuffer.isEvicted(s));
      if (evictedWrites.length > 0) {
        originEvicted = true;
        unknownReasons.push(
          `One or more originating signal write events (${evictedWrites.map((s) => `#${s}`).join(", ")}) in batch #${batchCtx.rootBatchId} were evicted from the trace ring buffer.`
        );
      }
    } else if (effectiveTriggerSeq !== undefined && traceBuffer.isEvicted(effectiveTriggerSeq)) {
      originEvicted = true;
      unknownReasons.push(
        `Originating trigger event #${effectiveTriggerSeq} was evicted from the trace ring buffer (maxTraceEvents=${maxTraceEvents}, droppedEvents=${traceBuffer.droppedEvents}, oldestRetainedSeq=${traceBuffer.oldestSeq ?? "none"}).`
      );
    }

    // Gather causally relevant wave events from retained buffer
    const endWindowSeq = Math.max(anchorEvent.seq, enclosingEffectEvent?.seq ?? anchorEvent.seq);
    const waveEvents: TraceEvent[] = [];
    const includedSeqs = new Set<number>();

    const maybeAddEvent = (ev: TraceEvent): void => {
      if (includedSeqs.has(ev.seq)) return;
      includedSeqs.add(ev.seq);
      waveEvents.push(ev);
    };

    if (effectiveBatchId !== undefined) {
      // Include retained events in this batch up to endWindowSeq that are causally relevant
      for (const ev of allRetained) {
        if (ev.seq > endWindowSeq) break;
        if (ev.batchId !== effectiveBatchId && ev.seq !== batchCtx?.actionSeq) {
          continue;
        }
        if (ev.kind === "action" || ev.kind === "batch:start") {
          maybeAddEvent(ev);
          continue;
        }
        if (ev.kind === "batch:end" || ev.kind === "node:create" || ev.kind === "node:dispose") {
          continue;
        }
        if (ev.seq === anchorEvent.seq || ev.seq === enclosingEffectEvent?.seq) {
          maybeAddEvent(ev);
          continue;
        }
        if (ev.nodeId !== undefined && relevantNodes.has(ev.nodeId)) {
          // Avoid pulling unrelated downstream effects of ancestors; keep writes, resources, computeds, and target's own events
          if (
            ev.kind === "signal:write" ||
            ev.kind === "resource:state" ||
            ev.kind === "computed:eval"
          ) {
            maybeAddEvent(ev);
          }
        }
      }
    } else if (effectiveTriggerSeq !== undefined) {
      // Unbatched wave or lazy computed pull triggered by an earlier write
      const triggerEv = traceBuffer.findBySeq(effectiveTriggerSeq);
      if (triggerEv !== undefined) {
        // If triggerEv itself happened inside an earlier batch, include that batch's action/start too if relevant
        if (triggerEv.batchId !== undefined) {
          const triggerBatch = batchesById.get(triggerEv.batchId);
          if (triggerBatch !== undefined) {
            const actionEv =
              triggerBatch.actionSeq !== undefined
                ? traceBuffer.findBySeq(triggerBatch.actionSeq)
                : undefined;
            if (actionEv !== undefined) maybeAddEvent(actionEv);
          }
        }
        maybeAddEvent(triggerEv);
      }

      for (const ev of allRetained) {
        if (ev.seq < effectiveTriggerSeq) continue;
        if (ev.seq > endWindowSeq) break;
        if (ev.seq === anchorEvent.seq || ev.seq === enclosingEffectEvent?.seq) {
          maybeAddEvent(ev);
          continue;
        }
        const inWave =
          ev.triggerEventSeq === effectiveTriggerSeq ||
          (ev.seq > effectiveTriggerSeq &&
            ev.batchId === undefined &&
            ev.kind === "computed:eval" &&
            ev.nodeId !== undefined &&
            relevantNodes.has(ev.nodeId));
        if (!inWave) continue;
        if (ev.kind === "action") {
          maybeAddEvent(ev);
        } else if (
          ev.nodeId !== undefined &&
          relevantNodes.has(ev.nodeId) &&
          (ev.kind === "signal:write" ||
            ev.kind === "resource:state" ||
            ev.kind === "computed:eval")
        ) {
          maybeAddEvent(ev);
        }
      }
    } else {
      // No batch and no triggerEventSeq (e.g., direct signal write, initial eval, or untracked origin)
      maybeAddEvent(anchorEvent);
      if (enclosingEffectEvent !== undefined) {
        maybeAddEvent(enclosingEffectEvent);
      }
    }

    // Ensure anchorEvent and enclosingEffectEvent are always present
    maybeAddEvent(anchorEvent);
    if (enclosingEffectEvent !== undefined) {
      maybeAddEvent(enclosingEffectEvent);
    }

    // Sort chronologically, placing enclosing effect:run right before its inner dom:update
    waveEvents.sort((a, b) => {
      if (
        enclosingEffectEvent !== undefined &&
        anchorEvent.kind === "dom:update"
      ) {
        if (a.seq === enclosingEffectEvent.seq && b.seq === anchorEvent.seq) return -1;
        if (a.seq === anchorEvent.seq && b.seq === enclosingEffectEvent.seq) return 1;
      }
      return a.seq - b.seq;
    });

    // Infer origin honestly
    let origin: ExplainOrigin;
    if (originEvicted) {
      origin = {
        kind: "unknown",
        eventSeq: null,
        ...(effectiveBatchId !== undefined ? { batchId: effectiveBatchId } : {}),
        label: "Unknown (originating event evicted from trace buffer)",
      };
    } else if (effectiveOriginHint === "initial" && waveEvents.every((e) => e.kind !== "signal:write" && e.kind !== "action" && e.kind !== "resource:state")) {
      origin = {
        kind: "initial",
        eventSeq: anchorEvent.seq,
        nodeId: targetNode.runtimeId,
        ...(targetNode.name !== undefined ? { nodeName: targetNode.name } : {}),
        ...(targetNode.compilerId !== undefined ? { compilerId: targetNode.compilerId } : {}),
        label: `Initial evaluation/mount of ${nodeLabel(targetNode)}`,
      };
    } else {
      origin = inferOriginFromWave(waveEvents, anchorEvent, batchCtx);
      if (origin.kind === "unknown") {
        unknownReasons.push(
          `No originating DOM event, batch, signal write, or resource transition was captured for ${nodeLabel(targetNode)} at event #${anchorEvent.seq}.`
        );
      }
    }

    const chain = waveEvents.map(toExplainStep);
    const summary = buildExplainSummary(targetNode, anchorEvent, origin, chain, unknownReasons);

    return {
      schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
      command: "explain",
      target: cloneNode(targetNode),
      eventSeq: anchorEvent.seq,
      origin,
      chain,
      summary,
      ...(unknownReasons.length > 0 ? { unknownReasons } : {}),
    };
  };

  const inferOriginFromWave = (
    waveEvents: TraceEvent[],
    anchorEvent: TraceEvent,
    batchCtx: BatchContext | undefined
  ): ExplainOrigin => {
    const actionEv = waveEvents.find((ev) => ev.kind === "action");
    if (actionEv !== undefined) {
      const actionNode = actionEv.nodeId ? nodes.get(actionEv.nodeId) : undefined;
      return {
        kind: "dom-event",
        eventSeq: actionEv.seq,
        ...(actionEv.batchId !== undefined ? { batchId: actionEv.batchId } : {}),
        ...(actionEv.nodeId !== undefined ? { nodeId: actionEv.nodeId } : {}),
        ...(actionNode?.name !== undefined ? { nodeName: actionNode.name } : {}),
        ...(actionEv.compilerId !== undefined ? { compilerId: actionEv.compilerId } : {}),
        ...(actionEv.eventName !== undefined ? { eventName: actionEv.eventName } : {}),
        label: actionEv.eventName
          ? `DOM event "${actionEv.eventName}" (${actionEv.origin ?? actionEv.nodeId ?? "action"})`
          : `Action "${actionEv.origin ?? "action"}"`,
      };
    }

    const resourceEv = waveEvents.find((ev) => ev.kind === "resource:state");
    const nonResourceWrites = waveEvents.filter(
      (ev) => ev.kind === "signal:write" && !(ev.nodeId !== undefined && resourceInternalSignals.has(ev.nodeId))
    );

    if (resourceEv !== undefined && nonResourceWrites.length === 0) {
      const resNode = resourceEv.nodeId ? nodes.get(resourceEv.nodeId) : undefined;
      return {
        kind: "resource",
        eventSeq: resourceEv.seq,
        ...(resourceEv.batchId !== undefined ? { batchId: resourceEv.batchId } : {}),
        ...(resourceEv.nodeId !== undefined ? { nodeId: resourceEv.nodeId } : {}),
        ...(resNode?.name !== undefined ? { nodeName: resNode.name } : {}),
        label: `Resource ${nodeLabel(resNode, resourceEv.nodeId)} -> "${resourceEv.resourceStatus ?? "updated"}" (request #${resourceEv.requestId ?? "?"})`,
      };
    }

    const batchStartEv = waveEvents.find((ev) => ev.kind === "batch:start");
    if (batchStartEv !== undefined) {
      const firstWrite = nonResourceWrites[0] ?? waveEvents.find((ev) => ev.kind === "signal:write");
      const firstWriteNode = firstWrite?.nodeId ? nodes.get(firstWrite.nodeId) : undefined;
      return {
        kind: "batch",
        eventSeq: batchStartEv.seq,
        ...(batchStartEv.batchId !== undefined ? { batchId: batchStartEv.batchId } : {}),
        ...(firstWrite?.nodeId !== undefined ? { nodeId: firstWrite.nodeId } : {}),
        ...(firstWriteNode?.name !== undefined ? { nodeName: firstWriteNode.name } : {}),
        label:
          batchCtx?.origin !== undefined
            ? `Batch #${batchStartEv.batchId ?? "?"} (${batchCtx.origin})`
            : `Batch #${batchStartEv.batchId ?? "?"} (${nonResourceWrites.length || 1} write${nonResourceWrites.length === 1 ? "" : "s"})`,
      };
    }

    const writeEv = nonResourceWrites[0] ?? waveEvents.find((ev) => ev.kind === "signal:write");
    if (writeEv !== undefined) {
      const writeNode = writeEv.nodeId ? nodes.get(writeEv.nodeId) : undefined;
      return {
        kind: "signal-write",
        eventSeq: writeEv.seq,
        ...(writeEv.nodeId !== undefined ? { nodeId: writeEv.nodeId } : {}),
        ...(writeNode?.name !== undefined ? { nodeName: writeNode.name } : {}),
        ...(writeNode?.compilerId !== undefined ? { compilerId: writeNode.compilerId } : {}),
        label: `Signal write to ${nodeLabel(writeNode, writeEv.nodeId)}`,
      };
    }

    if (anchorEvent.kind === "signal:write") {
      const writeNode = anchorEvent.nodeId ? nodes.get(anchorEvent.nodeId) : undefined;
      return {
        kind: "signal-write",
        eventSeq: anchorEvent.seq,
        ...(anchorEvent.nodeId !== undefined ? { nodeId: anchorEvent.nodeId } : {}),
        ...(writeNode?.name !== undefined ? { nodeName: writeNode.name } : {}),
        label: `Signal write to ${nodeLabel(writeNode, anchorEvent.nodeId)}`,
      };
    }

    return {
      kind: "unknown",
      eventSeq: null,
      label: "Unknown origin",
    };
  };

  const buildExplainSummary = (
    targetNode: InspectNode,
    anchorEvent: TraceEvent,
    origin: ExplainOrigin,
    chain: ExplainStep[],
    unknownReasons: string[]
  ): string => {
    const targetText = nodeLabel(targetNode);
    if (origin.kind === "unknown") {
      const reasonText = unknownReasons[0] ?? "origin could not be determined";
      return `${targetText} updated at event #${anchorEvent.seq}, but causal origin is unknown: ${reasonText}`;
    }

    if (
      anchorEvent.kind === "computed:eval" &&
      (anchorEvent.earlyCutoff === true || anchorEvent.changed === false)
    ) {
      return `${targetText} re-evaluated at event #${anchorEvent.seq} due to ${origin.label}, produced an equal value, and cut off downstream propagation (early cutoff).`;
    }

    const cutoffCount = chain.filter(
      (s) => s.kind === "computed:eval" && s.outcome === "unchanged-cutoff"
    ).length;
    const depChanges = chain.some(
      (s) => (s.addedDeps && s.addedDeps.length > 0) || (s.removedDeps && s.removedDeps.length > 0)
    );

    const extras: string[] = [];
    if (cutoffCount > 0) {
      extras.push(`${cutoffCount} intermediate early cutoff${cutoffCount === 1 ? "" : "s"}`);
    }
    if (depChanges) {
      extras.push("dynamic dependency changes");
    }
    const extraSuffix = extras.length > 0 ? ` (observed ${extras.join(" and ")})` : "";

    return `${targetText} updated at event #${anchorEvent.seq} via ${chain.length} causal step${chain.length === 1 ? "" : "s"} originating from ${origin.label}${extraSuffix}.`;
  };

  const buildTrace = (queryOptions?: TraceQueryOptions): TraceReport => ({
    schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
    command: "trace",
    captureValues,
    maxTraceEvents,
    totalEvents: traceBuffer.totalEvents,
    droppedEvents: traceBuffer.droppedEvents,
    events: traceBuffer.query(queryOptions),
  });

  const buildDiagnostics = (): DiagnosticsReport => ({
    schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
    command: "diagnostics",
    diagnostics: recordedDiagnostics.map((d) => ({
      ...d,
      relatedIds: [...d.relatedIds],
      ...(d.location !== undefined ? { location: { ...d.location } } : {}),
      ...(d.details !== undefined ? { details: { ...d.details } } : {}),
    })),
  });

  const buildStatus = (): InspectorStatusReport => ({
    schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
    command: "status",
    connected: isAttached,
    attached: isAttached,
    captureValues,
    maxTraceEvents,
    totalEvents: traceBuffer.totalEvents,
    droppedEvents: traceBuffer.droppedEvents,
    diagnosticCount: recordedDiagnostics.length,
    stats: adapter.getStats(),
  });

  const handleRequest = (request: InspectRequest): InspectResponseData => {
    if (!request || typeof request !== "object" || !isValidCommand(request.cmd)) {
      throw new Error(
        `Unknown inspect command: "${String((request as { cmd?: unknown } | null)?.cmd)}". Expected one of: status, graph, slice, explain, trace, diagnostics.`
      );
    }

    const params = request.params ?? {};

    switch (request.cmd) {
      case "status":
        return buildStatus();

      case "graph":
        return buildGraph({
          includeDisposed: params["includeDisposed"] === true,
        });

      case "slice": {
        const node = params["node"];
        if (typeof node !== "string" || node.trim().length === 0) {
          throw new Error('The "slice" command requires a non-empty string "node" parameter.');
        }
        const rawDir = params["direction"];
        let direction: SliceDirection = "both";
        if (rawDir !== undefined) {
          if (!isValidDirection(rawDir)) {
            throw new Error(
              `Invalid slice direction "${String(rawDir)}". Expected "upstream", "downstream", or "both".`
            );
          }
          direction = rawDir;
        }
        const rawDepth = params["depth"];
        let depth = 3;
        if (rawDepth !== undefined) {
          const parsed = typeof rawDepth === "number" ? rawDepth : Number(rawDepth);
          if (!Number.isFinite(parsed) || parsed < 0) {
            throw new Error(`Invalid slice depth "${String(rawDepth)}". Expected a non-negative integer.`);
          }
          depth = Math.floor(parsed);
        }
        return buildSlice({
          node,
          direction,
          depth,
          includeDisposed: params["includeDisposed"] === true,
        });
      }

      case "explain": {
        const node = params["node"];
        if (typeof node !== "string" || node.trim().length === 0) {
          throw new Error('The "explain" command requires a non-empty string "node" parameter.');
        }
        const rawEvent = params["event"];
        let event: number | undefined;
        if (rawEvent !== undefined && rawEvent !== null) {
          const parsed = typeof rawEvent === "number" ? rawEvent : Number(rawEvent);
          if (!Number.isFinite(parsed) || parsed < 1) {
            throw new Error(`Invalid explain event "${String(rawEvent)}". Expected a positive integer sequence number.`);
          }
          event = Math.floor(parsed);
        }
        return buildExplain({
          node,
          ...(event !== undefined ? { event } : {}),
        });
      }

      case "trace": {
        const rawLimit = params["limit"];
        let limit: number | undefined;
        if (rawLimit !== undefined && rawLimit !== null) {
          const parsed = typeof rawLimit === "number" ? rawLimit : Number(rawLimit);
          if (!Number.isFinite(parsed) || parsed < 0) {
            throw new Error(`Invalid trace limit "${String(rawLimit)}". Expected a non-negative integer.`);
          }
          limit = Math.floor(parsed);
        }
        const rawSince = params["sinceSeq"] ?? params["since"];
        let sinceSeq: number | undefined;
        if (rawSince !== undefined && rawSince !== null) {
          const parsed = typeof rawSince === "number" ? rawSince : Number(rawSince);
          if (!Number.isFinite(parsed) || parsed < 0) {
            throw new Error(`Invalid trace sinceSeq "${String(rawSince)}". Expected a non-negative integer.`);
          }
          sinceSeq = Math.floor(parsed);
        }
        return buildTrace({
          ...(limit !== undefined ? { limit } : {}),
          ...(sinceSeq !== undefined ? { sinceSeq } : {}),
        });
      }

      case "diagnostics":
        return buildDiagnostics();
    }
  };

  const inspector: LoomInspector = {
    schemaVersion: LOOM_INSPECT_SCHEMA_VERSION,
    get attached(): boolean {
      return isAttached;
    },
    captureValues,
    maxTraceEvents,
    status: buildStatus,
    graph: buildGraph,
    slice: buildSlice,
    explain: buildExplain,
    trace: buildTrace,
    diagnostics: buildDiagnostics,
    clearTrace(): void {
      traceBuffer.clear();
      eventMetaMap.clear();
      batchesById.clear();
      activeUnbatchedWave = null;
      pendingAction = null;
    },
    clearDiagnostics(): void {
      recordedDiagnostics.length = 0;
    },
    handleRequest,
    detach(): void {
      if (!isAttached) return;
      isAttached = false;
      unsubscribeDiagnostics();
      detachHooks();
      if (exposeGlobal && globalThis.__LOOM_INSPECT__ === inspector) {
        delete globalThis.__LOOM_INSPECT__;
      }
    },
  };

  if (exposeGlobal) {
    globalThis.__LOOM_INSPECT__ = inspector;
  }

  return inspector;
}

/**
 * Attaches a live `@loom-ui/inspect` inspector to `@loom-ui/core/internal`.
 *
 * Defaults:
 * - `maxTraceEvents`: `500`
 * - `captureValues`: `false` (never stores raw values — only `valueType` tags)
 * - `exposeGlobal`: `true` (exposes `globalThis.__LOOM_INSPECT__`)
 */
export function attachInspector(options?: InspectorOptions): LoomInspector {
  return createInspectorWithAdapter(
    {
      attachHooks(hooks) {
        setDevHooks(hooks);
        return () => {
          if (getDevHooks() === hooks) {
            setDevHooks(null);
          }
        };
      },
      subscribeDiagnostics(listener) {
        return onRuntimeDiagnostic(listener);
      },
      getStats() {
        return getRuntimeStats();
      },
    },
    options
  );
}
