import type { Accessor } from "solid-js";
import { isBindable, type Bindable } from "@loom-ui/core";
import {
  adjustSolidStats,
  createSolidRuntimeError,
  getNodeRuntimeId,
  getSolidDevHooks,
  IS_SOLID_DEV,
  notifySolidDomUpdate,
  registerSolidDomBinding,
  runSolidAction,
  type SolidDevMeta,
} from "./internal.js";
import { batch, effect, getOwner, onCleanup, untrack } from "./reactivity.js";

export type BindValueElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

declare const rawHtmlBrand: unique symbol;
const RAW_HTML_SYMBOL = Symbol("loom.rawHtml");

export interface RawHtmlValue {
  readonly [rawHtmlBrand]: true;
  readonly html: string;
}

/**
 * Explicitly brands a trusted HTML string for use with `applyRawHtml`.
 * Plain strings and unbranded objects are rejected at both compile time and runtime.
 */
export function rawHtml(html: string): RawHtmlValue {
  const str = typeof html === "string" ? html : String(html);
  return Object.freeze({
    [RAW_HTML_SYMBOL]: true,
    html: str,
  }) as unknown as RawHtmlValue;
}

export function isRawHtmlValue(value: unknown): value is RawHtmlValue {
  return (
    value !== null &&
    typeof value === "object" &&
    (value as Record<symbol, unknown>)[RAW_HTML_SYMBOL] === true &&
    typeof (value as { html?: unknown }).html === "string"
  );
}

declare module "solid-js" {
  namespace JSX {
    interface Directives {
      bindValue: Bindable<string>;
      bindChecked: Bindable<boolean>;
      applyRawHtml: RawHtmlValue | null | undefined;
    }
  }
}

const SELECTION_INPUT_TYPES = new Set(["text", "search", "url", "tel", "password"]);

function isDomElement(value: unknown): value is Element {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as { tagName?: unknown }).tagName === "string" &&
    typeof (value as { addEventListener?: unknown }).addEventListener === "function"
  );
}

function isSelectionCapable(el: BindValueElement): el is HTMLInputElement | HTMLTextAreaElement {
  const tag = el.tagName.toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const type = ((el as HTMLInputElement).type || "text").toLowerCase();
    return SELECTION_INPUT_TYPES.has(type);
  }
  return false;
}

function applyValuePreservingSelection(el: BindValueElement, nextValue: string): void {
  if (el.value === nextValue) {
    return;
  }

  const doc = el.ownerDocument;
  const isFocused = doc !== null && doc.activeElement === el;
  const supportsSelection = isSelectionCapable(el);

  let selStart: number | null = null;
  let selEnd: number | null = null;
  let selDir: "forward" | "backward" | "none" | undefined = undefined;

  if (isFocused && supportsSelection) {
    try {
      selStart = el.selectionStart;
      selEnd = el.selectionEnd;
      selDir = el.selectionDirection ?? undefined;
    } catch {
      selStart = null;
      selEnd = null;
    }
  }

  el.value = nextValue;

  if (isFocused && supportsSelection && selStart !== null && selEnd !== null) {
    const max = nextValue.length;
    const clampedStart = Math.max(0, Math.min(selStart, max));
    const clampedEnd = Math.max(0, Math.min(selEnd, max));
    try {
      if (selDir !== undefined) {
        el.setSelectionRange(clampedStart, clampedEnd, selDir);
      } else {
        el.setSelectionRange(clampedStart, clampedEnd);
      }
    } catch {
      // Guard against InvalidStateError on controls that disallow selection APIs.
    }
  }
}

interface FormResetEntry {
  disposed: boolean;
  sync: () => boolean;
}

interface FormResetState {
  entries: Set<FormResetEntry>;
  scheduled: boolean;
  pendingEvent: Event | null;
  fallbackTimer: ReturnType<typeof setTimeout> | null;
  listener: EventListener;
}

const formResetStates = new WeakMap<HTMLFormElement, FormResetState>();

function runFormResetSync(state: FormResetState): boolean {
  let anyChanged = false;
  const runSync = (): void => {
    for (const item of [...state.entries]) {
      if (!item.disposed && item.sync()) {
        anyChanged = true;
      }
    }
  };
  if (IS_SOLID_DEV && getSolidDevHooks() !== null) {
    runSolidAction({ name: "form:reset", eventName: "reset" }, runSync);
  } else {
    batch(runSync);
  }
  return anyChanged;
}

