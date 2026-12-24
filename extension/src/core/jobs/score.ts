// Filters and scores listings against what the user is looking for, with no
// model involved. Runs entirely in the browser.

import { tokens } from "../match.ts";
import type { Criteria, Job, Profile } from "../schema.ts";

export interface ScoredJob {
  job: Job;
  /** 0 to 100. */
  score: number;
  /** Remote, but the listing does not name a place the user asked for. */
  elsewhere: boolean;
  /** A looser match: the title shares a word with the search, or only the description matches. */
  related: boolean;
  /** Short, human-readable reasons behind the score. */
  reasons: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const ANYWHERE = /\b(anywhere|worldwide|global|international)\b/i;

const ENDINGS = ["s", "es", "ing", "er", "ers", "ship", "ships"];

/**
 * "engineer" also finds "engineers" and "engineering", and "analytics" finds
 * "analyst". A longer form counts when it only adds a common ending; two
 * different forms count when they share a stem of five letters or more.
 * Short words must match exactly, so "intern" does not find "internal".
 */
function sameWord(word: string, wanted: string): boolean {
  if (word === wanted) return true;
  if (wanted.length < 4 || word.length < 4) return false;
  const [short, long] = word.length < wanted.length ? [word, wanted] : [wanted, word];
  if (long.startsWith(short)) return ENDINGS.includes(long.slice(short.length));
  let shared = 0;
  while (word[shared] === wanted[shared]) shared++;
  return shared >= 5 && word.length - shared <= 4 && wanted.length - shared <= 4;
}

/** True when the phrase's words appear together, in order, in the text's words. */
function hasPhrase(haystack: readonly string[], phrase: string): boolean {
  const needle = tokens(phrase);
  if (needle.length === 0) return false;
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    if (needle.every((word, j) => sameWord(haystack[i + j]!, word))) return true;
  }
  return false;
}

/** True when every word of the phrase appears somewhere, in any order. */
function hasAllWords(haystack: readonly string[], phrase: string): boolean {
  const needle = tokens(phrase);
  return needle.length > 0 && needle.every((word) => haystack.some((h) => sameWord(h, word)));
}

/** Words too common in job titles to make two jobs related. */
const COMMON = new Set(["senior", "junior", "lead", "staff", "principal", "associate", "manager", "specialist", "business", "remote", "with", "and", "for", "the"]);

/** The search words of four letters or more that this title shares, for a looser match. */
function sharedWords(title: readonly string[], keywords: readonly string[]): string[] {
  const words = [...new Set(keywords.flatMap(tokens))].filter((w) => w.length >= 4 && !COMMON.has(w));
  return words.filter((w) => title.some((t) => sameWord(t, w)));
}

/** Words of a place, with the common spellings of the US and UK made the same. */
function placeWords(place: string): string[] {
  return tokens(
    place
      .replace(/\b(u\.s\.a?\.?|united states of america|united states|us)(?![\w.])/gi, "usa")
      .replace(/\b(u\.k\.?|united kingdom|great britain)(?![\w.])/gi, "uk"),
  );
}

/** "here": the listing names a place the user asked for. "remote": it does not, but it is remote. */
function locationFit(job: Job, locations: readonly string[]): "here" | "remote" | "no" {
  if (locations.length === 0) return "here";
  const where = placeWords(job.location);
  const named = locations.some((l) => {
    const want = placeWords(l);
    return want.length > 0 && where.some((_, at) => want.every((w, j) => where[at + j] === w));
  });
  if (named) return "here";
  if (job.remote && (job.location === "" || ANYWHERE.test(job.location))) return "here";
  return job.remote ? "remote" : "no";
}

/**
 * `titlesOnly` is for a search made from the profile's job titles: a listing
 * that only mentions the words in its description is then a looser match.
 * Looser matches are returned last, marked `related`.
 */
