import { describe, expect, it } from "vitest";
import { bestOption, strictOptionIndex } from "../extension/src/core/match.ts";
import type { FormField, Mapping, SavedAnswer } from "../extension/src/core/schema.ts";
import { answersForForm, decideAll, sensitiveCategory } from "../extension/src/core/validate.ts";

function field(over: Partial<FormField> & Pick<FormField, "id" | "label">): FormField {
  return {
    type: "text",
    hint: "",
    required: false,
    options: [],
    optionsComplete: true,
    optionCount: 0,
    multiple: false,
    value: "",
    name: "",
    autocomplete: "",
    ...over,
  };
}

function mapping(over: Partial<Mapping> & Pick<Mapping, "fieldId">): Mapping {
  return { action: "fill", values: [], source: "profile", answerKey: "", confidence: "high", note: "", ...over };
}

const one = (f: FormField, m: Mapping | undefined, answers: SavedAnswer[] = []) => decideAll([f], m ? [m] : [], answers)[0]!;

describe("option matching", () => {
  it("matches whole words, so No is not Not applicable", () => {
    expect(bestOption(["Not applicable", "No, I do not", "Yes"], "No")).toBe("No, I do not");
    expect(bestOption(["Not applicable", "Yes"], "No")).toBeNull();
  });
  it("prefers the exact option, then the shortest that starts with the value", () => {
    expect(bestOption(["United States Minor Outlying Islands +1", "United States +1"], "United States")).toBe("United States +1");
    expect(bestOption(["Male", "Female"], "male")).toBe("Male");
  });
  it("accepts an option that is a shortened form of the value", () => {
    expect(bestOption(["Bachelor's", "Master's"], "Master's Degree in Physics")).toBe("Master's");
  });
});

describe("strict option matching", () => {
  const visa = ["No", "Yes, Netherlands Highly Skilled Migrant Visa", "Yes, Ireland Highly Skilled Worker Visa", "Yes, EU Blue Card"];
  it("will not pick one of several options that start the same way", () => {
    expect(strictOptionIndex(visa, "Yes")).toBe(-1);
    expect(strictOptionIndex(visa, "No")).toBe(0);
    expect(strictOptionIndex(visa, "Yes, EU Blue Card")).toBe(3);
  });
  it("accepts the only option that starts with the value", () => {
    expect(strictOptionIndex(["No", "Yes, I am authorized"], "Yes")).toBe(1);
    expect(strictOptionIndex(["Not applicable", "Yes"], "No")).toBe(-1);
  });
});

describe("sensitive questions", () => {
  it.each([
    ["Are you legally authorized to work in the United States?", "work authorization"],
    ["Will you now or in the future require sponsorship for employment visa status?", "sponsorship"],
    ["What are your salary expectations?", "compensation"],
    ["Gender", "demographic"],
    ["Are you Hispanic/Latino?", "demographic"],
    ["Veteran Status", "demographic"],
    ["Disability Status", "demographic"],
    ["Have you ever been convicted of a felony?", "background check"],
    ["I agree to the privacy policy", "consent"],
    ["Social Security Number", "government ID"],
  ])("%s -> %s", (label, category) => {
    expect(sensitiveCategory({ label, name: "" })).toBe(category);
  });

  it.each(["First Name", "LinkedIn Profile", "Country", "Why do you want to work here?", "Years of experience", "Current company"])(
    "%s is not sensitive",
    (label) => expect(sensitiveCategory({ label, name: "" })).toBeNull(),
  );

  it("is recognised from the field name when the label says nothing", () => {
    expect(sensitiveCategory({ label: "", name: "eeo[veteran_status]" })).toBe("demographic");
  });
});

