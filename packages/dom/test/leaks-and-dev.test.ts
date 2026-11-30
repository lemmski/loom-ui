// @vitest-environment happy-dom
import { computed, signal } from "@loom-ui/core";
import {
  getRuntimeStats,
  setDevHooks,
  type ActionEvent,
  type DevNodeMeta,
  type DomUpdateEvent,
} from "@loom-ui/core/internal";
import { afterEach, describe, expect, it } from "vitest";
import {
  addEvent,
  bindChecked,
  bindValue,
  createBranch,
  createComponent,
  ErrorBoundary,
  For,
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
  setDevHooks(null);
  document.body.innerHTML = "";
});

describe("leak tests across repeated mount/unmount cycles", () => {
  it("returns active listeners, DOM bindings, owners, effects, and subscriptions to exact baseline over 50 cycles", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    const textSig = signal("hello");
    const flagSig = signal(true);
    const itemsSig = signal([
      { id: 1, name: "A" },
      { id: 2, name: "B" },
    ]);
    const checkedSig = signal(true);
    const derived = computed(() => `${textSig.get()}!`);

    const makeCard = template('<section class="card"><h2> </h2></section>');

    const baseDom = getDomRuntimeStats();
    const baseCore = getRuntimeStats();

    for (let cycle = 0; cycle < 50; cycle++) {
      const dispose = mount(() => {
        return createComponent(() => {
          const card = makeCard() as HTMLElement;
          const headingText = card.firstChild!.firstChild as Text;
          setText(headingText, () => derived.get());
          setClass(card, () => (flagSig.get() ? "card on" : "card off"));
          setClassList(card, () => ({ active: flagSig.get() }));
          setAttr(card, "data-cycle", () => cycle);
          setProp(card, "tabIndex", () => (flagSig.get() ? 0 : -1));
          setStyle(card, () => ({ opacity: flagSig.get() ? 1 : 0.5 }));

          const htmlSlot = document.createElement("div");
          setRawHtml(htmlSlot, () => rawHtml("<span>ok</span>"));
          card.appendChild(htmlSlot);

          const form = document.createElement("form");
          const input = document.createElement("input");
          const check = document.createElement("input");
          check.type = "checkbox";
          const btn = document.createElement("button");
          form.append(input, check, btn);
          bindValue(input, textSig);
          bindChecked(check, checkedSig);
          addEvent(btn, "click", () => flagSig.update((v) => !v));
          card.appendChild(form);

          insert(
            card,
            createBranch(
              () => flagSig.get(),
              () => document.createTextNode("yes"),
              () => document.createTextNode("no")
            )
          );

          insert(
            card,
            ErrorBoundary({
              fallback: () => document.createTextNode("err"),
              children: () =>
                Show({
                  when: flagSig,
                  children: () =>
                    For({
                      each: itemsSig,
                      key: (it) => it.id,
                      children: (it) => {
                        const p = document.createElement("p");
                        const t = document.createTextNode("");
                        p.appendChild(t);
                        setText(t, () => it.get().name);
                        return p;
                      },
                    }),
                }),
            })
          );

          return card;
        }, {});
      }, container);

      // Exercise updates while mounted
      textSig.set(`run-${cycle}`);
      flagSig.set(cycle % 2 === 0);
      itemsSig.set([
        { id: 2, name: `B-${cycle}` },
        { id: 3, name: `C-${cycle}` },
      ]);

      dispose();
      expect(container.childNodes.length).toBe(0);
    }

    expect(getDomRuntimeStats()).toEqual(baseDom);
    const afterCore = getRuntimeStats();
    expect(afterCore.activeOwners).toBe(baseCore.activeOwners);
    expect(afterCore.activeEffects).toBe(baseCore.activeEffects);
    expect(afterCore.activeSubscriptions).toBe(baseCore.activeSubscriptions);
    expect(afterCore.activeResources).toBe(baseCore.activeResources);
  });
});

describe("dev hooks instrumentation", () => {
  it("reports DOM binding creation, updates, actions, and disposal through @loom-ui/core/internal dev hooks", () => {
    const created: DevNodeMeta[] = [];
    const disposed: Array<{ id: string; kind: string }> = [];
    const domUpdates: DomUpdateEvent[] = [];
    const actions: ActionEvent[] = [];

    setDevHooks({
      onNodeCreate: (meta) => {
        if (meta.kind === "dom") created.push(meta);
      },
      onNodeDispose: (id, kind) => {
        if (kind === "dom") disposed.push({ id, kind });
      },
      onDomUpdate: (ev) => {
        domUpdates.push(ev);
      },
      onAction: (ev) => {
        actions.push(ev);
      },
    });

    const container = document.createElement("div");
    const name = signal("Ada");
    let input!: HTMLInputElement;
    let btn!: HTMLButtonElement;

    const dispose = mount(() => {
      const wrap = document.createElement("div");
      const span = document.createElement("span");
      const text = document.createTextNode("");
      span.appendChild(text);
      setText(text, () => name.get(), {
        compilerId: "c:App.tsx:App:text:0",
        staticDeps: ["name"],
        location: { file: "App.tsx", line: 10, column: 5 },
      });

      input = document.createElement("input");
      bindValue(input, name, {
        compilerId: "c:App.tsx:App:bindValue:1",
        name: "nameInput",
      });

      btn = document.createElement("button");
      addEvent(
        btn,
        "click",
        () => {
          name.set("Grace");
        },
        { compilerId: "c:App.tsx:App:event:2", name: "renameBtn" }
      );

      wrap.append(span, input, btn);
      return wrap;
    }, container);

    // 3 DOM nodes created: text, bindValue, event
    expect(created.length).toBe(3);
    expect(created.find((n) => n.bindingKind === "text")?.compilerId).toBe("c:App.tsx:App:text:0");
    expect(created.find((n) => n.bindingKind === "text")?.staticDeps).toEqual(["name"]);
    expect(created.find((n) => n.bindingKind === "bindValue")?.targetId).toMatch(/^sig#/);
    expect(created.find((n) => n.bindingKind === "event")?.compilerId).toBe(
      "c:App.tsx:App:event:2"
    );

    // Trigger click action -> updates signal -> triggers DOM updates with batchId & effectId
    btn.dispatchEvent(new MouseEvent("click"));
    expect(actions.length).toBe(1);
    expect(actions[0]!.eventName).toBe("click");
    expect(actions[0]!.compilerId).toBe("c:App.tsx:App:event:2");
    expect(actions[0]!.batchId).not.toBeNull();

    const textUpdates = domUpdates.filter((u) => u.bindingKind === "text");
    expect(textUpdates.length).toBeGreaterThanOrEqual(2);
    expect(textUpdates[textUpdates.length - 1]!.batchId).toBe(actions[0]!.batchId);
    expect(textUpdates[textUpdates.length - 1]!.effectId).toMatch(/^eff#/);

    // Trigger input action via bindValue
    input.value = "Margaret";
    input.dispatchEvent(new Event("input"));
    expect(actions.length).toBe(2);
    expect(actions[1]!.eventName).toBe("input");
    expect(actions[1]!.compilerId).toBe("c:App.tsx:App:bindValue:1");

    dispose();
    expect(disposed.length).toBe(3);
  });
});
