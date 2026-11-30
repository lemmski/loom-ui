import {
  binding,
  computed,
  readonly,
  signal,
  type Bindable,
  type Computed,
  type Readable,
  type ReadonlySignal,
  type Writable,
} from "@loom-ui/core";
import {
  ErrorBoundary,
  For,
  Fragment,
  rawHtml,
  Show,
  type LoomNode,
} from "../src/index.js";

interface User {
  id: number;
  name: string;
}

interface RowItem {
  id: string;
  label: string;
}

// This file is typechecked by `tsc --noEmit` under strict TypeScript 6.0.3 with
// `"jsx": "preserve"` and `"jsxImportSource": "@loom-ui/dom"`.
export function validJsxUsage(): LoomNode {
  const nameSig: Writable<string> = signal("Ada");
  const checkedSig: Writable<boolean> = signal(true);
  const customBinding: Bindable<string> = binding({
    get: () => nameSig.get(),
    set: (v) => nameSig.set(v),
  });
  const userSig: Writable<User | null> = signal<User | null>({ id: 1, name: "Ada" });
  const itemsSig: Writable<RowItem[]> = signal<RowItem[]>([{ id: "1", label: "One" }]);

  return (
    <div
      id="root"
      class="container"
      classList={{ active: checkedSig.get(), hidden: false }}
      style={{
        color: "red",
        opacity: 0.9,
        "--accent": "#3366ff",
        "font-size": "14px",
      }}
      aria-label="Profile"
      data-testid="profile-root"
      prop:tabIndex={0}
      attr:data-custom="ok"
      on:custom-ping={(e) => {
        void e.type;
      }}
      onClick={(e) => {
        const el: HTMLDivElement = e.currentTarget;
        void el;
      }}
      ref={(el: HTMLDivElement) => {
        void el;
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
        }}
      >
        <label htmlFor="name-input">Name</label>
        <input
          id="name-input"
          type="text"
          bindValue={nameSig}
          ref={(el: HTMLInputElement) => {
            void el.value;
          }}
        />
        <input type="text" bindValue={customBinding} />
        <input type="checkbox" bindChecked={checkedSig} />
        <textarea bindValue={nameSig} rows={4} />
        <select bindValue={nameSig}>
          <option value="Ada">Ada</option>
        </select>
      </form>

      <div rawHtml={rawHtml("<strong>Safe</strong>")} />

      <svg viewBox="0 0 24 24" class="icon">
        <circle cx={12} cy={12} r={10} fill="currentColor" stroke-width={2} />
      </svg>

      <Show when={userSig} fallback={<p>None</p>}>
        {(u: Readable<User>) => <span>{u.get().name}</span>}
      </Show>

      <Show when={userSig.get()} fallback={<p>None</p>}>
        {(u) => {
          const narrowed: User = u.get();
          return <span>{narrowed.name}</span>;
        }}
      </Show>

      <For each={itemsSig} key={(item) => item.id} fallback={<p>Empty</p>}>
        {(item, index) => {
          const row: RowItem = item.get();
          const idx: number = index.get();
          return (
            <div data-idx={idx}>
              {row.id}: {row.label}
            </div>
          );
        }}
      </For>

      <ErrorBoundary fallback={(err, reset) => <button onClick={reset}>{String(err)}</button>}>
        <Fragment>
          <>
            <span>child 1</span>
            <span>child 2</span>
          </>
        </Fragment>
      </ErrorBoundary>
    </div>
  );
}

export function invalidJsxRejectedAtCompileTime(): LoomNode[] {
  const strSig: Writable<string> = signal("hello");
  const numSig: Writable<number> = signal(42);
  const boolSig: Writable<boolean> = signal(false);
  const roStr: ReadonlySignal<string> = readonly(strSig);
  const compStr: Computed<string> = computed(() => strSig.get().toUpperCase());
  const roBool: ReadonlySignal<boolean> = readonly(boolSig);
  const compBool: Computed<boolean> = computed(() => !boolSig.get());

  return [
    // Forbidden raw HTML sinks
    // @ts-expect-error innerHTML is forbidden on Loom intrinsic elements
    <div innerHTML="<b>no</b>" />,
    // @ts-expect-error outerHTML is forbidden on Loom intrinsic elements
    <div outerHTML="<b>no</b>" />,
    // @ts-expect-error dangerouslySetInnerHTML is forbidden on Loom intrinsic elements
    <div dangerouslySetInnerHTML={{ __html: "<b>no</b>" }} />,
    // @ts-expect-error rawHtml rejects plain strings (must use rawHtml(...))
    <div rawHtml="<b>plain</b>" />,

    // Two-way bindings on disallowed element tags
    // @ts-expect-error bindValue is only allowed on input, textarea, select
    <div bindValue={strSig} />,
    // @ts-expect-error bindChecked is only allowed on input
    <div bindChecked={boolSig} />,
    // @ts-expect-error bindChecked is not allowed on textarea
    <textarea bindChecked={boolSig} />,
    // @ts-expect-error bindChecked is not allowed on select
    <select bindChecked={boolSig} />,

    // Read-only / non-writable targets rejected on bindValue & bindChecked
    // @ts-expect-error ReadonlySignal<string> is not assignable to Bindable<string>
    <input bindValue={roStr} />,
    // @ts-expect-error Computed<string> is not assignable to Bindable<string>
    <input bindValue={compStr} />,
    // @ts-expect-error Writable<number> is not assignable to Bindable<string>
    <input bindValue={numSig} />,
    // @ts-expect-error ReadonlySignal<string> is not assignable to Bindable<string>
    <textarea bindValue={roStr} />,
    // @ts-expect-error Computed<string> is not assignable to Bindable<string>
    <select bindValue={compStr} />,
    // @ts-expect-error ReadonlySignal<boolean> is not assignable to Bindable<boolean>
    <input type="checkbox" bindChecked={roBool} />,
    // @ts-expect-error Computed<boolean> is not assignable to Bindable<boolean>
    <input type="checkbox" bindChecked={compBool} />,
    // @ts-expect-error Writable<string> is not assignable to Bindable<boolean>
    <input type="checkbox" bindChecked={strSig} />,
  ];
}
