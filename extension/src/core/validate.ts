// Turns the model's proposed mappings into decisions the extension will act on.
// The model proposes; this code decides. Anything that fails a rule here is
// handed to the user instead of being written to the page.

import type { FormField, Mapping, SavedAnswer } from "./schema.ts";
import { bestOption, parseBoolean, strictOptionIndex, tokens } from "./match.ts";

export type SensitiveCategory =
  | "work authorization"
  | "sponsorship"
  | "compensation"
  | "demographic"
  | "background check"
  | "consent"
  | "government ID";

export interface Sensitive {
  category: SensitiveCategory;
  /** Narrower than the category: gender and veteran status are both demographic, but an answer to one says nothing about the other. */
  topic: string;
}

// Checked in order; the first match wins.
const SENSITIVE: readonly [SensitiveCategory, topic: string, RegExp][] = [
  ["sponsorship", "sponsorship", /\b(sponsor(ship)?|visa|work permit|h-?1b)\b/i],
  ["work authorization", "work authorization", /\b(authori[sz]ed|authori[sz]ation|eligible|eligibility|right|legally (able|permitted)|permission)\b.{0,40}\bwork\b|\bwork\b.{0,25}\b(authori[sz]ation|eligibility)\b|\bcitizen(ship)?\b/i],
  ["compensation", "compensation", /\b(salary|compensation|pay (range|expectations?|rate)|expected pay|desired pay|hourly rate|ctc|remuneration)\b/i],
  ["government ID", "government ID", /\b(ssn|social security|national (id|insurance)|passport (number|no)|tax id|driver'?s licen[sc]e)\b/i],
  ["background check", "background check", /\b(criminal|convict(ed|ion)|felony|misdemeanou?r|background check|drug (test|screen))\b/i],
  ["demographic", "gender", /\b(gender|sex|pronouns?|transgender)\b/i],
  ["demographic", "hispanic or latino", /\b(hispanic|latino|latinx)\b/i],
  ["demographic", "race or ethnicity", /\b(race|racial|ethnic(ity)?)\b/i],
  ["demographic", "veteran status", /\b(veteran|military status)\b/i],
  ["demographic", "disability", /\bdisabilit(y|ies)\b/i],
  ["demographic", "sexual orientation", /\b(sexual orientation|lgbtq?\+?)/i],
  ["demographic", "age", /\b(date of birth|birth ?date|dob|age)\b/i],
  ["demographic", "other demographic", /\b(marital|religion|nationality)\b/i],
  ["consent", "consent", /\b(i (agree|consent|acknowledge|certify|confirm|understand|accept|have read)|by (checking|submitting|clicking)|terms (of|and)|privacy (policy|notice)|consent|e-?signature)\b/i],
];

export function sensitive(field: Pick<FormField, "label" | "name">): Sensitive | null {
  const haystack = `${field.label} ${field.name.replace(/[_\-[\]]+/g, " ")}`;
  for (const [category, topic, pattern] of SENSITIVE) {
    if (pattern.test(haystack)) return { category, topic };
  }
  return null;
}

export function sensitiveCategory(field: Pick<FormField, "label" | "name">): SensitiveCategory | null {
  return sensitive(field)?.category ?? null;
}

export interface Decision {
  fieldId: string;
  action: "fill" | "upload_resume" | "ask_user" | "skip";
  values: string[];
  source: Mapping["source"];
  confidence: Mapping["confidence"];
  /** Shown to the user: why this needs them, or what to check. */
  note: string;
  /** Filled, but the user should read it before submitting. */
  review: boolean;
  /** The model's suggestion when the action was downgraded to ask_user. */
  suggestion: string[];
  /** Choose an option only on an exact or unambiguous match. */
  strict: boolean;
}

const CHOICE_TYPES = new Set(["select", "radio", "checkbox-group", "combobox"]);

function ask(field: FormField, note: string, m?: Mapping): Decision {
  return {
    fieldId: field.id,
    action: "ask_user",
    values: [],
    source: "none",
    confidence: "low",
    note,
    review: false,
    suggestion: m?.values.filter((v) => v.trim() !== "") ?? [],
    strict: false,
  };
}

function skip(field: FormField, note: string): Decision {
  return {
    fieldId: field.id,
    action: "skip",
    values: [],
    source: "none",
    confidence: "high",
    note,
    review: false,
    suggestion: [],
    strict: false,
  };
}

const squash = (s: string) => tokens(s).join("");

/**
 * The value to write for a sensitive question, or null when it is not
 * plainly the user's own saved answer. The model has to arrive at the same
 * value: it can tell when a question is worded the other way round ("can you
 * work without sponsorship?"), where copying the saved text would be wrong.
 */
function fromSavedAnswer(field: FormField, proposed: readonly string[], saved: string): string[] | null {
  if (proposed.length !== 1) return null;
  const value = proposed[0]!;
  if (field.type === "checkbox") {
    const mine = parseBoolean(saved);
    return mine !== null && mine === parseBoolean(value) ? [String(mine)] : null;
  }
  if (CHOICE_TYPES.has(field.type) && field.optionsComplete && field.options.length > 0) {
    const mine = strictOptionIndex(field.options, saved);
    return mine !== -1 && mine === strictOptionIndex(field.options, value) ? [field.options[mine]!] : null;
  }
  return squash(saved) !== "" && squash(saved) === squash(value) ? [saved.trim()] : null;
}

function decide(field: FormField, m: Mapping | undefined, answers: readonly SavedAnswer[]): Decision {
  if (!m) {
    return field.required ? ask(field, "No answer was proposed for this required field.") : skip(field, "");
  }

  if (m.action === "ask_user") return ask(field, m.note || "Needs your answer.", m);

  if (m.action === "skip") {
    return field.required
      ? ask(field, m.note || "Required, and nothing in your profile answers it.", m)
      : skip(field, m.note);
  }

  if (field.type === "file") {
    if (m.action !== "upload_resume") return ask(field, "Attach this file yourself on the page.", m);
    return { fieldId: field.id, action: "upload_resume", values: [], source: "profile", confidence: m.confidence, note: m.note, review: false, suggestion: [], strict: false };
  }
  if (m.action === "upload_resume") return ask(field, "This is not a file field.", m);

  // From here on: action === "fill" on a non-file field.
  let values = m.values.map((v) => v.trim()).filter((v) => v !== "");
  if (values.length === 0) {
    return field.required ? ask(field, "Required, and nothing in your profile answers it.", m) : skip(field, m.note);
  }

  // The model's guess at a sensitive question is never offered as a
  // suggestion: a pre-selected answer is too easy to click through.
  const guarded = sensitive(field);
  if (guarded) {
    if (guarded.category === "consent") {
      return ask(field, "Fillmore does not accept agreements for you. Read it and decide.");
    }
    const saved = answers.find((a) => a.key === m.answerKey && a.answer.trim() !== "");
    const covers = saved !== undefined && sensitive({ label: saved.question, name: saved.key })?.topic === guarded.topic;
    if (m.source !== "saved_answer" || !saved || !covers) {
      return ask(field, `Fillmore only answers ${guarded.category} questions from your saved answers, and none covers this one.`);
    }
    const own = fromSavedAnswer(field, values, saved.answer);
    if (!own) {
      return ask(field, `Your saved answer "${saved.answer.trim()}" does not settle this question as it is worded here.`);
    }
    values = own;
  }

  if (field.type === "checkbox") {
    const b = parseBoolean(values[0]!);
    if (b === null) return ask(field, `"${values[0]}" is not a yes or no.`, m);
    values = [String(b)];
  } else if (CHOICE_TYPES.has(field.type)) {
    if (!field.multiple && field.type !== "checkbox-group") values = values.slice(0, 1);
    if (field.optionsComplete && field.options.length > 0) {
      const matched: string[] = [];
      for (const v of values) {
        const option = bestOption(field.options, v);
        if (option === null) return ask(field, `"${v}" is not one of the options.`, m);
        if (!matched.includes(option)) matched.push(option);
      }
      values = matched;
    }
  } else {
    values = values.slice(0, 1);
  }

  const drafted = m.source === "drafted";
  const review = drafted || m.confidence === "low";
  return {
    fieldId: field.id,
    action: "fill",
    values,
    source: m.source,
    confidence: m.confidence,
    note: m.note || (drafted ? "Drafted for you. Read it before you submit." : ""),
    review,
    suggestion: [],
    strict: guarded !== null,
  };
}

/** One decision per field, in field order. Mappings for unknown fields are dropped. */
export function decideAll(
  fields: readonly FormField[],
  mappings: readonly Mapping[],
  answers: readonly SavedAnswer[],
): Decision[] {
  const byId = new Map<string, Mapping>();
  for (const m of mappings) if (!byId.has(m.fieldId)) byId.set(m.fieldId, m);
  return fields.map((f) => decide(f, byId.get(f.id), answers));
}

/**
 * The saved answers worth sending to the model for this form. An answer to a
 * sensitive question (gender, disability, pay and so on) is left out unless
 * the form asks about the same thing; the rest may help with any question.
 */
export function answersForForm(fields: readonly FormField[], answers: readonly SavedAnswer[]): SavedAnswer[] {
  const asked = new Set(fields.map((f) => sensitive(f)?.topic).filter((t) => t !== undefined));
  return answers.filter((a) => {
    if (a.answer.trim() === "") return false;
    const topic = sensitive({ label: a.question, name: a.key })?.topic;
    return topic === undefined || asked.has(topic);
  });
}
