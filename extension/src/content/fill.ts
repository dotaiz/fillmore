// Writes values into the page and marks what was done. Never clicks a submit
// button, and never touches a password field (the extractor does not list them).

import { bestOptionIndex, parseBoolean, strictOptionIndex } from "../core/match.ts";
import { chooseOption } from "./combobox.ts";
import { blur, fire, focus, setValue } from "./dom.ts";
import { handleFor, type FieldHandle } from "./extract.ts";

export interface FillItem {
  id: string;
  action: "fill" | "upload_resume" | "mark";
  values: string[];
  /** How to outline the field afterwards. */
  mark: "filled" | "review" | "ask";
  /** Choose an option only on an exact or unambiguous match. */
  strict?: boolean;
}

export interface ResumeFile {
  name: string;
  type: string;
  base64: string;
}

export interface FillResult {
  id: string;
  ok: boolean;
  /** What ended up in the field, for the side panel to show. */
  shown: string;
  error: string;
}

const MARK_ATTR = "data-fillmore-mark";
const STYLE_ID = "fillmore-marks";
const MARK_CSS = `
[${MARK_ATTR}] { outline-offset: 2px !important; border-radius: 4px; }
[${MARK_ATTR}="filled"] { outline: 2px solid #2b8a5f !important; }
[${MARK_ATTR}="review"] { outline: 2px solid #c47f17 !important; }
[${MARK_ATTR}="ask"] { outline: 2px dashed #c2410c !important; }
`;

function ensureStyle(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = MARK_CSS;
  (doc.head ?? doc.documentElement).appendChild(style);
}

/** The visible thing to outline: the control itself, or the box around a hidden one. */
function markTarget(handle: FieldHandle): HTMLElement {
  const first = handle.elements[0]!;
  const { type } = handle.field;
  if (type === "radio" || type === "checkbox-group" || type === "file") {
    return (
      first.closest<HTMLElement>('fieldset, [role="group"], [role="radiogroup"]') ??
      (handle.elements.length > 1 ? null : first.closest<HTMLElement>("label")) ??
      first.parentElement ??
      first
    );
  }
  if (type === "checkbox") return first.closest<HTMLElement>("label") ?? first.parentElement ?? first;
  if (type === "combobox" && first.tagName === "INPUT") {
    return first.closest<HTMLElement>('[class*="control"]') ?? first.parentElement ?? first;
  }
  return first;
}

function setMark(handle: FieldHandle, mark: FillItem["mark"]): void {
  ensureStyle(handle.elements[0]!.ownerDocument);
  markTarget(handle).setAttribute(MARK_ATTR, mark);
}

export function clearMarks(doc: Document = document): void {
  doc.querySelectorAll(`[${MARK_ATTR}]`).forEach((e) => e.removeAttribute(MARK_ATTR));
}

function setChecked(input: HTMLInputElement, checked: boolean): void {
  // A click is what frameworks listen for on checkboxes and radios.
  if (input.checked !== checked) input.click();
}

type Matcher = (options: readonly string[], wanted: string) => number;

function fillSelect(select: HTMLSelectElement, values: string[], match: Matcher): string {
  const options = Array.from(select.options);
  const texts = options.map((o) => o.text);
  const chosen: HTMLOptionElement[] = [];
  for (const v of values) {
    const i = match(texts, v);
    const option = options[i] ?? options.find((o) => o.value === v);
    if (!option) throw new Error(`No option matching "${v}".`);
    chosen.push(option);
  }
  if (select.multiple) options.forEach((o) => (o.selected = chosen.includes(o)));
  else select.value = chosen[0]!.value;
  fire(select, "input");
  fire(select, "change");
  return chosen.map((o) => o.text.trim()).join(", ");
}

function fillGroup(handle: FieldHandle, values: string[], match: Matcher): string {
  const inputs = handle.elements as HTMLInputElement[];
  const indexes = values.map((v) => {
    const i = match(handle.optionLabels, v);
    if (i === -1) throw new Error(`No option matching "${v}".`);
    return i;
  });
  if (handle.field.type === "radio") {
    setChecked(inputs[indexes[0]!]!, true);
  } else {
    inputs.forEach((input, i) => setChecked(input, indexes.includes(i)));
  }
  return indexes.map((i) => handle.optionLabels[i]!).join(", ");
}

function attachFile(input: HTMLInputElement, resume: ResumeFile): string {
  const bytes = Uint8Array.from(atob(resume.base64), (c) => c.charCodeAt(0));
  const file = new File([bytes], resume.name, { type: resume.type });
  const transfer = new DataTransfer();
  transfer.items.add(file);
  input.files = transfer.files;
  fire(input, "input");
  fire(input, "change");
  if (input.files?.[0]?.name !== resume.name) throw new Error("The page did not accept the file.");
  return resume.name;
}

async function fillOne(handle: FieldHandle, item: FillItem, resume: ResumeFile | null): Promise<string> {
  const el = handle.elements[0]!;
  if (!el.isConnected) throw new Error("The field is no longer on the page. Scan again.");

  if (item.action === "upload_resume") {
    if (handle.field.type !== "file") throw new Error("Not a file field.");
    if (!resume) throw new Error("No resume file is stored.");
    return attachFile(el as HTMLInputElement, resume);
  }

  const value = item.values[0] ?? "";
  const match: Matcher = item.strict ? strictOptionIndex : bestOptionIndex;
  switch (handle.field.type) {
    case "file":
      throw new Error("Attach this file yourself.");
    case "select":
      return fillSelect(el as HTMLSelectElement, item.values, match);
    case "radio":
    case "checkbox-group":
      return fillGroup(handle, item.values, match);
    case "checkbox": {
      const checked = parseBoolean(value);
      if (checked === null) throw new Error(`"${value}" is not a yes or no.`);
      setChecked(el as HTMLInputElement, checked);
      return checked ? "Checked" : "Unchecked";
    }
    case "combobox": {
      const shown: string[] = [];
      for (const v of handle.field.multiple ? item.values : [value]) {
        const result = await chooseOption(el, v, match);
        if (!result.ok) throw new Error(result.error);
        shown.push(result.chosen);
      }
      return shown.join(", ");
    }
    default: {
      const input = el as HTMLInputElement | HTMLTextAreaElement;
      focus(input);
      setValue(input, value);
      fire(input, "change");
      blur(input);
      // Inputs such as type=number or a masked phone field may refuse the text.
      if (input.value === "" && value !== "") throw new Error("The field did not accept the value.");
      return input.value;
    }
  }
}

export async function fillFields(items: readonly FillItem[], resume: ResumeFile | null): Promise<FillResult[]> {
  const results: FillResult[] = [];
  for (const item of items) {
    const handle = handleFor(item.id);
    if (!handle) {
      results.push({ id: item.id, ok: false, shown: "", error: "Unknown field. Scan again." });
      continue;
    }
    if (item.action === "mark") {
      setMark(handle, item.mark);
      results.push({ id: item.id, ok: true, shown: "", error: "" });
      continue;
    }
    try {
      const shown = await fillOne(handle, item, resume);
      setMark(handle, item.mark);
      results.push({ id: item.id, ok: true, shown, error: "" });
    } catch (err) {
      setMark(handle, "ask");
      results.push({ id: item.id, ok: false, shown: "", error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}
