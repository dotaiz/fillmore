import { describe, expect, it } from "vitest";
import { emptyCriteria, emptyProfile } from "../extension/src/core/constants.ts";
import { coreTitle, effectiveCriteria, titlesFromProfile } from "../extension/src/core/jobs/from-profile.ts";
import type { Profile } from "../extension/src/core/schema.ts";

const job = (title: string, current = false): Profile["work"][number] => ({ company: "Acme", title, location: "", startDate: "", endDate: "", description: "", current });
const profile = (over: Partial<Profile>): Profile => ({ ...emptyProfile(), ...over });

describe("search from the profile", () => {
  it("reduces a title to what the job is", () => {
    expect(coreTitle("Sr. Data Analyst II (Contract) - Growth")).toBe("Data Analyst");
    expect(coreTitle("Lead Software Engineer, Payments")).toBe("Software Engineer");
    expect(coreTitle("Staff Engineer @ Acme")).toBe("Engineer");
    expect(coreTitle("C++ Developer")).toBe("C++ Developer");
    expect(coreTitle("Head of Data")).toBe("Head of Data");
    expect(coreTitle("Sales Associate")).toBe("Sales Associate");
    expect(coreTitle("Lead Generation Specialist")).toBe("Lead Generation Specialist");
    expect(coreTitle("Associate Product Manager")).toBe("Product Manager");
    expect(coreTitle("Senior Staff Engineer")).toBe("Engineer");
    expect(coreTitle("Senior")).toBe("");
  });

  it("takes the headline, then current jobs, then earlier ones, without repeats", () => {
    const p = profile({ headline: "Senior Data Analyst", work: [job("BI Developer"), job("Data Analyst"), job("Analytics Engineer", true), job("Store Clerk"), job("Barista")] });
    expect(titlesFromProfile(p)).toEqual(["Data Analyst", "Analytics Engineer", "BI Developer", "Store Clerk"]);
  });

  it("ignores a headline that is a sentence", () => {
    const p = profile({ headline: "Analyst with ten years of experience in retail and logistics", work: [job("Operations Analyst")] });
    expect(titlesFromProfile(p)).toEqual(["Operations Analyst"]);
    expect(titlesFromProfile(undefined)).toEqual([]);
  });

  it("searches for what was typed, and for the profile's titles only when nothing was", () => {
    const p = profile({ headline: "Data Analyst" });
    const typed = { ...emptyCriteria(), keywords: ["nurse"], locations: ["Dallas"] };
    expect(effectiveCriteria(typed, p)).toEqual({ criteria: typed, fromProfile: false });
    const blank = { ...emptyCriteria(), locations: ["Dallas"] };
    expect(effectiveCriteria(blank, p)).toEqual({ criteria: { ...blank, keywords: ["Data Analyst"] }, fromProfile: true });
    expect(effectiveCriteria(blank, profile({ skills: ["SQL"] }))).toEqual({ criteria: blank, fromProfile: false });
  });
});
