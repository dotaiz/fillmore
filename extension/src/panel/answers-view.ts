// The Answers tab: things a resume cannot answer, entered once.

import type { SavedAnswer } from "../core/schema.ts";
import { isPreset, store } from "./storage.ts";
import { debounce, h } from "./ui.ts";

export function createAnswersView(): HTMLElement {
  const root = h("div", { class: "view" });
  let answers: SavedAnswer[] = [];
  const persist = debounce(() => void store.saveAnswers(answers), 400);

  function row(answer: SavedAnswer): HTMLElement {
    const value = h("input", { type: "text", value: answer.answer, placeholder: "Ask me each time" });
    value.addEventListener("input", () => {
      answer.answer = value.value;
      persist();
    });
    if (isPreset(answer.key)) {
      return h("label", { class: "field wide" }, h("span", { class: "field-label" }, answer.question), value);
    }
    const question = h("input", { type: "text", value: answer.question, placeholder: "Question, as applications word it" });
    question.addEventListener("input", () => {
      answer.question = question.value;
      persist();
    });
    return h("div", { class: "field wide custom" }, question, value,
      h("button", { type: "button", class: "link danger", onclick: () => {
        answers = answers.filter((a) => a !== answer);
        void store.saveAnswers(answers).then(draw);
      } }, "Remove"));
  }

  function draw(): void {
    const custom = answers.filter((a) => !isPreset(a.key));
    root.replaceChildren(
      h("p", { class: "lede" }, "Applications ask things your resume can't answer. What you save here is used on every application. Leave an answer blank and Fillmore will ask you each time."),
      h("p", { class: "blurb" }, "Fillmore never guesses at work authorization, sponsorship, pay or self-identification questions. It fills them only from what you write here. To always decline a self-identification question, write that, for example \"Decline to self-identify\"."),
      h("section", {}, ...answers.filter((a) => isPreset(a.key)).map(row)),
      h("section", {}, h("h2", {}, "Your own"),
        ...custom.map(row),
        h("button", { type: "button", class: "link", onclick: () => {
          answers.push({ key: `custom_${Date.now().toString(36)}`, question: "", answer: "" });
          draw();
        } }, "Add a question")),
    );
  }

  /** Re-read storage; the Fill tab adds answers when asked to remember one. */
  const refresh = () => void store.answers().then((stored) => {
    answers = stored;
    draw();
  });
  root.addEventListener("fillmore:show", refresh);
  refresh();
  return root;
}
