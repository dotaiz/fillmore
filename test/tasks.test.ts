import { describe, expect, it } from "vitest";
import { mapFields, rankJobs } from "../extension/src/core/ai/tasks.ts";
import type { AiSettings } from "../extension/src/core/ai/provider.ts";
import { emptyCriteria, emptyProfile } from "../extension/src/core/constants.ts";
import type { FormField, Job, Profile } from "../extension/src/core/schema.ts";

const settings: AiSettings = { provider: "openai", apiKey: "k", model: "m" };

/** An OpenAI stand-in that answers every request with `output` and keeps what it was sent. */
function fakeModel(output: unknown) {
  const sent: string[] = [];
  const fn = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    sent.push(body.messages[1].content.map((part: { text?: string }) => part.text ?? "").join(""));
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(output) } }] }), { status: 200 });
  }) as typeof fetch;
  return { fn, sent };
}

const profile: Profile = {
  ...emptyProfile(),
  contact: { ...emptyProfile().contact, firstName: "Ada", lastName: "Lovelace", email: "ada@example.com", phone: "+44 20 7946 0000", city: "London" },
  links: { linkedin: "https://www.linkedin.com/in/ada-example", github: "", portfolio: "", other: [] },
  headline: "Staff Engineer",
  skills: ["PostgreSQL"],
  work: [{ company: "Analytical Engines Ltd", title: "Engineer", location: "London", startDate: "2017-03", endDate: "", current: true, description: "Led the ordering platform." }],
};

const job = (id: string, over: Partial<Job> = {}): Job => ({
  id, source: "Test", title: "Backend Engineer", company: "Example Co", location: "Remote", remote: true,
  url: "https://example.com/jobs/1", postedAt: 0, salary: "", description: "x".repeat(2000), ...over,
});

describe("rankJobs", () => {
  it("sends skills and titles but no contact details, links or employer names", async () => {
    const { fn, sent } = fakeModel({ ranks: [] });
    await rankJobs(settings, { profile, criteria: { ...emptyCriteria(), keywords: ["backend"] }, jobs: [job("a")] }, fn);
    const text = sent[0]!;
    expect(text).toContain("Staff Engineer");
    expect(text).toContain("PostgreSQL");
    expect(text).toContain("Engineer (2017-03 to now)");
    for (const secret of ["Ada", "Lovelace", "ada@example.com", "7946", "linkedin", "Analytical Engines"]) {
      expect(text).not.toContain(secret);
    }
    // Descriptions are trimmed before sending.
    expect(JSON.parse(text).jobs[0].description).toHaveLength(700);
  });

  it("keeps only ranks for jobs that were sent, once each, with scores held to 0-100", async () => {
    const { fn } = fakeModel({ ranks: [
      { jobId: "a", reason: "  Good fit.  ", score: 140 },
      { jobId: "b", reason: "Too junior.", score: -5 },
      { jobId: "a", reason: "Duplicate.", score: 1 },
      { jobId: "zzz", reason: "Not a job that was sent.", score: 99 },
    ] });
    const ranks = await rankJobs(settings, { profile: undefined, criteria: emptyCriteria(), jobs: [job("a"), job("b")] }, fn);
    expect([...ranks]).toEqual([
      ["a", { score: 100, reason: "Good fit." }],
      ["b", { score: 0, reason: "Too junior." }],
    ]);
  });
});

describe("mapFields", () => {
  it("sends the fields, profile, answers and page text, and returns the mappings", async () => {
    const mapping = { fieldId: "0:f1", action: "fill", values: ["Ada"], source: "profile", answerKey: "", note: "", confidence: "high" };
    const { fn, sent } = fakeModel({ mappings: [mapping] });
    const field: FormField = { id: "0:f1", type: "text", label: "First Name", hint: "", required: true, options: [], optionsComplete: true, optionCount: 0, multiple: false, value: "", name: "first_name", autocomplete: "" };
    const result = await mapFields(settings, { profile, answers: [], fields: [field], page: { url: "https://example.com/apply", title: "Apply", text: "About the role" } }, fn);
    expect(result).toEqual([mapping]);
    expect(sent[0]).toContain('"label": "First Name"');
    expect(sent[0]).toContain("<page_text>\nAbout the role\n</page_text>");
  });
});
