// The Jobs tab: say what you are looking for, get matching listings.
//
// Listings come from public feeds and are filtered in the browser. With an AI
// key the best matches are also ranked against the profile.

import { PROVIDERS } from "../core/ai/provider.ts";
import { rankJobs, type Rank } from "../core/ai/tasks.ts";
import { ADZUNA_HOME, adzunaSignature, searchAdzuna } from "../core/jobs/adzuna.ts";
import { BOARDS, companyKey, FEEDS, fetchJobs, findCompany } from "../core/jobs/sources.ts";
import { effectiveCriteria } from "../core/jobs/from-profile.ts";
import { ageLabel, matchJobs, searchLinks, type ScoredJob } from "../core/jobs/score.ts";
import type { Company, Criteria, Job } from "../core/schema.ts";
import { store, type JobsCache } from "./storage.ts";
import { errorMessage, h, labelled, setChildren, splitList, statusLine } from "./ui.ts";

/** Feeds ask not to be polled; listings change slowly anyway. */
const CACHE_MS = 6 * 60 * 60 * 1000;
const MIN_REFRESH_MS = 15 * 60 * 1000;
const AI_RANK_COUNT = 20;
const SHOWN = 60;

const AGE_CHOICES: readonly [number, string][] = [[7, "Past week"], [14, "Past 2 weeks"], [30, "Past month"], [0, "Any time"]];


function minutesAgo(time: number): string {
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
}

function openTab(url: string): void {
  // Only ever a link that was checked to be https when the listing was read.
  if (url.startsWith("https://")) void chrome.tabs.create({ url });
}

