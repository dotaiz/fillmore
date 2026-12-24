// Where job listings come from, and how each feed's shape becomes a Job.
//
// Every source is a public, keyless JSON feed. Fillmore downloads whole
// listings and filters them in the browser, so what you are looking for is
// never sent to a job site. Feed content is third-party data: it is reduced
// to plain text, and a listing without an https link is dropped.

import type { BoardKind, Company, Job } from "../schema.ts";

const DESCRIPTION_CHARS = 1200;
const MAX_JOBS_PER_SOURCE = 300;
const FETCH_TIMEOUT_MS = 20_000;

type FetchFn = typeof fetch;
type Raw = Record<string, unknown>;

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const list = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter((x): x is Raw => typeof x === "object" && x !== null) : []);
const obj = (v: unknown): Raw => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Raw) : {});

/** The URL if it is a plain https link, otherwise "". */
export function safeUrl(value: unknown): string {
  try {
    const url = new URL(str(value));
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

const MARKUP = /<\/?[a-z][^>]*>/i;

function textOnce(html: string): string {
  // DOMParser builds an inert document: nothing in it runs or loads.
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style, noscript, template").forEach((e) => e.remove());
  doc.querySelectorAll("br, p, div, li, h1, h2, h3, h4, tr").forEach((e) => e.append(" "));
  return doc.body?.textContent ?? "";
}

/** Visible text of an HTML fragment, with no markup left in it. */
export function htmlToText(html: string): string {
  if (!html) return "";
  let text = textOnce(html);
  // Some feeds send HTML that is itself entity-encoded, so the first pass
  // yields markup as text. Strip that too.
  if (MARKUP.test(text)) text = textOnce(text);
  return text.replace(/\s+/g, " ").trim();
}

function toMillis(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  const parsed = Date.parse(str(value));
  return Number.isNaN(parsed) ? 0 : parsed;
}

function job(source: string, idPrefix: string, fields: Omit<Job, "id" | "source" | "description"> & { id: unknown; description: string }): Job | null {
  const url = safeUrl(fields.url);
  const id = str(fields.id);
  if (!url || !id || !fields.title) return null;
  return {
    ...fields,
    id: `${idPrefix}:${id}`,
    source,
    location: fields.location.replace(/\s+/g, " "),
    url,
    description: htmlToText(fields.description).slice(0, DESCRIPTION_CHARS),
  };
}

function keep(jobs: (Job | null)[]): Job[] {
  return jobs.filter((j): j is Job => j !== null).slice(0, MAX_JOBS_PER_SOURCE);
}

function salaryRange(min: unknown, max: unknown, currency = "USD"): string {
  const lo = Number(min) || 0;
  const hi = Number(max) || 0;
  if (!lo && !hi) return "";
  const fmt = (n: number) => `${Math.round(n / 1000)}k`;
  return `${currency} ${lo && hi ? `${fmt(lo)} to ${fmt(hi)}` : fmt(lo || hi)}`;
}

// --------------------------------------------------------------- Open feeds

export interface Feed {
  id: string;
  /** Shown as credit on each listing, as the feeds' terms ask. */
  name: string;
  url: string;
  parse(json: unknown): Job[];
}

export const FEEDS: readonly Feed[] = [
  {
    id: "remoteok",
    name: "Remote OK",
    url: "https://remoteok.com/api",
    parse: (json) =>
      keep(
        list(json)
          .filter((r) => "position" in r)
          .map((r) =>
            job("Remote OK", "remoteok", {
              id: r.id,
              title: str(r.position),
              company: str(r.company),
              location: str(r.location),
              remote: true,
              url: str(r.url),
              postedAt: toMillis(r.date),
              salary: salaryRange(r.salary_min, r.salary_max),
              description: str(r.description),
            }),
          ),
      ),
  },
  {
    id: "jobicy",
    name: "Jobicy",
    url: "https://jobicy.com/api/jobs?count=100",
    parse: (json) =>
      keep(
        list(obj(json).jobs).map((r) =>
          job("Jobicy", "jobicy", {
            id: r.id,
            title: str(r.jobTitle),
            company: str(r.companyName),
            location: str(r.jobGeo),
            remote: true,
            url: str(r.url),
            postedAt: toMillis(r.pubDate),
            salary: salaryRange(r.annualSalaryMin ?? r.salaryMin, r.annualSalaryMax ?? r.salaryMax, str(r.salaryCurrency) || "USD"),
            description: str(r.jobDescription) || str(r.jobExcerpt),
          }),
        ),
      ),
  },
  {
    // Not remote-only: mostly on-site and hybrid jobs in Europe.
    id: "arbeitnow",
    name: "Arbeitnow",
    url: "https://www.arbeitnow.com/api/job-board-api",
    parse: (json) =>
      keep(
        list(obj(json).data).map((r) =>
          job("Arbeitnow", "arbeitnow", {
            id: r.slug,
            title: str(r.title),
            company: str(r.company_name),
            location: str(r.location),
            remote: r.remote === true,
            url: str(r.url),
            postedAt: toMillis(r.created_at),
            salary: "",
            description: str(r.description),
          }),
        ),
      ),
  },
];

// ----------------------------------------------------------- Company boards

interface Board {
  name: string;
  url(slug: string): string;
  parse(json: unknown, company: Company): Job[];
}

export const BOARDS: Record<BoardKind, Board> = {
  greenhouse: {
    name: "Greenhouse",
    url: (slug) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`,
    parse: (json, company) =>
      keep(
        list(obj(json).jobs).map((r) => {
          const location = str(obj(r.location).name);
          return job(company.name, `greenhouse:${company.slug}`, {
            id: r.id,
            title: str(r.title),
            company: str(r.company_name) || company.name,
            location,
            remote: /\bremote\b/i.test(location),
            url: str(r.absolute_url),
            postedAt: toMillis(r.first_published ?? r.updated_at),
            salary: "",
            description: str(r.content),
          });
        }),
      ),
  },
  lever: {
    name: "Lever",
    url: (slug) => `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`,
    parse: (json, company) =>
      keep(
        list(json).map((r) => {
          const location = str(obj(r.categories).location);
          return job(company.name, `lever:${company.slug}`, {
            id: r.id,
            title: str(r.text),
            company: company.name,
            location,
            remote: str(r.workplaceType) === "remote" || /\bremote\b/i.test(location),
            url: str(r.hostedUrl),
            postedAt: toMillis(r.createdAt),
            salary: "",
            description: str(r.descriptionPlain) || str(r.description),
          });
        }),
      ),
  },
  ashby: {
    name: "Ashby",
    url: (slug) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`,
    parse: (json, company) =>
      keep(
        list(obj(json).jobs)
          .filter((r) => r.isListed !== false)
          .map((r) =>
            job(company.name, `ashby:${company.slug}`, {
              id: r.id,
              title: str(r.title),
              company: company.name,
              location: str(r.location),
              remote: r.isRemote === true,
              url: str(r.jobUrl),
              postedAt: toMillis(r.publishedAt),
              salary: str(obj(r.compensation).compensationTierSummary),
              description: str(r.descriptionPlain) || str(r.descriptionHtml),
            }),
          ),
      ),
  },
};

// ------------------------------------------------------------------ Fetching

async function fetchJson(url: string, fetchFn: FetchFn): Promise<unknown> {
  // No cookies and no referrer: the feed learns nothing beyond the request itself.
  const response = await fetchFn(url, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`status ${response.status}`);
  return response.json();
}

export interface FetchResult {
  jobs: Job[];
  /** Sources that could not be read, for a quiet note in the UI. */
  failed: string[];
}

/** Downloads the open feeds (unless told to skip them) and the given companies' boards. */
export async function fetchJobs(sources: { feeds: boolean; companies: readonly Company[] }, fetchFn: FetchFn = fetch): Promise<FetchResult> {
  const tasks: { name: string; run: () => Promise<Job[]> }[] = [
    ...(sources.feeds ? FEEDS : []).map((feed) => ({ name: feed.name, run: async () => feed.parse(await fetchJson(feed.url, fetchFn)) })),
    ...sources.companies.map((company) => ({
      name: company.name,
      run: async () => BOARDS[company.board].parse(await fetchJson(BOARDS[company.board].url(company.slug), fetchFn), company),
    })),
  ];
  const settled = await Promise.allSettled(tasks.map((t) => t.run()));
  const jobs = new Map<string, Job>();
  const failed: string[] = [];
  settled.forEach((result, i) => {
    if (result.status === "rejected") failed.push(tasks[i]!.name);
    else for (const j of result.value) jobs.set(j.id, j);
  });
  return { jobs: [...jobs.values()], failed };
}

/** The start of every job ID from this company's board. */
export const companyKey = (company: Company) => `${company.board}:${company.slug}`;

/**
 * Finds a company's public job board by trying its name on each board
 * provider, which tells those providers the name. Returns null when none has
 * listings under it.
 */
export async function findCompany(name: string, fetchFn: FetchFn = fetch): Promise<Company | null> {
  const clean = name.trim();
  const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (!slug) return null;
  for (const board of ["greenhouse", "lever", "ashby"] as const) {
    const company: Company = { name: clean, board, slug };
    try {
      if (BOARDS[board].parse(await fetchJson(BOARDS[board].url(slug), fetchFn), company).length > 0) return company;
    } catch {
      // Not on this provider; try the next.
    }
  }
  return null;
}
