import { describe, expect, it } from "vitest";
import { LOOM_SCHEMA_VERSION } from "@loom-ui/core";
import { analyzeSolidSource, formatSolidDiagnostic } from "../src/analyzer.js";

function expectDiagnostic(
  source: string,
  expectedCode: string,
  expectedSeverity: "error" | "warning" = "error",
  options?: { filename?: string; instrument?: boolean }
) {
  const filename = options?.filename ?? "src/Test.tsx";
  const result = analyzeSolidSource(source, {
    filename,
    instrument: options?.instrument ?? false,
  });
  const matching = result.diagnostics.filter((d) => d.code === expectedCode);
  expect(matching.length).toBeGreaterThanOrEqual(1);
  const diag = matching[0]!;
  expect(diag.schemaVersion).toBe(LOOM_SCHEMA_VERSION);
  expect(diag.phase).toBe("compile");
  expect(diag.severity).toBe(expectedSeverity);
  expect(diag.message.length).toBeGreaterThan(0);
  expect(diag.suggestion.length).toBeGreaterThan(0);
  expect(Array.isArray(diag.relatedIds)).toBe(true);
  expect(diag.location).toBeDefined();
  expect(diag.location!.file).toBe(filename);
  expect(diag.location!.line).toBeGreaterThanOrEqual(1);
  expect(diag.location!.column).toBeGreaterThanOrEqual(1);
  return { result, diag };
}