export function createJobsView(goTo: (tab: string) => void): HTMLElement {
  const keywords = h("input", { type: "text", placeholder: "data engineer, analytics" });
  const locations = h("input", { type: "text", placeholder: "Berlin, Germany" });
  const remoteOnly = h("input", { type: "checkbox" });
  const exclude = h("input", { type: "text", placeholder: "senior, intern" });
  const maxAge = h("select", {}, ...AGE_CHOICES.map(([days, label]) => h("option", { value: String(days) }, label)));
  const companyName = h("input", { type: "text", placeholder: "Company name" });
  const companyList = h("div", { class: "chips" });
  const companyStatus = statusLine();
  const status = statusLine();
  const welcome = h("div", {});
  const results = h("div", { class: "results" });
  let companies: Company[] = [];

  function readCriteria(): Criteria {
    return {
      keywords: splitList(keywords.value),
      locations: splitList(locations.value),
      remoteOnly: remoteOnly.checked,
      exclude: splitList(exclude.value),
      maxAgeDays: Number(maxAge.value),
    };
  }

  function drawCompanies(): void {
    companyList.replaceChildren(
      ...companies.map((c) =>
        h("span", { class: "chip" }, c.name,
          h("button", { type: "button", class: "chip-x", title: `Stop watching ${c.name}`, "aria-label": `Stop watching ${c.name}`, onclick: () => {
            companies = companies.filter((x) => x !== c);
            void store.saveCompanies(companies).then(drawCompanies);
          } }, "×"))),
    );
  }

  async function addCompany(): Promise<void> {
    const name = companyName.value.trim();
    if (!name) return;
    companyStatus.set(`Looking for ${name}'s job board…`, "busy");
    const found = await findCompany(name);
    if (!found) {
      companyStatus.set(`No public board found for "${name}" on Greenhouse, Lever or Ashby. Try the name as it appears in their careers page address.`, "error");
      return;
    }
    if (!companies.some((c) => c.board === found.board && c.slug === found.slug)) {
      companies = [...companies, found];
      await store.saveCompanies(companies);
    }
    companyName.value = "";
    companyStatus.set(`Watching ${found.name} (${BOARDS[found.board].name}).`, "ok");
    drawCompanies();
  }

  /** The listings to search: cached while fresh, with only newly added company boards downloaded. */
  async function listings(force: boolean): Promise<JobsCache> {
    const cached = await store.jobsCache();
    const age = cached ? Date.now() - cached.fetchedAt : Infinity;
    const fresh = cached !== undefined && age < (force ? MIN_REFRESH_MS : CACHE_MS);
    const wanted = companies.map(companyKey);
    const added = fresh ? companies.filter((c) => !cached.companies.includes(companyKey(c))) : companies;
    if (fresh && added.length === 0 && cached.companies.length === wanted.length) return cached;

    status.set("Getting the latest listings…", "busy");
    const fetched = await fetchJobs({ feeds: !fresh, companies: added });
    if (!fresh && fetched.jobs.length === 0 && cached) return cached; // offline: keep what we had

    // Keep what is still wanted from a fresh cache: the open feeds, and boards still being watched.
    const dropped = fresh ? cached.companies.filter((key) => !wanted.includes(key)) : [];
    const kept = fresh ? cached.jobs.filter((j) => !dropped.some((key) => j.id.startsWith(`${key}:`))) : [];
    const cache: JobsCache = {
      fetchedAt: fresh ? cached.fetchedAt : Date.now(),
      companies: wanted,
      jobs: [...kept, ...fetched.jobs],
      failed: [...(fresh ? cached.failed : []), ...fetched.failed],
    };
    await store.saveJobsCache(cache);
    return cache;
  }

  /** Jobs from Adzuna for this search, when the user has added a key. Reused while the search stays the same. */
  async function placeJobs(criteria: Criteria, force: boolean): Promise<Job[]> {
    const adzuna = await store.adzuna();
    if (!adzuna) return [];
    const signature = adzunaSignature(adzuna, criteria);
    const cached = await store.placeCache();
    const age = cached?.signature === signature ? Date.now() - cached.fetchedAt : Infinity;
    if (cached && age < (force ? MIN_REFRESH_MS : CACHE_MS)) return cached.jobs;
    status.set("Searching Adzuna…", "busy");
    const jobs = await searchAdzuna(adzuna, criteria);
    await store.savePlaceCache({ signature, fetchedAt: Date.now(), jobs });
    return jobs;
  }

  /** Ranks the best keyword matches with the user's model, reusing earlier answers for the same search. */
  async function aiRanks(matches: readonly ScoredJob[], criteria: Criteria): Promise<Map<string, Rank>> {
    const ai = await store.ai();
    const top = matches.slice(0, AI_RANK_COUNT).map((m) => m.job);
    if (!ai || top.length === 0) return new Map();

    const profile = await store.profile();
    const signature = JSON.stringify([criteria.keywords, criteria.locations, criteria.remoteOnly, profile?.headline, profile?.skills, ai.model]);
    const cached = await store.ranks();
    const known = new Map(cached?.signature === signature ? Object.entries(cached.byId) : []);
    const unranked = top.filter((j) => !known.has(j.id));
    if (unranked.length > 0) {
      status.set(`Asking ${PROVIDERS[ai.provider].label} to rank the best ${top.length} against your profile…`, "busy");
      for (const [id, rank] of await rankJobs(ai, { profile, criteria, jobs: unranked })) known.set(id, rank);
      const keep = new Set(top.map((j) => j.id));
      await store.saveRanks({ signature, byId: Object.fromEntries([...known].filter(([id]) => keep.has(id))) });
    }
    return known;
  }

  async function find(force = false): Promise<void> {
    const typed = readCriteria();
    await store.saveCriteria(typed);
    await store.setWelcomed();
    welcome.replaceChildren();
    try {
      const profile = await store.profile();
      // With nothing typed, search for the job titles in the profile.
      const { criteria, fromProfile } = effectiveCriteria(typed, profile);
      const feeds = await listings(force);
      let placeError = "";
      const local = await placeJobs(criteria, force).catch((err: unknown) => {
        placeError = errorMessage(err);
        return [] as Job[];
      });
      const cache: JobsCache = { ...feeds, jobs: [...local, ...feeds.jobs], failed: placeError ? [...feeds.failed, `Adzuna (${placeError})`] : feeds.failed };
      const hidden = new Set(await store.hidden());
      const found = matchJobs(cache.jobs.filter((j) => !hidden.has(j.id)), criteria, profile, Date.now(), fromProfile);
      const matches = found.filter((m) => !m.related);
      const related = found.filter((m) => m.related);

      let ranks = new Map<string, Rank>();
      let aiError = "";
      try {
        ranks = await aiRanks(matches, criteria);
      } catch (err) {
        aiError = errorMessage(err); // keyword results are still worth showing
      }
      const ordered = [...matches].sort((a, b) => (ranks.get(b.job.id)?.score ?? -1) - (ranks.get(a.job.id)?.score ?? -1));
      status.set(aiError ? `Could not rank with AI: ${aiError}` : "", aiError ? "error" : "");
      await draw(ordered, related, ranks, cache, criteria, fromProfile);
    } catch (err) {
      status.set(errorMessage(err), "error");
    }
  }

  function card(match: ScoredJob, rank: Rank | undefined): HTMLElement {
    const { job } = match;
    const facts = [job.company, job.location || (job.remote ? "Remote" : ""), job.salary, ageLabel(job.postedAt)].filter(Boolean);
    const element = h("article", { class: "job" },
      h("div", { class: "job-head" },
        h("button", { type: "button", class: "job-title", onclick: () => openTab(job.url) }, job.title),
        h("span", { class: rank ? "score ai" : "score", title: rank ? "Fit, judged by AI against your profile" : "Fit, from your keywords and skills" }, String(rank?.score ?? match.score))),
      h("div", { class: "job-facts" }, facts.join(" · ")),
      rank?.reason
        ? h("p", { class: "job-why" }, rank.reason)
        : match.reasons.length > 0 ? h("p", { class: "job-why" }, match.reasons.join(". ") + ".") : null,
      h("div", { class: "row-actions" },
        h("button", { type: "button", onclick: () => openTab(job.url) }, "Open job"),
        h("button", { type: "button", class: "link", onclick: () => {
          void store.hide(job.id);
          element.remove();
        } }, "Not for me"),
        // Adzuna's terms ask for its name on every advert, linked to its site.
        job.source === "Adzuna"
          ? h("button", { type: "button", class: "source credit", title: "Listing from Adzuna", onclick: () => openTab(ADZUNA_HOME) }, "Adzuna")
          : h("span", { class: "source" }, `via ${job.source}`)));
    return element;
  }

  async function draw(matches: readonly ScoredJob[], related: readonly ScoredJob[], ranks: Map<string, Rank>, cache: JobsCache, criteria: Criteria, fromProfile: boolean): Promise<void> {
    // Say what the search was based on, and how to base it on the resume when it was not.
    let basis: HTMLElement | null = null;
    if (fromProfile) {
      basis = h("p", { class: "basis" }, "Matching your profile: ", h("strong", {}, criteria.keywords.join(", ")), ". Type a title above to search for something else, or ",
        h("button", { type: "button", class: "link inline", onclick: () => goTo("profile") }, "edit your profile"), ".");
    } else if (criteria.keywords.length === 0) {
      const unread = (await store.resume()) !== undefined;
      basis = h("div", { class: "tip" },
        h("p", {}, unread
          ? "Your resume is saved but has not been read, so these are not matched to it yet. Add an AI key and Fillmore reads it, or enter your current title and skills yourself."
          : "Add your resume or your current title under Profile and Fillmore finds jobs that match it. Or type a job title above."),
        h("div", { class: "row-actions" },
          h("button", { type: "button", class: "link", onclick: () => goTo("profile") }, unread ? "Enter title and skills" : "Go to Profile"),
          unread ? h("button", { type: "button", class: "link", onclick: () => goTo("settings") }, "Add an AI key") : null));
    }

    const hasKey = (await store.ai()) !== null;
    const hasPlaceSearch = (await store.adzuna()) !== null;
    const elsewhere = searchLinks(criteria);
    const shown = matches.slice(0, SHOWN);
    const here = shown.filter((m) => !m.elsewhere);
    const remote = shown.filter((m) => m.elsewhere);
    const place = criteria.locations.join(", ");
    // With nothing to show, say whether the keywords or the place ruled everything out.
    const anywhere = matches.length === 0 && criteria.locations.length > 0
      ? matchJobs(cache.jobs, { ...criteria, locations: [] }, undefined, Date.now(), fromProfile).filter((m) => !m.related).length
      : 0;
    const summary = h("p", { class: "summary" },
      matches.length === 0 ? "No matches" : `${matches.length} ${matches.length === 1 ? "match" : "matches"}`,
      h("span", { class: "muted" }, ` from ${cache.jobs.length} listings, updated ${minutesAgo(cache.fetchedAt)} `),
      h("button", { type: "button", class: "link inline", onclick: () => void find(true) }, "Refresh"));

    let empty: HTMLElement | null = null;
    if (matches.length === 0 && criteria.keywords.length === 0) {
      empty = h("p", { class: "blurb" }, "No listings pass these filters.");
    } else if (anywhere > 0) {
      empty = h("p", { class: "blurb" }, `${anywhere} ${anywhere === 1 ? "listing matches" : "listings match"} your keywords, but none in ${place}. `,
        h("button", { type: "button", class: "link inline", onclick: () => {
          locations.value = "";
          void find();
        } }, "Show them anywhere"));
    } else if (matches.length === 0) {
      empty = h("p", { class: "blurb" }, hasPlaceSearch
        ? "Nothing matches. Try broader keywords, a wider place, or a longer time range."
        : "Nothing in these listings matches. They are mostly remote jobs and jobs in Europe. For jobs in your own city, add a free Adzuna key under Settings, or add the companies you like under More filters.",
        hasPlaceSearch ? null : h("button", { type: "button", class: "link inline", onclick: () => goTo("settings") }, " Set up local search"));
    }

    setChildren(results,
      summary,
      basis,
      hasKey
        ? null
        : h("div", { class: "tip" },
            h("p", {}, "These are ranked by your keywords. Add an AI key and Fillmore ranks them against your resume and tells you why each one fits."),
            h("button", { type: "button", class: "link", onclick: () => goTo("settings") }, "Add an AI key")),
      empty,
      ...here.map((m) => card(m, ranks.get(m.job.id))),
      remote.length > 0
        ? h("div", { class: "group-note" },
            h("h3", {}, here.length === 0 ? `Nothing listed in ${place}. Remote jobs that match:` : "Other remote jobs that match"),
            h("p", { class: "blurb" }, "Check the region on each one. Adding your country to Where, for example \"Dallas, USA\", puts remote jobs open to it first.",
              hasPlaceSearch ? null : h("button", { type: "button", class: "link inline", onclick: () => goTo("settings") }, " For jobs in your city, set up local search.")))
        : null,
      ...remote.map((m) => card(m, ranks.get(m.job.id))),
      matches.length > SHOWN ? h("p", { class: "blurb" }, `Showing the best ${SHOWN}. Narrow your filters to see the rest.`) : null,
      // Looser matches stay folded away until asked for.
      related.length > 0
        ? h("details", { class: "related" },
            h("summary", {}, `Show ${Math.min(related.length, SHOWN)} related ${related.length === 1 ? "job" : "jobs"}`),
            h("p", { class: "blurb" }, "Looser matches: the title shares a word with your search, or only the description mentions it."),
            ...related.slice(0, SHOWN).map((m) => card(m, undefined)))
        : null,
      cache.failed.length > 0 ? h("p", { class: "blurb" }, `Could not reach: ${cache.failed.join(", ")}.`) : null,
      elsewhere.length > 0
        ? h("p", { class: "footnote" }, "Search the same thing on ",
            ...elsewhere.flatMap((link, i) => [i > 0 ? " or " : "", h("button", { type: "button", class: "link inline", onclick: () => openTab(link.url) }, link.label)]),
            ". These open in a new tab; Fillmore does not read those sites.")
        : null,
      h("p", { class: "footnote" }, `Listings from ${[...(hasPlaceSearch ? ["Adzuna"] : []), ...FEEDS.map((f) => f.name), ...companies.map((c) => c.name)].join(", ")}. Each one links to the original posting.`),
    );
  }

  async function init(): Promise<void> {
    const criteria = await store.criteria();
    companies = await store.companies();
    keywords.value = criteria.keywords.join(", ");
    locations.value = criteria.locations.join(", ");
    remoteOnly.checked = criteria.remoteOnly;
    exclude.value = criteria.exclude.join(", ");
    maxAge.value = String(criteria.maxAgeDays);
    drawCompanies();

    if (await store.welcomed()) {
      if (await store.jobsCache()) void find(); // show the last search straight away
      return;
    }
    welcome.replaceChildren(
      h("div", { class: "welcome" },
        h("h2", {}, "Welcome"),
        h("p", {}, "Fillmore helps you find jobs worth applying to, and then helps with the application."),
        h("ol", {},
          h("li", {}, "Say what you are looking for below and press Find jobs. That works straight away."),
          h("li", {}, "Add your resume under Profile so matches can use your skills."),
          h("li", {}, "Optional: add your own AI key under Settings for smarter ranking and help filling forms.")),
        h("p", { class: "blurb" }, "Everything stays in this browser. There is no account and no Fillmore server.")),
    );
  }

  const form = h("form", { class: "search", onsubmit: (event: Event) => {
    event.preventDefault();
    void find();
  } },
    labelled("Job titles or keywords (leave empty to match your profile)", keywords, true),
    labelled("Where (cities, countries or regions)", locations, true),
    h("label", { class: "field check" }, remoteOnly, " Remote only"),
    h("details", { class: "more" }, h("summary", {}, "More filters"),
      labelled("Leave out titles or companies containing", exclude, true),
      labelled("Posted", maxAge, true),
      h("div", { class: "field wide" },
        h("span", { class: "field-label" }, "Companies to watch (their own job boards)"),
        h("div", { class: "inline-add" }, companyName, h("button", { type: "button", onclick: () => void addCompany() }, "Add")),
        companyStatus.element, companyList)),
    h("button", { type: "submit", class: "primary" }, "Find jobs"));

  companyName.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault(); // add the company, do not run the search
    void addCompany();
  });

  const root = h("div", { class: "view" }, welcome, form, status.element, results);
  // A key or profile added on another tab changes the ranking.
  root.addEventListener("fillmore:changed", () => {
    if (results.childElementCount > 0) void find();
  });
  void init();
  return root;
}
