// @vitest-environment happy-dom
import { computed, effect, onCleanup, signal } from "@loom-ui/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addEvent,
  createComponent,
  Fragment,
  getDomRuntimeStats,
  insert,
  mount,
  rawHtml,
  setAttr,
  setClass,
  setClassList,
  setProp,
  setRawHtml,
  setStyle,
  setText,
  Show,
  template,
} from "../src/index.js";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("template", () => {
  it("lazily parses once and returns independent cloned nodes", () => {
    const createEl = template('<div class="card"><span>hello</span></div>');
    const a = createEl() as HTMLElement;
    const b = createEl() as HTMLElement;

    expect(a).not.toBe(b);
    expect(a.tagName).toBe("DIV");
    expect(a.className).toBe("card");
    expect(a.firstChild?.textContent).toBe("hello");

    a.className = "mutated";
    expect(b.className).toBe("card");
  });

  it("handles table rows, options, SVG root, and SVG child elements", () => {
    const makeTr = template("<tr><td>cell</td></tr>");
    const tr = makeTr() as HTMLElement;
    expect(tr.tagName).toBe("TR");
    expect(tr.firstChild?.nodeName).toBe("TD");

    const makeOption = template('<option value="x">X</option>');
    const opt = makeOption() as HTMLOptionElement;
    expect(opt.tagName).toBe("OPTION");
    expect(opt.value).toBe("x");

    const makeSvg = template('<svg viewBox="0 0 10 10"><circle r="5"></circle></svg>');
    const svg = makeSvg() as SVGSVGElement;
    expect(svg.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect((svg.firstChild as Element).namespaceURI).toBe("http://www.w3.org/2000/svg");

    const makeCircle = template('<circle cx="5" cy="5" r="4"></circle>');
    const circle = makeCircle() as Element;
    expect(circle.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(circle.tagName.toLowerCase()).toBe("circle");
  });
});

describe("setText", () => {
  it("escapes HTML safely and maps null/undefined/boolean to empty string", () => {
    const container = document.createElement("div");
    const val = signal<unknown>("<script>alert('xss')</script>");

    const dispose = mount(() => {
      const span = document.createElement("span");
      const text = document.createTextNode("placeholder");
      span.appendChild(text);
      setText(text, () => val.get());
      return span;
    }, container);

    const span = container.firstChild as HTMLElement;
    expect(span.textContent).toBe("<script>alert('xss')</script>");
    expect(span.querySelector("script")).toBeNull();

    val.set(null);
    expect(span.textContent).toBe("");

    val.set(undefined);
    expect(span.textContent).toBe("");

    val.set(false);
    expect(span.textContent).toBe("");

    val.set(true);
    expect(span.textContent).toBe("");

    val.set(0);
    expect(span.textContent).toBe("0");

    val.set(42);
    expect(span.textContent).toBe("42");

    dispose();
  });
});

describe("insert and Fragment", () => {
  it("inserts static and reactive values, switching between text, nodes, arrays, fragments, and control nodes", () => {
    const container = document.createElement("div");
    const mode = signal<"text" | "node" | "array" | "frag" | "control" | "empty">("text");
    const label = signal("hello");
    const innerFlag = signal(true);
    let innerCleanups = 0;

    const dispose = mount(() => {
      const root = document.createElement("section");
      insert(root, () => {
        switch (mode.get()) {
          case "text":
            return label.get();
          case "node": {
            const p = document.createElement("p");
            p.textContent = "para";
            return p;
          }
          case "array":
            return Fragment({
              children: [
                "A-",
                () => label.get(),
                "-Z",
              ] as unknown as ReturnType<typeof Fragment>,
            });
          case "frag": {
            const f = document.createDocumentFragment();
            const b = document.createElement("b");
            b.textContent = "bold";
            const i = document.createElement("i");
            i.textContent = "ital";
            f.append(b, i);
            return f;
          }
          case "control":
            return Show({
              when: innerFlag,
              children: () => {
                onCleanup(() => {
                  innerCleanups += 1;
                });
                const em = document.createElement("em");
                em.textContent = "shown";
                return em;
              },
            });
          case "empty":
            return null;
        }
      });
      return root;
    }, container);

    const root = container.firstChild as HTMLElement;
    expect(root.textContent).toBe("hello");

    // In-place Text update preserves the same Text node instance
    const firstTextNode = root.firstChild!;
    label.set("world");
    expect(root.textContent).toBe("world");
    expect(root.firstChild).toBe(firstTextNode);

    mode.set("node");
    expect(root.querySelector("p")?.textContent).toBe("para");

    mode.set("array");
    expect(root.textContent).toBe("A-world-Z");
    label.set("loom");
    expect(root.textContent).toBe("A-loom-Z");

    mode.set("frag");
    expect(root.innerHTML).toContain("<b>bold</b><i>ital</i>");

    mode.set("control");
    expect(root.querySelector("em")?.textContent).toBe("shown");
    expect(innerCleanups).toBe(0);

    // Switching away disposes previous reactive control node's owner immediately
    mode.set("empty");
    expect(innerCleanups).toBe(1);
    expect(root.textContent).toBe("");

    dispose();
  });

  it("maintains ordering across multiple adjacent reactive inserts without explicit markers", () => {
    const container = document.createElement("div");
    const first = signal<string | null>(null);
    const second = signal<string | null>("B");

    const dispose = mount(() => {
      const div = document.createElement("div");
      insert(div, () => first.get());
      insert(div, () => second.get());
      return div;
    }, container);

    const div = container.firstChild as HTMLElement;
    expect(div.textContent).toBe("B");

    first.set("A");
    expect(div.textContent).toBe("AB");

    second.set("C");
    expect(div.textContent).toBe("AC");

    dispose();
  });
});

describe("setProp, setAttr, setClass, setClassList, setStyle", () => {
  it("setProp skips redundant Object.is-equal writes including NaN", () => {
    const container = document.createElement("div");
    const trigger = signal(0);
    const value = signal<unknown>("a");
    let setterCalls = 0;
    let backing: unknown = "a";

    const target = document.createElement("div");
    Object.defineProperty(target, "customProp", {
      configurable: true,
      get() {
        return backing;
      },
      set(v: unknown) {
        setterCalls += 1;
        backing = v;
      },
    });

    const dispose = mount(() => {
      setProp(target, "customProp", () => {
        trigger.get();
        return value.get();
      });
      return target;
    }, container);

    // Initial value matches existing backing value ("a"), so 0 redundant writes!
    expect(setterCalls).toBe(0);

    value.set("b");
    expect(setterCalls).toBe(1);
    expect(backing).toBe("b");

    // Same value after rerun -> skipped
    trigger.set(1);
    expect(setterCalls).toBe(1);

    // NaN written once, repeated NaN skipped
    value.set(Number.NaN);
    expect(setterCalls).toBe(2);
    trigger.set(2);
    expect(setterCalls).toBe(2);

    dispose();
  });

  it("setAttr handles boolean, nullish removal, string/number values, and xlink:href", () => {
    const container = document.createElement("div");
    const disabled = signal<boolean | null | undefined>(false);
    const ariaLabel = signal<string | null>("Save");
    const count = signal(3);
    const href = signal<string | null>("#icon");

    let btn!: HTMLButtonElement;
    let useEl!: SVGUseElement;

    const dispose = mount(() => {
      btn = document.createElement("button");
      setAttr(btn, "disabled", () => disabled.get());
      setAttr(btn, "aria-label", () => ariaLabel.get());
      setAttr(btn, "data-count", () => count.get());

      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      useEl = document.createElementNS("http://www.w3.org/2000/svg", "use");
      setAttr(useEl, "xlink:href", () => href.get());
      svg.appendChild(useEl);
      return [btn, svg];
    }, container);

    expect(btn.hasAttribute("disabled")).toBe(false);
    expect(btn.getAttribute("aria-label")).toBe("Save");
    expect(btn.getAttribute("data-count")).toBe("3");
    expect(useEl.getAttributeNS("http://www.w3.org/1999/xlink", "href")).toBe("#icon");

    disabled.set(true);
    expect(btn.getAttribute("disabled")).toBe("");

    disabled.set(null);
    expect(btn.hasAttribute("disabled")).toBe(false);

    ariaLabel.set(null);
    expect(btn.hasAttribute("aria-label")).toBe(false);

    href.set(null);
    expect(useEl.hasAttributeNS("http://www.w3.org/1999/xlink", "href")).toBe(false);

    dispose();
  });

  it("setClass handles HTML className and SVG class attribute", () => {
    const container = document.createElement("div");
    const cls = signal<string | null | undefined>("primary active");
    let div!: HTMLDivElement;
    let svg!: SVGSVGElement;

    const dispose = mount(() => {
      div = document.createElement("div");
      svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      setClass(div, () => cls.get());
      setClass(svg, () => cls.get());
      return [div, svg];
    }, container);

    expect(div.className).toBe("primary active");
    expect(svg.getAttribute("class")).toBe("primary active");

    cls.set(null);
    expect(div.className).toBe("");
    expect(svg.hasAttribute("class")).toBe(false);

    cls.set("accent");
    expect(div.className).toBe("accent");
    expect(svg.getAttribute("class")).toBe("accent");

    dispose();
  });

  it("setClassList preserves static classes and cleans up dropped keys", () => {
    const container = document.createElement("div");
    const classes = signal<Record<string, boolean | null | undefined>>({
      active: true,
      "btn-lg highlighted": true,
      disabled: false,
    });
    let el!: HTMLDivElement;

    const dispose = mount(() => {
      el = document.createElement("div");
      el.className = "static-base";
      setClassList(el, () => classes.get());
      return el;
    }, container);

    expect(el.classList.contains("static-base")).toBe(true);
    expect(el.classList.contains("active")).toBe(true);
    expect(el.classList.contains("btn-lg")).toBe(true);
    expect(el.classList.contains("highlighted")).toBe(true);
    expect(el.classList.contains("disabled")).toBe(false);

    // Drop previous keys and add new key
    classes.set({ selected: true });
    expect(el.classList.contains("static-base")).toBe(true);
    expect(el.classList.contains("active")).toBe(false);
    expect(el.classList.contains("btn-lg")).toBe(false);
    expect(el.classList.contains("highlighted")).toBe(false);
    expect(el.classList.contains("selected")).toBe(true);

    dispose();
  });

  it("setStyle handles CSS strings, object props, custom --props, and clears removed/nullish keys", () => {
    const container = document.createElement("div");
    const styleVal = signal<
      string | Record<string, string | number | null | undefined> | null | undefined
    >({
      color: "red",
      opacity: 0.5,
      "--accent": "#00ff88",
      "font-size": "14px",
    });
    let el!: HTMLDivElement;

    const dispose = mount(() => {
      el = document.createElement("div");
      setStyle(el, () => styleVal.get());
      return el;
    }, container);

    expect(el.style.color).toBe("red");
    expect(el.style.opacity).toBe("0.5");
    expect(el.style.getPropertyValue("--accent")).toBe("#00ff88");
    expect(el.style.fontSize).toBe("14px");

    // Drop color & font-size, set opacity null, update custom prop
    styleVal.set({
      opacity: null,
      "--accent": "#3366ff",
      backgroundColor: "blue",
    });
    expect(el.style.color).toBe("");
    expect(el.style.opacity).toBe("");
    expect(el.style.fontSize).toBe("");
    expect(el.style.getPropertyValue("--accent")).toBe("#3366ff");
    expect(el.style.backgroundColor).toBe("blue");

    // Switch to CSS string
    styleVal.set("margin: 4px; color: green;");
    expect(el.style.backgroundColor).toBe("");
    expect(el.style.getPropertyValue("--accent")).toBe("");
    expect(el.style.color).toBe("green");

    // Clear with null
    styleVal.set(null);
    expect(el.style.cssText).toBe("");

    dispose();
  });
});

describe("rawHtml and setRawHtml", () => {
  it("accepts branded RawHtmlValue, clears on nullish, and rejects plain strings or forged objects", () => {
    const container = document.createElement("div");
    const content = signal<ReturnType<typeof rawHtml> | null>(rawHtml("<strong>trusted</strong>"));
    let el!: HTMLDivElement;

    const dispose = mount(() => {
      el = document.createElement("div");
      setRawHtml(el, () => content.get());
      return el;
    }, container);

    expect(el.querySelector("strong")?.textContent).toBe("trusted");

    content.set(null);
    expect(el.innerHTML).toBe("");

    content.set(rawHtml("<em>updated</em>"));
    expect(el.querySelector("em")?.textContent).toBe("updated");

    // Plain string bypass must throw at runtime
    expect(() => {
      content.set("<b>injected</b>" as unknown as ReturnType<typeof rawHtml>);
    }).toThrow(TypeError);

    // Unbranded forged object must throw at runtime
    expect(() => {
      content.set({ html: "<b>forged</b>" } as unknown as ReturnType<typeof rawHtml>);
    }).toThrow(TypeError);

    dispose();
  });
});

describe("addEvent and createComponent", () => {
  it("batches signal writes inside event handlers and removes listeners on disposal", () => {
    const container = document.createElement("div");
    const a = signal(1);
    const b = signal(10);
    const sum = computed(() => a.get() + b.get());
    const observed: number[] = [];
    let btn!: HTMLButtonElement;

    const baselineListeners = getDomRuntimeStats().activeListeners;

    const dispose = mount(() => {
      effect(() => {
        observed.push(sum.get());
      });
      btn = document.createElement("button");
      addEvent(btn, "click", () => {
        a.set(a.peek() + 1);
        b.set(b.peek() + 10);
      });
      return btn;
    }, container);

    expect(observed).toEqual([11]);
    expect(getDomRuntimeStats().activeListeners).toBe(baselineListeners + 1);

    btn.dispatchEvent(new MouseEvent("click"));
    // Both signal writes ran inside one batch -> single recomputation/effect run!
    expect(observed).toEqual([11, 22]);

    dispose();
    expect(getDomRuntimeStats().activeListeners).toBe(baselineListeners);

    // Listener was removed -> dispatching again does nothing
    btn.dispatchEvent(new MouseEvent("click"));
    expect(a.peek()).toBe(2);
    expect(observed).toEqual([11, 22]);
  });

  it("createComponent executes once untracked under a child Owner and cleans up on disposal or sync throw", () => {
    const container = document.createElement("div");
    const count = signal(0);
    let setupRuns = 0;
    let cleanedUp = 0;

    function Counter(props: { label: string }) {
      setupRuns += 1;
      // Intentional setup read should NOT cause Counter to re-run when count updates!
      const initial = count.get();
      onCleanup(() => {
        cleanedUp += 1;
      });
      const div = document.createElement("div");
      const text = document.createTextNode("");
      div.appendChild(text);
      setText(text, () => `${props.label}:${initial}:${count.get()}`);
      return div;
    }

    const dispose = mount(() => createComponent(Counter, { label: "cnt" }), container);
    expect(setupRuns).toBe(1);
    expect(container.textContent).toBe("cnt:0:0");

    count.set(5);
    expect(setupRuns).toBe(1);
    expect(container.textContent).toBe("cnt:0:5");

    dispose();
    expect(cleanedUp).toBe(1);

    // Sync throw cleans up partial resources inside the component
    const cleanupSpy = vi.fn();
    function Broken(): never {
      onCleanup(cleanupSpy);
      throw new Error("boom-setup");
    }

    expect(() => {
      mount(() => createComponent(Broken, {}), container);
    }).toThrow("boom-setup");
    expect(cleanupSpy).toHaveBeenCalledTimes(1);
  });
});
