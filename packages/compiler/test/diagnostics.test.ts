import { describe, expect, it } from "vitest";
import { LOOM_SCHEMA_VERSION } from "@loom-ui/core";
import { compileLoom } from "../src/index.js";

function expectSingleDiagnostic(
  source: string,
  expectedCode: string,
  expectedSeverity: "error" | "warning" = "error"
) {
  const result = compileLoom(source, { filename: "src/Test.tsx", dev: true });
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
  expect(diag.location!.file).toBe("src/Test.tsx");
  expect(diag.location!.line).toBeGreaterThanOrEqual(1);
  expect(diag.location!.column).toBeGreaterThanOrEqual(1);
  return { result, diag };
}

describe("@loom-ui/compiler — all 9 structured LOOM_COMPILE_* diagnostics", () => {
  it("1. LOOM_COMPILE_PARSE_ERROR with exact 1-based line/column and non-throwing result", () => {
    const source = `export function Broken() {\n  return <div class= >;\n}`;
    const { result, diag } = expectSingleDiagnostic(
      source,
      "LOOM_COMPILE_PARSE_ERROR",
      "error"
    );
    expect(diag.location?.line).toBe(2);
    expect(diag.location?.column).toBeGreaterThan(10);
    expect(result.map).toBeNull();
    expect(result.bindings).toEqual([]);
    expect(result.templates).toEqual([]);
  });

  it("2. LOOM_COMPILE_UNSUPPORTED_SPREAD on intrinsic elements only", () => {
    const bad = `export function Bad(props: any) {\n  return <div {...props} />;\n}`;
    const { diag } = expectSingleDiagnostic(
      bad,
      "LOOM_COMPILE_UNSUPPORTED_SPREAD",
      "error"
    );
    expect(diag.location?.line).toBe(2);
    expect(diag.location?.column).toBe(15);

    const good = `export function Good(props: any) {\n  return <MyButton {...props} />;\n}`;
    const goodRes = compileLoom(good, { filename: "src/Test.tsx" });
    expect(goodRes.diagnostics).toEqual([]);
  });

  it("3. LOOM_COMPILE_RAW_HTML_FORBIDDEN for innerHTML, outerHTML, dangerouslySetInnerHTML, and prop:/attr: forms", () => {
    const cases = [
      `export const a = () => <div innerHTML={"<b>x</b>"} />;`,
      `export const b = () => <div outerHTML={"<b>x</b>"} />;`,
      `export const c = () => <div dangerouslySetInnerHTML={{ __html: "<b>x</b>" }} />;`,
      `export const d = () => <div prop:innerHTML={"<b>x</b>"} />;`,
      `export const e = () => <div attr:outerHTML={"<b>x</b>"} />;`,
    ];
    for (const src of cases) {
      expectSingleDiagnostic(src, "LOOM_COMPILE_RAW_HTML_FORBIDDEN", "error");
    }

    const allowed = `export const ok = (trusted: any) => <div rawHtml={trusted} />;`;
    expect(compileLoom(allowed, { filename: "src/Test.tsx" }).diagnostics).toEqual([]);
  });

  it("4. LOOM_COMPILE_FOR_MISSING_KEY when <For> omits mandatory key prop", () => {
    const bad = `
      import { For } from "@loom-ui/dom";
      export function List(props: { items: { get(): string[] } }) {
        return <For each={props.items.get()}>{(x) => <li>{x.get()}</li>}</For>;
      }
    `;
    const { diag } = expectSingleDiagnostic(
      bad,
      "LOOM_COMPILE_FOR_MISSING_KEY",
      "error"
    );
    expect(diag.location?.line).toBe(4);
    expect(diag.suggestion).toContain("key=");
  });

  it("5. LOOM_COMPILE_INVALID_BINDING_TARGET for unsupported elements on bindValue / bindChecked", () => {
    const invalidTargets = [
      `export const a = (s: any) => <div bindValue={s} />;`,
      `export const b = (s: any) => <span bindValue={s} />;`,
      `export const c = (s: any) => <div bindChecked={s} />;`,
      `export const d = (s: any) => <select bindChecked={s} />;`,
      `export const e = (s: any) => <textarea bindChecked={s} />;`,
    ];
    for (const src of invalidTargets) {
      expectSingleDiagnostic(src, "LOOM_COMPILE_INVALID_BINDING_TARGET", "error");
    }

    const validTargets = `
      export const ok = (s: any, b: any) => (
        <form>
          <input bindValue={s} />
          <textarea bindValue={s} />
          <select bindValue={s} />
          <input type="checkbox" bindChecked={b} />
        </form>
      );
    `;
    expect(compileLoom(validTargets, { filename: "src/Test.tsx" }).diagnostics).toEqual([]);
  });

  it("6. LOOM_COMPILE_CONFLICTING_BINDING for bindValue+value and bindChecked+checked in either order", () => {
    const cases = [
      `export const a = (s: any) => <input bindValue={s} value="x" />;`,
      `export const b = (s: any) => <input value={s.get()} bindValue={s} />;`,
      `export const c = (s: any) => <input bindValue={s} prop:value="x" />;`,
      `export const d = (s: any) => <input bindValue={s} attr:value="x" />;`,
      `export const e = (b: any) => <input type="checkbox" bindChecked={b} checked={true} />;`,
      `export const f = (b: any) => <input type="checkbox" checked={b.get()} bindChecked={b} />;`,
      `export const g = (b: any) => <input type="checkbox" bindChecked={b} prop:checked={true} />;`,
    ];
    for (const src of cases) {
      expectSingleDiagnostic(src, "LOOM_COMPILE_CONFLICTING_BINDING", "error");
    }
  });

  it("7. LOOM_COMPILE_NON_WRITABLE_BINDING for literals, derived exprs, functions, computed(), readonly(), and .get()", () => {
    const cases = [
      `export const a = () => <input bindValue="hello" />;`,
      `export const b = () => <input bindValue={123 as any} />;`,
      `export const c = () => <input bindValue /> ;`,
      `export const d = (x: any) => <input bindValue={\`hi \${x}\`} />;`,
      `export const e = (x: any) => <input bindValue={() => x} />;`,
      `export const f = (a: any, b: any) => <input bindValue={a + b} />;`,
      `export const g = (a: any) => <input bindChecked={!a} />;`,
      `export const h = (c: any, a: any, b: any) => <input bindValue={c ? a : b} />;`,
      `export const i = (a: any, b: any) => <input bindValue={a || b} />;`,
      `export const j = (s: any) => <input bindValue={computed(() => s.get())} />;`,
      `export const k = (s: any) => <input bindValue={readonly(s)} />;`,
      `export const l = (s: any) => <input bindValue={s.get()} />;`,
      `export const m = (s: any) => <input bindValue={s.peek()} />;`,
    ];
    for (const src of cases) {
      expectSingleDiagnostic(src, "LOOM_COMPILE_NON_WRITABLE_BINDING", "error");
    }

    const valid = `
      export const ok = (s: any, props: any, binding: any) => (
        <div>
          <input bindValue={s} />
          <input bindValue={props.draft} />
          <input bindValue={binding({ get: () => "", set: () => {} })} />
        </div>
      );
    `;
    expect(compileLoom(valid, { filename: "src/Test.tsx" }).diagnostics).toEqual([]);
  });

  it("8. LOOM_COMPILE_TOP_LEVEL_GET warns only on zero-arg .get() at component setup top level", () => {
    const bad = `
      export function Counter(props: { count: { get(): number } }) {
        const snapshot = props.count.get();
        return <div>{snapshot}</div>;
      }
    `;
    const { diag } = expectSingleDiagnostic(
      bad,
      "LOOM_COMPILE_TOP_LEVEL_GET",
      "warning"
    );
    expect(diag.location?.line).toBe(3);
    expect(diag.location?.column).toBe(26);
    expect(diag.suggestion).toContain(".peek()");

    // Allowed patterns MUST NOT trigger LOOM_COMPILE_TOP_LEVEL_GET
    const clean = `
      import { computed, effect, resource } from "@loom-ui/core";
      export function helper(sig: { get(): number }) {
        return sig.get() * 2;
      }
      export function GoodCounter(props: {
        count: { get(): number; peek(): number };
        map: Map<string, string>;
      }) {
        const initial = props.count.peek();
        const fromMap = props.map.get("key");
        const doubled = computed(() => props.count.get() * 2);
        effect(() => {
          void props.count.get();
        });
        const res = resource(
          () => props.count.get(),
          async (n) => n
        );
        const onClick = () => {
          void props.count.get();
        };
        return (
          <button onClick={onClick}>
            {initial} {fromMap} {doubled.get()} {res.status.get()}
          </button>
        );
      }
    `;
    const cleanRes = compileLoom(clean, { filename: "src/GoodCounter.tsx" });
    expect(cleanRes.diagnostics).toEqual([]);
  });

  it("9. LOOM_COMPILE_UNSUPPORTED_SYNTAX for unsupported XML namespaces and spread children", () => {
    const cases = [
      `export const a = () => <xml:widget />;`,
      `export const b = () => <div xlink:href="#a" />;`,
      `export const c = () => <MyComp prop:x={1} />;`,
      `export const d = (arr: any) => <div>{...arr}</div>;`,
    ];
    for (const src of cases) {
      expectSingleDiagnostic(src, "LOOM_COMPILE_UNSUPPORTED_SYNTAX", "error");
    }
  });
});
