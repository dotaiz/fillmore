import type { Criteria, Profile, SavedAnswer } from "./schema.ts";

/** Lists longer than this are sent to the model as a sample, not in full. */
export const MAX_OPTIONS_SENT = 60;
export const OPTION_SAMPLE_SIZE = 15;

export function emptyProfile(): Profile {
  return {
    contact: {
      firstName: "",
      lastName: "",
      email: "",
      phone: "",
      addressLine: "",
      city: "",
      state: "",
      postalCode: "",
      country: "",
    },
    links: { linkedin: "", github: "", portfolio: "", other: [] },
    headline: "",
    summary: "",
    work: [],
    education: [],
    skills: [],
    certifications: [],
    languages: [],
  };
}

/**
 * Questions most applications ask that a resume cannot answer. They start
 * blank; a blank answer means "ask me on each application".
 */
export const PRESET_ANSWERS: readonly Omit<SavedAnswer, "answer">[] = [
  { key: "work_authorization", question: "Are you legally authorized to work in the country where the job is located?" },
  { key: "sponsorship", question: "Will you now or in the future require visa sponsorship?" },
  { key: "salary_expectation", question: "What are your salary expectations?" },
  { key: "start_date", question: "When can you start, or what is your notice period?" },
  { key: "relocation", question: "Are you willing to relocate?" },
  { key: "how_heard", question: "How did you hear about this job?" },
  { key: "gender", question: "Gender (voluntary self-identification)" },
  { key: "race_ethnicity", question: "Race or ethnicity (voluntary self-identification)" },
  { key: "hispanic_latino", question: "Are you Hispanic or Latino? (voluntary self-identification)" },
  { key: "veteran_status", question: "Veteran status (voluntary self-identification)" },
  { key: "disability_status", question: "Disability status (voluntary self-identification)" },
];

export function defaultAnswers(): SavedAnswer[] {
  return PRESET_ANSWERS.map((p) => ({ ...p, answer: "" }));
}

export function emptyCriteria(): Criteria {
  return { keywords: [], locations: [], remoteOnly: false, exclude: [], maxAgeDays: 30 };
}