export function matchJobs(jobs: readonly Job[], criteria: Criteria, profile: Profile | undefined, now = Date.now(), titlesOnly = false): ScoredJob[] {
  const skills = (profile?.skills ?? []).filter((s) => s.trim() !== "");
  const results: ScoredJob[] = [];

  for (const job of jobs) {
    const title = tokens(job.title);
    const body = tokens(`${job.title} ${job.description}`);
    const ageDays = job.postedAt ? (now - job.postedAt) / DAY_MS : null;

    if (criteria.remoteOnly && !job.remote) continue;
    if (criteria.maxAgeDays > 0 && ageDays !== null && ageDays > criteria.maxAgeDays) continue;
    if (criteria.exclude.some((word) => hasPhrase(title, word) || hasPhrase(tokens(job.company), word))) continue;
    const fit = locationFit(job, criteria.locations);
    if (fit === "no") continue;

    const reasons: string[] = [];
    let score = 20;
    let related = false;

    if (criteria.keywords.length > 0) {
      const inTitle = criteria.keywords.filter((k) => hasPhrase(title, k));
      // The same words in another order ("Analytics Engineer, Data") still count, for less.
      const nearTitle = criteria.keywords.filter((k) => !inTitle.includes(k) && hasAllWords(title, k));
      const inBody = criteria.keywords.filter((k) => !inTitle.includes(k) && !nearTitle.includes(k) && hasPhrase(body, k));
      if (inTitle.length > 0) {
        score += 40 + Math.min(10, (inTitle.length - 1) * 5);
        reasons.push(`Title matches "${inTitle.join('", "')}"`);
      } else if (nearTitle.length > 0) {
        score += 30;
        reasons.push(`Title is close to "${nearTitle.join('", "')}"`);
      }
      if (inBody.length > 0) {
        score += Math.min(15, inBody.length * 8);
        reasons.push(`Description mentions "${inBody.join('", "')}"`);
      }
      const inTitleSomehow = inTitle.length > 0 || nearTitle.length > 0;
      if (!inTitleSomehow && (titlesOnly || inBody.length === 0)) {
        // Not a match, but worth offering if the title shares a word or the description matches.
        const shared = sharedWords(title, criteria.keywords);
        if (shared.length === 0 && inBody.length === 0) continue;
        related = true;
        if (shared.length > 0) {
          score += 10;
          reasons.unshift(`Title has "${shared.join('", "')}"`);
        }
      }
    }

    const matchedSkills = skills.filter((s) => hasPhrase(body, s));
    if (matchedSkills.length > 0) {
      score += Math.min(20, matchedSkills.length * 4);
      const shown = matchedSkills.slice(0, 4).join(", ");
      reasons.push(`Mentions ${matchedSkills.length} of your skills: ${shown}${matchedSkills.length > 4 ? "…" : ""}`);
    }

    if (ageDays !== null && ageDays <= 3) score += 10;
    else if (ageDays !== null && ageDays <= 14) score += 5;

    results.push({ job, score: Math.min(100, score), elsewhere: fit === "remote", related, reasons });
  }

  // Real matches before looser ones; within each, the place asked for before other remote jobs.
  results.sort((a, b) => Number(a.related) - Number(b.related) || Number(a.elsewhere) - Number(b.elsewhere) || b.score - a.score || b.job.postedAt - a.job.postedAt);
  // The same advert is often posted more than once; keep the best-placed copy.
  const seen = new Set<string>();
  return results.filter(({ job }) => {
    const key = [job.title, job.company, job.location].join("|").toLowerCase();
    return !seen.has(key) && seen.add(key);
  });
}

/** "3 days ago", for a listing card. */
export function ageLabel(postedAt: number, now = Date.now()): string {
  if (!postedAt) return "";
  const days = Math.floor((now - postedAt) / DAY_MS);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return `${Math.floor(days / 30)} mo ago`;
}

/** Search links for sites Fillmore does not read itself. The user opens them; nothing is fetched. */
export function searchLinks(criteria: Criteria): { label: string; url: string }[] {
  const what = criteria.keywords[0] ?? "";
  if (!what) return [];
  const where = criteria.remoteOnly ? "remote" : (criteria.locations[0] ?? "");
  const linkedin = new URL("https://www.linkedin.com/jobs/search/");
  linkedin.searchParams.set("keywords", what);
  if (where && !criteria.remoteOnly) linkedin.searchParams.set("location", where);
  if (criteria.remoteOnly) linkedin.searchParams.set("f_WT", "2");
  const google = new URL("https://www.google.com/search");
  google.searchParams.set("q", `${what} jobs ${where}`.trim());
  return [
    { label: "LinkedIn", url: linkedin.href },
    { label: "Google", url: google.href },
  ];
}