describe("decisions", () => {
  const auth = field({ id: "f1", label: "Are you legally authorized to work in the United States?", type: "combobox", options: ["Yes", "No"], optionCount: 2, required: true });
  const answers: SavedAnswer[] = [
    { key: "work_authorization", question: "Authorized to work?", answer: "Yes" },
    { key: "gender", question: "Gender", answer: "" },
  ];

  it("will not fill a sensitive question the model answered from the resume", () => {
    const d = one(auth, mapping({ fieldId: "f1", values: ["Yes"], source: "profile" }), answers);
    expect(d.action).toBe("ask_user");
    expect(d.suggestion).toEqual([]);
    expect(d.note).toContain("work authorization");
  });

  it("will not fill a sensitive question from a saved answer that is blank or made up", () => {
    const gender = field({ id: "f2", label: "Gender", type: "combobox", options: ["Male", "Female"], optionCount: 2 });
    expect(one(gender, mapping({ fieldId: "f2", values: ["Male"], source: "saved_answer", answerKey: "gender" }), answers).action).toBe("ask_user");
    expect(one(gender, mapping({ fieldId: "f2", values: ["Male"], source: "saved_answer", answerKey: "nope" }), answers).action).toBe("ask_user");
  });

  it("fills a sensitive question when a saved answer covers it", () => {
    const d = one(auth, mapping({ fieldId: "f1", values: ["yes"], source: "saved_answer", answerKey: "work_authorization" }), answers);
    expect(d).toMatchObject({ action: "fill", values: ["Yes"], review: false, strict: true });
  });

  it("will not let a saved answer about one thing answer a question about another", () => {
    const gender = field({ id: "g", label: "Gender", type: "combobox", options: ["Male", "Female"], optionCount: 2 });
    const cited = mapping({ fieldId: "g", values: ["Male"], source: "saved_answer", answerKey: "work_authorization" });
    expect(one(gender, cited, answers)).toMatchObject({ action: "ask_user", suggestion: [] });

    const veteran = field({ id: "v", label: "Veteran Status", type: "combobox", options: ["I am a veteran", "I am not a veteran"], optionCount: 2 });
    const withGender: SavedAnswer[] = [{ key: "gender", question: "Gender (voluntary self-identification)", answer: "Male" }];
    expect(one(veteran, mapping({ fieldId: "v", values: ["I am a veteran"], source: "saved_answer", answerKey: "gender" }), withGender).action).toBe("ask_user");
  });

  it("writes the saved answer, not the model's version of it", () => {
    const salary = field({ id: "s", label: "Salary expectations", required: true });
    const saved: SavedAnswer[] = [{ key: "salary_expectation", question: "What are your salary expectations?", answer: "$180,000" }];
    const cite = (value: string) => mapping({ fieldId: "s", values: [value], source: "saved_answer", answerKey: "salary_expectation" });
    expect(one(salary, cite("180000"), saved)).toMatchObject({ action: "fill", values: ["$180,000"] });
    expect(one(salary, cite("$150,000"), saved).action).toBe("ask_user");
  });

  it("asks when a saved Yes could mean several of the options", () => {
    const visa = field({ id: "sp", label: "Will you now or in the future require sponsorship for a visa?", type: "combobox", required: true, optionCount: 3, options: ["No", "Yes, Netherlands Highly Skilled Migrant Visa", "Yes, EU Blue Card"] });
    const saved = (answer: string): SavedAnswer[] => [{ key: "sponsorship", question: "Will you now or in the future require visa sponsorship?", answer }];
    const cite = (value: string) => mapping({ fieldId: "sp", values: [value], source: "saved_answer", answerKey: "sponsorship" });
    const yes = one(visa, cite("Yes, EU Blue Card"), saved("Yes"));
    expect(yes.action).toBe("ask_user");
    expect(yes.note).toContain('"Yes"');
    expect(one(visa, cite("No"), saved("No"))).toMatchObject({ action: "fill", values: ["No"] });
  });

  it("asks when the question is worded the other way round from the saved answer", () => {
    // Saved: needs sponsorship? "No". Asked: can you work without it? The
    // model answers "Yes"; copying the saved "No" would be wrong, so neither is written.
    const inverse = field({ id: "i", label: "Can you work in the UK without visa sponsorship?", type: "radio", options: ["Yes", "No"], optionCount: 2, required: true });
    const saved: SavedAnswer[] = [{ key: "sponsorship", question: "Will you now or in the future require visa sponsorship?", answer: "No" }];
    const d = one(inverse, mapping({ fieldId: "i", values: ["Yes"], source: "saved_answer", answerKey: "sponsorship" }), saved);
    expect(d.action).toBe("ask_user");
  });

  it("answers from a question the user saved themselves", () => {
    const pronouns = field({ id: "p", label: "Pronouns", type: "select", options: ["She/her", "He/him", "They/them"], optionCount: 3 });
    const saved: SavedAnswer[] = [{ key: "custom_pronouns", question: "Pronouns", answer: "They/them" }];
    expect(one(pronouns, mapping({ fieldId: "p", values: ["They/them"], source: "saved_answer", answerKey: "custom_pronouns" }), saved)).toMatchObject({ action: "fill", values: ["They/them"] });
  });

  it("rejects a value that is not among the options", () => {
    const degree = field({ id: "f3", label: "Highest degree", type: "select", options: ["Bachelor's Degree", "Master's Degree"], optionCount: 2 });
    const d = one(degree, mapping({ fieldId: "f3", values: ["Associate Degree"] }));
    expect(d.action).toBe("ask_user");
    expect(d.suggestion).toEqual(["Associate Degree"]);
    expect(d.note).toContain("Associate Degree");
  });

  it("passes a value through when only a sample of the options is known", () => {
    const country = field({ id: "f4", label: "Country", type: "combobox", options: ["Afghanistan +93"], optionsComplete: false, optionCount: 240 });
    expect(one(country, mapping({ fieldId: "f4", values: ["India"] }))).toMatchObject({ action: "fill", values: ["India"] });
  });

  it("only uploads the resume into a file field, and only a file into a file field", () => {
    const resume = field({ id: "f5", label: "Resume/CV", type: "file", required: true });
    expect(one(resume, mapping({ fieldId: "f5", action: "upload_resume" })).action).toBe("upload_resume");
    expect(one(resume, mapping({ fieldId: "f5", action: "fill", values: ["my resume text"] })).action).toBe("ask_user");
    const name = field({ id: "f6", label: "First Name" });
    expect(one(name, mapping({ fieldId: "f6", action: "upload_resume" })).action).toBe("ask_user");
  });

  it("asks about a required field the model skipped or forgot, and skips an optional one", () => {
    const required = field({ id: "f7", label: "Portfolio", required: true });
    const optional = field({ id: "f8", label: "Website" });
    expect(one(required, mapping({ fieldId: "f7", action: "skip" })).action).toBe("ask_user");
    expect(one(required, undefined).action).toBe("ask_user");
    expect(one(optional, mapping({ fieldId: "f8", action: "skip" })).action).toBe("skip");
    expect(one(optional, undefined).action).toBe("skip");
    expect(one(optional, mapping({ fieldId: "f8", values: ["  "] })).action).toBe("skip");
  });

  it("flags drafted and low-confidence answers for review", () => {
    const why = field({ id: "f9", label: "Why do you want to work here?", type: "textarea" });
    expect(one(why, mapping({ fieldId: "f9", values: ["Because..."], source: "drafted", confidence: "medium" })).review).toBe(true);
    expect(one(why, mapping({ fieldId: "f9", values: ["Because..."], confidence: "low" })).review).toBe(true);
    expect(one(why, mapping({ fieldId: "f9", values: ["Because..."] })).review).toBe(false);
  });

  it("keeps every chosen option of a multi-choice field and one value otherwise", () => {
    const stack = field({ id: "f10", label: "Tools used", type: "checkbox-group", multiple: true, options: ["PostgreSQL", "Kafka", "Kubernetes"], optionCount: 3 });
    expect(one(stack, mapping({ fieldId: "f10", values: ["kafka", "PostgreSQL"] })).values).toEqual(["Kafka", "PostgreSQL"]);
    const name = field({ id: "f11", label: "First Name" });
    expect(one(name, mapping({ fieldId: "f11", values: ["Ada", "Lovelace"] })).values).toEqual(["Ada"]);
  });

  it("normalises a single checkbox to true or false and never ticks a consent box unasked", () => {
    const remote = field({ id: "f12", label: "Open to remote work", type: "checkbox" });
    expect(one(remote, mapping({ fieldId: "f12", values: ["Yes"] })).values).toEqual(["true"]);
    expect(one(remote, mapping({ fieldId: "f12", values: ["perhaps"] })).action).toBe("ask_user");
    const consent = field({ id: "f13", label: "I agree to the privacy policy", type: "checkbox", required: true });
    expect(one(consent, mapping({ fieldId: "f13", values: ["true"] })).action).toBe("ask_user");
    // Not even from a saved answer: an agreement belongs to the page it is on.
    const saved: SavedAnswer[] = [{ key: "custom_agree", question: "I agree to the privacy policy", answer: "Yes" }];
    expect(one(consent, mapping({ fieldId: "f13", values: ["true"], source: "saved_answer", answerKey: "custom_agree" }), saved).action).toBe("ask_user");
  });

  it("returns one decision per field and ignores mappings for fields that do not exist", () => {
    const a = field({ id: "a", label: "First Name" });
    const b = field({ id: "b", label: "Last Name" });
    const decisions = decideAll(
      [a, b],
      [mapping({ fieldId: "zzz", values: ["x"] }), mapping({ fieldId: "b", values: ["Lovelace"] }), mapping({ fieldId: "b", values: ["Other"] })],
      [],
    );
    expect(decisions.map((d) => [d.fieldId, d.action, d.values])).toEqual([
      ["a", "skip", []],
      ["b", "fill", ["Lovelace"]],
    ]);
  });
});

describe("answersForForm", () => {
  const saved: SavedAnswer[] = [
    { key: "gender", question: "Gender", answer: "Female" },
    { key: "disability_status", question: "Disability status", answer: "No" },
    { key: "work_authorization", question: "Are you legally authorized to work in the country you are applying in?", answer: "Yes" },
    { key: "how_heard", question: "How did you hear about this job?", answer: "A friend" },
    { key: "relocation", question: "Are you willing to relocate?", answer: "" },
  ];

  it("sends a sensitive answer only when the form asks about the same thing", () => {
    const plain = [field({ id: "f1", label: "First Name" })];
    expect(answersForForm(plain, saved).map((a) => a.key)).toEqual(["how_heard"]);

    const withGender = [...plain, field({ id: "f2", label: "Gender", type: "select", options: ["Male", "Female"] }), field({ id: "f3", label: "Are you authorized to work in the UK?" })];
    expect(answersForForm(withGender, saved).map((a) => a.key)).toEqual(["gender", "work_authorization", "how_heard"]);
  });

  it("never sends a blank answer", () => {
    expect(answersForForm([field({ id: "f1", label: "Are you willing to relocate?" })], saved).map((a) => a.key)).not.toContain("relocation");
  });
});
