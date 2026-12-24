// Small DOM helpers shared by the extractor and the filler. Written to work
// in jsdom as well as Chrome, so they are unit-testable.

export function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Visible text of an element: no aria-hidden parts, scripts, styles or icons. */
export function textOf(el: Element | null | undefined, exclude: readonly Element[] = []): string {
  if (!el) return "";
  let out = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue ?? "";
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const e = node as Element;
    if (exclude.includes(e)) return;
    const tag = e.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "svg" || tag === "SVG" || tag === "SELECT" || tag === "TEXTAREA") return;
    if (e.getAttribute("aria-hidden") === "true") return;
    out += " ";
    e.childNodes.forEach(walk);
    out += " ";
  };
  walk(el);
  return collapse(out);
}

/** A label, cleaned of the trailing required marker and kept to a sane length. */
export function cleanLabel(s: string): string {
  return collapse(s.replace(/\s*[*✱]\s*$/, "").replace(/\s*\(required\)\s*$/i, "")).slice(0, 300);
}

export function isRendered(el: Element): boolean {
  const html = el as HTMLElement;
  // Chrome has checkVisibility; jsdom does not, so fall back to walking up.
  if (typeof html.checkVisibility === "function") {
    return html.checkVisibility({ visibilityProperty: true });
  }
  const view = el.ownerDocument.defaultView;
  for (let e: Element | null = el; e; e = e.parentElement) {
    if ((e as HTMLElement).hidden) return false;
    const style = view?.getComputedStyle(e);
    if (style?.display === "none") return false;
    if (e === el && style?.visibility === "hidden") return false;
  }
  return true;
}

export function cssEscape(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
}

export function byIds(doc: Document, ids: string | null): Element[] {
  if (!ids) return [];
  return ids
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => doc.getElementById(id))
    .filter((e): e is HTMLElement => e !== null);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls until `probe` returns something truthy or the time runs out. */
export async function waitFor<T>(probe: () => T | null | undefined | false, timeoutMs: number, stepMs = 25): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() >= deadline) return null;
    await sleep(stepMs);
  }
}

function view(el: Element): Window & typeof globalThis {
  return el.ownerDocument.defaultView as Window & typeof globalThis;
}

export function fire(el: Element, type: string): void {
  const w = view(el);
  el.dispatchEvent(new w.Event(type, { bubbles: true, cancelable: true }));
}

export function fireMouse(el: Element, type: string): void {
  const w = view(el);
  el.dispatchEvent(new w.MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
}

export function fireKey(el: Element, key: string): void {
  const w = view(el);
  const init = { bubbles: true, cancelable: true, key, code: key };
  el.dispatchEvent(new w.KeyboardEvent("keydown", init));
  el.dispatchEvent(new w.KeyboardEvent("keyup", init));
}

/** Runs `act` and reports whether it made the element fire `type` by itself. */
function firedNatively(el: HTMLElement, type: string, act: () => void): boolean {
  let fired = false;
  const listener = () => (fired = true);
  el.addEventListener(type, listener);
  act();
  el.removeEventListener(type, listener);
  return fired;
}

/**
 * Moves focus to the element. The page usually does not hold window focus
 * while the side panel is in use, and Chrome then moves activeElement without
 * firing focus events, so they are sent by hand when the browser stays silent.
 */
export function focus(el: HTMLElement): void {
  const w = view(el);
  if (firedNatively(el, "focusin", () => el.focus({ preventScroll: true }))) return;
  el.dispatchEvent(new w.FocusEvent("focus"));
  el.dispatchEvent(new w.FocusEvent("focusin", { bubbles: true }));
}

export function blur(el: HTMLElement): void {
  const w = view(el);
  if (firedNatively(el, "focusout", () => el.blur())) return;
  el.dispatchEvent(new w.FocusEvent("blur"));
  el.dispatchEvent(new w.FocusEvent("focusout", { bubbles: true }));
}

/**
 * Sets an input's value so that frameworks notice. React records the last
 * value it rendered and ignores an input event that does not change it, so
 * the value is written through the prototype's native setter and followed by
 * the events a real edit produces.
 */
export function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const w = view(el);
  const proto = el instanceof w.HTMLTextAreaElement ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new w.InputEvent("input", { bubbles: true, data: value, inputType: "insertText" }));
}
