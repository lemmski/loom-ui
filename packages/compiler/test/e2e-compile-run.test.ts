// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { createRoot, effect, signal } from "@loom-ui/core";
import * as loomDom from "@loom-ui/dom";
import { compileLoom } from "../src/index.js";

/**
 * Minimal runtime harness matching `@loom-ui/dom`'s exact compiler target contract
 * to execute real compiled JSX code inside happy-dom and verify DOM slot traversal,
 * `<select bindValue>` init ordering, `table > tr` normalization, and reactivity.
 */
function createRuntimeHarness() {
  const callLog: string[] = [];

  const template = (html: string) => {
    let tpl: HTMLTemplateElement | null = null;
    return () => {
      if (!tpl) {
        tpl = document.createElement("template");
        tpl.innerHTML = html;
      }
      return tpl.content.firstChild!.cloneNode(true);
    };
  };

  const setText = (node: Text, accessor: () => unknown) => {
    effect(() => {
      const val = accessor();
      node.data =
        val === null || val === undefined || typeof val === "boolean"
          ? ""
          : String(val);
    });
  };

  const insert = (
    parent: Node,
    value: unknown,
    marker: Node | null = null
  ) => {
    const mountVal = (v: unknown, prevNodes: Node[]): Node[] => {
      for (const n of prevNodes) {
        n.parentNode?.removeChild(n);
      }
      if (v === null || v === undefined || typeof v === "boolean") {
        return [];
      }
      if (v instanceof Node) {
        parent.insertBefore(v, marker);
        return [v];
      }
      if (Array.isArray(v)) {
        const mounted: Node[] = [];
        for (const item of v) {
          mounted.push(...mountVal(item, []));
        }
        return mounted;
      }
      const txt = document.createTextNode(String(v));
      parent.insertBefore(txt, marker);
      return [txt];
    };

    if (typeof value === "function") {
      let current: Node[] = [];
      effect(() => {
        current = mountVal((value as () => unknown)(), current);
      });
    } else {
      mountVal(value, []);
    }
  };

  const setClass = (el: Element, accessor: () => string | null | undefined) => {
    effect(() => {
      (el as HTMLElement).className = accessor() ?? "";
    });
  };

  const setProp = (el: Element, key: string, accessor: () => unknown) => {
    effect(() => {
      (el as unknown as Record<string, unknown>)[key] = accessor();
    });
  };

  const addEvent = (el: EventTarget, name: string, fn: EventListener) => {
    el.addEventListener(name, fn);
  };

  const bindValue = (
    el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
    target: { get(): string; set(v: string): void }
  ) => {
    callLog.push(`bindValue:${el.tagName}:options=${el.children.length}`);
    effect(() => {
      el.value = target.get();
    });
  };

  const For = (props: {
    each: () => readonly string[];
    key: (x: string) => string;
    children: (item: { get(): string }) => Node;
  }) => {
    callLog.push("For:render");
    return props.each().map((v) => props.children({ get: () => v }));
  };

  return {
    callLog,
    helpers: {
      template,
      setText,
      insert,
      setClass,
      setProp,
      addEvent,
      bindValue,
      For,
    },
  };
}

function executeCompiled(
  jsxSource: string,
  runtime: ReturnType<typeof createRuntimeHarness>["helpers"]
) {
  const res = compileLoom(jsxSource, { filename: "src/E2E.jsx", dev: false });
  expect(res.diagnostics).toEqual([]);
  // Strip ESM import statement and inject helpers directly
  const executableBody = res.code
    .replace(/^import\s+\{([^}]+)\}\s+from\s+"@loom-ui\/dom";\s*/gm, (_, specifiers: string) => {
      const binds = specifiers
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((part) => {
          const [imported, local] = part.split(/\s+as\s+/);
          return `const ${local ?? imported} = __runtime.${imported};`;
        });
      return binds.join("\n") + "\n";
    })
    .replace(/export\s+function\s+(\w+)/g, "function $1");

  const factory = new Function(
    "__runtime",
    `${executableBody}\nreturn App;`
  ) as (rt: typeof runtime) => (...args: unknown[]) => Node;

  return factory(runtime);
}

