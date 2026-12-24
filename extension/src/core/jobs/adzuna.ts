// Adzuna: the one source that searches by place. Unlike the open feeds, the
// user's keywords and location are sent to it, so it is off until the user
// adds their own free Adzuna key under Settings.
//
// API: https://developer.adzuna.com/docs/search. Parameter names, country
// codes and error codes are from its spec, https://api.adzuna.com/v1/api-docs/adzuna

import type { Criteria, Job } from "../schema.ts";
import { htmlToText, safeUrl } from "./sources.ts";

export interface AdzunaSettings {
  appId: string;
  appKey: string;
  /** Which national Adzuna site to search, for example "us". */
  country: string;
}

export const ADZUNA_HOME = "https://www.adzuna.com";
export const ADZUNA_KEYS_URL = "https://developer.adzuna.com/signup";

export const ADZUNA_COUNTRIES: readonly (readonly [string, string])[] = [
  ["us", "United States"], ["gb", "United Kingdom"], ["ca", "Canada"], ["au", "Australia"], ["in", "India"],
  ["de", "Germany"], ["fr", "France"], ["nl", "Netherlands"], ["es", "Spain"], ["it", "Italy"],
  ["at", "Austria"], ["be", "Belgium"], ["ch", "Switzerland"], ["pl", "Poland"], ["br", "Brazil"],
  ["mx", "Mexico"], ["nz", "New Zealand"], ["sg", "Singapore"], ["za", "South Africa"],
];

const MAX_KEYWORDS = 3;
const PER_PAGE = 50;
/** The spec gives no upper limit for a page; this smaller size is tried if the larger is refused. */
const SAFE_PER_PAGE = 20;
/** Adzuna's own default is 10 km around the place, which misses most of a large city's area. */
const DISTANCE_KM = 50;
const TIMEOUT_MS = 20_000;
/** Words in "Where" that name a whole country: the country setting covers those. */
const COUNTRY_WORDS = /^(usa?|u\.s\.a?\.?|united states|uk|u\.k\.?|united kingdom)$/i;

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Raw) : {});
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

/** What a search is for, so a repeat of the same search can reuse its results. */
export function adzunaSignature(settings: AdzunaSettings, criteria: Criteria): string {
  return JSON.stringify([settings.country, criteria.keywords.slice(0, MAX_KEYWORDS), criteria.remoteOnly ? "" : place(criteria), criteria.maxAgeDays]);
}

function place(criteria: Criteria): string {
  return criteria.locations.find((l) => !COUNTRY_WORDS.test(l.trim())) ?? "";
}

export function adzunaUrl(settings: AdzunaSettings, what: string, where: string, maxAgeDays = 0, perPage = PER_PAGE): string {
  const url = new URL(`https://api.adzuna.com/v1/api/jobs/${encodeURIComponent(settings.country)}/search/1`);
  url.searchParams.set("app_id", settings.appId);
  url.searchParams.set("app_key", settings.appKey);
  url.searchParams.set("results_per_page", String(perPage));
  url.searchParams.set("content-type", "application/json");
  if (what) url.searchParams.set("what", what);
  if (where) {
    url.searchParams.set("where", where);
    url.searchParams.set("distance", String(DISTANCE_KM));
  }
  if (maxAgeDays > 0) url.searchParams.set("max_days_old", String(maxAgeDays));
  return url.href;
}

export function parseAdzuna(json: unknown): Job[] {
  const results = obj(json).results;
  if (!Array.isArray(results)) return [];
  const jobs: Job[] = [];
  for (const item of results) {
    const r = obj(item);
    const url = safeUrl(r.redirect_url);
    const id = str(r.id);
    const title = htmlToText(str(r.title));
    if (!url || !id || !title) continue;
    const location = obj(r.location);
    // "Dallas, Dallas County" plus the wider areas ("Texas", "US"), so a search for any of them fits.
    const areas = Array.isArray(location.area) ? location.area.map(str).filter(Boolean).reverse() : [];
    const where = [str(location.display_name), ...areas.filter((a) => !str(location.display_name).includes(a))].filter(Boolean).join(", ");
    const lo = Number(r.salary_min) || 0;
    const hi = Number(r.salary_max) || 0;
    const fmt = (n: number) => `${Math.round(n / 1000)}k`;
    const parsed = Date.parse(str(r.created));
    jobs.push({
      id: `adzuna:${id}`,
      source: "Adzuna",
      title,
      company: str(obj(r.company).display_name),
      location: where,
      remote: /\bremote\b/i.test(`${title} ${where}`),
      url,
      postedAt: Number.isNaN(parsed) ? 0 : parsed,
      // Adzuna estimates a salary when the advert has none; only show a stated one.
      salary: Number(r.salary_is_predicted) === 1 || (!lo && !hi) ? "" : lo && hi && lo !== hi ? `${fmt(lo)} to ${fmt(hi)}` : fmt(lo || hi),
      description: htmlToText(str(r.description)).slice(0, 1200),
    });
  }
  return jobs;
}

class Refused extends Error {}

async function request(url: string, fetchFn: typeof fetch): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchFn(url, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new Error("Could not reach Adzuna."); // never echo the URL: it carries the key
  }
  // The live service answers 401 for a bad key; its spec says 410.
  if (response.status === 401 || response.status === 403 || response.status === 410) throw new Error("Adzuna did not accept that App ID and key.");
  if (response.status === 429) throw new Error("Adzuna's limit for your key has been reached. Try again later.");
  if (response.status === 400) throw new Refused("Adzuna could not run that search (status 400).");
  if (!response.ok) throw new Error(`Adzuna could not run the search (status ${response.status}).`);
  return response.json();
}

/** One search per keyword (the first three) in the first place the user named. */
export async function searchAdzuna(settings: AdzunaSettings, criteria: Criteria, fetchFn: typeof fetch = fetch): Promise<Job[]> {
  const where = criteria.remoteOnly ? "" : place(criteria);
  const keywords = criteria.keywords.slice(0, MAX_KEYWORDS);
  if (keywords.length === 0 && !where) return [];
  const search = async (what: string): Promise<Job[]> => {
    try {
      return parseAdzuna(await request(adzunaUrl(settings, what, where, criteria.maxAgeDays), fetchFn));
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      return parseAdzuna(await request(adzunaUrl(settings, what, where, criteria.maxAgeDays, SAFE_PER_PAGE), fetchFn));
    }
  };
  const pages = await Promise.all((keywords.length > 0 ? keywords : [""]).map(search));
  const seen = new Set<string>();
  return pages.flat().filter((j) => !seen.has(j.id) && seen.add(j.id));
}

/** Throws with a plain message when the App ID and key do not work. */
export async function checkAdzuna(settings: AdzunaSettings, fetchFn: typeof fetch = fetch): Promise<void> {
  const url = new URL(adzunaUrl(settings, "", ""));
  url.searchParams.set("results_per_page", "1");
  await request(url.href, fetchFn);
}
