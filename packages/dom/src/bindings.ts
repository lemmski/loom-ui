import { batch, effect, getOwner, onCleanup } from "@loom-ui/core";
import { getDevHooks, IS_DEV, runAction } from "@loom-ui/core/internal";
import {
  decActiveListeners,
  incActiveListeners,
  notifyDomUpdate,
  registerDevDomNodeOnly,
  registerDomBinding,
} from "./dev.js";
import {
  createRawHtmlValue,
  isRawHtmlValue,
  type DevBindingMeta,
  type RawHtmlValue,
} from "./types.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";

export function rawHtml(html: string): RawHtmlValue {
  return createRawHtmlValue(html);
}

export function setProp(
  el: Element,
  key: string,
  accessor: () => unknown,
  meta?: DevBindingMeta
): void {
  const owner = getOwner();
  if (owner !== null && owner.disposed) {
    return;
  }

  const binding = registerDomBinding("prop", meta);
  let hasPrev = false;
  let prev: unknown = undefined;

  effect(
    () => {
      const next = accessor();
      const record = el as unknown as Record<string, unknown>;
      if (hasPrev && Object.is(prev, next)) {
        return;
      }
      hasPrev = true;
      prev = next;
      if (!Object.is(record[key], next)) {
        record[key] = next;
        notifyDomUpdate(binding, next, key);
      }
    },
    { name: meta?.name ?? `dom:prop:${key}` }
  );
}

export function setAttr(
  el: Element,
  key: string,
  accessor: () => unknown,
  meta?: DevBindingMeta
): void {
  const owner = getOwner();
  if (owner !== null && owner.disposed) {
    return;
  }

  const binding = registerDomBinding("attr", meta);
  const isXlink = key.startsWith("xlink:");

  effect(
    () => {
      const next = accessor();
      if (next === null || next === undefined || next === false) {
        if (isXlink) {
          const local = key.slice(6);
          if (el.hasAttributeNS(XLINK_NS, local)) {
            el.removeAttributeNS(XLINK_NS, local);
            notifyDomUpdate(binding, null, key);
          }
        } else if (el.hasAttribute(key)) {
          el.removeAttribute(key);
          notifyDomUpdate(binding, null, key);
        }
        return;
      }

      const str = next === true ? "" : String(next);
      if (isXlink) {
        const local = key.slice(6);
        if (el.getAttributeNS(XLINK_NS, local) !== str) {
          el.setAttributeNS(XLINK_NS, key, str);
          notifyDomUpdate(binding, str, key);
        }
      } else if (el.getAttribute(key) !== str) {
        el.setAttribute(key, str);
        notifyDomUpdate(binding, str, key);
      }
    },
    { name: meta?.name ?? `dom:attr:${key}` }
  );
}

export function setClass(
  el: Element,
  accessor: () => string | null | undefined,
  meta?: DevBindingMeta
): void {
  const owner = getOwner();
  if (owner !== null && owner.disposed) {
    return;
  }

  const binding = registerDomBinding("class", meta);
  const isSvg = el.namespaceURI === SVG_NS;

  effect(
    () => {
      const raw = accessor();
      const next = raw === null || raw === undefined ? "" : String(raw);
      if (isSvg) {
        if (next === "") {
          if (el.hasAttribute("class")) {
            el.removeAttribute("class");
            notifyDomUpdate(binding, "", "class");
          }
        } else if (el.getAttribute("class") !== next) {
          el.setAttribute("class", next);
          notifyDomUpdate(binding, next, "class");
        }
      } else if (el.className !== next) {
        el.className = next;
        notifyDomUpdate(binding, next, "class");
      }
    },
    { name: meta?.name ?? "dom:class" }
  );
}

function toggleClassKey(el: Element, key: string, enabled: boolean): void {
  if (key.length === 0) return;
  if (!key.includes(" ") && !key.includes("\t") && !key.includes("\n")) {
    el.classList.toggle(key, enabled);
    return;
  }
  const tokens = key.trim().split(/\s+/);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.length > 0) {
      el.classList.toggle(token, enabled);
    }
  }
}

export function setClassList(
  el: Element,
  accessor: () => Record<string, boolean | null | undefined>,
  meta?: DevBindingMeta
): void {
  const owner = getOwner();
  if (owner !== null && owner.disposed) {
    return;
  }

  const binding = registerDomBinding("classList", meta);
  const activeKeys: Record<string, boolean> = Object.create(null) as Record<string, boolean>;

  effect(
    () => {
      const next = accessor() ?? {};
      let changed = false;

      for (const key in activeKeys) {
        if (!Object.prototype.hasOwnProperty.call(next, key) || !next[key]) {
          toggleClassKey(el, key, false);
          delete activeKeys[key];
          changed = true;
        }
      }

      for (const key in next) {
        if (!Object.prototype.hasOwnProperty.call(next, key)) continue;
        const enabled = Boolean(next[key]);
        if (enabled) {
          if (!activeKeys[key]) {
            toggleClassKey(el, key, true);
            activeKeys[key] = true;
            changed = true;
          }
        } else if (activeKeys[key]) {
          toggleClassKey(el, key, false);
          delete activeKeys[key];
          changed = true;
        }
      }

      if (changed) {
        notifyDomUpdate(binding, undefined, "classList");
      }
    },
    { name: meta?.name ?? "dom:classList" }
  );
}

