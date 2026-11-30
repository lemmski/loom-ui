import { getDevHooks, nextRuntimeId, RUNTIME_ID_SYMBOL, stats } from "./dev.js";
import { createDiagnostic, emitRuntimeDiagnostic } from "./diagnostics.js";
import {
  batch,
  computed,
  createInternalSignal,
  effect,
  getOwner,
  onCleanup,
  readonly,
  setInternalSignal,
  untrack,
} from "./graph.js";
import type {
  Resource,
  ResourceFetcherContext,
  ResourceOptions,
  ResourceState,
} from "./types.js";

export function resource<TSource, TData>(
  source: () => TSource | null | undefined | false,
  fetcher: (source: TSource, ctx: ResourceFetcherContext) => Promise<TData>,
  options?: ResourceOptions<TData>
): Resource<TData> {
  const owner = getOwner();
  const resId = nextRuntimeId("res");
  const name = options?.name;
  const retainPreviousData = options?.retainPreviousData ?? true;
  const hasInitialData = options?.initialData !== undefined;

  let prevData: TData | undefined = options?.initialData;
  let hasPrevData = hasInitialData;
  let version = 0;
  let disposed = false;
  let controller: AbortController | null = null;
  let isFirstSourceRun = true;

  const initialState: ResourceState<TData> = hasInitialData
    ? { status: "success", data: options.initialData as TData, error: undefined }
    : { status: "idle", data: undefined, error: undefined };

  const stateSig = createInternalSignal<ResourceState<TData>>(initialState, {
    ...(name !== undefined ? { name: `${name}:state` } : {}),
  });
  const requestIdSig = createInternalSignal<number>(0, {
    ...(name !== undefined ? { name: `${name}:requestId` } : {}),
  });

  const statusComp = computed(() => stateSig.get().status, {
    ...(name !== undefined ? { name: `${name}:status` } : {}),
  });
  const dataComp = computed(() => stateSig.get().data, {
    ...(name !== undefined ? { name: `${name}:data` } : {}),
  });
  const errorComp = computed(() => stateSig.get().error, {
    ...(name !== undefined ? { name: `${name}:error` } : {}),
  });
  const loadingComp = computed(() => stateSig.get().status === "pending", {
    ...(name !== undefined ? { name: `${name}:loading` } : {}),
  });

  const emitResourceDev = (nextState: ResourceState<TData>, reqId: number): void => {
    const devHooks = getDevHooks();
    if (devHooks?.onResourceState) {
      devHooks.onResourceState({
        resourceId: resId,
        status: nextState.status,
        requestId: reqId,
        hasData: nextState.data !== undefined,
        hasError: nextState.error !== undefined,
        data: nextState.data,
        error: nextState.error,
      });
    }
  };

  if (owner !== null && owner.disposed) {
    emitRuntimeDiagnostic(
      createDiagnostic(
        "LOOM_RUNTIME_DISPOSED_OWNER",
        "warning",
        "runtime",
        `Cannot create resource under already-disposed owner ${owner.id}.`,
        "Guard async code with owner.disposed before creating resources.",
        { relatedIds: [owner.id, resId] }
      )
    );
    disposed = true;
    const deadHandle: Resource<TData> = {
      state: readonly(stateSig),
      status: statusComp,
      data: dataComp,
      error: errorComp,
      loading: loadingComp,
      requestId: readonly(requestIdSig),
      refetch() {},
      abort() {},
      dispose() {},
    };
    Object.defineProperty(deadHandle, RUNTIME_ID_SYMBOL, {
      value: resId,
      enumerable: false,
    });
    return deadHandle;
  }

  stats.activeResources += 1;

  const devHooks = getDevHooks();
  if (devHooks?.onNodeCreate) {
    devHooks.onNodeCreate({
      runtimeId: resId,
      kind: "resource",
      ...(name !== undefined ? { name } : {}),
      ownerId: owner?.id ?? null,
    });
  }

  const memoSource = computed(source, {
    ...(name !== undefined ? { name: `${name}:source` } : {}),
  });

  const cancelInFlight = (): void => {
    if (controller !== null) {
      const currentController = controller;
      controller = null;
      currentController.abort();
    }
  };

  const startFetch = (srcValue: TSource): void => {
    if (disposed) return;

    cancelInFlight();
    const myController = new AbortController();
    controller = myController;
    version += 1;
    const myVersion = version;

    const pendingState: ResourceState<TData> = {
      status: "pending",
      data: retainPreviousData && hasPrevData ? prevData : undefined,
      error: undefined,
    };
    setInternalSignal(requestIdSig, myVersion);
    setInternalSignal(stateSig, pendingState);
    emitResourceDev(pendingState, myVersion);

    let promise: Promise<TData>;
    try {
      promise = untrack(() =>
        fetcher(srcValue, {
          signal: myController.signal,
          requestId: myVersion,
        })
      );
    } catch (syncError) {
      if (disposed || myVersion !== version) {
        return;
      }
      if (controller === myController) {
        controller = null;
      }
      const errState: ResourceState<TData> = {
        status: "error",
        data: retainPreviousData && hasPrevData ? prevData : undefined,
        error: syncError,
      };
      setInternalSignal(stateSig, errState);
      emitResourceDev(errState, myVersion);
      return;
    }

    promise.then(
      (result) => {
        if (disposed || myVersion !== version) {
          return;
        }
        if (controller === myController) {
          controller = null;
        }
        prevData = result;
        hasPrevData = true;
        const successState: ResourceState<TData> = {
          status: "success",
          data: result,
          error: undefined,
        };
        batch(() => {
          if (disposed || myVersion !== version) {
            return;
          }
          setInternalSignal(stateSig, successState);
          emitResourceDev(successState, myVersion);
        });
      },
      (err: unknown) => {
        if (disposed || myVersion !== version) {
          return;
        }
        if (controller === myController) {
          controller = null;
        }
        const errState: ResourceState<TData> = {
          status: "error",
          data: retainPreviousData && hasPrevData ? prevData : undefined,
          error: err,
        };
        batch(() => {
          if (disposed || myVersion !== version) {
            return;
          }
          setInternalSignal(stateSig, errState);
          emitResourceDev(errState, myVersion);
        });
      }
    );
  };

  const stopEffect = effect(
    () => {
      const current = memoSource.get();
      const first = isFirstSourceRun;
      isFirstSourceRun = false;

      if (current === null || current === undefined || current === false) {
        if (first) {
          return;
        }
        cancelInFlight();
        version += 1;
        const idleState: ResourceState<TData> = {
          status: "idle",
          data: undefined,
          error: undefined,
        };
        setInternalSignal(stateSig, idleState);
        emitResourceDev(idleState, version);
        return;
      }

      startFetch(current);
    },
    { ...(name !== undefined ? { name: `${name}:watch` } : {}) }
  );

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    version += 1;
    cancelInFlight();
    stopEffect();
    stats.activeResources -= 1;

    const hooks = getDevHooks();
    if (hooks?.onNodeDispose) {
      hooks.onNodeDispose(resId, "resource");
    }
  };

  if (owner !== null) {
    onCleanup(dispose);
  }

  const handle: Resource<TData> = {
    state: readonly(stateSig),
    status: statusComp,
    data: dataComp,
    error: errorComp,
    loading: loadingComp,
    requestId: readonly(requestIdSig),
    refetch(): void {
      if (disposed) return;
      const current = untrack(source);
      if (current === null || current === undefined || current === false) {
        return;
      }
      batch(() => {
        startFetch(current);
      });
    },
    abort(): void {
      if (disposed) return;
      cancelInFlight();
      version += 1;
      if (stateSig.peek().status === "pending") {
        const idleState: ResourceState<TData> = {
          status: "idle",
          data: undefined,
          error: undefined,
        };
        batch(() => {
          setInternalSignal(stateSig, idleState);
          emitResourceDev(idleState, version);
        });
      }
    },
    dispose,
  };

  Object.defineProperty(handle, RUNTIME_ID_SYMBOL, {
    value: resId,
    enumerable: false,
  });

  return handle;
}
