import { setDevDiagnosticSink, type LoomDiagnostic, type SourceLocation } from "./diagnostics.js";

declare const __LOOM_DEV__: boolean | undefined;

export const IS_DEV: boolean =
  typeof __LOOM_DEV__ !== "undefined" ? Boolean(__LOOM_DEV__) : true;

export type DevNodeKind =
  | "owner"
  | "signal"
  | "computed"
  | "effect"
  | "binding"
  | "resource"
  | "dom";

export type RuntimeIdPrefix = "own" | "sig" | "comp" | "eff" | "bind" | "res" | "dom";

export interface DevNodeMeta {
  readonly runtimeId: string;
  readonly kind: DevNodeKind;
  readonly name?: string;
  readonly compilerId?: string;
  readonly location?: SourceLocation;
  readonly ownerId?: string | null;
  readonly staticDeps?: readonly string[];
  readonly targetId?: string;
  readonly bindingKind?: string;
}

export interface SignalWriteEvent {
  readonly signalId: string;
  readonly changed: boolean;
  readonly prevValue: unknown;
  readonly nextValue: unknown;
  readonly batchId: number | null;
}

export interface ComputedEvalEndEvent {
  readonly computedId: string;
  readonly changed: boolean;
  readonly earlyCutoff: boolean;
  readonly prevValue: unknown;
  readonly nextValue: unknown;
  readonly error?: unknown;
  readonly batchId: number | null;
}

export interface EffectRunEndEvent {
  readonly effectId: string;
  readonly runCount: number;
  readonly error?: unknown;
  readonly batchId: number | null;
}

export interface ResourceStateEvent {
  readonly resourceId: string;
  readonly status: "idle" | "pending" | "success" | "error";
  readonly requestId: number;
  readonly hasData: boolean;
  readonly hasError: boolean;
  readonly data?: unknown;
  readonly error?: unknown;
}

export interface DomUpdateEvent {
  readonly bindingId: string;
  readonly bindingKind: string;
  readonly compilerId?: string;
  readonly location?: SourceLocation;
  readonly ownerId?: string | null;
  readonly effectId?: string | null;
  readonly detail?: string;
  readonly value?: unknown;
  readonly batchId: number | null;
}

export interface ActionInfo {
  readonly name: string;
  readonly bindingId?: string;
  readonly compilerId?: string;
  readonly location?: SourceLocation;
  readonly eventName?: string;
}

export interface ActionEvent extends ActionInfo {
  readonly batchId: number | null;
}

export interface LoomDevHooks {
  onNodeCreate?(meta: DevNodeMeta): void;
  onNodeDispose?(runtimeId: string, kind: DevNodeKind): void;
  onDepsUpdate?(
    observerId: string,
    depIds: readonly string[],
    addedIds: readonly string[],
    removedIds: readonly string[]
  ): void;
  onBatchStart?(batchId: number, depth: number, origin?: string): void;
  onBatchEnd?(batchId: number, depth: number, error?: unknown): void;
  onSignalWrite?(info: SignalWriteEvent): void;
  onComputedEvalStart?(computedId: string, batchId: number | null): void;
  onComputedEvalEnd?(info: ComputedEvalEndEvent): void;
  onEffectRunStart?(effectId: string, runCount: number, batchId: number | null): void;
  onEffectRunEnd?(info: EffectRunEndEvent): void;
  onResourceState?(info: ResourceStateEvent): void;
  onDomUpdate?(info: DomUpdateEvent): void;
  onAction?(info: ActionEvent): void;
  onDiagnostic?(diagnostic: LoomDiagnostic): void;
}

export interface RuntimeStats {
  activeOwners: number;
  activeSignals: number;
  activeComputeds: number;
  activeEffects: number;
  activeSubscriptions: number;
  activeResources: number;
}

export const RUNTIME_ID_SYMBOL = Symbol.for("loom.runtimeId");

let runtimeIdSeq = 0;
let activeDevHooks: LoomDevHooks | null = null;

export const stats: RuntimeStats = {
  activeOwners: 0,
  activeSignals: 0,
  activeComputeds: 0,
  activeEffects: 0,
  activeSubscriptions: 0,
  activeResources: 0,
};

export function nextRuntimeId(prefix: RuntimeIdPrefix): string {
  runtimeIdSeq += 1;
  return `${prefix}#${runtimeIdSeq}`;
}

export function setDevHooks(hooks: LoomDevHooks | null): void {
  if (!IS_DEV) {
    activeDevHooks = null;
    setDevDiagnosticSink(null);
    return;
  }
  activeDevHooks = hooks;
  setDevDiagnosticSink(hooks?.onDiagnostic ? (d) => hooks.onDiagnostic?.(d) : null);
}

export function getDevHooks(): LoomDevHooks | null {
  return IS_DEV ? activeDevHooks : null;
}

export function getRuntimeStats(): RuntimeStats {
  return {
    activeOwners: stats.activeOwners,
    activeSignals: stats.activeSignals,
    activeComputeds: stats.activeComputeds,
    activeEffects: stats.activeEffects,
    activeSubscriptions: stats.activeSubscriptions,
    activeResources: stats.activeResources,
  };
}

export function getNodeRuntimeId(node: unknown): string | undefined {
  if (node === null || typeof node !== "object") {
    return undefined;
  }
  const tagged = (node as Record<symbol, unknown>)[RUNTIME_ID_SYMBOL];
  if (typeof tagged === "string") {
    return tagged;
  }
  const idProp = (node as { id?: unknown }).id;
  return typeof idProp === "string" ? idProp : undefined;
}
