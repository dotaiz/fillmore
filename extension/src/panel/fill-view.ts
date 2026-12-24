// The Apply tab: read the form on the page, suggest an answer for each
// question, and write only what the user accepts. The model proposes;
// validate.ts decides what may be filled; the user has the last word.

import { PROVIDERS } from "../core/ai/provider.ts";
import { mapFields } from "../core/ai/tasks.ts";
import { parseBoolean } from "../core/match.ts";
import type { FormField, SavedAnswer } from "../core/schema.ts";
import { answersForForm, decideAll, sensitiveCategory, type Decision } from "../core/validate.ts";
import type { FillItem, ResumeFile } from "../content/fill.ts";
import { currentTabId, fillPage, scanPage } from "./page.ts";
import { store } from "./storage.ts";
import { errorMessage, h, setChildren, statusLine } from "./ui.ts";

type Status = "proposed" | "filled" | "review" | "ask" | "left";

interface Row {
  field: FormField;
  status: Status;
  /** What is in the field now. */
  shown: string;
  note: string;
  /** The answer on offer: a proposal to accept, or a starting point for the user. */
  suggestion: string[];
  /** Set while the row is a proposal. */
  decision?: Decision;
  /** Reads the proposal's controls: whether it is ticked, and its (possibly edited) answer. */
  read?: () => { accepted: boolean; values: string[] };
}

const SECTIONS: readonly [Status, string, string][] = [
  ["proposed", "Suggested answers", "Nothing has been written to the page yet. Untick or edit anything, then fill."],
  ["ask", "Needs you", "Fillmore leaves these to you. Answer here or on the page."],
  ["review", "Check these", "Filled, but read them before you submit."],
  ["filled", "Filled", ""],
  ["left", "Left alone", "Already had a value, skipped, or optional with nothing to add."],
];

function answerKeyFor(label: string): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
  return `custom_${slug || "question"}`;
}

const sameValues = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

