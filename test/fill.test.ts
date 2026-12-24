// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { extractFields } from "../extension/src/content/extract.ts";
import { fillFields, type FillItem } from "../extension/src/content/fill.ts";
import type { FormField } from "../extension/src/core/schema.ts";
import { loadFixture, wireCombobox } from "./helpers.ts";

const q = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
const idOf = (fields: FormField[], label: string) => fields.find((f) => f.label === label)!.id;
const fill = (id: string, ...values: string[]): FillItem => ({ id, action: "fill", values, mark: "filled" });

describe("filling a plain form", () => {
  let fields: FormField[];
  beforeEach(async () => {
    loadFixture("plain.html");
    fields = (await extractFields()).fields;
  });

  it("types into text inputs and fires the events frameworks listen for", async () => {
    const input = q<HTMLInputElement>('input[name="name"]');
    const seen: string[] = [];
    for (const type of ["focusin", "input", "change", "focusout"]) {
      input.addEventListener(type, () => seen.push(type));
    }
    const [result] = await fillFields([fill(idOf(fields, "Full name"), "Ada Lovelace")], null);
    expect(result).toMatchObject({ ok: true, shown: "Ada Lovelace" });
    expect(input.value).toBe("Ada Lovelace");
    expect(seen).toEqual(["focusin", "input", "change", "focusout"]);
    expect(input.getAttribute("data-fillmore-mark")).toBe("filled");
  });

  it("selects a native option by its text", async () => {
    const [result] = await fillFields([fill(idOf(fields, "Highest degree"), "Master's Degree")], null);
    expect(result!.ok).toBe(true);
    expect(q<HTMLSelectElement>("#degree").value).toBe("ms");
  });

  it("checks the matching radio and does not confuse No with Not sure", async () => {
    await fillFields([fill(idOf(fields, "Will you require visa sponsorship?"), "No")], null);
    const checked = document.querySelector<HTMLInputElement>('input[name="cards[sponsor]"]:checked');
    expect(checked?.value).toBe("No");
  });

  it("ticks a single checkbox only when told true", async () => {
    const box = q<HTMLInputElement>('input[name="consent"]');
    await fillFields([fill(idOf(fields, "I agree to the privacy policy"), "false")], null);
    expect(box.checked).toBe(false);
    await fillFields([fill(idOf(fields, "I agree to the privacy policy"), "true")], null);
    expect(box.checked).toBe(true);
  });

  it("in strict mode, will not choose between options that start the same way", async () => {
    const select = q<HTMLSelectElement>("#degree");
    select.innerHTML = '<option value="">Select...</option><option value="a">Yes, with a visa</option><option value="b">Yes, as a citizen</option><option value="c">No</option>';
    fields = (await extractFields()).fields;
    const id = idOf(fields, "Highest degree");
    const [strict] = await fillFields([{ ...fill(id, "Yes"), strict: true }], null);
    expect(strict!.ok).toBe(false);
    expect(select.value).toBe("");
    const [exact] = await fillFields([{ ...fill(id, "No"), strict: true }], null);
    expect(exact!.ok).toBe(true);
    expect(select.value).toBe("c");
  });

  it("reports a failure instead of guessing when no option matches", async () => {
    const [result] = await fillFields([fill(idOf(fields, "Highest degree"), "Associate Degree")], null);
    expect(result).toMatchObject({ ok: false });
    expect(result!.error).toContain("Associate Degree");
    expect(q<HTMLSelectElement>("#degree").value).toBe("");
    expect(q("#degree").getAttribute("data-fillmore-mark")).toBe("ask");
  });

  it("reports when a field refuses the value", async () => {
    const [result] = await fillFields([fill(idOf(fields, "Years of experience"), "about ten")], null);
    expect(result!.ok).toBe(false);
  });

  it("never submits a form", async () => {
    let submitted = 0;
    document.addEventListener("submit", () => submitted++);
    await fillFields(fields.map((f) => fill(f.id, "x")), null);
    expect(submitted).toBe(0);
  });

  it("marks a field for the user without changing it", async () => {
    const id = idOf(fields, "Full name");
    await fillFields([{ id, action: "mark", values: [], mark: "ask" }], null);
    expect(q<HTMLInputElement>('input[name="name"]').value).toBe("");
    expect(q('input[name="name"]').getAttribute("data-fillmore-mark")).toBe("ask");
  });
});

