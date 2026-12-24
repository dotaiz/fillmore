// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { emptyCriteria, emptyProfile } from "../extension/src/core/constants.ts";
import { ageLabel, matchJobs, searchLinks } from "../extension/src/core/jobs/score.ts";
import { BOARDS, FEEDS, fetchJobs, findCompany, htmlToText, safeUrl } from "../extension/src/core/jobs/sources.ts";
import type { Company, Criteria, Job } from "../extension/src/core/schema.ts";

const feed = (id: string) => FEEDS.find((f) => f.id === id)!;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-22T12:00:00Z");

// Small samples in the shape each feed really sends.
const REMOTEOK = [
  { last_updated: 1797998421, legal: "API Terms of Service: Please link back…" },
  { id: "1139400", date: "2026-12-22T04:00:09+00:00", company: "CrowdStrike", position: "Sr. Data Scientist", tags: ["devops"], description: "<p>As a global leader in <b>cybersecurity</b>…</p>", location: "US Only", salary_min: 120000, salary_max: 160000, url: "https://remoteOK.com/remote-jobs/1139400" },
  { id: "2", date: "2026-12-20T04:00:09+00:00", company: "Shady", position: "Click me", description: "x", location: "", url: "javascript:alert(1)" },
];
const JOBICY = { jobs: [
  { id: 170511, url: "https://jobicy.com/jobs/170511-engineering-director", jobTitle: "Engineering Director", companyName: "Synthesia", jobGeo: "UK", jobExcerpt: "Short.", jobDescription: "<p>Lead <a href=\"https://x.test\">teams</a>.</p>", pubDate: "2026-12-22T11:35:09+00:00" },
] };
const ARBEITNOW = { data: [
  { slug: "werkstudent-growth-berlin-192091", company_name: "Zirkla GmbH", title: "Werkstudent Growth (m/w/d)", description: "<h2>Deine Mission</h2>", remote: false, url: "https://www.arbeitnow.com/jobs/companies/zirkla-gmbh/werkstudent-growth-berlin-192091", tags: ["Business Development"], location: "Berlin,  Germany", created_at: 1797993047 },
] };
const GREENHOUSE = { jobs: [
  { id: 8985068002, title: "Account Executive", company_name: "GitLab", absolute_url: "https://job-boards.greenhouse.io/gitlab/jobs/8985068002", location: { name: "Remote, Netherlands" }, first_published: "2026-12-16T04:49:42-05:00", content: "&lt;div class=&quot;content-intro&quot;&gt;&lt;p&gt;GitLab is an open-core company.&lt;/p&gt;&lt;/div&gt;" },
] };
const LEVER = [
  { id: "6ed76ce8", text: "Administrative Business Partner", categories: { location: "Singapore, Singapore", team: "Administrative" }, createdAt: 1786469891368, workplaceType: "hybrid", hostedUrl: "https://jobs.lever.co/palantir/6ed76ce8", descriptionPlain: "A World-Changing Company" },
];
const ASHBY = { jobs: [
  { id: "a6f959cb", title: "Paid Growth Lead", location: "London, UK", publishedAt: "2026-12-19T06:47:34.720+00:00", isListed: true, isRemote: false, jobUrl: "https://jobs.ashbyhq.com/ramp/a6f959cb", descriptionPlain: "ABOUT RAMP", compensation: { compensationTierSummary: "£92K – £126K" } },
  { id: "hidden", title: "Unlisted", location: "", isListed: false, jobUrl: "https://jobs.ashbyhq.com/ramp/hidden", descriptionPlain: "" },
] };