function attachFormResetEntry(form: HTMLFormElement, entry: FormResetEntry): () => void {
  let state = formResetStates.get(form);
  if (state === undefined) {
    const entries = new Set<FormResetEntry>();
    const newState: FormResetState = {
      entries,
      scheduled: false,
      pendingEvent: null,
      fallbackTimer: null,
      listener: (event: Event) => {
        if (event.defaultPrevented) {
          return;
        }
        newState.pendingEvent = event;
        if (newState.scheduled) {
          return;
        }
        newState.scheduled = true;
        queueMicrotask(() => {
          const ev = newState.pendingEvent;
          newState.pendingEvent = null;
          newState.scheduled = false;
          if (ev !== null && ev.defaultPrevented) {
            return;
          }
          if (newState.entries.size === 0) {
            return;
          }
          const changedInMicrotask = runFormResetSync(newState);
          // For native UI clicks on <button type="reset">, browsers run a WebIDL microtask
          // checkpoint immediately after event listeners return and BEFORE executing the C++
          // form reset default action. Schedule a coalesced post-default-action task when the
          // microtask saw pre-reset values so native reset clicks reconcile cleanly too.
          if (!changedInMicrotask && newState.entries.size > 0) {
            if (newState.fallbackTimer !== null) {
              clearTimeout(newState.fallbackTimer);
            }
            newState.fallbackTimer = setTimeout(() => {
              newState.fallbackTimer = null;
              if (ev !== null && ev.defaultPrevented) {
                return;
              }
              if (newState.entries.size === 0) {
                return;
              }
              runFormResetSync(newState);
            }, 0);
          }
        });
      },
    };
    form.addEventListener("reset", newState.listener);
    adjustSolidStats("activeListeners", 1);
    formResetStates.set(form, newState);
    state = newState;
  }

  state.entries.add(entry);

  let detached = false;
  return () => {
    if (detached) return;
    detached = true;
    entry.disposed = true;
    const cur = formResetStates.get(form);
    if (cur === undefined) return;
    cur.entries.delete(entry);
    if (cur.entries.size === 0) {
      if (cur.fallbackTimer !== null) {
        clearTimeout(cur.fallbackTimer);
        cur.fallbackTimer = null;
      }
      form.removeEventListener("reset", cur.listener);
      adjustSolidStats("activeListeners", -1);
      formResetStates.delete(form);
    }
  };
}

function registerFormReset(el: BindValueElement, sync: () => boolean): () => void {
  const entry: FormResetEntry = { disposed: false, sync };
  let detach: (() => void) | null = null;

  if (el.form !== null) {
    detach = attachFormResetEntry(el.form, entry);
  } else {
    queueMicrotask(() => {
      if (entry.disposed) return;
      if (el.form !== null) {
        detach = attachFormResetEntry(el.form, entry);
      }
    });
  }

  return () => {
    entry.disposed = true;
    if (detach !== null) {
      const fn = detach;
      detach = null;
      fn();
    }
  };
}

function assertBindableTarget<T>(
  target: unknown,
  bindingName: "bindValue" | "bindChecked",
  meta?: SolidDevMeta
): asserts target is Bindable<T> {
  if (isBindable(target)) {
    return;
  }
  const targetId = getNodeRuntimeId(target);
  const relatedIds: string[] = [];
  if (targetId !== undefined) {
    relatedIds.push(targetId);
  }
  if (IS_SOLID_DEV && meta?.compilerId !== undefined) {
    relatedIds.push(meta.compilerId);
  }
  throw createSolidRuntimeError(
    "LOOM_RUNTIME_READONLY_BINDING",
    `${bindingName} requires a writable Bindable<T> (signal or binding), but received a read-only or non-bindable target.`,
    "Pass a Writable<T> signal or an explicit binding({ get, set }) adapter instead of a Computed or ReadonlySignal.",
    {
      ...(IS_SOLID_DEV && meta?.location !== undefined ? { location: meta.location } : {}),
      relatedIds,
      details: { bindingName },
    }
  );
}

