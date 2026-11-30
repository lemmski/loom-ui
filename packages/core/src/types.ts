export type DisposeFn = () => void;
export type EqualityFn<T> = (prev: T, next: T) => boolean;

export interface Owner {
  readonly id: string;
  readonly disposed: boolean;
  readonly depth: number;
}

export interface Readable<T> {
  get(): T;
  peek(): T;
}

export interface ReadonlySignal<T> extends Readable<T> {
  readonly set?: never;
  readonly update?: never;
}

export interface Writable<T> extends Readable<T> {
  set(next: T): void;
  update(fn: (prev: T) => T): void;
}

export interface Binding<T> extends Writable<T> {
  readonly kind: "binding";
}

export type Bindable<T> = Writable<T> | Binding<T>;
export type Computed<T> = ReadonlySignal<T>;

export interface SignalOptions<T> {
  equals?: EqualityFn<T>;
  name?: string;
}

export interface ComputedOptions<T> {
  equals?: EqualityFn<T>;
  name?: string;
}

export interface EffectOptions {
  name?: string;
}

export interface RootOptions {
  name?: string;
}

export interface BindingOptions<T> {
  get: () => T;
  set: (next: T) => void;
  peek?: () => T;
  name?: string;
}

export type ResourceStatus = "idle" | "pending" | "success" | "error";

export type ResourceState<T> =
  | { readonly status: "idle"; readonly data: undefined; readonly error: undefined }
  | { readonly status: "pending"; readonly data: T | undefined; readonly error: undefined }
  | { readonly status: "success"; readonly data: T; readonly error: undefined }
  | { readonly status: "error"; readonly data: T | undefined; readonly error: unknown };

export interface ResourceFetcherContext {
  readonly signal: AbortSignal;
  readonly requestId: number;
}

export interface ResourceOptions<T> {
  retainPreviousData?: boolean;
  initialData?: T;
  name?: string;
}

export interface Resource<T> {
  readonly state: Readable<ResourceState<T>>;
  readonly status: Readable<ResourceStatus>;
  readonly data: Readable<T | undefined>;
  readonly error: Readable<unknown>;
  readonly loading: Readable<boolean>;
  readonly requestId: Readable<number>;
  refetch(): void;
  abort(): void;
  dispose(): void;
}

export function isReadable(value: unknown): value is Readable<unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as { get?: unknown }).get === "function" &&
    typeof (value as { peek?: unknown }).peek === "function"
  );
}

export function isWritable(value: unknown): value is Writable<unknown> {
  return (
    isReadable(value) &&
    typeof (value as { set?: unknown }).set === "function" &&
    typeof (value as { update?: unknown }).update === "function"
  );
}

export function isBindable(value: unknown): value is Bindable<unknown> {
  return isWritable(value);
}
