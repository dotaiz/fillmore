// Reads the form controls in this frame and describes each one as a FormField.
// Radio buttons and related checkboxes are grouped into one field per question.

import { MAX_OPTIONS_SENT, OPTION_SAMPLE_SIZE } from "../core/constants.ts";
import type { FieldType, FormField } from "../core/schema.ts";
import { readOptions } from "./combobox.ts";
import { byIds, cleanLabel, collapse, cssEscape, isRendered, textOf } from "./dom.ts";

export interface FieldHandle {
  field: FormField;
  /** One element, or every input of a radio or checkbox group. */
  elements: HTMLElement[];
  /** Option text for each element of a group, in the same order. */
  optionLabels: string[];
}

export interface ExtractResult {
  fields: FormField[];
  /** A login or sign-up form is on the page. Passwords are never read or sent anywhere. */
  hasPassword: boolean;
  url: string;
  title: string;
  text: string;
}

const SKIPPED_INPUT_TYPES = new Set(["hidden", "submit", "button", "reset", "image", "search", "range", "color", "password"]);
const TEXT_TYPES: Record<string, FieldType> = {
  email: "email",
  tel: "tel",
  url: "url",
  number: "number",
  date: "date",
  month: "date",
};
const MAX_COMBOBOX_PROBES = 60;
const PAGE_TEXT_LIMIT = 8000;

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLElement;

function isCombobox(el: Element): boolean {
  if (el.tagName === "SELECT") return false;
  return el.getAttribute("role") === "combobox" || el.getAttribute("aria-autocomplete") === "list";
}

function usable(el: Control): boolean {
  if ((el as HTMLInputElement).disabled) return false;
  if (el.closest('[aria-hidden="true"]')) return false;
  const tag = el.tagName;
  const type = tag === "INPUT" ? (el as HTMLInputElement).type : "";
  if (tag === "INPUT" && SKIPPED_INPUT_TYPES.has(type)) return false;
  if ((el as HTMLInputElement).readOnly && !isCombobox(el)) return false;
  // File inputs, radios and checkboxes are often hidden behind a styled
  // stand-in, so judge them by their container instead.
  const visualTarget = type === "file" || type === "radio" || type === "checkbox" ? (el.parentElement ?? el) : el;
  return isRendered(visualTarget);
}

function groupContainer(el: Element): Element | null {
  return el.closest('fieldset, [role="group"], [role="radiogroup"]');
}

function containerLabel(container: Element | null): string {
  if (!container) return "";
  const doc = container.ownerDocument;
  const labelled = byIds(doc, container.getAttribute("aria-labelledby")).map((e) => textOf(e)).join(" ");
  if (collapse(labelled)) return cleanLabel(labelled);
  const legend = container.querySelector("legend");
  if (legend && textOf(legend)) return cleanLabel(textOf(legend));
  return cleanLabel(container.getAttribute("aria-label") ?? "");
}

/** The label of a single control. */
function ownLabel(el: Control): string {
  const doc = el.ownerDocument;
  const labelled = byIds(doc, el.getAttribute("aria-labelledby")).map((e) => textOf(e)).join(" ");
  if (collapse(labelled)) return cleanLabel(labelled);
  if (el.id) {
    const forLabel = doc.querySelector(`label[for="${cssEscape(el.id)}"]`);
    if (forLabel && textOf(forLabel)) return cleanLabel(textOf(forLabel));
  }
  const wrapping = el.closest("label");
  if (wrapping && textOf(wrapping)) return cleanLabel(textOf(wrapping));
  return cleanLabel(el.getAttribute("aria-label") ?? "");
}

const QUESTION_TEXT = 'label, legend, [class*="label" i], [class*="question-text" i], [class*="title" i]';

/**
 * The question text beside a control that no markup ties to it: some form
 * builders put the question in a sibling block of the same row. Looks only
 * in a row that holds this one field, so a neighbour's label is never taken.
 */
function nearbyLabel(elements: readonly HTMLElement[]): string {
  let row = elements[0]!.parentElement;
  for (let depth = 0; row && depth < 5; depth++, row = row.parentElement) {
    const others = Array.from(row.querySelectorAll<HTMLElement>("input:not([type=hidden]), textarea, select")).filter((c) => !elements.includes(c));
    if (others.length > 0) return "";
    for (const candidate of Array.from(row.querySelectorAll(QUESTION_TEXT))) {
      if (elements.some((e) => candidate.contains(e))) continue;
      const text = cleanLabel(textOf(candidate));
      if (text && text.length <= 300) return text;
    }
  }
  return "";
}

