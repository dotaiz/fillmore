// What to search for when the user has not typed anything: the job titles in
// their profile. Skills are not searched for; they raise a matching job's score.

import type { Criteria, Profile } from "../schema.ts";

const MAX_TITLES = 4;
const HEADLINE_WORDS = 5;
/** Level words at the front say how senior a job is, not what it is. "Lead Generation" is left alone. */
const LEADING_LEVEL = /^((senior|sr|junior|jr|staff|principal|associate|lead(?! gen))\b\.?\s*)+/i;
/** "II", "3" and the like at the end. */
const TRAILING_GRADE = /\s+(i{1,3}|iv|v|\d)$/i;

/** "Sr. Data Analyst II (Contract) - Growth" becomes "Data Analyst". */
export function coreTitle(title: string): string {
  const main = title
    .replace(/\(.*?\)/g, " ")
    .split(/\s[-–—|@]\s|[,/]| at /i)[0]!
    .replace(/[^\p{L}\p{N}+#&. ]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return main.replace(LEADING_LEVEL, "").replace(TRAILING_GRADE, "").trim();
}

/** The profile's current title and most recent job titles, tidied and without repeats. */
export function titlesFromProfile(profile: Profile | undefined): string[] {
  if (!profile) return [];
  // A headline is used when it reads as a title, not as a sentence about the person.
  const headline = profile.headline.trim().split(/\s+/).length <= HEADLINE_WORDS ? profile.headline : "";
  const work = [...profile.work.filter((w) => w.current), ...profile.work.filter((w) => !w.current)].map((w) => w.title);
  const titles: string[] = [];
  for (const raw of [headline, ...work]) {
    const title = coreTitle(raw);
    if (title.length >= 3 && !titles.some((t) => t.toLowerCase() === title.toLowerCase())) titles.push(title);
  }
  return titles.slice(0, MAX_TITLES);
}

/** The search to run: what the user typed, or failing that, the titles in their profile. */
export function effectiveCriteria(typed: Criteria, profile: Profile | undefined): { criteria: Criteria; fromProfile: boolean } {
  if (typed.keywords.length > 0) return { criteria: typed, fromProfile: false };
  const titles = titlesFromProfile(profile);
  return titles.length > 0 ? { criteria: { ...typed, keywords: titles }, fromProfile: true } : { criteria: typed, fromProfile: false };
}