export function createFillView(goTo: (tab: string) => void): HTMLElement {
  const status = statusLine();
  const results = h("div", { class: "results" });
  const intro = h("div", {});
  const button = h("button", { class: "primary", type: "button", onclick: () => void suggest() }, "Suggest answers for this page");
  let tabId = -1;
  let rows: Row[] = [];
  let resume: ResumeFile | null = null;

  function prompt(text: string, action: string, tab: string): void {
    setChildren(results, h("div", { class: "tip" }, h("p", {}, text), h("button", { type: "button", onclick: () => goTo(tab) }, action)));
  }

  async function suggest(): Promise<void> {
    button.disabled = true;
    results.replaceChildren();
    rows = [];
    try {
      const ai = await store.ai();
      if (!ai) {
        status.set("");
        prompt("Working out your answers to a form's questions takes a language model, so this part needs your own AI key. Finding jobs works without one.", "Add an AI key", "settings");
        return;
      }
      const profile = await store.profile();
      if (!profile) {
        status.set("");
        prompt("Fillmore needs your profile before it can suggest answers.", "Add your resume", "profile");
        return;
      }
      resume = (await store.resume()) ?? null;
      const answers = await store.answers();

      status.set("Reading the form…", "busy");
      tabId = await currentTabId();
      const scan = await scanPage(tabId);
      if (scan.fields.length === 0) {
        status.set(
          scan.hasPassword
            ? "This page only has a sign-in form. Sign in yourself, then try again."
            : "No form found on this page. Open the application form, then try again.",
        );
        return;
      }

      const empty = scan.fields.filter((f) => f.value === "");
      const prefilled = scan.fields.filter((f) => f.value !== "");
      let decisions: Decision[] = [];
      if (empty.length > 0) {
        status.set(`Found ${scan.fields.length} fields. Asking ${PROVIDERS[ai.provider].label} for suggestions…`, "busy");
        const mappings = await mapFields(ai, {
          profile,
          answers: answersForForm(empty, answers),
          fields: empty,
          page: scan.page,
        });
        decisions = decideAll(empty, mappings, answers);
      }

      rows = [
        ...decisions.map((d, i): Row => {
          const field = empty[i]!;
          if (d.action === "skip") return { field, status: "left", shown: "", note: d.note, suggestion: [] };
          if (d.action === "ask_user") return { field, status: "ask", shown: "", note: d.note, suggestion: d.suggestion };
          return { field, status: "proposed", shown: "", note: d.note, suggestion: d.values, decision: d };
        }),
        ...prefilled.map((field): Row => ({ field, status: "left", shown: field.value, note: "Already filled in.", suggestion: [] })),
      ];
      status.set(scan.hasPassword ? "This page also has a sign-in form. Fillmore never touches passwords." : "");
      render();
    } catch (err) {
      status.set(errorMessage(err), "error");
    } finally {
      button.disabled = false;
    }
  }

  /** Writes the accepted proposals to the page and outlines what still needs the user. */
  async function fillAccepted(): Promise<void> {
    const proposals = rows.filter((r) => r.status === "proposed");
    const items: FillItem[] = [];
    const accepted = new Map<Row, string[]>();
    for (const row of proposals) {
      const decision = row.decision!;
      const answer = row.read?.() ?? { accepted: true, values: decision.values };
      if (!answer.accepted) {
        row.status = "left";
        row.note = "You skipped this one.";
        continue;
      }
      if (decision.action === "fill" && answer.values.length === 0) {
        // Ticked but emptied: nothing to write. A required field still needs an answer.
        row.status = row.field.required ? "ask" : "left";
        row.note = row.field.required ? "Required. Enter an answer." : "You cleared this one.";
        row.suggestion = [];
        continue;
      }
      accepted.set(row, answer.values);
      const mark = decision.review ? "review" : "filled";
      if (decision.action === "upload_resume") items.push({ id: row.field.id, action: "upload_resume", values: [], mark });
      // An edited answer is the user's own, so it is matched normally.
      else items.push({ id: row.field.id, action: "fill", values: answer.values, mark, strict: decision.strict && sameValues(answer.values, decision.values) });
    }
    for (const row of rows) if (row.status === "ask") items.push({ id: row.field.id, action: "mark", values: [], mark: "ask" });

    status.set("Filling the form…", "busy");
    try {
      const outcomes = new Map((await fillPage(tabId, items, resume)).map((r) => [r.id, r]));
      for (const [row, values] of accepted) {
        const outcome = outcomes.get(row.field.id);
        if (outcome?.ok) {
          row.status = row.decision!.review ? "review" : "filled";
          row.shown = outcome.shown;
        } else {
          row.status = "ask";
          row.note = outcome?.error ?? "Could not fill this field.";
          row.suggestion = values;
        }
      }
      status.set("");
    } catch (err) {
      status.set(errorMessage(err), "error");
    }
    render();
  }

  function render(): void {
    const count = (s: Status) => rows.filter((r) => r.status === s).length;
    const proposed = count("proposed");
    const summary = h("p", { class: "summary" },
      proposed > 0
        ? `${proposed} ${proposed === 1 ? "suggestion" : "suggestions"}`
        : `${count("filled") + count("review")} filled${count("review") > 0 ? ` (${count("review")} to check)` : ""}`,
      ` · ${count("ask")} need you · ${count("left")} left alone`);

    const sections = SECTIONS.flatMap(([key, title, blurb]) => {
      const list = rows.filter((r) => r.status === key);
      if (list.length === 0) return [];
      const heading = h("h2", {}, `${title} `, h("span", { class: "count" }, String(list.length)));
      const body = [
        blurb ? h("p", { class: "blurb" }, blurb) : null,
        ...list.map((row) => (key === "proposed" ? proposalRow(row) : key === "ask" ? askRow(row) : plainRow(row))),
        key === "proposed"
          ? h("button", { type: "button", class: "primary", onclick: (event: Event) => {
              (event.currentTarget as HTMLButtonElement).disabled = true;
              void fillAccepted();
            } }, "Fill the ticked answers")
          : null,
      ];
      // Nothing to do about these, so keep them out of the way.
      if (key === "left") return [h("details", { class: `group ${key}` }, h("summary", {}, heading), ...body)];
      return [h("section", { class: `group ${key}` }, heading, ...body)];
    });

    setChildren(results, summary, ...sections,
      h("p", { class: "footnote" }, "Fillmore never submits. Check the page, then submit it yourself."));
  }

  function label(field: FormField): HTMLElement {
    return h("div", { class: "row-label" }, field.label || "(unlabelled field)", field.required ? h("span", { class: "req" }, " required") : null);
  }

  function plainRow(row: Row): HTMLElement {
    return h("div", { class: "row" },
      h("div", { class: "row-label" }, row.field.label || "(unlabelled field)"),
      row.shown ? h("div", { class: "row-value" }, row.shown) : null,
      row.note ? h("div", { class: "row-note" }, row.note) : null);
  }

  /** A control matching the field, pre-set to the suggestion if there is one. */
  function answerControl(row: Row): { element: HTMLElement; read: () => string[] } {
    const { field } = row;
    const suggested = row.suggestion[0] ?? "";
    const closed = field.optionsComplete && field.options.length > 0;

    if (field.type === "checkbox") {
      const tick = suggested === "" ? null : parseBoolean(suggested);
      const select = h("select", {},
        h("option", { value: "" }, "Choose…"),
        h("option", { value: "true", selected: tick === true }, "Tick it"),
        h("option", { value: "false", selected: tick === false }, "Leave unticked"));
      return { element: select, read: () => (select.value ? [select.value] : []) };
    }
    if (closed && (field.type === "checkbox-group" || field.multiple)) {
      const boxes = field.options.map((o) => h("input", { type: "checkbox", value: o, checked: row.suggestion.includes(o) }));
      const element = h("div", { class: "choices" }, ...field.options.map((o, i) => h("label", {}, boxes[i]!, ` ${o}`)));
      return { element, read: () => boxes.filter((b) => b.checked).map((b) => b.value) };
    }
    if (closed) {
      const select = h("select", {}, h("option", { value: "" }, "Choose…"), ...field.options.map((o) => h("option", { value: o, selected: o === suggested }, o)));
      return { element: select, read: () => (select.value ? [select.value] : []) };
    }
    const input = field.type === "textarea" ? h("textarea", { rows: 4, value: suggested }) : h("input", { type: "text", value: suggested });
    return { element: input, read: () => (input.value.trim() ? [input.value.trim()] : []) };
  }

  function proposalRow(row: Row): HTMLElement {
    const decision = row.decision!;
    const accept = h("input", { type: "checkbox", checked: true, "aria-label": `Fill ${row.field.label}` });
    const control = decision.action === "upload_resume" ? null : answerControl(row);
    row.read = () => ({ accepted: accept.checked, values: control ? control.read() : [] });
    return h("div", { class: decision.review ? "row proposal check" : "row proposal" },
      h("div", { class: "proposal-head" }, accept, label(row.field), decision.review ? h("span", { class: "badge" }, "Check this") : null),
      control ? control.element : h("div", { class: "row-value" }, `Attach ${resume?.name ?? "your resume"}`),
      row.note ? h("div", { class: "row-note" }, row.note) : null);
  }

  function askRow(row: Row): HTMLElement {
    const { field } = row;
    const error = h("div", { class: "row-error" });
    const head = [label(field), row.note ? h("div", { class: "row-note" }, row.note) : null];

    const apply = async (item: FillItem, remember: SavedAnswer | null) => {
      error.textContent = "";
      const [outcome] = await fillPage(tabId, [item], item.action === "upload_resume" ? resume : null);
      if (!outcome?.ok) {
        error.textContent = outcome?.error ?? "Could not fill this field.";
        return;
      }
      if (remember) {
        const answers = await store.answers();
        await store.saveAnswers([...answers.filter((a) => a.key !== remember.key), remember]);
      }
      row.status = "filled";
      row.shown = outcome.shown;
      row.note = remember ? "Saved for next time." : "";
      render();
    };

    if (field.type === "file") {
      return h("div", { class: "row" }, ...head,
        resume
          ? h("div", { class: "row-actions" },
              h("button", { type: "button", onclick: () => void apply({ id: field.id, action: "upload_resume", values: [], mark: "filled" }, null) }, "Attach my resume here"))
          : null,
        error);
    }

    const control = answerControl(row);
    const remember = h("input", { type: "checkbox" });
    // An agreement is specific to the page it is on, so it is never saved.
    const canRemember = sensitiveCategory(field) !== "consent";
    const fill = h("button", { type: "button", onclick: () => {
      const values = control.read();
      if (values.length === 0) {
        error.textContent = "Enter an answer first.";
        return;
      }
      const saved = remember.checked ? { key: answerKeyFor(field.label), question: field.label, answer: values.join(", ") } : null;
      void apply({ id: field.id, action: "fill", values, mark: "filled" }, saved);
    } }, "Fill");

    return h("div", { class: "row" }, ...head, control.element,
      h("div", { class: "row-actions" }, fill, canRemember ? h("label", { class: "remember" }, remember, " Remember this answer") : null),
      error);
  }

  async function drawIntro(): Promise<void> {
    const ready = (await store.ai()) !== null;
    setChildren(intro, h("p", { class: "lede" }, ready
      ? "Open a job application in this tab. Fillmore reads its questions and suggests your answers; you choose what gets filled in."
      : "Open a job application in this tab and Fillmore can suggest your answers. This part needs your own AI key."));
  }

  const root = h("div", { class: "view" }, intro, button, status.element, results);
  root.addEventListener("fillmore:show", () => void drawIntro());
  void drawIntro();
  return root;
}