function fallbackLabel(el: Control): string {
  const placeholder = el.getAttribute("placeholder") ?? "";
  const name = (el.getAttribute("name") ?? "").replace(/[_\-[\]]+/g, " ");
  return cleanLabel(placeholder || el.getAttribute("title") || name);
}

function commonAncestor(elements: readonly Element[]): Element | null {
  let node: Element | null = elements[0] ?? null;
  while (node && !elements.every((e) => node!.contains(e))) node = node.parentElement;
  return node;
}

/** The question a group of radios or checkboxes answers. */
function groupLabel(elements: readonly HTMLElement[]): string {
  const fromContainer = containerLabel(groupContainer(elements[0]!));
  if (fromContainer) return fromContainer;
  // No fieldset or ARIA group: take the text around the options, leaving out
  // the options' own labels.
  const optionLabelEls = elements.flatMap((e) => {
    const list: Element[] = [];
    const wrapping = e.closest("label");
    if (wrapping) list.push(wrapping);
    if (e.id) e.ownerDocument.querySelectorAll(`label[for="${cssEscape(e.id)}"]`).forEach((l) => list.push(l));
    return list;
  });
  let node = commonAncestor(elements);
  for (let depth = 0; node && depth < 4; depth++, node = node.parentElement) {
    if (node.tagName === "FORM" || node.tagName === "BODY") break;
    const text = textOf(node, optionLabelEls);
    if (text) return cleanLabel(text);
  }
  return "";
}

function hintOf(el: Control): string {
  const described = byIds(el.ownerDocument, el.getAttribute("aria-describedby")).map((e) => textOf(e)).join(" ");
  return collapse(described).slice(0, 200);
}

const ENDS_WITH_ASTERISK = /[*✱]\s*$/;

function isRequired(elements: readonly Control[]): boolean {
  for (const el of elements) {
    if ((el as HTMLInputElement).required) return true;
    if (el.getAttribute("aria-required") === "true") return true;
  }
  const first = elements[0]!;
  const container = groupContainer(first);
  if (container?.getAttribute("aria-required") === "true") return true;
  // Failing that, a visible asterisk at the end of the label is the usual
  // convention. A group's label is its legend; a lone control has its own.
  const labelSource = elements.length > 1 ? container?.querySelector("legend") : labelElement(first);
  return ENDS_WITH_ASTERISK.test(collapse(labelSource?.textContent ?? ""));
}

function labelElement(el: Control): Element | null {
  const doc = el.ownerDocument;
  return (
    byIds(doc, el.getAttribute("aria-labelledby"))[0] ??
    (el.id ? doc.querySelector(`label[for="${cssEscape(el.id)}"]`) : null) ??
    el.closest("label")
  );
}

function optionFields(all: string[]): Pick<FormField, "options" | "optionsComplete" | "optionCount"> {
  const complete = all.length <= MAX_OPTIONS_SENT;
  return {
    options: complete ? all : all.slice(0, OPTION_SAMPLE_SIZE),
    optionsComplete: complete,
    optionCount: all.length,
  };
}

/** Text the widget shows for its current choice, when it is not the input's own value. */
function comboboxValue(el: HTMLElement): string {
  if (el.tagName === "INPUT" && (el as HTMLInputElement).value) return (el as HTMLInputElement).value;
  if (el.tagName !== "INPUT") {
    const text = textOf(el);
    const placeholder = el.getAttribute("aria-placeholder") ?? el.getAttribute("data-placeholder") ?? "";
    return text === placeholder || /^(select|choose|please select)\b/i.test(text) ? "" : text;
  }
  // react-select and its relatives render the choice beside the input.
  let node: HTMLElement | null = el.parentElement;
  for (let depth = 0; node && depth < 4; depth++, node = node.parentElement) {
    const single = node.querySelector('[class*="single-value"], [class*="singleValue"], [class*="multi-value__label"]');
    if (single) return textOf(single);
  }
  return "";
}

const registry = new Map<string, FieldHandle>();

export function handleFor(id: string): FieldHandle | undefined {
  return registry.get(id);
}