function camelToKebab(prop: string): string {
  return prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

function applyStyleProp(style: CSSStyleDeclaration, key: string, value: string): void {
  const isCustomOrKebab = key.startsWith("--") || key.includes("-");
  const importantIdx = value.toLowerCase().lastIndexOf("!important");
  if (importantIdx !== -1 && value.slice(importantIdx + 10).trim() === "") {
    const cleanVal = value.slice(0, importantIdx).trim();
    const cssName = isCustomOrKebab ? key : camelToKebab(key);
    style.setProperty(cssName, cleanVal, "important");
    return;
  }
  if (isCustomOrKebab) {
    style.setProperty(key, value);
  } else {
    (style as unknown as Record<string, string>)[key] = value;
  }
}

function clearStyleProp(style: CSSStyleDeclaration, key: string): void {
  if (key.startsWith("--") || key.includes("-")) {
    style.removeProperty(key);
  } else {
    (style as unknown as Record<string, string>)[key] = "";
  }
}

export function setStyle(
  el: Element,
  accessor: () =>
    | string
    | Record<string, string | number | null | undefined>
    | null
    | undefined,
  meta?: DevBindingMeta
): void {
  const owner = getOwner();
  if (owner !== null && owner.disposed) {
    return;
  }

  const binding = registerDomBinding("style", meta);
  const style = (el as HTMLElement | SVGElement).style;

  let prevMode: "none" | "string" | "object" = "none";
  let prevCssText = "";
  let prevObj: Record<string, string> | null = null;

  effect(
    () => {
      const next = accessor();
      if (!style) return;

      let changed = false;

      if (next === null || next === undefined) {
        if (prevMode === "string") {
          if (style.cssText !== "") {
            style.cssText = "";
            changed = true;
          }
          prevCssText = "";
        } else if (prevMode === "object" && prevObj !== null) {
          for (const key in prevObj) {
            clearStyleProp(style, key);
            changed = true;
          }
          prevObj = null;
        }
        prevMode = "none";
        if (changed) {
          notifyDomUpdate(binding, null, "style");
        }
        return;
      }

      if (typeof next === "string") {
        if (prevMode === "object" && prevObj !== null) {
          for (const key in prevObj) {
            clearStyleProp(style, key);
          }
          prevObj = null;
          changed = true;
        }
        if (prevMode !== "string" || prevCssText !== next) {
          style.cssText = next;
          prevCssText = next;
          prevMode = "string";
          changed = true;
        }
        if (changed) {
          notifyDomUpdate(binding, next, "style");
        }
        return;
      }

      // Object style mode
      if (prevMode === "string") {
        style.cssText = "";
        prevCssText = "";
        changed = true;
      }

      const nextObj: Record<string, string> = Object.create(null) as Record<string, string>;

      if (prevObj !== null) {
        for (const key in prevObj) {
          const nextVal = Object.prototype.hasOwnProperty.call(next, key) ? next[key] : undefined;
          if (nextVal === null || nextVal === undefined || nextVal === "") {
            clearStyleProp(style, key);
            changed = true;
          }
        }
      }

      for (const key in next) {
        if (!Object.prototype.hasOwnProperty.call(next, key)) continue;
        const rawVal = next[key];
        if (rawVal === null || rawVal === undefined || rawVal === "") {
          continue;
        }
        const valStr = typeof rawVal === "number" ? String(rawVal) : rawVal;
        nextObj[key] = valStr;
        if (prevObj === null || prevObj[key] !== valStr) {
          applyStyleProp(style, key, valStr);
          changed = true;
        }
      }

      prevObj = nextObj;
      prevMode = "object";

      if (changed) {
        notifyDomUpdate(binding, undefined, "style");
      }
    },
    { name: meta?.name ?? "dom:style" }
  );
}

export function setRawHtml(
  el: Element,
  accessor: () => RawHtmlValue | null | undefined,
  meta?: DevBindingMeta
): void {
  const owner = getOwner();
  if (owner !== null && owner.disposed) {
    return;
  }

  const binding = registerDomBinding("rawHtml", meta);
  let prevHtml: string | null = null;

  effect(
    () => {
      const next = accessor();
      if (next === null || next === undefined) {
        if (prevHtml !== "" && (prevHtml !== null || el.innerHTML !== "")) {
          el.innerHTML = "";
          prevHtml = "";
          notifyDomUpdate(binding, "", "rawHtml");
        }
        return;
      }

      if (!isRawHtmlValue(next)) {
        throw new TypeError(
          "setRawHtml() requires a RawHtmlValue created via rawHtml(html); plain strings and unbranded objects are rejected."
        );
      }

      if (prevHtml !== next.html) {
        el.innerHTML = next.html;
        prevHtml = next.html;
        notifyDomUpdate(binding, next.html, "rawHtml");
      }
    },
    { name: meta?.name ?? "dom:rawHtml" }
  );
}

export function addEvent(
  el: EventTarget,
  eventName: string,
  handler: EventListener,
  meta?: DevBindingMeta
): void {
  const owner = getOwner();
  if (owner !== null && owner.disposed) {
    return;
  }

  const devNode = registerDevDomNodeOnly("event", meta);
  const bindingId = devNode.id;

  const wrapped: EventListener = (event: Event) => {
    if (IS_DEV && getDevHooks() !== null) {
      runAction(
        {
          name: meta?.name ?? `on:${eventName}`,
          ...(bindingId !== null ? { bindingId } : {}),
          ...(meta?.compilerId !== undefined ? { compilerId: meta.compilerId } : {}),
          ...(meta?.location !== undefined ? { location: meta.location } : {}),
          eventName,
        },
        () => {
          handler(event);
        }
      );
    } else {
      batch(() => {
        handler(event);
      });
    }
  };

  el.addEventListener(eventName, wrapped);
  incActiveListeners();

  if (owner !== null) {
    let removed = false;
    onCleanup(() => {
      if (removed) return;
      removed = true;
      el.removeEventListener(eventName, wrapped);
      decActiveListeners();
      devNode.dispose();
    });
  }
}