describe("@loom-ui/compiler — real happy-dom execution of compiled templates", () => {
  it("clones hoisted templates, resolves exact firstChild/nextSibling paths, and updates reactively", () => {
    const runtime = createRuntimeHarness();
    const App = executeCompiled(
      `
      export function App(count, name, active, onInc) {
        return (
          <div class={active.get() ? "box on" : "box"}>
            <h1>Static Heading</h1>
            <p>Hello {name.get()}!</p>
            <span>{\`Count: \${count.get()}\`}</span>
            <button onClick={onInc}>+</button>
          </div>
        );
      }
      `,
      runtime.helpers
    );

    const count = signal(1);
    const name = signal("Ada");
    const active = signal(false);
    let clicks = 0;

    createRoot((dispose) => {
      const el = App(count, name, active, () => {
        clicks++;
        count.update((n) => n + 1);
      }) as HTMLDivElement;

      expect(el.className).toBe("box");
      expect(el.querySelector("h1")?.textContent).toBe("Static Heading");
      expect(el.querySelector("p")?.textContent).toBe("Hello Ada!");
      expect(el.querySelector("span")?.textContent).toBe("Count: 1");

      name.set("Grace");
      active.set(true);
      expect(el.className).toBe("box on");
      expect(el.querySelector("p")?.textContent).toBe("Hello Grace!");

      el.querySelector("button")?.click();
      expect(clicks).toBe(1);
      expect(el.querySelector("span")?.textContent).toBe("Count: 2");

      dispose();
    });
  });

  it("mounts <select> options BEFORE bindValue syncs initial selection (§5.2)", () => {
    const runtime = createRuntimeHarness();
    const App = executeCompiled(
      `
      import { For } from "@loom-ui/dom";
      export function App(selected, opts) {
        return (
          <select bindValue={selected}>
            <For each={opts.get()} key={(x) => x}>
              {(opt) => <option value={opt.get()}>{opt.get()}</option>}
            </For>
          </select>
        );
      }
      `,
      runtime.helpers
    );

    const selected = signal("b");
    const opts = signal(["a", "b", "c"]);

    createRoot((dispose) => {
      const selectEl = App(selected, opts) as HTMLSelectElement;
      // Options were populated BEFORE bindValue ran, so el.value actually selected "b"!
      expect(runtime.callLog).toEqual([
        "For:render",
        "bindValue:SELECT:options=3",
      ]);
      expect(selectEl.value).toBe("b");

      selected.set("c");
      expect(selectEl.value).toBe("c");
      dispose();
    });
  });

  it("resolves table > tr > td slot paths accurately under HTML5 template parsing", () => {
    const runtime = createRuntimeHarness();
    const App = executeCompiled(
      `
      export function App(a, b) {
        return (
          <table>
            <tr>
              <td>{a.get()}</td>
              <td>{\`val=\${b.get()}\`}</td>
            </tr>
          </table>
        );
      }
      `,
      runtime.helpers
    );

    const a = signal("row1");
    const b = signal(42);

    createRoot((dispose) => {
      const table = App(a, b) as HTMLTableElement;
      const cells = table.querySelectorAll("td");
      expect(cells).toHaveLength(2);
      expect(cells[0]?.textContent).toBe("row1");
      expect(cells[1]?.textContent).toBe("val=42");

      a.set("updated");
      b.set(99);
      expect(cells[0]?.textContent).toBe("updated");
      expect(cells[1]?.textContent).toBe("val=99");
      dispose();
    });
  });

  it("executes inline arrow and optional ref callbacks after element setup", () => {
    const runtime = createRuntimeHarness();
    const App = executeCompiled(
      `
      export function App(onRef, optRef) {
        let inlineEl = null;
        const root = (
          <div ref={(el) => { inlineEl = el; onRef(el); }}>
            <span ref={optRef}>hi</span>
          </div>
        );
        return { root, inlineEl };
      }
      `,
      runtime.helpers
    ) as unknown as (
      onRef: (el: Element) => void,
      optRef?: (el: Element) => void
    ) => { root: HTMLElement; inlineEl: HTMLElement | null };

    let seen: Element | null = null;
    const { root, inlineEl } = App((el) => {
      seen = el;
    }, undefined);

    expect(inlineEl).toBe(root);
    expect(seen).toBe(root);
    expect(root.querySelector("span")?.textContent).toBe("hi");
  });

  it("preserves runtime reactivity for helper-function single expression children in <Show> and <ErrorBoundary> against real @loom-ui/dom", () => {
    const jsxSource = `
      import { Show, ErrorBoundary } from "@loom-ui/dom";
      export function App(visible, formatGreeting, fallbackText) {
        return (
          <div>
            <Show when={visible.get()} fallback={<span>hidden</span>}>
              {formatGreeting()}
            </Show>
            <ErrorBoundary fallback={(err) => <em>{String(err)}</em>}>
              {fallbackText()}
            </ErrorBoundary>
          </div>
        );
      }
    `;

    const res = compileLoom(jsxSource, { filename: "src/ShowHelper.jsx", dev: false });
    expect(res.diagnostics).toEqual([]);

    const executableBody = res.code
      .replace(/^import\s+\{([^}]+)\}\s+from\s+"@loom-ui\/dom";\s*/gm, (_, specifiers: string) => {
        const binds = specifiers
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .map((part) => {
            const [imported, local] = part.split(/\s+as\s+/);
            return `const ${local ?? imported} = __dom.${imported};`;
          });
        return binds.join("\n") + "\n";
      })
      .replace(/export\s+function\s+(\w+)/g, "function $1");

    const factory = new Function(
      "__dom",
      `${executableBody}\nreturn App;`
    ) as (dom: typeof loomDom) => (
      visible: { get(): boolean },
      formatGreeting: () => string,
      fallbackText: () => string
    ) => loomDom.LoomNode;

    const App = factory(loomDom);
    const visible = signal(true);
    const greeting = signal("Hello Ada");
    const status = signal("OK");
    const formatGreeting = () => `Greeting: ${greeting.get()}`;
    const readStatus = () => `Status: ${status.get()}`;

    const container = document.createElement("div");
    const dispose = loomDom.mount(
      () => App(visible, formatGreeting, readStatus),
      container
    );

    expect(container.textContent).toBe("Greeting: Hello AdaStatus: OK");

    // Mutate signal read inside helper functions — both <Show> and <ErrorBoundary> must update reactively!
    greeting.set("Hello Grace");
    status.set("Ready");
    expect(container.textContent).toBe("Greeting: Hello GraceStatus: Ready");

    // Toggle <Show> false -> true and verify reactivity survives remount
    visible.set(false);
    expect(container.textContent).toBe("hiddenStatus: Ready");
    visible.set(true);
    expect(container.textContent).toBe("Greeting: Hello GraceStatus: Ready");
    greeting.set("Hello Katherine");
    expect(container.textContent).toBe("Greeting: Hello KatherineStatus: Ready");

    dispose();
  });
});
