import {
  batch,
  effect,
  getOwner,
  isBindable,
  onCleanup,
  type Bindable,
} from "@loom-ui/core";
import {
  createRuntimeError,
  getDevHooks,
  getNodeRuntimeId,
  IS_DEV,
  runAction,
} from "@loom-ui/core/internal";
import {
  decActiveListeners,
  incActiveListeners,
  notifyDomUpdate,
  registerDomBinding,
} from "./dev.js";
import type { DevBindingMeta } from "./types.js";

const SELECTION_INPUT_TYPES = new Set(["text", "search", "url", "tel", "password"]);

function isSelectionCapable(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
): el is HTMLInputElement | HTMLTextAreaElement {
  const tag = el.tagName.toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const type = ((el as HTMLInputElement).type || "text").toLowerCase();
    return SELECTION_INPUT_TYPES.has(type);
  }
  return false;
}

function applyValuePreservingSelection(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  nextValue: string
): void {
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
  if (IS_DEV && getDevHooks() !== null) {
    runAction({ name: "form:reset", eventName: "reset" }, runSync);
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
    incActiveListeners();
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
      decActiveListeners();
      formResetStates.delete(form);
    }
  };
}

function registerFormReset(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  sync: () => boolean
): () => void {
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
  meta?: DevBindingMeta
): asserts target is Bindable<T> {
  if (isBindable(target)) {
    return;
  }
  const targetId = getNodeRuntimeId(target);
  const relatedIds: string[] = [];
  if (targetId !== undefined) {
    relatedIds.push(targetId);
  }
  if (meta?.compilerId !== undefined) {
    relatedIds.push(meta.compilerId);
  }
  throw createRuntimeError(
    "LOOM_RUNTIME_READONLY_BINDING",
    `${bindingName} requires a writable Bindable<T> (signal or binding), but received a read-only or non-bindable target.`,
    "Pass a Writable<T> signal or an explicit binding({ get, set }) adapter instead of a Computed or ReadonlySignal.",
    {
      ...(meta?.location !== undefined ? { location: meta.location } : {}),
      relatedIds,
      details: { bindingName },
    }
  );
}

export function bindValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  target: Bindable<string>,
  meta?: DevBindingMeta
): void {
  assertBindableTarget<string>(target, "bindValue", meta);

  const owner = getOwner();
  if (owner !== null && owner.disposed) {
    return;
  }

  const targetId = getNodeRuntimeId(target);
  const binding = registerDomBinding("bindValue", meta, targetId, false);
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
    if (IS_DEV && getDevHooks() !== null) {
      runAction(
        {
          name: meta?.name ?? `bindValue:${eventName}`,
          ...(binding.id !== null ? { bindingId: binding.id } : {}),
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
        notifyDomUpdate(binding, authStr, "bindValue:reconcile");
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
        notifyDomUpdate(binding, next, "bindValue");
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
      // Reconcile if target normalized or rejected the committed value.
      const authoritative = target.peek();
      const authStr = authoritative === null || authoritative === undefined ? "" : String(authoritative);
      if (el.value !== authStr) {
        applyValuePreservingSelection(el, authStr);
        notifyDomUpdate(binding, authStr, "bindValue:reconcile");
      }
    } else if (hasDeferredModelValue) {
      // Composition ended without changing DOM text while an external model update was deferred.
      const authoritative = target.peek();
      const authStr = authoritative === null || authoritative === undefined ? "" : String(authoritative);
      if (el.value !== authStr) {
        applyValuePreservingSelection(el, authStr);
        notifyDomUpdate(binding, authStr, "bindValue:reconcile");
      }
    } else if (!Object.is(target.peek(), domValue)) {
      commitDomValue("compositionend");
    }

    hasDeferredModelValue = false;
  };

  el.addEventListener("input", onInput);
  incActiveListeners();

  if (isSelect) {
    el.addEventListener("change", onChange);
    incActiveListeners();
  } else {
    el.addEventListener("compositionstart", onCompositionStart);
    el.addEventListener("compositionend", onCompositionEnd);
    incActiveListeners();
    incActiveListeners();
  }

  // 3. Coalesced native <form> reset handling (§5.5).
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
      decActiveListeners();
      if (isSelect) {
        el.removeEventListener("change", onChange);
        decActiveListeners();
      } else {
        el.removeEventListener("compositionstart", onCompositionStart);
        el.removeEventListener("compositionend", onCompositionEnd);
        decActiveListeners();
        decActiveListeners();
      }
      detachFormReset();
      binding.dispose();
    });
  }
}

export function bindChecked(
  el: HTMLInputElement,
  target: Bindable<boolean>,
  meta?: DevBindingMeta
): void {
  assertBindableTarget<boolean>(target, "bindChecked", meta);

  const owner = getOwner();
  if (owner !== null && owner.disposed) {
    return;
  }

  const targetId = getNodeRuntimeId(target);
  const binding = registerDomBinding("bindChecked", meta, targetId, false);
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
    if (IS_DEV && getDevHooks() !== null) {
      runAction(
        {
          name: meta?.name ?? `bindChecked:${eventName}`,
          ...(binding.id !== null ? { bindingId: binding.id } : {}),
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
        notifyDomUpdate(binding, authoritative, "bindChecked:reconcile");
      }
    }
  };

  // 1. Model -> DOM (single reactive effect; skips redundant writes).
  effect(
    () => {
      const next = Boolean(target.get());
      if (el.checked !== next) {
        el.checked = next;
        notifyDomUpdate(binding, next, "bindChecked");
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
  incActiveListeners();
  incActiveListeners();

  // 3. Coalesced native <form> reset handling (§5.5).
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
      decActiveListeners();
      decActiveListeners();
      detachFormReset();
      binding.dispose();
    });
  }
}
