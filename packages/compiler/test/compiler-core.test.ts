import { describe, expect, it } from "vitest";
import { compileLoom } from "../src/index.js";

describe("@loom-ui/compiler — core TSX compilation", () => {
  it("hoists pure static HTML subtrees into module-level templates with zero IIFE or effects", () => {
    const source = `
      export function Badge() {
        return <span class="badge" data-role="tag" aria-label="New &amp; Hot">New &lt;v1&gt;</span>;
      }
    `;
    const result = compileLoom(source, { filename: "src/Badge.tsx", dev: false });
    expect(result.diagnostics).toEqual([]);
    expect(result.templates).toHaveLength(1);
    expect(result.templates[0]?.html).toBe(
      '<span class="badge" data-role="tag" aria-label="New &amp; Hot">New &lt;v1&gt;</span>'
    );
    expect(result.code).toContain(
      'import { template as _$template } from "@loom-ui/dom";'
    );
    expect(result.code).toContain("/*#__PURE__*/");
    expect(result.code).toContain("const _tmpl$0 =");
    expect(result.code).toContain("return _tmpl$0();");
    expect(result.code).not.toContain("setText");
    expect(result.code).not.toContain("setAttr");
    expect(result.code).not.toContain("insert");
  });

  it("handles void elements, JSX whitespace normalization, and adjacent static text coalescing", () => {
    const source = `
      export function FormHint() {
        return (
          <div class="hint">
            Hello {"world"}!
            <br />
            <input type="text" placeholder="Type &quot;here&quot;" disabled />
            {null}
            {undefined}
            {false}
            {true}
            {42}
          </div>
        );
      }
    `;
    const result = compileLoom(source, { filename: "src/FormHint.tsx", dev: false });
    expect(result.diagnostics).toEqual([]);
    expect(result.templates[0]?.html).toBe(
      '<div class="hint">Hello world!<br><input type="text" placeholder="Type &quot;here&quot;" disabled>42</div>'
    );
    // Pure static: no reactive bindings created
    expect(result.bindings).toEqual([]);
    expect(result.code).toContain("return _tmpl$0();");
  });

  it("uses setText for isolated guaranteed primitive expressions and insert for general expressions", () => {
    const source = `
      export function Counter(props: { count: { get(): number }; slot: unknown }) {
        return (
          <section>
            <h1>{\`Count: \${props.count.get()}\`}</h1>
            <p>{props.count.get() + 1}</p>
            <span>{props.count.get() > 0 ? "Positive" : "Zero"}</span>
            <div>{props.slot}</div>
            <p>Prefix {props.count.get()} suffix</p>
          </section>
        );
      }
    `;
    const result = compileLoom(source, { filename: "src/Counter.tsx", dev: false });
    expect(result.diagnostics).toEqual([]);
    expect(result.templates[0]?.html).toBe(
      "<section><h1> </h1><p> </p><span> </span><div></div><p>Prefix <!----> suffix</p></section>"
    );
    expect(result.code).toContain("setText as _$setText");
    expect(result.code).toContain("insert as _$insert");
    // Ensure template slot walks happen before any insert/setText calls
    const lastNavIndex = Math.max(
      result.code.lastIndexOf(".firstChild"),
      result.code.lastIndexOf(".nextSibling")
    );
    const firstBindIndex = Math.min(
      result.code.indexOf("_$setText("),
      result.code.indexOf("_$insert(")
    );
    expect(lastNavIndex).toBeLessThan(firstBindIndex);
  });

  it("compiles props, attrs, class, classList, style, rawHtml, events, namespaces, and ref", () => {
    const source = `
      export function Controls(props: {
        val: { get(): string };
        flag: { get(): boolean };
        html: { get(): unknown };
        onClick: (e: Event) => void;
        onCustom: (e: Event) => void;
        onRef: (el: Element) => void;
      }) {
        return (
          <div
            class={props.flag.get() ? "a" : "b"}
            classList={{ active: props.flag.get() }}
            style={{ color: props.val.get() }}
            rawHtml={props.html.get()}
            prop:customProp={props.val.get()}
            prop:staticProp={123}
            attr:data-dyn={props.val.get()}
            attr:data-static="ok"
            onClick={props.onClick}
            on:my-Event={props.onCustom}
            htmlFor="field-1"
            aria-label={props.val.get()}
            disabled={props.flag.get()}
            indeterminate={true}
            ref={props.onRef}
          />
        );
      }
    `;
    const result = compileLoom(source, { filename: "src/Controls.tsx", dev: false });
    expect(result.diagnostics).toEqual([]);
    expect(result.templates[0]?.html).toBe('<div data-static="ok" for="field-1"></div>');
    expect(result.code).toContain("_$setClass(_el0, () => props.flag.get() ? \"a\" : \"b\")");
    expect(result.code).toContain("_$setClassList(_el0, () => ({");
    expect(result.code).toContain("_$setStyle(_el0, () => ({");
    expect(result.code).toContain("_$setRawHtml(_el0, () => props.html.get())");
    expect(result.code).toContain('_$setProp(_el0, "customProp", () => props.val.get())');
    expect(result.code).toContain("_el0.staticProp = 123;");
    expect(result.code).toContain("_el0.indeterminate = true;");
    expect(result.code).toContain('_$setAttr(_el0, "data-dyn", () => props.val.get())');
    expect(result.code).toContain('_$setAttr(_el0, "aria-label", () => props.val.get())');
    expect(result.code).toContain('_$setProp(_el0, "disabled", () => props.flag.get())');
    expect(result.code).toContain('_$addEvent(_el0, "click", props.onClick)');
    expect(result.code).toContain('_$addEvent(_el0, "my-Event", props.onCustom)');
    expect(result.code).toContain("props.onRef?.(_el0)");
  });

  it("emits bindValue AFTER <select> children are populated (§5.2)", () => {
    const source = `
      import { For } from "@loom-ui/dom";
      export function Picker(props: {
        selected: any;
        options: { get(): { id: string; label: string }[] };
      }) {
        return (
          <select bindValue={props.selected}>
            <option value="">Choose...</option>
            <For each={props.options.get()} key={(o) => o.id}>
              {(opt) => <option value={opt.get().id}>{opt.get().label}</option>}
            </For>
          </select>
        );
      }
    `;
    const result = compileLoom(source, { filename: "src/Picker.tsx", dev: false });
    expect(result.diagnostics).toEqual([]);
    const insertIdx = result.code.indexOf("_$insert(_el0, For(");
    const bindIdx = result.code.indexOf("_$bindValue(_el0, props.selected)");
    expect(insertIdx).toBeGreaterThan(-1);
    expect(bindIdx).toBeGreaterThan(-1);
    expect(insertIdx).toBeLessThan(bindIdx);
  });

  it("emits bindValue AFTER nested <optgroup> children inside <select>", () => {
    const source = `
      import { For } from "@loom-ui/dom";
      export function GroupedPicker(props: { selected: any; items: { get(): string[] } }) {
        return (
          <select bindValue={props.selected}>
            <optgroup label="Group">
              <For each={props.items.get()} key={(x) => x}>
                {(x) => <option value={x.get()}>{x.get()}</option>}
              </For>
            </optgroup>
          </select>
        );
      }
    `;
    const result = compileLoom(source, { filename: "src/GroupedPicker.tsx", dev: false });
    expect(result.diagnostics).toEqual([]);
    const insertIdx = result.code.indexOf("_$insert(_el1, For(");
    const bindIdx = result.code.indexOf("_$bindValue(_el0, props.selected)");
    expect(insertIdx).toBeGreaterThan(-1);
    expect(bindIdx).toBeGreaterThan(-1);
    expect(insertIdx).toBeLessThan(bindIdx);
  });

  it("compiles bindChecked on <input> and bindValue on <input> / <textarea>", () => {
    const source = `
      export function Fields(props: { text: any; bio: any; agreed: any }) {
        return (
          <form>
            <input type="text" bindValue={props.text} />
            <textarea bindValue={props.bio} />
            <input type="checkbox" bindChecked={props.agreed} />
          </form>
        );
      }
    `;
    const result = compileLoom(source, { filename: "src/Fields.tsx", dev: false });
    expect(result.diagnostics).toEqual([]);
    expect(result.code).toContain("_$bindValue(_el1, props.text)");
    expect(result.code).toContain("_$bindValue(_el2, props.bio)");
    expect(result.code).toContain("_$bindChecked(_el3, props.agreed)");
  });

  it("thunkifies <Show>, <For>, and <ErrorBoundary> without double-wrapping function props", () => {
    const source = `
      import { Show, For, ErrorBoundary } from "@loom-ui/dom";
      export function ControlFlow(props: {
        user: { get(): { name: string } | null };
        flag: { get(): boolean };
        items: { get(): { id: number; text: string }[] };
        children: unknown;
      }) {
        return (
          <div>
            <Show when={props.flag.get()} fallback={<p>Loading</p>}>
              <span>Ready</span>
            </Show>
            <Show when={props.user.get()} fallback={() => <em>Empty</em>}>
              {(u) => <b>{u.get().name}</b>}
            </Show>
            <Show when={props.flag.get()}>{props.children}</Show>
            <For each={props.items.get()} key={(it) => it.id} fallback={<p>No rows</p>}>
              {(item, index) => <li>{\`\${index.get()}: \${item.get().text}\`}</li>}
            </For>
            <ErrorBoundary fallback={(err, reset) => <button onClick={reset}>{String(err)}</button>}>
              <section>Risky</section>
            </ErrorBoundary>
          </div>
        );
      }
    `;
    const result = compileLoom(source, { filename: "src/ControlFlow.tsx", dev: false });
    expect(result.diagnostics).toEqual([]);
    // Show with JSX children & fallback
    expect(result.code).toContain("when: () => props.flag.get()");
    expect(result.code).toContain("fallback: () => _tmpl$0()");
    expect(result.code).toContain("children: () => _tmpl$1()");
    // Show with render-function children & already-function fallback (not double-wrapped)
    expect(result.code).toContain("when: () => props.user.get()");
    expect(result.code).toContain("fallback: () => _tmpl$2()");
    expect(result.code).not.toContain("fallback: () => () =>");
    expect(result.code).toContain("children: u =>");
    expect(result.code).not.toContain("children: () => u =>");
    // Show with dynamic expression child (keeps runtime-dynamic helper/prop reads reactive via insert)
    expect(result.code).toContain("children: () => () => props.children");
    // For
    expect(result.code).toContain("each: () => props.items.get()");
    expect(result.code).toContain("key: it => it.id");
    expect(result.code).toContain("children: (item, index) =>");
    // ErrorBoundary
    expect(result.code).toContain("ErrorBoundary({");
    expect(result.code).toContain("fallback: (err, reset) =>");
  });

  it("compiles JSX ternary and logical-&& to createBranch while leaving non-JSX expressions alone", () => {
    const source = `
      export function Branches(props: {
        a: { get(): boolean };
        b: { get(): boolean };
      }) {
        const fnPicker = props.a.get() ? () => <span>A</span> : () => <span>B</span>;
        return (
          <div class={props.a.get() ? "on" : "off"}>
            {props.a.get() ? <b>Yes</b> : <i>No</i>}
            {props.b.get() && <em>Extra</em>}
            {props.a.get() ? <p>1</p> : props.b.get() ? <p>2</p> : <p>3</p>}
          </div>
        );
      }
    `;
    // Note: props.a.get() at top level of fnPicker produces a LOOM_COMPILE_TOP_LEVEL_GET warning, not error
    const result = compileLoom(source, { filename: "src/Branches.tsx", dev: false });
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    expect(errors).toEqual([]);
    // fnPicker ternary is NOT wrapped in createBranch (branches are functions, not JSX values)
    expect(result.code).toMatch(/const fnPicker = props\.a\.get\(\) \? \(\) => _tmpl\$\d+\(\) : \(\) => _tmpl\$\d+\(\);/);
    // class ternary is NOT createBranch
    expect(result.code).toContain('_$setClass(_el0, () => props.a.get() ? "on" : "off")');
    // JSX ternary & && ARE compiled to _$createBranch
    const branchMatches = result.code.match(/_\$createBranch\(/g) ?? [];
    expect(branchMatches.length).toBe(4);
    // Outer createBranch calls inside <div> are passed directly to insert (NOT double-wrapped),
    // while the nested ternary stays lazy as a thunk inside the outer createBranch's alternate.
    expect(result.code).not.toContain("_$insert(_el0, () => _$createBranch");
    expect(result.code).toContain("_$insert(_el0, _$createBranch(");
  });

  it("compiles user components with spreads & children and preserves setup-time prop semantics", () => {
    const source = `
      export function Parent(props: { rest: Record<string, unknown>; count: unknown }) {
        return (
          <UI.Card title="Hello" count={props.count} active {...props.rest}>
            <span>Child</span>
          </UI.Card>
        );
      }
    `;
    const result = compileLoom(source, { filename: "src/Parent.tsx", dev: false });
    expect(result.diagnostics).toEqual([]);
    expect(result.code).toContain("_$createComponent(UI.Card, {");
    expect(result.code).toContain('title: "Hello"');
    expect(result.code).toContain("count: props.count");
    expect(result.code).toContain("active: true");
    expect(result.code).toContain("...props.rest");
    expect(result.code).toContain("children: _tmpl$0()");
    // No hidden getter transformations on ordinary component props
    expect(result.code).not.toContain("get count()");
  });

  it("compiles standalone fragments and flattens fragments inside intrinsic elements", () => {
    const source = `
      export function FragDemo(props: { name: { get(): string } }) {
        const inner = (
          <div>
            <>
              <span>A</span>
              <span>B</span>
            </>
          </div>
        );
        return (
          <>
            Hello {\`#\${props.name.get()}\`}
            {inner}
          </>
        );
      }
    `;
    const result = compileLoom(source, { filename: "src/FragDemo.tsx", dev: false });
    expect(result.diagnostics).toEqual([]);
    expect(result.templates[0]?.html).toBe("<div><span>A</span><span>B</span></div>");
    expect(result.code).toContain("_$Fragment({");
    expect(result.code).toContain("document.createTextNode");
    expect(result.code).toContain("_$setText(_t, () =>");
  });

  it("does not inject imports for JSX-free TypeScript modules and avoids helper name collisions", () => {
    const plain = `export const add = (a: number, b: number): number => a + b;`;
    const plainRes = compileLoom(plain, { filename: "src/math.ts", dev: false });
    expect(plainRes.diagnostics).toEqual([]);
    expect(plainRes.code).not.toContain("@loom-ui/dom");
    expect(plainRes.templates).toEqual([]);

    const colliding = `
      const _$template = 1;
      const _tmpl$0 = 2;
      export const view = () => <div>{_tmpl$0 + _$template}</div>;
    `;
    const colRes = compileLoom(colliding, { filename: "src/collide.tsx", dev: false });
    expect(colRes.diagnostics).toEqual([]);
    expect(colRes.code).toContain("template as _$template_1");
    expect(colRes.code).toContain("const _tmpl$1 =");
  });

  it("normalizes direct <tr> children inside <table> into an explicit <tbody> matching HTML5 parsing", () => {
    const source = `
      export function MiniTable(props: { label: { get(): string } }) {
        return (
          <table>
            <tr>
              <td>{props.label.get()}</td>
            </tr>
          </table>
        );
      }
    `;
    const result = compileLoom(source, { filename: "src/MiniTable.tsx", dev: false });
    expect(result.diagnostics).toEqual([]);
    expect(result.templates[0]?.html).toBe("<table><tbody><tr><td></td></tr></tbody></table>");
    // Navigates table -> tbody -> tr -> td cleanly
    expect(result.code).toContain("_el0.firstChild");
    expect(result.code).toContain("_el1.firstChild");
    expect(result.code).toContain("_el2.firstChild");
  });
});
