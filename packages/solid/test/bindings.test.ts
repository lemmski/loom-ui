// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyRawHtml,
  bindChecked,
  binding,
  bindValue,
  computed,
  createRoot,
  LoomRuntimeError,
  rawHtml,
  readonly,
  signal,
  type Bindable,
  type Computed,
  type LoomDiagnostic,
} from "@loom-ui/solid";
import { getSolidRuntimeStats, onSolidDiagnostic } from "@loom-ui/solid/internal";

afterEach(() => {
  document.body.innerHTML = "";
});

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("@loom-ui/solid two-way bindings & rawHtml", () => {
  it("enforces strict compile-time types on bindValue, bindChecked, applyRawHtml, and Solid JSX.Directives", () => {
    const strSig = signal("hi");
    const strComp = computed(() => strSig.get().toUpperCase());
    const strRo = readonly(strSig);
    const boolSig = signal(true);
    const boolComp = computed(() => !boolSig.get());
    const input = document.createElement("input");
    const div = document.createElement("div");

    // Compile-time checks (type assertions verified by tsc --noEmit):
    const validDirectiveValue: JSX.Directives["bindValue"] = strSig;
    const validDirectiveChecked: JSX.Directives["bindChecked"] = boolSig;
    const validDirectiveHtml: JSX.Directives["applyRawHtml"] = rawHtml("<b>ok</b>");
    expect(validDirectiveValue).toBe(strSig);
    expect(validDirectiveChecked).toBe(boolSig);
    expect(validDirectiveHtml?.html).toBe("<b>ok</b>");

    // @ts-expect-error Computed<string> MUST fail JSX.Directives["bindValue"]
    const _badDirVal: JSX.Directives["bindValue"] = strComp;
    // @ts-expect-error Computed<boolean> MUST fail JSX.Directives["bindChecked"]
    const _badDirChecked: JSX.Directives["bindChecked"] = boolComp;
    // @ts-expect-error plain string MUST fail JSX.Directives["applyRawHtml"]
    const _badDirHtml: JSX.Directives["applyRawHtml"] = "<b>unsafe</b>";
    void [_badDirVal, _badDirChecked, _badDirHtml];

    if (false as boolean) {
      // @ts-expect-error Computed<string> rejected by direct bindValue
      bindValue(input, strComp);
      // @ts-expect-error Computed<string> rejected by directive accessor bindValue
      bindValue(input, () => strComp);
      // @ts-expect-error ReadonlySignal<string> rejected by curried ref bindValue
      bindValue(strRo);
      // @ts-expect-error Computed<boolean> rejected by direct bindChecked
      bindChecked(input, boolComp);
      // @ts-expect-error Computed<boolean> rejected by directive accessor bindChecked
      bindChecked(input, () => boolComp);
      // @ts-expect-error Computed<boolean> rejected by curried ref bindChecked
      bindChecked(boolComp);
      // @ts-expect-error plain string rejected by applyRawHtml
      applyRawHtml(div, "<span>no</span>");
      // @ts-expect-error forged object rejected by applyRawHtml
      applyRawHtml(div, { html: "<span>no</span>" });
    }
  });

  it("throws always-on LOOM_RUNTIME_READONLY_BINDING across direct, directive-accessor, and curried-ref calls", () => {
    const base = signal("hello");
    const compStr: Computed<string> = computed(() => base.get());
    const roStr = readonly(base);
    const compBool: Computed<boolean> = computed(() => base.get().length > 0);
    const input = document.createElement("input");
    const diags: LoomDiagnostic[] = [];
    const off = onSolidDiagnostic((d) => diags.push(d));

    const expectReadonlyError = (fn: () => void): void => {
      let caught: unknown = null;
      try {
        fn();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(LoomRuntimeError);
      expect((caught as LoomRuntimeError).code).toBe("LOOM_RUNTIME_READONLY_BINDING");
    };

    expectReadonlyError(() => bindValue(input, compStr as unknown as Bindable<string>));
    expectReadonlyError(() => bindValue(input, () => roStr as unknown as Bindable<string>));
    expectReadonlyError(() => bindValue(compStr as unknown as Bindable<string>));
    expectReadonlyError(() => bindChecked(input, compBool as unknown as Bindable<boolean>));
    expectReadonlyError(() => bindChecked(input, () => compBool as unknown as Bindable<boolean>));
    expectReadonlyError(() => bindChecked(compBool as unknown as Bindable<boolean>));

    expect(diags.filter((d) => d.code === "LOOM_RUNTIME_READONLY_BINDING")).toHaveLength(6);
    off();
  });

  it("synchronizes input, textarea, select, and checkbox across directive, ref, and direct styles with zero redundant DOM writes", () => {
    const beforeStats = getSolidRuntimeStats();
    const textSig = signal("Ada");
    const bioSig = signal("Hello");
    const roleSig = signal("editor");
    const agreeSig = signal(true);

    let input!: HTMLInputElement;
    let textarea!: HTMLTextAreaElement;
    let select!: HTMLSelectElement;
    let checkbox!: HTMLInputElement;
    let inputValueWrites = 0;

    const dispose = createRoot((d) => {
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
      // SolidJS directive invocation style: bindValue(el, () => target)
      bindValue(input, () => textSig);

      // Curried ref style: ref={bindValue(bioSig)}
      textarea = document.createElement("textarea");
      bindValue(bioSig)(textarea);

      // <select> where options are appended after bindValue inside the same root
      select = document.createElement("select");
      bindValue(select, roleSig);
      for (const optVal of ["viewer", "editor", "admin"]) {
        const opt = document.createElement("option");
        opt.value = optVal;
        opt.textContent = optVal;
        select.appendChild(opt);
      }

      // SolidJS directive invocation style for checkbox
      checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      bindChecked(checkbox, () => agreeSig);

      document.body.append(input, textarea, select, checkbox);
      return d;
    });

    expect(input.value).toBe("Ada");
    expect(inputValueWrites).toBe(1);
    expect(textarea.value).toBe("Hello");
    expect(select.value).toBe("editor");
    expect(checkbox.checked).toBe(true);

    // User typing: DOM -> Model updates signal, Model -> DOM sees equal value -> ZERO redundant DOM write!
    const protoSet = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    protoSet.call(input, "Ada L");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(textSig.peek()).toBe("Ada L");
    expect(inputValueWrites).toBe(1);

    // Textarea & select & checkbox
    textarea.value = "Updated";
    textarea.dispatchEvent(new Event("input"));
    expect(bioSig.peek()).toBe("Updated");
    bioSig.set("External");
    expect(textarea.value).toBe("External");

    select.value = "admin";
    select.dispatchEvent(new Event("change"));
    expect(roleSig.peek()).toBe("admin");
    roleSig.set("viewer");
    expect(select.value).toBe("viewer");

    checkbox.checked = false;
    checkbox.dispatchEvent(new Event("change"));
    expect(agreeSig.peek()).toBe(false);
    agreeSig.set(true);
    expect(checkbox.checked).toBe(true);

    dispose();

    const afterStats = getSolidRuntimeStats();
    expect(afterStats.activeBindings).toBe(beforeStats.activeBindings);
    expect(afterStats.activeListeners).toBe(beforeStats.activeListeners);
  });

  it("reconciles normalizing/rejecting binding() adapters and clamps selection/caret on external updates", () => {
    const letters = signal("ABC");
    const lettersOnly = binding<string>({
      get: () => letters.get(),
      set: (next) => letters.set(next.replace(/[^A-Z]/g, "")),
    });

    const locked = signal(true);
    const lockedBind = binding<boolean>({
      get: () => locked.get(),
      set: () => {
        // Reject unchecking
      },
    });

    const textSig = signal("hello world");
    const numSig = signal("42");

    let normInput!: HTMLInputElement;
    let checkInput!: HTMLInputElement;
    let caretInput!: HTMLInputElement;
    let numInput!: HTMLInputElement;

    const dispose = createRoot((d) => {
      normInput = document.createElement("input");
      bindValue(normInput, lettersOnly);

      checkInput = document.createElement("input");
      checkInput.type = "checkbox";
      bindChecked(checkInput, lockedBind);

      caretInput = document.createElement("input");
      caretInput.type = "text";
      bindValue(caretInput, textSig);

      numInput = document.createElement("input");
      numInput.type = "number";
      bindValue(numInput, numSig);

      document.body.append(normInput, checkInput, caretInput, numInput);
      return d;
    });

    // Rejecting/normalizing binding reconciles DOM even when signal stays "ABC"
    normInput.value = "ABC123";
    normInput.dispatchEvent(new Event("input"));
    expect(letters.peek()).toBe("ABC");
    expect(normInput.value).toBe("ABC");

    checkInput.checked = false;
    checkInput.dispatchEvent(new Event("change"));
    expect(locked.peek()).toBe(true);
    expect(checkInput.checked).toBe(true);

    // Caret/selection clamping on focused text input
    caretInput.focus();
    caretInput.setSelectionRange(8, 10);
    textSig.set("hi");
    expect(caretInput.value).toBe("hi");
    expect(caretInput.selectionStart).toBe(2);
    expect(caretInput.selectionEnd).toBe(2);

    // Non-selection-capable input type="number" updates safely without InvalidStateError
    numInput.focus();
    numSig.set("99");
    expect(numInput.value).toBe("99");

    dispose();
  });

  it("handles IME composition across BOTH input-before-compositionend and compositionend-before-input orderings plus deferred external updates", () => {
    const sig = signal("init");
    let input!: HTMLInputElement;

    const dispose = createRoot((d) => {
      input = document.createElement("input");
      bindValue(input, sig);
      document.body.appendChild(input);
      return d;
    });

    // Ordering A: compositionstart -> input (while composing) -> compositionend
    input.dispatchEvent(new CompositionEvent("compositionstart"));
    input.value = "nihon";
    input.dispatchEvent(new InputEvent("input", { isComposing: true }));
    expect(sig.peek()).toBe("init"); // Not committed during composition!

    // External model update during composition MUST be deferred (not clobber composition buffer)
    sig.set("external-mid");
    expect(input.value).toBe("nihon");

    input.value = "日本";
    input.dispatchEvent(new InputEvent("input", { isComposing: true }));
    expect(sig.peek()).toBe("external-mid");
    input.dispatchEvent(new CompositionEvent("compositionend"));
    expect(sig.peek()).toBe("日本");
    expect(input.value).toBe("日本");

    // Ordering B: compositionstart -> compositionend -> trailing input
    input.dispatchEvent(new CompositionEvent("compositionstart"));
    input.value = "東京";
    input.dispatchEvent(new CompositionEvent("compositionend"));
    input.dispatchEvent(new InputEvent("input", { isComposing: false }));
    expect(sig.peek()).toBe("東京");

    // Ordering C: cancelled composition (DOM unchanged) applies deferred external model update
    input.dispatchEvent(new CompositionEvent("compositionstart"));
    sig.set("server-sync");
    expect(input.value).toBe("東京"); // Deferred while composing
    input.dispatchEvent(new CompositionEvent("compositionend"));
    expect(input.value).toBe("server-sync");
    expect(sig.peek()).toBe("server-sync");

    dispose();
  });

  it("syncs coalesced native and programmatic <form> reset events and respects defaultPrevented", async () => {
    const nameSig = signal("Alice");
    const agreeSig = signal(true);

    let form!: HTMLFormElement;
    let nameInput!: HTMLInputElement;
    let agreeInput!: HTMLInputElement;

    const dispose = createRoot((d) => {
      form = document.createElement("form");
      nameInput = document.createElement("input");
      nameInput.defaultValue = "DefaultName";
      agreeInput = document.createElement("input");
      agreeInput.type = "checkbox";
      agreeInput.defaultChecked = false;
      form.append(nameInput, agreeInput);
      document.body.appendChild(form);

      bindValue(nameInput, nameSig);
      bindChecked(agreeInput, agreeSig);
      return d;
    });

    expect(nameInput.value).toBe("Alice");
    expect(agreeInput.checked).toBe(true);

    // Programmatic form.reset()
    form.reset();
    await flushMicrotasks();
    expect(nameSig.peek()).toBe("DefaultName");
    expect(agreeSig.peek()).toBe(false);

    // Simulated Blink native <button type="reset"> timing: reset event fires BEFORE DOM values revert
    nameSig.set("Bob");
    agreeSig.set(true);
    expect(nameInput.value).toBe("Bob");

    const nativeResetEv = new Event("reset", { bubbles: true, cancelable: true });
    form.dispatchEvent(nativeResetEv);
    // Microtask runs while DOM still has pre-reset values -> triggers post-default-action fallback timer
    await flushMicrotasks();
    // Now browser applies default reset action
    nameInput.value = "DefaultName";
    agreeInput.checked = false;
    await new Promise((r) => setTimeout(r, 20));
    expect(nameSig.peek()).toBe("DefaultName");
    expect(agreeSig.peek()).toBe(false);

    // defaultPrevented reset must NOT overwrite model
    nameSig.set("Carol");
    const preventHandler = (e: Event): void => {
      e.preventDefault();
    };
    form.addEventListener("reset", preventHandler);
    form.dispatchEvent(new Event("reset", { bubbles: true, cancelable: true }));
    await flushMicrotasks();
    expect(nameSig.peek()).toBe("Carol");
    form.removeEventListener("reset", preventHandler);

    dispose();
  });

  it("enforces branded rawHtml() and reactive applyRawHtml() across directive, ref, and direct styles", () => {
    const htmlText = signal("<strong>Bold</strong>");
    let div!: HTMLDivElement;

    const dispose = createRoot((d) => {
      div = document.createElement("div");
      applyRawHtml(div, () => rawHtml(htmlText.get()));
      document.body.appendChild(div);
      return d;
    });

    expect(div.innerHTML).toBe("<strong>Bold</strong>");
    htmlText.set("<em>Italic</em>");
    expect(div.innerHTML).toBe("<em>Italic</em>");

    // Curried ref form
    const div2 = document.createElement("div");
    const dispose2 = createRoot((d) => {
      applyRawHtml(rawHtml("<span>Ref</span>"))(div2);
      return d;
    });
    expect(div2.innerHTML).toBe("<span>Ref</span>");

    // Runtime rejection of unbranded strings & forged objects
    expect(() => applyRawHtml("<b>nope</b>" as unknown as ReturnType<typeof rawHtml>)).toThrow(
      TypeError
    );
    expect(() =>
      applyRawHtml({ html: "<b>forged</b>" } as unknown as ReturnType<typeof rawHtml>)
    ).toThrow(TypeError);
    expect(() =>
      createRoot((d) => {
        applyRawHtml(div2, () => "<b>nope</b>" as unknown as ReturnType<typeof rawHtml>);
        return d;
      })
    ).toThrow(TypeError);

    dispose();
    dispose2();
  });
});