function attachBindValue(
  el: BindValueElement,
  target: Bindable<string>,
  meta?: SolidDevMeta
): void {
  assertBindableTarget<string>(target, "bindValue", meta);

  const owner = getOwner();
  if (owner !== null && owner.disposed) {
    return;
  }

  const targetId = getNodeRuntimeId(target);
  const bindingHandle = registerSolidDomBinding("bindValue", owner?.id ?? null, meta, targetId);
  const isSelect = el.tagName.toUpperCase() === "SELECT";

  let isComposing = false;
  let valueAtCompositionStart = "";
  let hasDeferredModelValue = false;
  let disposed = false;

  const commitDomValue = (eventName: string): void => {
    if (disposed) return;
    const domValue = el.value;
    if (Object.is(target.peek(), domValue)) {
      return;
    }
    const write = (): void => {
      target.set(domValue);
    };
    if (IS_SOLID_DEV && getSolidDevHooks() !== null) {
      runSolidAction(
        {
          name: meta?.name ?? `bindValue:${eventName}`,
          ...(bindingHandle.id !== null ? { bindingId: bindingHandle.id } : {}),
          ...(meta?.compilerId !== undefined ? { compilerId: meta.compilerId } : {}),
          ...(meta?.location !== undefined ? { location: meta.location } : {}),
          eventName,
        },
        write
      );
    } else {
      batch(write);
    }

    // Reconcile DOM if a normalizing/rejecting binding left target.peek() different from el.value
    // without triggering a Model -> DOM signal change.
    if (!disposed && !isComposing) {
      const authoritative = target.peek();
      const authStr =
        authoritative === null || authoritative === undefined ? "" : String(authoritative);
      if (el.value !== authStr) {
        applyValuePreservingSelection(el, authStr);
        notifySolidDomUpdate(bindingHandle, authStr, "bindValue:reconcile");
      }
    }
  };

  // 1. Model -> DOM (single reactive effect; skips redundant DOM writes).
  effect(
    () => {
      const raw = target.get();
      const next = raw === null || raw === undefined ? "" : String(raw);
      if (isComposing) {
        hasDeferredModelValue = true;
        return;
      }
      hasDeferredModelValue = false;
      if (el.value !== next) {
        applyValuePreservingSelection(el, next);
        notifySolidDomUpdate(bindingHandle, next, "bindValue");
      }
    },
    { name: meta?.name ?? "dom:bindValue" }
  );

  // 2. DOM -> Model (event-driven batched writes + full IME policy for text controls).
  const onInput: EventListener = (event: Event) => {
    if (isComposing || (event as InputEvent).isComposing === true) {
      return;
    }
    commitDomValue("input");
  };

  const onChange: EventListener = () => {
    if (isComposing) return;
    commitDomValue("change");
  };

  const onCompositionStart: EventListener = () => {
    isComposing = true;
    valueAtCompositionStart = el.value;
    hasDeferredModelValue = false;
  };

  const onCompositionEnd: EventListener = () => {
    isComposing = false;
    const domValue = el.value;
    const userChangedDuringComposition = domValue !== valueAtCompositionStart;

    if (userChangedDuringComposition) {
      if (!Object.is(target.peek(), domValue)) {
        commitDomValue("compositionend");
      }
      const authoritative = target.peek();
      const authStr =
        authoritative === null || authoritative === undefined ? "" : String(authoritative);
      if (el.value !== authStr) {
        applyValuePreservingSelection(el, authStr);
        notifySolidDomUpdate(bindingHandle, authStr, "bindValue:reconcile");
      }
    } else if (hasDeferredModelValue) {
      const authoritative = target.peek();
      const authStr =
        authoritative === null || authoritative === undefined ? "" : String(authoritative);
      if (el.value !== authStr) {
        applyValuePreservingSelection(el, authStr);
        notifySolidDomUpdate(bindingHandle, authStr, "bindValue:reconcile");
      }
    } else if (!Object.is(target.peek(), domValue)) {
      commitDomValue("compositionend");
    }

    hasDeferredModelValue = false;
  };

  el.addEventListener("input", onInput);
  adjustSolidStats("activeListeners", 1);

  if (isSelect) {
    el.addEventListener("change", onChange);
    adjustSolidStats("activeListeners", 1);
  } else {
    el.addEventListener("compositionstart", onCompositionStart);
    el.addEventListener("compositionend", onCompositionEnd);
    adjustSolidStats("activeListeners", 2);
  }

  // 3. Coalesced native <form> reset handling.
  const detachFormReset = registerFormReset(el, () => {
    if (disposed) return false;
    isComposing = false;
    hasDeferredModelValue = false;
    const postReset = el.value;
    if (!Object.is(target.peek(), postReset)) {
      target.set(postReset);
      return true;
    }
    return false;
  });

  if (owner !== null) {
    onCleanup(() => {
      if (disposed) return;
      disposed = true;
      el.removeEventListener("input", onInput);
      adjustSolidStats("activeListeners", -1);
      if (isSelect) {
        el.removeEventListener("change", onChange);
        adjustSolidStats("activeListeners", -1);
      } else {
        el.removeEventListener("compositionstart", onCompositionStart);
        el.removeEventListener("compositionend", onCompositionEnd);
        adjustSolidStats("activeListeners", -2);
      }
      detachFormReset();
      bindingHandle.dispose();
    });
  }
}