export async function extractFields(options: { probe?: boolean } = {}): Promise<ExtractResult> {
  const doc = document;
  registry.clear();
  const handles: FieldHandle[] = [];
  const grouped = new Set<Element>();
  let probes = 0;
  let nextId = 1;

  const add = (
    type: FieldType,
    elements: HTMLElement[],
    partial: Partial<FormField> & { label: string },
    optionLabels: string[] = [],
  ) => {
    const first = elements[0]!;
    const field: FormField = {
      id: `f${nextId++}`,
      type,
      hint: hintOf(first),
      required: isRequired(elements),
      options: [],
      optionsComplete: true,
      optionCount: 0,
      multiple: false,
      value: "",
      name: first.getAttribute("name") ?? first.id ?? "",
      autocomplete: first.getAttribute("autocomplete") ?? "",
      ...partial,
    };
    if (!field.label) field.label = nearbyLabel(elements) || fallbackLabel(first);
    const handle = { field, elements, optionLabels };
    handles.push(handle);
    registry.set(field.id, handle);
  };

  const controls = Array.from(
    doc.querySelectorAll<Control>('input, textarea, select, [role="combobox"]:not(input):not(select)'),
  );
  const hasPassword = controls.some(
    (c) => c.tagName === "INPUT" && (c as HTMLInputElement).type === "password" && isRendered(c),
  );

  for (const el of controls) {
    if (grouped.has(el) || !usable(el)) continue;
    const tag = el.tagName;
    const input = el as HTMLInputElement;

    if (isCombobox(el)) {
      let all: string[] = [];
      if (options.probe && probes < MAX_COMBOBOX_PROBES) {
        probes++;
        all = await readOptions(el);
      }
      add("combobox", [el], {
        label: ownLabel(el) || containerLabel(groupContainer(el)),
        value: comboboxValue(el),
        multiple: el.getAttribute("aria-multiselectable") === "true",
        ...optionFields(all),
      });
      continue;
    }

    if (tag === "SELECT") {
      const select = el as HTMLSelectElement;
      const real = Array.from(select.options).filter((o) => o.value !== "" && !o.disabled);
      const chosen = Array.from(select.selectedOptions).filter((o) => o.value !== "");
      add("select", [el], {
        label: ownLabel(el) || containerLabel(groupContainer(el)),
        multiple: select.multiple,
        value: chosen.map((o) => collapse(o.text)).join(", "),
        ...optionFields(real.map((o) => collapse(o.text))),
      });
      continue;
    }

    if (tag === "TEXTAREA") {
      add("textarea", [el], { label: ownLabel(el), value: (el as HTMLTextAreaElement).value });
      continue;
    }

    if (tag !== "INPUT") continue;

    if (input.type === "radio" || input.type === "checkbox") {
      const scope: ParentNode = input.form ?? doc;
      let members: HTMLInputElement[] = [input];
      if (input.name) {
        members = Array.from(scope.querySelectorAll<HTMLInputElement>(`input[type="${input.type}"]`)).filter(
          (o) => o.name === input.name && usable(o),
        );
      } else {
        const container = groupContainer(input);
        if (container) {
          members = Array.from(container.querySelectorAll<HTMLInputElement>(`input[type="${input.type}"]`)).filter(usable);
        }
      }
      if (!members.includes(input)) members = [input];

      if (input.type === "checkbox" && members.length === 1) {
        add("checkbox", [input], {
          label: ownLabel(input) || containerLabel(groupContainer(input)),
          value: input.checked ? "true" : "",
        });
        continue;
      }

      members.forEach((m) => grouped.add(m));
      const optionLabels = members.map((m) => ownLabel(m) || m.value);
      const checked = members.flatMap((m, i) => (m.checked ? [optionLabels[i]!] : []));
      add(
        input.type === "radio" ? "radio" : "checkbox-group",
        members,
        {
          label: groupLabel(members),
          multiple: input.type === "checkbox",
          value: checked.join(", "),
          ...optionFields(optionLabels),
        },
        optionLabels,
      );
      continue;
    }

    if (input.type === "file") {
      // The input's own label is often just "Attach"; the surrounding group
      // says what the file is.
      add("file", [input], {
        label: containerLabel(groupContainer(input)) || ownLabel(input),
        hint: collapse(`${hintOf(input)} ${input.accept ? `Accepts ${input.accept}` : ""}`),
        value: input.files && input.files.length > 0 ? input.files[0]!.name : "",
      });
      continue;
    }

    add(TEXT_TYPES[input.type] ?? "text", [input], {
      label: ownLabel(input) || containerLabel(groupContainer(input)),
      hint: collapse(`${hintOf(input)} ${input.placeholder ? `Placeholder: ${input.placeholder}` : ""}`).slice(0, 200),
      value: input.value,
    });
  }

  const body = doc.body as HTMLElement | null;
  const pageText = collapse(body?.innerText ?? body?.textContent ?? "").slice(0, PAGE_TEXT_LIMIT);
  return {
    fields: handles.map((h) => h.field),
    hasPassword,
    url: location.href,
    title: doc.title,
    text: pageText,
  };
}