describe("reading feeds", () => {
  it("normalises Remote OK, skips its legal notice, and drops a listing whose link is not https", () => {
    expect(feed("remoteok").parse(REMOTEOK)).toEqual([{
      id: "remoteok:1139400", source: "Remote OK", title: "Sr. Data Scientist", company: "CrowdStrike", location: "US Only", remote: true,
      url: "https://remoteok.com/remote-jobs/1139400", postedAt: Date.parse("2026-12-22T04:00:09+00:00"), salary: "USD 120k to 160k",
      description: "As a global leader in cybersecurity…",
    }]);
  });

  it("normalises Jobicy", () => {
    const [job] = feed("jobicy").parse(JOBICY);
    expect(job).toMatchObject({ id: "jobicy:170511", title: "Engineering Director", company: "Synthesia", location: "UK", remote: true, description: "Lead teams." });
  });

  it("normalises Arbeitnow, which also lists on-site jobs", () => {
    expect(feed("arbeitnow").parse(ARBEITNOW)).toEqual([{
      id: "arbeitnow:werkstudent-growth-berlin-192091", source: "Arbeitnow", title: "Werkstudent Growth (m/w/d)", company: "Zirkla GmbH",
      location: "Berlin, Germany", remote: false, url: "https://www.arbeitnow.com/jobs/companies/zirkla-gmbh/werkstudent-growth-berlin-192091",
      postedAt: 1797993047000, salary: "", description: "Deine Mission",
    }]);
  });

  it("normalises the three company boards", () => {
    const company = (board: Company["board"], slug: string): Company => ({ name: "Acme", board, slug });
    expect(BOARDS.greenhouse.parse(GREENHOUSE, company("greenhouse", "gitlab"))[0]).toMatchObject({
      id: "greenhouse:gitlab:8985068002", source: "Acme", company: "GitLab", location: "Remote, Netherlands", remote: true,
      description: "GitLab is an open-core company.",
    });
    expect(BOARDS.lever.parse(LEVER, company("lever", "palantir"))[0]).toMatchObject({
      id: "lever:palantir:6ed76ce8", title: "Administrative Business Partner", company: "Acme", location: "Singapore, Singapore", remote: false, postedAt: 1786469891368,
    });
    const ashby = BOARDS.ashby.parse(ASHBY, company("ashby", "ramp"));
    expect(ashby).toHaveLength(1); // the unlisted posting is left out
    expect(ashby[0]).toMatchObject({ id: "ashby:ramp:a6f959cb", salary: "£92K – £126K", remote: false });
  });

  it("puts a company's slug in the address, escaped", () => {
    expect(BOARDS.lever.url("a/b?c")).toBe("https://api.lever.co/v0/postings/a%2Fb%3Fc?mode=json");
  });

  it("survives a feed that sends something else entirely", () => {
    for (const junk of [null, "nope", 42, { jobs: "x" }, [1, 2, null]]) {
      expect(feed("remoteok").parse(junk)).toEqual([]);
      expect(feed("jobicy").parse(junk)).toEqual([]);
      expect(feed("arbeitnow").parse(junk)).toEqual([]);
    }
  });
});

describe("untrusted listing content", () => {
  it("keeps the words of a description and none of its markup or scripts", () => {
    const text = htmlToText('<p>Hello <b>there</b></p><script>window.pwned = 1</script><img src=x onerror="window.pwned = 1"><style>p{}</style><li>One</li>');
    expect(text).toBe("Hello there One");
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
  });

  it("also strips markup that arrives entity-encoded, on its own or inside real markup", () => {
    expect(htmlToText("&lt;p&gt;Hello &lt;b&gt;there&lt;/b&gt;&lt;/p&gt;")).toBe("Hello there");
    expect(htmlToText('<p>&lt;div class="intro"&gt;&lt;p&gt;Curious minds.&lt;/p&gt;&lt;script&gt;window.pwned = 1&lt;/script&gt;&lt;/div&gt;</p><p>Apply now</p>')).toBe("Curious minds. Apply now");
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
    expect(htmlToText("Salary < 100k, C++ > C")).toBe("Salary < 100k, C++ > C");
  });

  it("accepts only https links", () => {
    expect(safeUrl("https://example.com/a")).toBe("https://example.com/a");
    for (const bad of ["javascript:alert(1)", "http://example.com", "data:text/html,x", "chrome://settings", "/relative", "", null, 5]) {
      expect(safeUrl(bad)).toBe("");
    }
  });
});

