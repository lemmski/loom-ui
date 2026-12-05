import type {
  Resource,
  ResourceFetcherContext,
  ResourceOptions,
  ResourceState,
} from "@loom-ui/core";
import {
  adjustSolidStats,
  createDiagnostic,
  emitSolidDiagnostic,
  getSolidDevHooks,
  IS_SOLID_DEV,
  nextRuntimeId,
  runWithSolidInternalWrite,
  RUNTIME_ID_SYMBOL,
  type SolidDevMeta,
} from "./internal.js";
import {
  batch,
  computed,
  effect,
  getOwner,
  onCleanup,
  readonly,
  signal,
  untrack,
} from "./reactivity.js";

export interface SolidResourceOptions<T> extends ResourceOptions<T>, SolidDevMeta {}

export function resource<TSource, TData>(
  source: () => TSource | null | undefined | false,
  fetcher: (source: TSource, ctx: ResourceFetcherContext) => Promise<TData>,
  options?: SolidResourceOptions<TData>
): Resource<TData> {
  const owner = getOwner();
  const resId = nextRuntimeId("res");
  const name = options?.name;
  const labelPrefix = name ?? resId;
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

  const stateSig = signal<ResourceState<TData>>(initialState, {
    name: `${labelPrefix}:state`,
  });
  const requestIdSig = signal<number>(0, {
    name: `${labelPrefix}:requestId`,
  });

  const statusComp = computed(() => stateSig.get().status, {
    name: `${labelPrefix}:status`,
  });
  const dataComp = computed(() => stateSig.get().data, {
    name: `${labelPrefix}:data`,
  });
  const errorComp = computed(() => stateSig.get().error, {
    name: `${labelPrefix}:error`,
  });
  const loadingComp = computed(() => stateSig.get().status === "pending", {
    name: `${labelPrefix}:loading`,
  });

  const emitResourceDev = (nextState: ResourceState<TData>, reqId: number): void => {
    if (!IS_SOLID_DEV) {
      return;
    }
    const hooks = getSolidDevHooks();
    if (hooks?.onResourceState) {
      hooks.onResourceState({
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
    emitSolidDiagnostic(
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

  adjustSolidStats("activeResources", 1);

  if (IS_SOLID_DEV) {
    const hooks = getSolidDevHooks();
    if (hooks?.onNodeCreate) {
      hooks.onNodeCreate({
        runtimeId: resId,
        kind: "resource",
        ownerId: owner?.id ?? null,
        ...(name !== undefined ? { name } : {}),
        ...(options?.compilerId !== undefined ? { compilerId: options.compilerId } : {}),
        ...(options?.location !== undefined ? { location: options.location } : {}),
        ...(options?.staticDeps !== undefined ? { staticDeps: options.staticDeps } : {}),
      });
    }
  }

  const memoSource = computed(source, {
    name: `${labelPrefix}:source`,
  });

  const cancelInFlight = (): void => {
    if (controller !== null) {
      const currentController = controller;
      controller = null;
      currentController.abort();
    }
  };

  const setInternalState = (nextState: ResourceState<TData>, nextReqId?: number): void => {
    runWithSolidInternalWrite(() => {
      if (nextReqId !== undefined) {
        requestIdSig.set(nextReqId);
      }
      stateSig.set(nextState);
    });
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
    setInternalState(pendingState, myVersion);
    emitResourceDev(pendingState, myVersion);

    let promise: Promise<TData>;
    try {
      // User fetcher never inherits internal-write privilege.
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
      setInternalState(errState);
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
          setInternalState(successState);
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
          setInternalState(errState);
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
        setInternalState(idleState);
        emitResourceDev(idleState, version);
        return;
      }

      startFetch(current);
    },
    { name: `${labelPrefix}:watch` }
  );

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    version += 1;
    cancelInFlight();
    stopEffect();
    adjustSolidStats("activeResources", -1);

    if (IS_SOLID_DEV) {
      const hooks = getSolidDevHooks();
      hooks?.onNodeDispose?.(resId, "resource");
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
          setInternalState(idleState);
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
