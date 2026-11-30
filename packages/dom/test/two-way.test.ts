// @vitest-environment happy-dom
import {
  binding,
  computed,
  createRoot,
  effect,
  LoomRuntimeError,
  readonly,
  signal,
  type Bindable,
  type LoomDiagnostic,
} from "@loom-ui/core";
import { onRuntimeDiagnostic } from "@loom-ui/core/internal";
import { afterEach, describe, expect, it } from "vitest";
import {
  addEvent,
  bindChecked,
  bindValue,
  getDomRuntimeStats,
  mount,
} from "../src/index.js";

afterEach(() => {
  document.body.innerHTML = "";
});

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("two-way bindings: bindValue & bindChecked", () => {
  it("synchronizes text input, textarea, select, and checkbox bidirectionally without redundant DOM writes", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    const textSig = signal("Ada");
    const bioSig = signal("Hello");
    const roleSig = signal("editor");
    const agreeSig = signal(true);

    let input!: HTMLInputElement;
    let textarea!: HTMLTextAreaElement;
    let select!: HTMLSelectElement;
    let checkbox!: HTMLInputElement;
    let inputValueWrites = 0;

    const dispose = mount(() => {
      input = document.createElement("input");
      input.type = "text";

      const protoDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
      Object.defineProperty(input, "value", {
        configurable: true,
        get() {
          return protoDesc.get!.call(this);
        },
        set(v: string) {
          inputValueWrites += 1;
          protoDesc.set!.call(this, v);
        },
      });
      bindValue(input, textSig);

      textarea = document.createElement("textarea");
      bindValue(textarea, bioSig);

      // Build <select> options BEFORE bindValue per §5.2
      select = document.createElement("select");
      for (const optVal of ["viewer", "editor", "admin"]) {
        const opt = document.createElement("option");
        opt.value = optVal;
        opt.textContent = optVal;
        select.appendChild(opt);
      }
      bindValue(select, roleSig);

      checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      bindChecked(checkbox, agreeSig);

      return [input, textarea, select, checkbox];
    }, container);

    expect(input.value).toBe("Ada");
    expect(inputValueWrites).toBe(1);
    expect(textarea.value).toBe("Hello");
    expect(select.value).toBe("editor");
    expect(checkbox.checked).toBe(true);

    // Simulate user typing into input: DOM -> Model updates signal, Model -> DOM sees equal value and skips write!
    const protoSet = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    protoSet.call(input, "Ada L");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(textSig.peek()).toBe("Ada L");
    expect(inputValueWrites).toBe(1); // ZERO redundant DOM write!

    // Textarea DOM -> Model -> DOM
    textarea.value = "Updated bio";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(bioSig.peek()).toBe("Updated bio");
    bioSig.set("External bio");
    expect(textarea.value).toBe("External bio");

    // Select DOM -> Model -> DOM
    select.value = "admin";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(roleSig.peek()).toBe("admin");
    roleSig.set("viewer");
    expect(select.value).toBe("viewer");

    // Checkbox DOM -> Model -> DOM (via both change and input)
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    expect(agreeSig.peek()).toBe(false);
    agreeSig.set(true);
    expect(checkbox.checked).toBe(true);
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event("input", { bubbles: true }));
    expect(agreeSig.peek()).toBe(false);

    dispose();
  });

  it("works with explicit binding({ get, set }) adapters", () => {
    const container = document.createElement("div");
    const raw = signal("hello");
    const upperBinding = binding<string>({
      get: () => raw.get().toUpperCase(),
      set: (next) => raw.set(next.trim().toLowerCase()),
    });

    let input!: HTMLInputElement;
    const dispose = mount(() => {
      input = document.createElement("input");
      bindValue(input, upperBinding);
      return input;
    }, container);

    expect(input.value).toBe("HELLO");

    input.value = "  world  ";
    input.dispatchEvent(new Event("input"));
    expect(raw.peek()).toBe("world");
    expect(input.value).toBe("WORLD");

    dispose();
  });

  it("reconciles DOM when a normalizing or rejecting binding keeps the underlying signal unchanged", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    const letters = signal("ABC");
    const lettersOnly = binding<string>({
      get: () => letters.get(),
      set: (next) => letters.set(next.replace(/[^A-Z]/g, "")),
    });

    const lockedChecked = signal(true);
    const allowToggle = signal(false);
    const guardedChecked = binding<boolean>({
      get: () => lockedChecked.get(),
      set: (next) => {
        if (allowToggle.peek()) {
          lockedChecked.set(next);
        }
      },
    });

    let input!: HTMLInputElement;
    let checkbox!: HTMLInputElement;

    const dispose = mount(() => {
      input = document.createElement("input");
      input.type = "text";
      bindValue(input, lettersOnly);

      checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      bindChecked(checkbox, guardedChecked);

      return [input, checkbox];
    }, container);

    expect(input.value).toBe("ABC");
    expect(checkbox.checked).toBe(true);

    // User types invalid digit ("ABC1"): normalized value is still "ABC" (signal unchanged),
    // so DOM must reconcile back to "ABC" instead of diverging!
    input.focus();
    input.value = "ABC1";
    input.setSelectionRange(4, 4);
    input.dispatchEvent(new Event("input"));
    expect(letters.peek()).toBe("ABC");
    expect(input.value).toBe("ABC");
    expect(input.selectionStart).toBe(3);
    expect(input.selectionEnd).toBe(3);

    // Rejecting checkbox binding keeps checked=true when user attempts to uncheck
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event("change"));
    expect(lockedChecked.peek()).toBe(true);
    expect(checkbox.checked).toBe(true);

    // Once allowed, toggling updates both model and DOM normally
    allowToggle.set(true);
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event("change"));
    expect(lockedChecked.peek()).toBe(false);
    expect(checkbox.checked).toBe(false);

    dispose();
  });

  it("rejects read-only targets (computed, readonly, plain object) with LOOM_RUNTIME_READONLY_BINDING", () => {
    const sig = signal("abc");
    const ro = readonly(sig);
    const comp = computed(() => sig.get().toUpperCase());
    const boolSig = signal(true);
    const roBool = readonly(boolSig);

    const diagnostics: LoomDiagnostic[] = [];
    const stopDiag = onRuntimeDiagnostic((d) => diagnostics.push(d));

    const input = document.createElement("input");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";

    try {
      for (const bad of [ro, comp, { get: () => "x" }, null]) {
        let caught: unknown;
        try {
          bindValue(input, bad as unknown as Bindable<string>);
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(LoomRuntimeError);
        const runtimeErr = caught as LoomRuntimeError;
        expect(runtimeErr.code).toBe("LOOM_RUNTIME_READONLY_BINDING");
        expect(runtimeErr.diagnostic.schemaVersion).toBe("1.0.0");
      }

      let caughtChecked: unknown;
      try {
        bindChecked(checkbox, roBool as unknown as Bindable<boolean>);
      } catch (err) {
        caughtChecked = err;
      }
      expect(caughtChecked).toBeInstanceOf(LoomRuntimeError);
      expect((caughtChecked as LoomRuntimeError).code).toBe("LOOM_RUNTIME_READONLY_BINDING");
      expect(diagnostics.length).toBe(5);
      expect(diagnostics.every((d) => d.code === "LOOM_RUNTIME_READONLY_BINDING")).toBe(true);
    } finally {
      stopDiag();
    }
  });

  it("preserves and clamps selection on focused text controls during external updates, and guards number/email inputs", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    const textSig = signal("abcdefgh");
    const numSig = signal("123");
    const emailSig = signal("a@b.com");

    let textInput!: HTMLInputElement;
    let numInput!: HTMLInputElement;
    let emailInput!: HTMLInputElement;

    const dispose = mount(() => {
      textInput = document.createElement("input");
      textInput.type = "text";
      bindValue(textInput, textSig);

      numInput = document.createElement("input");
      numInput.type = "number";
      // Simulate real browser InvalidStateError if selection APIs are touched on number input
      Object.defineProperty(numInput, "selectionStart", {
        configurable: true,
        get() {
          throw new DOMException("InvalidStateError", "InvalidStateError");
        },
      });
      bindValue(numInput, numSig);

      emailInput = document.createElement("input");
      emailInput.type = "email";
      bindValue(emailInput, emailSig);

      return [textInput, numInput, emailInput];
    }, container);

    textInput.focus();
    textInput.setSelectionRange(2, 6);
    expect(document.activeElement).toBe(textInput);

    // External update to a longer string preserves (2, 6)
    textSig.set("0123456789");
    expect(textInput.value).toBe("0123456789");
    expect(textInput.selectionStart).toBe(2);
    expect(textInput.selectionEnd).toBe(6);

    // External update to a shorter string clamps to [0, 3]
    textSig.set("xyz");
    expect(textInput.value).toBe("xyz");
    expect(textInput.selectionStart).toBe(2);
    expect(textInput.selectionEnd).toBe(3);

    // External update to empty string clamps to [0, 0]
    textSig.set("");
    expect(textInput.value).toBe("");
    expect(textInput.selectionStart).toBe(0);
    expect(textInput.selectionEnd).toBe(0);

    // Focused number & email inputs update cleanly without throwing InvalidStateError
    numInput.focus();
    expect(() => numSig.set("456")).not.toThrow();
    expect(numInput.value).toBe("456");

    emailInput.focus();
    expect(() => emailSig.set("ada@loom.dev")).not.toThrow();
    expect(emailInput.value).toBe("ada@loom.dev");

    dispose();
  });

  it("handles IME composition across input-before-compositionend ordering and deferred external updates", () => {
    const container = document.createElement("div");
    const val = signal("hello");
    const observed: string[] = [];
    let input!: HTMLInputElement;

    const dispose = mount(() => {
      effect(() => {
        observed.push(val.get());
      });
      input = document.createElement("input");
      input.type = "text";
      bindValue(input, val);
      return input;
    }, container);

    expect(observed).toEqual(["hello"]);

    // Ordering A: compositionstart -> input(isComposing: true) -> compositionend
    input.dispatchEvent(new Event("compositionstart"));
    input.value = "hellon";
    const midInput = new Event("input");
    Object.defineProperty(midInput, "isComposing", { value: true });
    input.dispatchEvent(midInput);
    expect(val.peek()).toBe("hello"); // Must NOT commit while composing
    expect(observed).toEqual(["hello"]);

    input.value = "hello日本";
    input.dispatchEvent(new Event("compositionend"));
    expect(val.peek()).toBe("hello日本");
    expect(observed).toEqual(["hello", "hello日本"]);

    // External model update while composing is deferred and reconciles when composition ends without user edits
    input.dispatchEvent(new Event("compositionstart"));
    val.set("external-override");
    expect(input.value).toBe("hello日本"); // Deferred! Composition buffer not disrupted.
    input.dispatchEvent(new Event("compositionend"));
    expect(input.value).toBe("external-override"); // Reconciled!
    expect(val.peek()).toBe("external-override");

    dispose();
  });

  it("handles IME compositionend-before-input ordering and normalizing bindings cleanly", () => {
    const container = document.createElement("div");
    const raw = signal("init");
    const upper = binding<string>({
      get: () => raw.get().toUpperCase(),
      set: (v) => raw.set(v.toLowerCase()),
    });
    let input!: HTMLInputElement;

    const dispose = mount(() => {
      input = document.createElement("input");
      bindValue(input, upper);
      return input;
    }, container);

    expect(input.value).toBe("INIT");

    // Ordering B: compositionstart -> input(isComposing) -> compositionend -> input(isComposing: false)
    input.dispatchEvent(new Event("compositionstart"));
    const composingInput = new Event("input");
    Object.defineProperty(composingInput, "isComposing", { value: true });
    input.dispatchEvent(composingInput);
    expect(raw.peek()).toBe("init");

    // compositionend fires BEFORE final input updates value
    input.dispatchEvent(new Event("compositionend"));
    expect(raw.peek()).toBe("init");

    // Final input arrives after compositionend with isComposing: false
    input.value = "cafe";
    const finalInput = new Event("input");
    Object.defineProperty(finalInput, "isComposing", { value: false });
    input.dispatchEvent(finalInput);
    expect(raw.peek()).toBe("cafe");
    expect(input.value).toBe("CAFE");

    // Normalizing binding during standard compositionend commits and reconciles normalized output
    input.dispatchEvent(new Event("compositionstart"));
    input.value = "mixedCase";
    input.dispatchEvent(new Event("compositionend"));
    expect(raw.peek()).toBe("mixedcase");
    expect(input.value).toBe("MIXEDCASE");

    dispose();
  });

  it("coalesces native form reset across multiple bound controls into one microtask + batch and respects preventDefault", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    const name = signal("initial-name");
    const notes = signal("initial-notes");
    const role = signal("a");
    const subscribed = signal(false);

    let form!: HTMLFormElement;
    let nameEl!: HTMLInputElement;
    let notesEl!: HTMLTextAreaElement;
    let roleEl!: HTMLSelectElement;
    let checkEl!: HTMLInputElement;
    let effectRuns = 0;

    const baselineListeners = getDomRuntimeStats().activeListeners;

    const dispose = mount(() => {
      effect(() => {
        name.get();
        notes.get();
        role.get();
        subscribed.get();
        effectRuns += 1;
      });

      form = document.createElement("form");
      nameEl = document.createElement("input");
      nameEl.defaultValue = "default-name";

      notesEl = document.createElement("textarea");
      notesEl.defaultValue = "default-notes";

      roleEl = document.createElement("select");
      const optA = document.createElement("option");
      optA.value = "a";
      optA.defaultSelected = true;
      const optB = document.createElement("option");
      optB.value = "b";
      roleEl.append(optA, optB);

      checkEl = document.createElement("input");
      checkEl.type = "checkbox";
      checkEl.defaultChecked = true;

      form.append(nameEl, notesEl, roleEl, checkEl);

      bindValue(nameEl, name);
      bindValue(notesEl, notes);
      bindValue(roleEl, role);
      bindChecked(checkEl, subscribed);

      return form;
    }, container);

    expect(effectRuns).toBe(1);

    // Mutate all 4 signals away from their form defaults
    name.set("edited-name");
    notes.set("edited-notes");
    role.set("b");
    subscribed.set(false);
    const runsBeforeReset = effectRuns;

    // Trigger native form.reset()
    form.reset();
    await flushMicrotasks();

    // All 4 controls synced in ONE coalesced batch -> effect ran ONLY ONCE!
    expect(name.peek()).toBe("default-name");
    expect(notes.peek()).toBe("default-notes");
    expect(role.peek()).toBe("a");
    expect(subscribed.peek()).toBe(true);
    expect(effectRuns).toBe(runsBeforeReset + 1);

    // Now test preventDefault() on reset skips automatic DOM -> model sync
    name.set("custom-keep");
    let disposePrevent!: () => void;
    createRoot((d) => {
      disposePrevent = d;
      addEvent(form, "reset", (e) => {
        e.preventDefault();
      });
    });
    const runsBeforePrevented = effectRuns;
    form.reset();
    await flushMicrotasks();

    expect(name.peek()).toBe("custom-keep");
    expect(effectRuns).toBe(runsBeforePrevented);

    disposePrevent();
    dispose();
    expect(getDomRuntimeStats().activeListeners).toBe(baselineListeners);
  });

  it("supports the numeric draft editing pattern without fighting intermediate inputs or caret", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    const draft = signal("12");
    const committed = signal(12);
    const parsed = computed(() => {
      const s = draft.get().trim();
      if (s === "") return { ok: false as const, reason: "empty" as const };
      if (s === "-" || s === "." || s === "-." || s.endsWith(".")) {
        return { ok: false as const, reason: "incomplete" as const };
      }
      const n = Number(s);
      if (!Number.isFinite(n)) return { ok: false as const, reason: "invalid" as const };
      return { ok: true as const, value: n };
    });

    let input!: HTMLInputElement;
    const dispose = mount(() => {
      input = document.createElement("input");
      input.type = "text";
      bindValue(input, draft);
      addEvent(input, "blur", () => {
        const res = parsed.peek();
        if (res.ok) {
          committed.set(res.value);
        }
      });
      return input;
    }, container);

    for (const intermediate of ["", "-", ".", "-.", "12."]) {
      input.value = intermediate;
      input.dispatchEvent(new Event("input"));
      expect(draft.peek()).toBe(intermediate);
      expect(input.value).toBe(intermediate);
      expect(parsed.peek().ok).toBe(false);
    }

    input.value = "-12.5";
    input.dispatchEvent(new Event("input"));
    expect(parsed.peek()).toEqual({ ok: true, value: -12.5 });
    input.dispatchEvent(new Event("blur"));
    expect(committed.peek()).toBe(-12.5);

    dispose();
  });

  it("attaches form reset even when control is bound before insertion into form and guards against disposal before microtask", async () => {
    const container = document.createElement("div");
    const val = signal("edited");
    let form!: HTMLFormElement;
    let input!: HTMLInputElement;

    const dispose = mount(() => {
      form = document.createElement("form");
      input = document.createElement("input");
      input.defaultValue = "orig";
      // Bound BEFORE appending to form (cross-component scenario)
      bindValue(input, val);
      form.appendChild(input);
      return form;
    }, container);

    await flushMicrotasks();
    expect(val.peek()).toBe("edited");

    form.reset();
    await flushMicrotasks();
    expect(val.peek()).toBe("orig");

    // Trigger reset then dispose immediately BEFORE microtask fires -> no stale write!
    val.set("before-dispose");
    form.reset();
    dispose();
    await flushMicrotasks();
    expect(val.peek()).toBe("before-dispose");
  });

  it("reconciles native reset even when browser resets DOM values after the microtask checkpoint", async () => {
    const container = document.createElement("div");
    const val = signal("dirty");
    let form!: HTMLFormElement;
    let input!: HTMLInputElement;

    const dispose = mount(() => {
      form = document.createElement("form");
      input = document.createElement("input");
      input.defaultValue = "clean-default";
      form.appendChild(input);
      bindValue(input, val);
      return form;
    }, container);

    expect(input.value).toBe("dirty");

    // Simulate Chromium native <button type="reset"> timing: "reset" event dispatches and microtask
    // runs BEFORE C++ default action restores input.value to defaultValue.
    form.dispatchEvent(new Event("reset", { bubbles: true, cancelable: true }));
    await flushMicrotasks();
    expect(val.peek()).toBe("dirty"); // microtask ran while DOM was still pre-reset

    // Now C++ default action resets input.value synchronously right before the fallback macrotask
    input.value = "clean-default";
    await new Promise<void>((resolve) => setTimeout(resolve, 15));

    expect(val.peek()).toBe("clean-default");
    dispose();
  });
});
