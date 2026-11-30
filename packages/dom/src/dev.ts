import { getOwner, onCleanup } from "@loom-ui/core";
import {
  getCurrentBatchId,
  getCurrentEffectId,
  getDevHooks,
  IS_DEV,
  nextRuntimeId,
} from "@loom-ui/core/internal";
import type { DevBindingMeta, DomRuntimeStats } from "./types.js";

let activeListeners = 0;
let activeBindings = 0;

export function getDomRuntimeStats(): DomRuntimeStats {
  return {
    activeListeners,
    activeBindings,
  };
}

export function incActiveListeners(): void {
  activeListeners += 1;
}

export function decActiveListeners(): void {
  activeListeners -= 1;
}

export interface DomBindingHandle {
  readonly id: string | null;
  readonly kind: string;
  readonly meta: DevBindingMeta | undefined;
  readonly ownerId: string | null;
  dispose(): void;
}

export function registerDomBinding(
  bindingKind: string,
  meta?: DevBindingMeta,
  targetId?: string,
  autoCleanup = true
): DomBindingHandle {
  const owner = getOwner();
  const ownerId = owner?.id ?? null;

  activeBindings += 1;

  let bindingId: string | null = null;
  if (IS_DEV) {
    const devHooks = getDevHooks();
    if (devHooks !== null) {
      bindingId = nextRuntimeId("dom");
      if (devHooks.onNodeCreate) {
        devHooks.onNodeCreate({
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
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    activeBindings -= 1;
    if (IS_DEV && bindingId !== null) {
      const devHooks = getDevHooks();
      if (devHooks?.onNodeDispose) {
        devHooks.onNodeDispose(bindingId, "dom");
      }
    }
  };

  if (autoCleanup && owner !== null && !owner.disposed) {
    onCleanup(dispose);
  }

  return {
    id: bindingId,
    kind: bindingKind,
    meta,
    ownerId,
    dispose,
  };
}

export function notifyDomUpdate(
  handle: DomBindingHandle,
  value?: unknown,
  detail?: string
): void {
  if (!IS_DEV || handle.id === null) {
    return;
  }
  const devHooks = getDevHooks();
  if (!devHooks?.onDomUpdate) {
    return;
  }
  devHooks.onDomUpdate({
    bindingId: handle.id,
    bindingKind: handle.kind,
    ...(handle.meta?.compilerId !== undefined ? { compilerId: handle.meta.compilerId } : {}),
    ...(handle.meta?.location !== undefined ? { location: handle.meta.location } : {}),
    ownerId: handle.ownerId,
    effectId: getCurrentEffectId(),
    ...(detail !== undefined ? { detail } : {}),
    ...(value !== undefined ? { value } : {}),
    batchId: getCurrentBatchId(),
  });
}

export function registerDevDomNodeOnly(
  bindingKind: string,
  meta?: DevBindingMeta,
  targetId?: string
): { id: string | null; dispose(): void } {
  if (!IS_DEV) {
    return { id: null, dispose() {} };
  }
  const devHooks = getDevHooks();
  if (devHooks === null) {
    return { id: null, dispose() {} };
  }
  const owner = getOwner();
  const id = nextRuntimeId("dom");
  if (devHooks.onNodeCreate) {
    devHooks.onNodeCreate({
      runtimeId: id,
      kind: "dom",
      bindingKind,
      ownerId: owner?.id ?? null,
      ...(meta?.name !== undefined ? { name: meta.name } : {}),
      ...(meta?.compilerId !== undefined ? { compilerId: meta.compilerId } : {}),
      ...(meta?.location !== undefined ? { location: meta.location } : {}),
      ...(meta?.staticDeps !== undefined ? { staticDeps: meta.staticDeps } : {}),
      ...(targetId !== undefined ? { targetId } : {}),
    });
  }
  let disposed = false;
  return {
    id,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      const hooks = getDevHooks();
      if (hooks?.onNodeDispose) {
        hooks.onNodeDispose(id, "dom");
      }
    },
  };
}
