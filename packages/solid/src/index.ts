/**
 * `@loom-ui/solid` — Browser-safe runtime, capability hierarchy, async resource,
 * explicit two-way bindings, and raw HTML opt-in layer for SolidJS 1.9.
 *
 * Contains ZERO Node built-ins, Babel, compiler, or `@loom-ui/inspect` imports.
 */

export {
  LOOM_SCHEMA_VERSION,
  LoomRuntimeError,
  type Bindable,
  type Binding,
  type BindingOptions,
  type Computed,
  type ComputedOptions,
  type DiagnosticPhase,
  type DiagnosticSeverity,
  type DisposeFn,
  type EffectOptions,
  type EqualityFn,
  type LoomCompileCode,
  type LoomDiagnostic,
  type LoomDiagnosticCode,
  type LoomRuntimeCode,
  type LoomSolidCompileCode,
  type Owner,
  type Readable,
  type ReadonlySignal,
  type Resource,
  type ResourceFetcherContext,
  type ResourceOptions,
  type ResourceState,
  type ResourceStatus,
  type RootOptions,
  type SignalOptions,
  type SourceLocation,
  type Writable,
} from "@loom-ui/core";

export {
  batch,
  binding,
  computed,
  createRoot,
  effect,
  fromSolidAccessor,
  fromSolidSignal,
  getOwner,
  isBindable,
  isReadable,
  isWritable,
  onCleanup,
  readonly,
  runWithOwner,
  signal,
  untrack,
  type SolidBindingOptions,
  type SolidComputedOptions,
  type SolidEffectOptions,
  type SolidRootOptions,
  type SolidSignalOptions,
} from "./reactivity.js";

export { resource, type SolidResourceOptions } from "./resource.js";

export {
  applyRawHtml,
  bindChecked,
  bindValue,
  isRawHtmlValue,
  rawHtml,
  type BindValueElement,
  type RawHtmlInput,
  type RawHtmlValue,
} from "./bindings.js";

export type { SolidDevMeta } from "./internal.js";