describe("@loom-ui/solid/analyzer — all 10 LOOM_SOLID_* diagnostics & dev instrumentation", () => {
  it("1. LOOM_SOLID_PARSE_ERROR reports exact 1-based line/column without throwing", () => {
    const source = `export function Broken() {\n  return <div class= >;\n}`;
    const { result, diag } = expectDiagnostic(source, "LOOM_SOLID_PARSE_ERROR", "error");
    expect(diag.location?.line).toBe(2);
    expect(diag.location?.column).toBeGreaterThan(10);
    expect(result.code).toBe(source);
    expect(result.map).toBeNull();
    expect(result.bindings).toEqual([]);
    expect(formatSolidDiagnostic(diag)).toContain("LOOM_SOLID_PARSE_ERROR");
  });

  it("2. LOOM_SOLID_DESTRUCTURED_PROPS flags plain Solid props but ALLOWS Loom capability handles & callbacks", () => {
    // Parameter destructuring of ordinary reactive props -> WARN
    const paramPlain = `
      interface CardProps {
        title: string;
        count: number;
      }
      export function Card({ title }: CardProps) {
        return <h2>{title}</h2>;
      }
    `;
    const { diag: d1 } = expectDiagnostic(paramPlain, "LOOM_SOLID_DESTRUCTURED_PROPS", "warning");
    expect(d1.message).toContain("title");
    expect(d1.relatedIds).toContain("Card");

    // Top-level `const { title } = props` inside PascalCase component -> WARN
    const bodyDestruct = `
      type PanelProps = { title: string; active: boolean };
      export function Panel(props: PanelProps) {
        const { title } = props;
        return <section>{title}</section>;
      }
    `;
    expectDiagnostic(bodyDestruct, "LOOM_SOLID_DESTRUCTURED_PROPS", "warning");

    // Untyped parameter destructuring -> WARN
    const untyped = `
      export const Badge = ({ label }) => <span>{label}</span>;
    `;
    expectDiagnostic(untyped, "LOOM_SOLID_DESTRUCTURED_PROPS", "warning");

    // Rest destructuring breaks Solid proxy reactivity -> WARN suggesting splitProps
    const restProps = `
      interface BoxProps { id: string; onClick: () => void }
      export function Box({ onClick, ...rest }: BoxProps) {
        return <div onClick={onClick}>{rest.id}</div>;
      }
    `;
    const { diag: restDiag } = expectDiagnostic(
      restProps,
      "LOOM_SOLID_DESTRUCTURED_PROPS",
      "warning"
    );
    expect(restDiag.suggestion).toContain("splitProps");

    // Mixed props: only plain prop warned, capability handles and callbacks ignored
    const mixed = `
      import type { Readable, Writable } from "@loom-ui/solid";
      interface MixedProps {
        count: Readable<number>;
        draft: Writable<string>;
        onSave: () => void;
        label: string;
      }
      export function MixedCard({ count, draft, onSave, label }: MixedProps) {
        return <div onClick={onSave}>{label}: {count.get()} ({draft.get()})</div>;
      }
    `;
    const mixedRes = analyzeSolidSource(mixed, { filename: "src/Mixed.tsx" });
    const mixedWarns = mixedRes.diagnostics.filter((d) => d.code === "LOOM_SOLID_DESTRUCTURED_PROPS");
    expect(mixedWarns).toHaveLength(1);
    expect(mixedWarns[0]!.message).toContain("label");
    expect(mixedWarns[0]!.message).not.toContain("count");
    expect(mixedWarns[0]!.message).not.toContain("draft");
    expect(mixedWarns[0]!.message).not.toContain("onSave");

    // ALLOWED: Explicit Loom capability handles + callbacks (inline, interface, extends, type alias, Component<Props>, body destructuring)
    const allowedCapabilities = `
      import type { Component } from "solid-js";
      import type {
        Readable,
        ReadonlySignal,
        Writable,
        Binding,
        Bindable,
        Computed,
      } from "@loom-ui/solid";

      type SaveCallback = (val: string) => void;
      interface BaseHandles {
        count: Readable<number>;
        total: ReadonlySignal<number>;
        doubled: Computed<number>;
      }
      interface FormCardProps extends BaseHandles {
        name: Writable<string>;
        email: Binding<string>;
        bio: Bindable<string>;
        onSave?: SaveCallback;
        onCancel(): void;
      }

      export function FormCard({ count, total, doubled, name, email, bio, onSave, onCancel }: FormCardProps) {
        return (
          <div onClick={onCancel}>
            <span>{count.get()} / {total.get()} / {doubled.get()}</span>
            <input use:bindValue={name} />
            <input use:bindValue={email} />
            <input use:bindValue={bio} />
            <button onClick={() => onSave?.(name.get())}>Save</button>
          </div>
        );
      }

      export const InlineCard = ({
        count,
        onReset,
      }: {
        count: Readable<number>;
        onReset: () => void;
      }) => <button onClick={onReset}>{count.get()}</button>;

      export const TypedComponent: Component<FormCardProps> = ({ count, name }) => (
        <div>{count.get()} {name.get()}</div>
      );

      export function BodyHandleDestruct(props: FormCardProps) {
        const { count, onSave } = props;
        return <button onClick={() => onSave?.("x")}>{count.get()}</button>;
      }

      // Non-component lowercase helper destructuring plain object -> allowed
      function formatLabel({ title }: { title: string }) {
        return title.toUpperCase();
      }
      void formatLabel;
    `;
    const allowedRes = analyzeSolidSource(allowedCapabilities, {
      filename: "src/Allowed.tsx",
    });
    expect(allowedRes.diagnostics).toEqual([]);
  });

  it("3. LOOM_SOLID_TOP_LEVEL_READ flags direct count() and count.get() at component top level", () => {
    const badSolidGetter = `
      import { createSignal, createMemo } from "solid-js";
      export function Counter() {
        const [count, setCount] = createSignal(0);
        const doubled = createMemo(() => count() * 2);
        const snap1 = count();
        const snap2 = doubled();
        return <button onClick={() => setCount(c => c + 1)}>{snap1} {snap2}</button>;
      }
    `;
    const res1 = analyzeSolidSource(badSolidGetter, { filename: "src/Counter.tsx" });
    const topReads1 = res1.diagnostics.filter((d) => d.code === "LOOM_SOLID_TOP_LEVEL_READ");
    expect(topReads1).toHaveLength(2);
    expect(topReads1[0]!.message).toContain("count()");
    expect(topReads1[1]!.message).toContain("doubled()");

    const badLoomGet = `
      import { signal } from "@loom-ui/solid";
      export function Counter() {
        const count = signal(0);
        const snap = count.get();
        return <div>{snap}</div>;
      }
    `;
    const { diag } = expectDiagnostic(badLoomGet, "LOOM_SOLID_TOP_LEVEL_READ", "warning");
    expect(diag.message).toContain("count.get()");
    expect(diag.suggestion).toContain(".peek()");

    // Allowed reads: JSX, createMemo, computed, createEffect, createRenderEffect, effect, resource, callbacks, untrack, peek, Map.get(key)
    const clean = `
      import { createSignal, createMemo, createEffect, createRenderEffect, untrack } from "solid-js";
      import { signal, computed, effect, resource } from "@loom-ui/solid";

      export function CleanCounter(props: { map: Map<string, string> }) {
        const [count, setCount] = createSignal(0);
        const loomCount = signal(1);

        const initialSolid = untrack(() => count());
        const initialLoom = loomCount.peek();
        const fromMap = props.map.get("a");

        const m = createMemo(() => count() + loomCount.get());
        const c = computed(() => count() * 2);
        createEffect(() => {
          void count();
        });
        createRenderEffect(() => {
          void m();
        });
        effect(() => {
          void c.get();
        });
        const res = resource(
          () => count(),
          async (n) => n
        );
        const handleClick = () => {
          setCount(count() + 1);
          loomCount.set(loomCount.get() + 1);
        };

        return (
          <button onClick={handleClick}>
            {initialSolid} {initialLoom} {fromMap} {count()} {m()} {c.get()} {res.status.get()}
          </button>
        );
      }
    `;
    const cleanRes = analyzeSolidSource(clean, { filename: "src/CleanCounter.tsx" });
    expect(cleanRes.diagnostics).toEqual([]);
  });

  it("4. LOOM_SOLID_RAW_HTML_FORBIDDEN flags innerHTML, outerHTML, dangerouslySetInnerHTML, prop:/attr: forms", () => {
    const badCases = [
      `export const A = () => <div innerHTML={"<b>x</b>"} />;`,
      `export const B = () => <div outerHTML={"<b>x</b>"} />;`,
      `export const C = () => <div dangerouslySetInnerHTML={{ __html: "<b>x</b>" }} />;`,
      `export const D = () => <div prop:innerHTML={"<b>x</b>"} />;`,
      `export const E = () => <div attr:outerHTML={"<b>x</b>"} />;`,
    ];
    for (const src of badCases) {
      const { diag } = expectDiagnostic(src, "LOOM_SOLID_RAW_HTML_FORBIDDEN", "error");
      expect(diag.suggestion).toContain("rawHtml");
      expect(diag.suggestion).toContain("applyRawHtml");
    }

    const allowed = `
      import { rawHtml, applyRawHtml } from "@loom-ui/solid";
      export const Safe = () => <div use:applyRawHtml={rawHtml("<b>ok</b>")} />;
    `;
    expect(analyzeSolidSource(allowed, { filename: "src/Safe.tsx" }).diagnostics).toEqual([]);
  });

  it("5. LOOM_SOLID_ARRAY_MAP_IN_JSX warns on .map(...) returning JSX inside JSX containers, ignores non-JSX .map", () => {
    const badExprBody = `
      import { createSignal } from "solid-js";
      export function List() {
        const [items] = createSignal(["a", "b"]);
        return <ul>{items().map((item) => <li>{item}</li>)}</ul>;
      }
    `;
    const { diag } = expectDiagnostic(badExprBody, "LOOM_SOLID_ARRAY_MAP_IN_JSX", "warning");
    expect(diag.suggestion).toContain("<For");
    expect(diag.suggestion).toContain("<Index");

    const badBlockBody = `
      export function List(props: { items: string[] }) {
        return <ul>{props.items.map(function (x) { return <li>{x}</li>; })}</ul>;
      }
    `;
    expectDiagnostic(badBlockBody, "LOOM_SOLID_ARRAY_MAP_IN_JSX", "warning");

    // Non-JSX .map (e.g. transforming strings) and Solid <For>/<Index> MUST NOT warn
    const allowed = `
      import { For, Index, createSignal } from "solid-js";
      export function GoodList() {
        const [items] = createSignal(["a", "b"]);
        return (
          <div class={items().map((s) => s.trim()).join(" ")}>
            <For each={items()}>{(item) => <span>{item}</span>}</For>
            <Index each={items()}>{(item) => <span>{item()}</span>}</Index>
          </div>
        );
      }
    `;
    expect(analyzeSolidSource(allowed, { filename: "src/GoodList.tsx" }).diagnostics).toEqual([]);
  });

  it("6. LOOM_SOLID_WRITE_IN_MEMO errors on synchronous signal writes inside createMemo/computed, allows nested callbacks", () => {
    const badSolid = `
      import { createSignal, createMemo } from "solid-js";
      export function BadMemo() {
        const [a, setA] = createSignal(1);
        const [b, setB] = createSignal(2);
        const derived = createMemo(() => {
          setB(a() * 2);
          return a();
        });
        return <div>{derived()} {b()}</div>;
      }
    `;
    expectDiagnostic(badSolid, "LOOM_SOLID_WRITE_IN_MEMO", "error");

    const badLoom = `
      import { signal, computed, batch } from "@loom-ui/solid";
      export function BadComputed() {
        const count = signal(0);
        const other = signal(0);
        const c = computed(() => {
          batch(() => {
            other.set(count.get());
          });
          count.update((n) => n + 1);
          return count.get();
        });
        return <div>{c.get()}</div>;
      }
    `;
    const res = analyzeSolidSource(badLoom, { filename: "src/BadComputed.tsx" });
    const writes = res.diagnostics.filter((d) => d.code === "LOOM_SOLID_WRITE_IN_MEMO");
    expect(writes).toHaveLength(2);

    // Nested callback returning a writer OR Map.set(k, v) inside memo MUST NOT error
    const allowed = `
      import { createSignal, createMemo } from "solid-js";
      import { signal, computed } from "@loom-ui/solid";
      export function PureMemo() {
        const [a, setA] = createSignal(1);
        const s = signal(2);
        const handlerMemo = createMemo(() => {
          const m = new Map<string, number>();
          m.set("a", a());
          return () => {
            setA(5);
            s.set(6);
          };
        });
        const pure = computed(() => s.get() * 2);
        return <button onClick={handlerMemo()}>{pure.get()}</button>;
      }
    `;
    expect(analyzeSolidSource(allowed, { filename: "src/PureMemo.tsx" }).diagnostics).toEqual([]);
  });

  it("7. LOOM_SOLID_ASYNC_EFFECT warns on async functions passed directly to createEffect/effect", () => {
    const cases = [
      `import { createEffect } from "solid-js"; createEffect(async () => { await Promise.resolve(); });`,
      `import { effect } from "@loom-ui/solid"; effect(async function () { await Promise.resolve(); });`,
      `import { createEffect } from "solid-js"; async function load() { await Promise.resolve(); } createEffect(load);`,
    ];
    for (const src of cases) {
      const { diag } = expectDiagnostic(src, "LOOM_SOLID_ASYNC_EFFECT", "warning");
      expect(diag.suggestion).toContain("resource");
    }

    // Sync effect scheduling an inner async helper is allowed (though resource() is preferred)
    const allowed = `
      import { createEffect } from "solid-js";
      import { effect, resource } from "@loom-ui/solid";
      createEffect(() => {
        const run = async () => { await Promise.resolve(); };
        void run;
      });
      effect(() => {
        console.log("sync");
      });
      resource(() => 1, async (id) => id);
    `;
    expect(analyzeSolidSource(allowed, { filename: "src/SyncEffect.tsx" }).diagnostics).toEqual([]);
  });

  it("8. LOOM_SOLID_INVALID_BINDING_TARGET flags unsupported elements for use:bindValue/bindValue and use:bindChecked/bindChecked", () => {
    const invalid = [
      `export const A = (s: any) => <div use:bindValue={s} />;`,
      `export const B = (s: any) => <span bindValue={s} />;`,
      `export const C = (s: any) => <div use:bindChecked={s} />;`,
      `export const D = (s: any) => <select use:bindChecked={s} />;`,
      `export const E = (s: any) => <textarea bindChecked={s} />;`,
      `export const F = (s: any) => <div ref={bindValue(s)} />;`,
      `export const G = (s: any) => <select ref={bindChecked(s)} />;`,
    ];
    for (const src of invalid) {
      expectDiagnostic(src, "LOOM_SOLID_INVALID_BINDING_TARGET", "error");
    }

    const valid = `
      import { signal, bindValue, bindChecked } from "@loom-ui/solid";
      export function ValidForm() {
        const name = signal("");
        const bio = signal("");
        const role = signal("dev");
        const agreed = signal(false);
        return (
          <form>
            <input use:bindValue={name} />
            <textarea use:bindValue={bio} />
            <select use:bindValue={role} />
            <input type="checkbox" use:bindChecked={agreed} />
            <input ref={bindValue(name)} />
            <input type="checkbox" ref={bindChecked(agreed)} />
          </form>
        );
      }
    `;
    expect(analyzeSolidSource(valid, { filename: "src/ValidForm.tsx" }).diagnostics).toEqual([]);
  });

  it("9. LOOM_SOLID_CONFLICTING_BINDING flags use:bindValue+value and use:bindChecked+checked in either order", () => {
    const conflicts = [
      `export const A = (s: any) => <input use:bindValue={s} value="x" />;`,
      `export const B = (s: any) => <input value={s.get()} use:bindValue={s} />;`,
      `export const C = (s: any) => <input use:bindValue={s} prop:value="x" />;`,
      `export const D = (s: any) => <input use:bindValue={s} attr:value="x" />;`,
      `export const E = (b: any) => <input type="checkbox" use:bindChecked={b} checked={true} />;`,
      `export const F = (b: any) => <input type="checkbox" checked={b.get()} use:bindChecked={b} />;`,
      `export const G = (b: any) => <input type="checkbox" ref={bindChecked(b)} prop:checked={true} />;`,
    ];
    for (const src of conflicts) {
      expectDiagnostic(src, "LOOM_SOLID_CONFLICTING_BINDING", "error");
    }
  });

  it("10. LOOM_SOLID_NON_WRITABLE_BINDING flags literals, expressions, functions, memos, computeds, readonlys, and getters", () => {
    const invalidTargets = [
      `export const A = () => <input use:bindValue="hello" />;`,
      `export const B = () => <input use:bindValue={123 as any} />;`,
      `export const C = () => <input use:bindValue />;`,
      `export const D = (x: any) => <input use:bindValue={\`hi \${x}\`} />;`,
      `export const E = (x: any) => <input use:bindValue={() => x} />;`,
      `export const F = (a: any, b: any) => <input use:bindValue={a + b} />;`,
      `export const G = (c: any, a: any, b: any) => <input use:bindValue={c ? a : b} />;`,
      `import { createMemo } from "solid-js"; export const H = () => { const m = createMemo(() => "hi"); return <input use:bindValue={m} />; };`,
      `import { signal, computed } from "@loom-ui/solid"; export const I = () => { const s = signal("a"); const c = computed(() => s.get()); return <input use:bindValue={c} />; };`,
      `import { signal, readonly } from "@loom-ui/solid"; export const J = () => { const s = signal("a"); const r = readonly(s); return <input use:bindValue={r} />; };`,
      `import { createSignal } from "solid-js"; export const K = () => { const [val] = createSignal("a"); return <input use:bindValue={val} />; };`,
      `import { signal, bindValue } from "@loom-ui/solid"; export const L = () => { const s = signal("a"); return <input ref={bindValue(s.get())} />; };`,
      `import { signal, computed, bindChecked } from "@loom-ui/solid"; export const M = () => { const s = signal(true); const c = computed(() => !s.get()); return <input type="checkbox" ref={bindChecked(c)} />; };`,
      `import type { ReadonlySignal } from "@loom-ui/solid"; export const N = (props: { ro: ReadonlySignal<string> }) => { const ro: ReadonlySignal<string> = props.ro; return <input use:bindValue={ro} />; };`,
      `import type { Computed } from "@loom-ui/solid"; export function O(props: { doubled: Computed<string> }) { return <input use:bindValue={props.doubled} />; }`,
    ];

    for (const src of invalidTargets) {
      expectDiagnostic(src, "LOOM_SOLID_NON_WRITABLE_BINDING", "error");
    }
  });

  it("injects deterministic dev metadata + V3 source maps when instrument: true, and returns untouched source when instrument: false", () => {
    const source = `
import { signal, computed, effect, resource, binding, bindValue } from "@loom-ui/solid";

export function ProfileForm() {
  const name = signal("Ada");
  const upper = computed(() => name.get().toUpperCase(), { equals: Object.is });
  const draft = binding({
    get: () => name.get(),
    set: (next: string) => name.set(next.trim()),
  });
  const profile = resource(
    () => name.get(),
    async (q) => ({ q })
  );
  effect(() => {
    void upper.get();
  });
  return (
    <form>
      <input use:bindValue={draft} />
      <input ref={bindValue(name)} />
      <span>{profile.status.get()}</span>
    </form>
  );
}
`;

    // Production mode (`instrument: false`): exact original source, map === null
    const prod = analyzeSolidSource(source, {
      filename: "e:\\app\\src\\ProfileForm.tsx",
      rootDir: "e:\\app",
      instrument: false,
    });
    expect(prod.diagnostics).toEqual([]);
    expect(prod.code).toBe(source);
    expect(prod.map).toBeNull();
    expect(prod.bindings.length).toBeGreaterThanOrEqual(6);
    expect(prod.bindings[0]!.compilerId).toMatch(/^c:src\/ProfileForm\.tsx:ProfileForm:/);

    // Dev mode (`instrument: true`): deterministic compilerId, location, name, staticDeps, V3 source map, JSX preserved untouched!
    const dev1 = analyzeSolidSource(source, {
      filename: "e:\\app\\src\\ProfileForm.tsx",
      rootDir: "e:\\app",
      instrument: true,
      sourceMaps: true,
    });
    const dev2 = analyzeSolidSource(source, {
      filename: "e:\\app\\src\\ProfileForm.tsx",
      rootDir: "e:\\app",
      instrument: true,
      sourceMaps: true,
    });

    expect(dev1.diagnostics).toEqual([]);
    expect(dev1.code).toBe(dev2.code);
    expect(dev1.map).not.toBeNull();
    expect(dev1.map!.version).toBe(3);
    expect(dev1.map!.mappings.length).toBeGreaterThan(0);

    // Deterministic compilerIds injected into options
    expect(dev1.code).toContain("c:src/ProfileForm.tsx:ProfileForm:signal:0");
    expect(dev1.code).toContain("c:src/ProfileForm.tsx:ProfileForm:computed:0");
    expect(dev1.code).toContain("c:src/ProfileForm.tsx:ProfileForm:binding:0");
    expect(dev1.code).toContain("c:src/ProfileForm.tsx:ProfileForm:resource:0");
    expect(dev1.code).toContain("c:src/ProfileForm.tsx:ProfileForm:effect:0");
    expect(dev1.code).toContain('staticDeps: ["name"]');
    expect(dev1.code).toContain("equals: Object.is");

    // JSX left completely intact for vite-plugin-solid!
    expect(dev1.code).toContain("<input use:bindValue={draft} />");
    expect(dev1.code).toContain("<span>{profile.status.get()}</span>");
  });

  it("does not instrument or misclassify identically named primitives imported from unrelated libraries", () => {
    const source = `
      import { signal, effect } from "some-other-lib";
      export function Other() {
        const x = signal(1);
        effect(() => { console.log(x); });
        return <div>{String(x)}</div>;
      }
    `;
    const res = analyzeSolidSource(source, {
      filename: "src/Other.tsx",
      instrument: true,
    });
    expect(res.diagnostics).toEqual([]);
    expect(res.code).toBe(source);
    expect(res.map).toBeNull();
    expect(res.bindings).toEqual([]);
  });
});
