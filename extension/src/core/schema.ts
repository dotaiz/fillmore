// The data shapes Fillmore works with. The zod schemas double as the
// structured-output schemas sent to the model, so every property is required
// and none is nullable: a missing fact is an empty string or an empty list.
// That keeps the schema acceptable to both providers and leaves the model no
// way to drop a key.
import { z } from "zod";

// A function, so each use is its own schema and the JSON Schema has no $ref.
const text = () => z.string();

export const ProfileSchema = z.object({
  contact: z.object({
    firstName: text(),
    lastName: text(),
    email: text(),
    phone: text(),
    addressLine: text(),
    city: text(),
    state: text(),
    postalCode: text(),
    country: text(),
  }),
  links: z.object({
    linkedin: text(),
    github: text(),
    portfolio: text(),
    other: z.array(text()),
  }),
  headline: text(),
  summary: text(),
  work: z.array(
    z.object({
      company: text(),
      title: text(),
      location: text(),
      startDate: text(),
      endDate: text(),
      // Long free text is kept off the end of an array item: on current
      // models an array can stop early when each item ends in one.
      description: text(),
      current: z.boolean(),
    }),
  ),
  education: z.array(
    z.object({
      school: text(),
      degree: text(),
      field: text(),
      startDate: text(),
      endDate: text(),
      gpa: text(),
    }),
  ),
  skills: z.array(text()),
  certifications: z.array(text()),
  languages: z.array(text()),
});
export type Profile = z.infer<typeof ProfileSchema>;

/** Something the resume cannot answer, entered once by the user. */
export const SavedAnswerSchema = z.object({
  key: text(),
  question: text(),
  answer: text(),
});
export type SavedAnswer = z.infer<typeof SavedAnswerSchema>;

export const FieldTypeSchema = z.enum([
  "text",
  "email",
  "tel",
  "url",
  "number",
  "date",
  "textarea",
  "select",
  "combobox",
  "radio",
  "checkbox",
  "checkbox-group",
  "file",
]);
export type FieldType = z.infer<typeof FieldTypeSchema>;

export const FormFieldSchema = z.object({
  id: text(),
  type: FieldTypeSchema,
  label: text(),
  hint: text(),
  required: z.boolean(),
  /** All options when optionsComplete, otherwise the first few as a sample. */
  options: z.array(text()),
  optionsComplete: z.boolean(),
  optionCount: z.number(),
  multiple: z.boolean(),
  /** Current value on the page; fields that already have one are left alone. */
  value: text(),
  name: text(),
  autocomplete: text(),
});
export type FormField = z.infer<typeof FormFieldSchema>;

export const MappingSchema = z.object({
  fieldId: text(),
  action: z.enum(["fill", "upload_resume", "ask_user", "skip"]),
  values: z.array(text()),
  source: z.enum(["profile", "saved_answer", "drafted", "none"]),
  /** Key of the saved answer this came from, or "" when source is not saved_answer. */
  answerKey: text(),
  note: text(),
  confidence: z.enum(["high", "medium", "low"]),
});
export type Mapping = z.infer<typeof MappingSchema>;

export const MappingResultSchema = z.object({ mappings: z.array(MappingSchema) });

export interface MapFieldsRequest {
  profile: Profile;
  answers: SavedAnswer[];
  fields: FormField[];
  page: { url: string; title: string; text: string };
}

export const RankResultSchema = z.object({
  ranks: z.array(
    z.object({
      jobId: text(),
      reason: text(),
      // 0 to 100. No numeric bounds in the schema (providers reject or ignore
      // them); the value is clamped in code.
      score: z.number(),
    }),
  ),
});

/** A job listing, normalised from whichever feed it came from. */
export interface Job {
  id: string;
  /** Who published the listing, shown as credit on the card. */
  source: string;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  /** Always an https link to the original posting, or the job is dropped. */
  url: string;
  /** Milliseconds since the epoch, or 0 when the feed does not say. */
  postedAt: number;
  salary: string;
  /** Plain text, trimmed. Never HTML. */
  description: string;
}

export interface Criteria {
  keywords: string[];
  locations: string[];
  remoteOnly: boolean;
  exclude: string[];
  /** 0 means any age. */
  maxAgeDays: number;
}

export type BoardKind = "greenhouse" | "lever" | "ashby";

/** A company whose public job board the user wants watched. */
export interface Company {
  name: string;
  board: BoardKind;
  slug: string;
}