describe("fetching", () => {
  const reply = (json: unknown, status = 200) => new Response(JSON.stringify(json), { status });

  it("collects every source that answers, names the ones that fail, and sends no cookies", async () => {
    const inits: RequestInit[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      inits.push(init);
      if (url.includes("remoteok")) return reply(REMOTEOK);
      if (url.includes("jobicy")) return reply({}, 503);
      if (url.includes("arbeitnow")) return reply(ARBEITNOW);
      if (url.includes("greenhouse")) return reply(GREENHOUSE);
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    const companies: Company[] = [{ name: "GitLab", board: "greenhouse", slug: "gitlab" }, { name: "Ramp", board: "ashby", slug: "ramp" }];
    const result = await fetchJobs({ feeds: true, companies }, fetchFn);
    expect(result.jobs.map((j) => j.id)).toEqual(["remoteok:1139400", "arbeitnow:werkstudent-growth-berlin-192091", "greenhouse:gitlab:8985068002"]);
    expect(result.failed).toEqual(["Jobicy", "Ramp"]);
    expect(inits.every((i) => i.credentials === "omit" && i.referrerPolicy === "no-referrer")).toBe(true);

    // Asked for one company only, the open feeds are left alone.
    inits.length = 0;
    const one = await fetchJobs({ feeds: false, companies: companies.slice(0, 1) }, fetchFn);
    expect(one.jobs.map((j) => j.id)).toEqual(["greenhouse:gitlab:8985068002"]);
    expect(inits).toHaveLength(1);
  });

  it("finds a company on the first board that has listings under its name", async () => {
    const asked: string[] = [];
    const fetchFn = (async (url: string) => {
      asked.push(url);
      return url.includes("lever") ? reply(LEVER) : reply({ status: 404 }, 404);
    }) as typeof fetch;
    expect(await findCompany("  Palantir Tech ", fetchFn)).toEqual({ name: "Palantir Tech", board: "lever", slug: "palantirtech" });
    expect(asked).toEqual(["https://boards-api.greenhouse.io/v1/boards/palantirtech/jobs?content=true", "https://api.lever.co/v0/postings/palantirtech?mode=json"]);
    expect(await findCompany("Nobody Inc", (async () => reply({}, 404)) as typeof fetch)).toBeNull();
    expect(await findCompany("  ", fetchFn)).toBeNull();
  });
});

describe("matching", () => {
  const job = (id: string, over: Partial<Job>): Job => ({
    id, source: "Test", title: "Engineer", company: "Example Co", location: "", remote: true, url: "https://example.com", postedAt: NOW - 5 * DAY, salary: "", description: "", ...over,
  });
  const criteria = (over: Partial<Criteria>): Criteria => ({ ...emptyCriteria(), ...over });
  const ids = (jobs: Job[], c: Criteria, skills: string[] = []) => matchJobs(jobs, c, { ...emptyProfile(), skills }, NOW).map((m) => m.job.id);

  it("keeps jobs matching a keyword, title matches first", () => {
    const jobs = [
      job("body", { title: "Platform Lead", description: "You will be a data engineer at heart." }),
      job("title", { title: "Senior Data Engineer" }),
      job("none", { title: "Account Executive" }),
      job("partial-word", { title: "Database Engineering Manager" }),
      job("plural", { title: "Data Engineers (Platform)", postedAt: NOW - 20 * DAY }),
    ];
    const result = matchJobs(jobs, criteria({ keywords: ["data engineer"] }), undefined, NOW);
    expect(result.filter((m) => !m.related).map((m) => m.job.id)).toEqual(["title", "plural", "body"]);
    expect(result.filter((m) => m.related).map((m) => m.job.id)).toEqual(["partial-word"]); // shares "engineer"
    expect(result[0]!.reasons).toEqual(['Title matches "data engineer"']);
    expect(result[2]!.reasons).toEqual(['Description mentions "data engineer"']);
    expect(result[0]!.score).toBeGreaterThan(result[2]!.score);
  });

  it("returns looser matches last, marked as related", () => {
    const jobs = [
      job("title", { title: "Data Analyst" }),
      job("body", { title: "Product Manager", description: "Works with each data analyst." }),
      job("shared", { title: "Financial Analyst" }),
      job("common-word", { title: "Senior Account Manager" }),
      job("none", { title: "Nurse" }),
    ];
    const c = criteria({ keywords: ["Senior Data Analyst"] , });
    const typed = matchJobs(jobs, criteria({ keywords: ["Data Analyst"] }), undefined, NOW);
    expect(typed.map((m) => [m.job.id, m.related])).toEqual([["title", false], ["body", false], ["shared", true]]);
    expect(typed[2]!.reasons).toEqual(['Title has "analyst"']);
    // From profile titles, a description-only match is a looser one too.
    const fromProfile = matchJobs(jobs, criteria({ keywords: ["Data Analyst"] }), undefined, NOW, true);
    expect(fromProfile.map((m) => [m.job.id, m.related])).toEqual([["title", false], ["shared", true], ["body", true]]);
    expect(matchJobs(jobs, c, undefined, NOW).map((m) => m.job.id)).not.toContain("common-word");
  });

  it("shows an advert posted twice only once", () => {
    const jobs = [job("first", { title: "Data Analyst", postedAt: NOW - 2 * DAY }), job("repost", { title: "Data Analyst", postedAt: NOW - 9 * DAY }), job("other-firm", { title: "Data Analyst", company: "Other" })];
    expect(ids(jobs, criteria({ keywords: ["data analyst"] })).sort()).toEqual(["first", "other-firm"]);
  });

  it("with no keywords, shows everything that passes the filters", () => {
    expect(ids([job("a", {}), job("b", { title: "Designer" })], criteria({}))).toHaveLength(2);
  });

  it("matches other forms and orders of the words, but not look-alikes", () => {
    const jobs = [
      job("analyst", { title: "Data Analyst" }),
      job("reordered", { title: "Analytics Engineer, Data Platform" }),
      job("ampersand", { title: "Data & Analytics Manager" }),
      job("internal", { title: "Internal Controls Manager" }),
    ];
    const result = matchJobs(jobs, criteria({ keywords: ["data analytics"] }), undefined, NOW);
    expect(result.map((m) => m.job.id)).toEqual(["analyst", "ampersand", "reordered"]);
    expect(result[2]!.reasons).toEqual(['Title is close to "data analytics"']);
    expect(ids(jobs, criteria({ keywords: ["intern"] }))).toEqual([]);
    expect(ids([job("ship", { title: "Design Internship" })], criteria({ keywords: ["intern"] }))).toEqual(["ship"]);
  });

  it("puts jobs in the place asked for first, then other remote jobs, and drops on-site jobs elsewhere", () => {
    const jobs = [
      job("us-only", { location: "US Only" }),
      job("berlin", { location: "Berlin, Germany", remote: false }),
      job("anywhere", { location: "Worldwide" }),
      job("unstated-remote", { location: "" }),
      job("unstated-onsite", { location: "", remote: false }),
      job("paris-onsite", { location: "Paris", remote: false }),
    ];
    const result = matchJobs(jobs, criteria({ locations: ["Germany", "Europe"] }), undefined, NOW);
    expect(result.map((m) => [m.job.id, m.elsewhere])).toEqual([["berlin", false], ["anywhere", false], ["unstated-remote", false], ["us-only", true]]);
  });

  it("treats the common spellings of a country as the same place", () => {
    const jobs = [
      job("us-only", { location: "US Only" }),
      job("states", { location: "United States", remote: false }),
      job("dotted", { location: "Austin, U.S.", remote: false }),
      job("uk", { location: "London, United Kingdom", remote: false }),
      job("austria", { location: "Graz, Austria", remote: false }),
    ];
    expect(ids(jobs, criteria({ locations: ["Dallas", "USA"] })).sort()).toEqual(["dotted", "states", "us-only"]);
    const uk = matchJobs(jobs, criteria({ locations: ["UK"] }), undefined, NOW);
    expect(uk.map((m) => [m.job.id, m.elsewhere])).toEqual([["uk", false], ["us-only", true]]);
  });

  it("applies remote-only, excluded words and maximum age", () => {
    const jobs = [
      job("onsite", { remote: false }),
      job("senior", { title: "Senior Engineer" }),
      job("blocked-co", { company: "Spam Corp" }),
      job("old", { postedAt: NOW - 40 * DAY }),
      job("undated", { postedAt: 0, title: "Platform Engineer" }),
      job("ok", {}),
    ];
    expect(ids(jobs, criteria({ remoteOnly: true, exclude: ["senior", "spam"], maxAgeDays: 30 }))).toEqual(["ok", "undated"]);
  });

  it("scores higher when the description mentions the profile's skills, and says which", () => {
    const jobs = [job("plain", {}), job("skilled", { description: "We use PostgreSQL, Kubernetes and C++ daily." })];
    const result = matchJobs(jobs, criteria({}), { ...emptyProfile(), skills: ["PostgreSQL", "C++", "Rust"] }, NOW);
    expect(result[0]!.job.id).toBe("skilled");
    expect(result[0]!.reasons).toEqual(["Mentions 2 of your skills: PostgreSQL, C++"]);
  });

  it("never scores above 100", () => {
    const skills = Array.from({ length: 30 }, (_, i) => `skill${i}`);
    const [top] = matchJobs([job("a", { title: "data engineer analytics", description: skills.join(" "), postedAt: NOW })], criteria({ keywords: ["data", "engineer", "analytics"] }), { ...emptyProfile(), skills }, NOW);
    expect(top!.score).toBe(100);
  });
});

describe("labels and links", () => {
  it("describes a posting's age", () => {
    expect(ageLabel(0, NOW)).toBe("");
    expect(ageLabel(NOW - 1000, NOW)).toBe("today");
    expect(ageLabel(NOW - DAY, NOW)).toBe("yesterday");
    expect(ageLabel(NOW - 9 * DAY, NOW)).toBe("9 days ago");
    expect(ageLabel(NOW - 65 * DAY, NOW)).toBe("2 mo ago");
  });

  it("builds search links for sites Fillmore does not read, with the query escaped", () => {
    expect(searchLinks(emptyCriteria())).toEqual([]);
    const links = searchLinks({ ...emptyCriteria(), keywords: ["data & ml engineer"], locations: ["Berlin"] });
    expect(links).toEqual([
      { label: "LinkedIn", url: "https://www.linkedin.com/jobs/search/?keywords=data+%26+ml+engineer&location=Berlin" },
      { label: "Google", url: "https://www.google.com/search?q=data+%26+ml+engineer+jobs+Berlin" },
    ]);
    expect(searchLinks({ ...emptyCriteria(), keywords: ["designer"], remoteOnly: true })[0]!.url).toContain("f_WT=2");
  });
});
