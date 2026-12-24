// Custom dropdowns: an element with role="combobox" whose options only exist
// in the DOM while its menu is open. Greenhouse, Ashby and many other forms
// use these (often react-select) in place of a native <select>.

import { bestOptionIndex, tokens } from "../core/match.ts";
import { blur, byIds, collapse, fireKey, fireMouse, focus, isRendered, setValue, textOf, waitFor } from "./dom.ts";

const OPEN_WAIT_MS = 300;
const SEARCH_WAIT_MS = 1500;

function optionElements(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[role="option"]')).filter(
    (o) => o.getAttribute("aria-disabled") !== "true",
  );
}

/** The open menu's options for this combobox, or an empty list when closed. */
function findOptions(el: HTMLElement, before: ReadonlySet<Element>): HTMLElement[] {
  const doc = el.ownerDocument;
  // 1. The ARIA way: the combobox names the listbox it controls.
  for (const id of ["aria-controls", "aria-owns"]) {
    for (const listbox of byIds(doc, el.getAttribute(id))) {
      const options = optionElements(listbox);
      if (options.length > 0) return options;
    }
  }
  // 2. A listbox rendered inside the widget.
  let node: HTMLElement | null = el.parentElement;
  for (let depth = 0; node && depth < 6; depth++, node = node.parentElement) {
    // Pages keep other, hidden listboxes around (a phone-prefix picker next to
    // the field, say), so only options that are actually on screen count.
    const options = Array.from(node.querySelectorAll('[role="listbox"]')).flatMap(optionElements).filter(isRendered);
    if (options.length > 0) return options;
  }
  // 3. A menu rendered elsewhere in the page (a portal): options that were
  //    not there before the menu was opened.
  return optionElements(doc).filter((o) => !before.has(o) && isRendered(o));
}

async function open(el: HTMLElement): Promise<HTMLElement[]> {
  const before = new Set<Element>(optionElements(el.ownerDocument));
  focus(el);
  fireMouse(el, "mousedown");
  fireMouse(el, "mouseup");
  fireMouse(el, "click");
  let options = await waitFor(() => nonEmpty(findOptions(el, before)), OPEN_WAIT_MS);
  if (!options) {
    fireKey(el, "ArrowDown");
    options = await waitFor(() => nonEmpty(findOptions(el, before)), OPEN_WAIT_MS);
  }
  return options ?? [];
}

function nonEmpty<T>(list: T[]): T[] | null {
  return list.length > 0 ? list : null;
}

function isTextInput(el: HTMLElement): el is HTMLInputElement {
  return el.tagName === "INPUT";
}

/** Closes the menu and puts back whatever text the input held before it was opened. */
async function close(el: HTMLElement, textBefore: string): Promise<void> {
  fireKey(el, "Escape");
  if (isTextInput(el) && el.value !== textBefore) setValue(el, textBefore);
  blur(el);
}

/** Opens the menu, reads the option texts, and closes it again. */
export async function readOptions(el: HTMLElement): Promise<string[]> {
  const textBefore = isTextInput(el) ? el.value : "";
  const options = await open(el);
  const texts = options.map((o) => textOf(o)).filter((t) => t !== "");
  await close(el, textBefore);
  return texts;
}

/** Text the widget displays around the combobox, where a chosen option appears. */
function surroundingText(el: HTMLElement): string {
  let text = isTextInput(el) ? "" : textOf(el);
  let node: HTMLElement | null = el.parentElement;
  for (let depth = 0; node && depth < 4; depth++, node = node.parentElement) {
    text += " " + textOf(node);
  }
  return collapse(text).toLowerCase();
}

export interface ChooseResult {
  ok: boolean;
  chosen: string;
  error: string;
}

/** Picks the option matching `wanted`, typing to search when the list is filtered or loaded on demand. */
export async function chooseOption(
  el: HTMLElement,
  wanted: string,
  match: (options: readonly string[], wanted: string) => number = bestOptionIndex,
): Promise<ChooseResult> {
  const before = new Set<Element>(optionElements(el.ownerDocument));
  const textBefore = isTextInput(el) ? el.value : "";
  const shownBefore = surroundingText(el);
  let options = await open(el);
  let index = match(options.map((o) => textOf(o)), wanted);

  if (index === -1 && isTextInput(el)) {
    setValue(el, wanted);
    const found = await waitFor(() => {
      const current = findOptions(el, before);
      const i = match(current.map((o) => textOf(o)), wanted);
      return i === -1 ? null : { current, i };
    }, SEARCH_WAIT_MS, 50);
    if (found) {
      options = found.current;
      index = found.i;
    }
  }

  const option = options[index];
  if (!option) {
    await close(el, textBefore);
    return { ok: false, chosen: "", error: `No option matching "${wanted}".` };
  }

  const chosen = textOf(option);
  fireMouse(option, "mousedown");
  fireMouse(option, "mouseup");
  option.click();

  // Let the menu close by itself; close it if it stays open.
  const closed = await waitFor(() => findOptions(el, before).length === 0, 400);
  if (!closed) fireKey(el, "Escape");

  // The pick took if the widget now shows the option, or newly shows part of
  // it: some display a shortened form, such as "+1" for "United States +1".
  // Other new text, a validation message for instance, does not count, and
  // neither does text left in the input from searching.
  const wantedText = chosen.toLowerCase();
  const chosenWords = new Set(tokens(chosen));
  const wordsBefore = tokens(shownBefore);
  const confirmed = await waitFor(() => {
    if (isTextInput(el) && el.value.toLowerCase() === wantedText) return true;
    const shown = surroundingText(el);
    if (shown.includes(wantedText)) return true;
    const remaining = [...wordsBefore];
    const added = tokens(shown).filter((word) => {
      const i = remaining.indexOf(word);
      if (i === -1) return true;
      remaining.splice(i, 1);
      return false;
    });
    return added.length > 0 && added.every((word) => chosenWords.has(word));
  }, 500);
  // Leave the field the way a person would, with focus elsewhere.
  blur(el);
  return confirmed
    ? { ok: true, chosen, error: "" }
    : { ok: false, chosen, error: `Chose "${chosen}" but the field does not show it.` };
}
