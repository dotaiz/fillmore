// The three things Fillmore asks a model to do. Each sends only what that
// task needs.

import { MappingResultSchema, ProfileSchema, RankResultSchema, type Criteria, type Job, type MapFieldsRequest, type Mapping, type Profile } from "../schema.ts";
import { completeJson, type AiSettings } from "./provider.ts";
import { MAPPING_SYSTEM, RANK_SYSTEM, RESUME_SYSTEM } from "./prompts.ts";

type FetchFn = typeof fetch;

export function parseResume(settings: AiSettings, pdf: { name: string; base64: string }, fetchFn?: FetchFn): Promise<Profile> {
  return completeJson(settings, {
    name: "profile",
    schema: ProfileSchema,
    system: RESUME_SYSTEM,
    text: "Extract the applicant's profile from this resume.",
    pdf,
  }, fetchFn);
}

export async function mapFields(settings: AiSettings, request: MapFieldsRequest, fetchFn?: FetchFn): Promise<Mapping[]> {
  const { page, ...rest } = request;
  const payload = { today: new Date().toISOString().slice(0, 10), page: { url: page.url, title: page.title }, ...rest };
  const result = await completeJson(settings, {
    name: "mappings",
    schema: MappingResultSchema,
    system: MAPPING_SYSTEM,
    text: `${JSON.stringify(payload, null, 2)}\n\n<page_text>\n${page.text}\n</page_text>`,
  }, fetchFn);
  return result.mappings;
}

export interface Rank {
  score: number;
  reason: string;
}

const RANK_DESCRIPTION_CHARS = 700;

/**
 * Scores jobs against the profile. Contact details and saved answers are not
 * sent: ranking does not need to know who the person is.
 */
export async function rankJobs(
  settings: AiSettings,
  input: { profile: Profile | undefined; criteria: Criteria; jobs: readonly Job[] },
  fetchFn?: FetchFn,
): Promise<Map<string, Rank>> {
  const { profile, criteria, jobs } = input;
  const payload = {
    candidate: {
      currentTitle: profile?.headline ?? "",
      skills: profile?.skills ?? [],
      pastTitles: (profile?.work ?? []).map((w) => `${w.title} (${w.startDate || "?"} to ${w.current ? "now" : w.endDate || "?"})`),
      education: (profile?.education ?? []).map((e) => [e.degree, e.field].filter(Boolean).join(", ")),
    },
    lookingFor: { keywords: criteria.keywords, locations: criteria.locations, remoteOnly: criteria.remoteOnly },
    jobs: jobs.map((j) => ({
      id: j.id,
      title: j.title,
      company: j.company,
      location: j.location || (j.remote ? "Remote" : ""),
      description: j.description.slice(0, RANK_DESCRIPTION_CHARS),
    })),
  };
  const result = await completeJson(settings, {
    name: "ranks",
    schema: RankResultSchema,
    system: RANK_SYSTEM,
    text: JSON.stringify(payload, null, 2),
  }, fetchFn);

  // Keep only answers about jobs that were actually sent, with sane scores.
  const sent = new Set(jobs.map((j) => j.id));
  const ranks = new Map<string, Rank>();
  for (const r of result.ranks) {
    if (!sent.has(r.jobId) || ranks.has(r.jobId) || !Number.isFinite(r.score)) continue;
    ranks.set(r.jobId, { score: Math.round(Math.min(100, Math.max(0, r.score))), reason: r.reason.trim().slice(0, 300) });
  }
  return ranks;
}