export function bindValue(
  target: Bindable<string>,
  meta?: SolidDevMeta
): (el: BindValueElement) => void;
export function bindValue(
  el: BindValueElement,
  target: Bindable<string> | Accessor<Bindable<string>>,
  meta?: SolidDevMeta
): void;
export function bindValue(
  elOrTarget: BindValueElement | Bindable<string>,
  targetOrMeta?: Bindable<string> | Accessor<Bindable<string>> | SolidDevMeta,
  meta?: SolidDevMeta
): ((el: BindValueElement) => void) | void {
  if (isDomElement(elOrTarget)) {
    const resolvedTarget =
      typeof targetOrMeta === "function" ? untrack(targetOrMeta) : targetOrMeta;
    attachBindValue(elOrTarget as BindValueElement, resolvedTarget as Bindable<string>, meta);
    return;
  }

  const devMeta = targetOrMeta as SolidDevMeta | undefined;
  assertBindableTarget<string>(elOrTarget, "bindValue", devMeta);
  return (el: BindValueElement) => {
    attachBindValue(el, elOrTarget, devMeta);
  };
}

function attachBindChecked(
  el: HTMLInputElement,
  target: Bindable<boolean>,
  meta?: SolidDevMeta
): void {
  assertBindableTarget<boolean>(target, "bindChecked", meta);

  const owner = getOwner();
  if (owner !== null && owner.disposed) {
    return;
  }

  const targetId = getNodeRuntimeId(target);
  const bindingHandle = registerSolidDomBinding("bindChecked", owner?.id ?? null, meta, targetId);
  let disposed = false;

  const commitDomChecked = (eventName: string): void => {
    if (disposed) return;
    const domChecked = Boolean(el.checked);
    if (Object.is(target.peek(), domChecked)) {
      return;
    }
    const write = (): void => {
      target.set(domChecked);
    };
    if (IS_SOLID_DEV && getSolidDevHooks() !== null) {
      runSolidAction(
        {
          name: meta?.name ?? `bindChecked:${eventName}`,
          ...(bindingHandle.id !== null ? { bindingId: bindingHandle.id } : {}),
          ...(meta?.compilerId !== undefined ? { compilerId: meta.compilerId } : {}),
          ...(meta?.location !== undefined ? { location: meta.location } : {}),
          eventName,
        },
        write
      );
    } else {
      batch(write);
    }

    // Reconcile DOM if a rejecting binding kept target.peek() unchanged.
    if (!disposed) {
      const authoritative = Boolean(target.peek());
      if (el.checked !== authoritative) {
        el.checked = authoritative;
        notifySolidDomUpdate(bindingHandle, authoritative, "bindChecked:reconcile");
      }
    }
  };

  // 1. Model -> DOM (single reactive effect; skips redundant writes).
  effect(
    () => {
      const next = Boolean(target.get());
      if (el.checked !== next) {
        el.checked = next;
        notifySolidDomUpdate(bindingHandle, next, "bindChecked");
      }
    },
    { name: meta?.name ?? "dom:bindChecked" }
  );

  // 2. DOM -> Model ("change" and "input" for checkboxes).
  const onChange: EventListener = () => {
    commitDomChecked("change");
  };
  const onInput: EventListener = () => {
    commitDomChecked("input");
  };

  el.addEventListener("change", onChange);
  el.addEventListener("input", onInput);
  adjustSolidStats("activeListeners", 2);

  // 3. Coalesced native <form> reset handling.
  const detachFormReset = registerFormReset(el, () => {
    if (disposed) return false;
    const postReset = Boolean(el.checked);
    if (!Object.is(target.peek(), postReset)) {
      target.set(postReset);
      return true;
    }
    return false;
  });

  if (owner !== null) {
    onCleanup(() => {
      if (disposed) return;
      disposed = true;
      el.removeEventListener("change", onChange);
      el.removeEventListener("input", onInput);
      adjustSolidStats("activeListeners", -2);
      detachFormReset();
      bindingHandle.dispose();
    });
  }
}

