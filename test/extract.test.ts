// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { extractFields } from "../extension/src/content/extract.ts";
import type { FormField } from "../extension/src/core/schema.ts";
import { loadFixture, wireCombobox } from "./helpers.ts";

const byLabel = (fields: FormField[], label: string) => {
  const found = fields.find((f) => f.label === label);
  if (!found) throw new Error(`no field labelled "${label}"; have: ${fields.map((f) => f.label).join(" | ")}`);
  return found;
};

describe("Greenhouse-style form", () => {
  beforeEach(() => loadFixture("greenhouse.html"));

  it("finds each question once, in page order", async () => {
    const { fields } = await extractFields();
    expect(fields.map((f) => [f.label, f.type])).toEqual([
      ["First Name", "text"],
      ["Last Name", "text"],
      ["Email", "text"],
      ["Country", "combobox"],
      ["Phone", "tel"],
      ["Resume/CV", "file"],
      ["Cover Letter", "file"],
      ["LinkedIn Profile", "text"],
      ["Are you legally authorized to work in the United States?", "combobox"],
      ["Why do you want to work at Example Co?", "textarea"],
      ["Which of these have you used in production?", "checkbox-group"],
      ["Gender", "combobox"],
    ]);
  });

  it("reads required from aria-required on the control or its group", async () => {
    const { fields } = await extractFields();
    expect(byLabel(fields, "First Name").required).toBe(true);
    expect(byLabel(fields, "Resume/CV").required).toBe(true);
    expect(byLabel(fields, "Cover Letter").required).toBe(false);
    expect(byLabel(fields, "LinkedIn Profile").required).toBe(false);
    expect(byLabel(fields, "Gender").required).toBe(false);
  });

  it("names a file input after its group, not its 'Attach' button label", async () => {
    const { fields } = await extractFields();
    const resume = byLabel(fields, "Resume/CV");
    expect(resume.hint).toContain(".pdf");
  });

  it("groups checkboxes that share a name into one question with options", async () => {
    const { fields } = await extractFields();
    const group = byLabel(fields, "Which of these have you used in production?");
    expect(group.options).toEqual(["PostgreSQL", "Kafka", "Kubernetes"]);
    expect(group.multiple).toBe(true);
    expect(group.required).toBe(true);
  });

  it("carries help text and autocomplete hints", async () => {
    const { fields } = await extractFields();
    expect(byLabel(fields, "Why do you want to work at Example Co?").hint).toBe("Maximum 200 words.");
    expect(byLabel(fields, "First Name").autocomplete).toBe("given-name");
  });

  it("opens each dropdown to read its options, then closes it", async () => {
    const yesNo = ["Yes", "No"];
    const genders = ["Male", "Female", "Decline To Self Identify"];
    const countries = Array.from({ length: 80 }, (_, i) => `Country ${i + 1} +${i + 1}`);
    wireCombobox(document.querySelector<HTMLInputElement>("#question_2")!, yesNo);
    wireCombobox(document.querySelector<HTMLInputElement>("#gender")!, genders);
    wireCombobox(document.querySelector<HTMLInputElement>("#country")!, countries);

    const { fields } = await extractFields({ probe: true });

    const auth = byLabel(fields, "Are you legally authorized to work in the United States?");
    expect(auth.options).toEqual(yesNo);
    expect(auth.optionsComplete).toBe(true);
    expect(byLabel(fields, "Gender").options).toEqual(genders);
    // A long list is sent as a sample with its true length.
    const country = byLabel(fields, "Country");
    expect(country.optionsComplete).toBe(false);
    expect(country.optionCount).toBe(80);
    expect(country.options).toHaveLength(15);
    expect(document.querySelectorAll('[role="listbox"]')).toHaveLength(0);
  });

  it("reports the page for job context", async () => {
    const result = await extractFields();
    expect(result.title).toBe("Job Application for Staff Engineer at Example Co");
    expect(result.text).toContain("ordering platform team");
    expect(result.hasPassword).toBe(false);
  });
});

describe("plain HTML form", () => {
  beforeEach(() => loadFixture("plain.html"));

  it("finds the application fields and leaves out hidden, read-only, disabled and password inputs", async () => {
    const { fields, hasPassword } = await extractFields();
    expect(hasPassword).toBe(true);
    expect(fields.map((f) => [f.label, f.type])).toEqual([
      ["Email", "email"],
      ["Full name", "text"],
      ["Current company", "text"],
      ["Highest degree", "select"],
      ["Will you require visa sponsorship?", "radio"],
      ["Years of experience", "number"],
      ["I agree to the privacy policy", "checkbox"],
    ]);
    expect(fields.some((f) => /password/i.test(`${f.label} ${f.name}`))).toBe(false);
  });

  it("labels a radio group from the text around it when there is no fieldset", async () => {
    const { fields } = await extractFields();
    const radio = byLabel(fields, "Will you require visa sponsorship?");
    expect(radio.options).toEqual(["Yes", "No", "Not sure"]);
    expect(radio.required).toBe(true);
  });

  it("lists a select's real options and skips the placeholder", async () => {
    const { fields } = await extractFields();
    expect(byLabel(fields, "Highest degree").options).toEqual([
      "High School",
      "Bachelor's Degree",
      "Master's Degree",
      "Doctorate",
    ]);
  });

  it("reports values that are already on the page", async () => {
    const { fields } = await extractFields();
    expect(byLabel(fields, "Current company").value).toBe("Already Typed Inc");
    expect(byLabel(fields, "Full name").value).toBe("");
    expect(byLabel(fields, "Full name").required).toBe(true);
  });
});

describe("questions written beside their control", () => {
  it("takes the question from the same row when nothing ties it to the control", async () => {
    document.body.innerHTML = `
      <ul>
        <li class="application-question custom-question"><div>
          <div class="application-label"><div class="text">How did you hear about us?<span class="required">✱</span></div></div>
          <div class="application-field"><div class="application-dropdown">
            <select name="cards[3da58b41][field0]" required><option value="">Select…</option><option>Friend</option><option>Advert</option></select>
          </div></div>
        </div></li>
        <li class="application-question"><div>
          <div class="application-label"><div class="text">Anything else?</div></div>
          <div class="application-field"><textarea name="cards[ce72d538][field0]"></textarea></div>
        </div></li>
      </ul>
      <div class="row"><label>First</label><input name="a"><label>Second</label><input name="b"></div>`;
    const { fields } = await extractFields();
    expect(fields.map((f) => f.label)).toEqual(["How did you hear about us?", "Anything else?", "a", "b"]);
  });
});