describe("filling a Greenhouse-style form", () => {
  let fields: FormField[];
  const countries = [...Array.from({ length: 70 }, (_, i) => `Country ${i + 1} +${i + 1}`), "United States +1", "United States Minor Outlying Islands +1"];
  beforeEach(async () => {
    loadFixture("greenhouse.html");
    wireCombobox(q<HTMLInputElement>("#question_2"), ["Yes", "No"]);
    wireCombobox(q<HTMLInputElement>("#country"), countries);
    fields = (await extractFields({ probe: true })).fields;
  });

  it("picks a dropdown option by opening the menu and clicking it", async () => {
    const id = idOf(fields, "Are you legally authorized to work in the United States?");
    const [result] = await fillFields([fill(id, "Yes")], null);
    expect(result).toMatchObject({ ok: true, shown: "Yes" });
    expect(q("#question_2").parentElement!.querySelector(".select__single-value")!.textContent).toBe("Yes");
    expect(document.querySelectorAll('[role="listbox"]')).toHaveLength(0);
  });

  it("finds the right entry in a long list from a natural value", async () => {
    const [result] = await fillFields([fill(idOf(fields, "Country"), "United States")], null);
    expect(result).toMatchObject({ ok: true, shown: "United States +1" });
  });

  it("accepts a dropdown that displays a shortened form of the choice", async () => {
    // Greenhouse's phone-country picker shows "+1" after "United States +1" is chosen.
    loadFixture("greenhouse.html");
    wireCombobox(q<HTMLInputElement>("#country"), countries, { display: (o) => o.slice(o.lastIndexOf("+")) });
    fields = (await extractFields({ probe: true })).fields;
    const [result] = await fillFields([fill(idOf(fields, "Country"), "United States")], null);
    expect(result).toMatchObject({ ok: true, shown: "United States +1" });
    expect(q("#country").parentElement!.querySelector(".select__single-value")!.textContent).toBe("+1");
  });

  it("does not take a validation message for a successful pick", async () => {
    loadFixture("greenhouse.html");
    const input = q<HTMLInputElement>("#question_2");
    wireCombobox(input, ["Yes", "No"], { ignoreClicks: true });
    // The page reacts to the failed interaction by showing an error next to the field.
    input.addEventListener("focusout", () => {
      const error = document.createElement("p");
      error.textContent = "This field is required";
      input.closest(".select")!.appendChild(error);
    });
    fields = (await extractFields()).fields;
    const id = idOf(fields, "Are you legally authorized to work in the United States?");
    const [result] = await fillFields([fill(id, "Yes")], null);
    expect(result!.ok).toBe(false);
  });

  it("reports a failure when the dropdown ignores the click", async () => {
    loadFixture("greenhouse.html");
    wireCombobox(q<HTMLInputElement>("#question_2"), ["Yes", "No"], { ignoreClicks: true });
    fields = (await extractFields({ probe: true })).fields;
    const id = idOf(fields, "Are you legally authorized to work in the United States?");
    const [result] = await fillFields([fill(id, "Yes")], null);
    expect(result!.ok).toBe(false);
    expect(document.querySelectorAll('[role="listbox"]')).toHaveLength(0);
  });

  it("ignores a hidden listbox that belongs to something else", async () => {
    // A phone widget keeps its own country list in the DOM, hidden, next to the field.
    const stray = document.createElement("ul");
    stray.setAttribute("role", "listbox");
    stray.style.display = "none";
    stray.innerHTML = '<li role="option">Maybe</li>';
    q("#question_2").closest(".select")!.appendChild(stray);
    const id = idOf(fields, "Are you legally authorized to work in the United States?");
    const [result] = await fillFields([fill(id, "Maybe")], null);
    expect(result!.ok).toBe(false);
  });

  it("leaves a dropdown untouched when nothing matches", async () => {
    const id = idOf(fields, "Are you legally authorized to work in the United States?");
    const [result] = await fillFields([fill(id, "Maybe")], null);
    expect(result!.ok).toBe(false);
    expect(q<HTMLInputElement>("#question_2").value).toBe("");
    expect(q("#question_2").parentElement!.querySelector(".select__single-value")).toBeNull();
  });

  it("ticks exactly the chosen boxes of a checkbox group", async () => {
    const id = idOf(fields, "Which of these have you used in production?");
    await fillFields([fill(id, "PostgreSQL", "Kubernetes")], null);
    const checked = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="question_4[]"]')).map((c) => c.checked);
    expect(checked).toEqual([true, false, true]);
  });

  it("refuses to put text into a file field", async () => {
    const [result] = await fillFields([fill(idOf(fields, "Cover Letter"), "Dear team")], null);
    expect(result!.ok).toBe(false);
  });
});