export function bindChecked(
  target: Bindable<boolean>,
  meta?: SolidDevMeta
): (el: HTMLInputElement) => void;
export function bindChecked(
  el: HTMLInputElement,
  target: Bindable<boolean> | Accessor<Bindable<boolean>>,
  meta?: SolidDevMeta
): void;
export function bindChecked(
  elOrTarget: HTMLInputElement | Bindable<boolean>,
  targetOrMeta?: Bindable<boolean> | Accessor<Bindable<boolean>> | SolidDevMeta,
  meta?: SolidDevMeta
): ((el: HTMLInputElement) => void) | void {
  if (isDomElement(elOrTarget)) {
    const resolvedTarget =
      typeof targetOrMeta === "function" ? untrack(targetOrMeta) : targetOrMeta;
    attachBindChecked(elOrTarget as HTMLInputElement, resolvedTarget as Bindable<boolean>, meta);
    return;
  }

  const devMeta = targetOrMeta as SolidDevMeta | undefined;
  assertBindableTarget<boolean>(elOrTarget, "bindChecked", devMeta);
  return (el: HTMLInputElement) => {
    attachBindChecked(el, elOrTarget, devMeta);
  };
}

export type RawHtmlInput =
  | RawHtmlValue
  | null
  | undefined
  | Accessor<RawHtmlValue | null | undefined>;

function attachRawHtml(
  el: Element,
  input: RawHtmlInput,
  meta?: SolidDevMeta
): void {
  const owner = getOwner();
  if (owner !== null && owner.disposed) {
    return;
  }

  const accessor: Accessor<RawHtmlValue | null | undefined> =
    typeof input === "function" ? input : () => input;
  const bindingHandle = registerSolidDomBinding("rawHtml", owner?.id ?? null, meta);
  let prevHtml: string | null = null;

  effect(
    () => {
      const next = accessor();
      if (next === null || next === undefined) {
        if (prevHtml !== "" && (prevHtml !== null || el.innerHTML !== "")) {
          el.innerHTML = "";
          prevHtml = "";
          notifySolidDomUpdate(bindingHandle, "", "rawHtml");
        }
        return;
      }

      if (!isRawHtmlValue(next)) {
        throw new TypeError(
          "applyRawHtml() requires a RawHtmlValue created via rawHtml(html); plain strings and unbranded objects are rejected."
        );
      }

      if (prevHtml !== next.html) {
        el.innerHTML = next.html;
        prevHtml = next.html;
        notifySolidDomUpdate(bindingHandle, next.html, "rawHtml");
      }
    },
    { name: meta?.name ?? "dom:rawHtml" }
  );

  if (owner !== null) {
    onCleanup(() => {
      bindingHandle.dispose();
    });
  }
}

export function applyRawHtml(
  value: RawHtmlInput,
  meta?: SolidDevMeta
): (el: Element) => void;
export function applyRawHtml(
  el: Element,
  value: RawHtmlInput,
  meta?: SolidDevMeta
): void;
export function applyRawHtml(
  elOrValue: Element | RawHtmlInput,
  valueOrMeta?: RawHtmlInput | SolidDevMeta,
  meta?: SolidDevMeta
): ((el: Element) => void) | void {
  if (isDomElement(elOrValue)) {
    attachRawHtml(elOrValue, valueOrMeta as RawHtmlInput, meta);
    return;
  }

  // Validate eager non-accessor values immediately so passing an unbranded string throws right away.
  if (
    elOrValue !== null &&
    elOrValue !== undefined &&
    typeof elOrValue !== "function" &&
    !isRawHtmlValue(elOrValue)
  ) {
    throw new TypeError(
      "applyRawHtml() requires a RawHtmlValue created via rawHtml(html); plain strings and unbranded objects are rejected."
    );
  }

  const devMeta = valueOrMeta as SolidDevMeta | undefined;
  return (el: Element) => {
    attachRawHtml(el, elOrValue, devMeta);
  };
}
