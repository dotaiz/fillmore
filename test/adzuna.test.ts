// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { adzunaSignature, adzunaUrl, checkAdzuna, parseAdzuna, searchAdzuna } from "../extension/src/core/jobs/adzuna.ts";
import { emptyCriteria } from "../extension/src/core/constants.ts";

const settings = { appId: "id1", appKey: "secret-key", country: "us" };
const reply = (results: unknown[]) => new Response(JSON.stringify({ results }), { status: 200 });
const ad = (id: string, over: object = {}) => ({
  id, title: "Data <strong>Analyst</strong>", description: "Work with <strong>data</strong>.", created: "2026-12-20T10:00:00Z",
  redirect_url: `https://www.adzuna.com/land/ad/${id}`, company: { display_name: "Acme" },
  location: { display_name: "Dallas, Dallas County", area: ["US", "Texas", "Dallas County", "Dallas"] }, ...over,
});

describe("Adzuna", () => {
  it("builds the search address from the country, key and search", () => {
    const url = new URL(adzunaUrl(settings, "data analytics", "Dallas"));
    expect(url.origin + url.pathname).toBe("https://api.adzuna.com/v1/api/jobs/us/search/1");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      app_id: "id1", app_key: "secret-key", results_per_page: "50", "content-type": "application/json", what: "data analytics", where: "Dallas", distance: "50",
    });
    expect(new URL(adzunaUrl(settings, "nurse", "", 7)).searchParams.get("max_days_old")).toBe("7");
    expect(new URL(adzunaUrl(settings, "nurse", "")).searchParams.has("distance")).toBe(false);
  });

  it("turns an advert into a listing with plain text, wider areas and only a stated salary", () => {
    const [job, predicted] = parseAdzuna({ results: [ad("1", { salary_min: 90000, salary_max: 110000, salary_is_predicted: "0" }), ad("2", { salary_min: 50000, salary_max: 50000, salary_is_predicted: "1" })] });
    expect(job).toEqual({
      id: "adzuna:1", source: "Adzuna", title: "Data Analyst", company: "Acme", location: "Dallas, Dallas County, Texas, US", remote: false,
      url: "https://www.adzuna.com/land/ad/1", postedAt: Date.parse("2026-12-20T10:00:00Z"), salary: "90k to 110k", description: "Work with data.",
    });
    expect(predicted!.salary).toBe("");
  });

  it("drops adverts without an https link, an id or a title, and survives a strange reply", () => {
    expect(parseAdzuna({ results: [ad("1", { redirect_url: "javascript:alert(1)" }), ad("", {}), ad("3", { title: "" }), "junk", null] })).toEqual([]);
    expect(parseAdzuna({ exception: "AUTH_FAIL" })).toEqual([]);
    expect(parseAdzuna(null)).toEqual([]);
  });

  it("searches once per keyword in the first real place, and leaves a country word to the country setting", async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => reply([ad("1"), ad("2")]));
    const criteria = { ...emptyCriteria(), keywords: ["data analytics", "bi developer"], locations: ["USA", "Dallas"] };
    const jobs = await searchAdzuna(settings, criteria, fetchFn as typeof fetch);
    expect(jobs.map((j) => j.id)).toEqual(["adzuna:1", "adzuna:2"]); // the same advert from two searches appears once
    const urls = fetchFn.mock.calls.map((c) => new URL(String(c[0])));
    expect(urls.map((u) => [u.searchParams.get("what"), u.searchParams.get("where")])).toEqual([["data analytics", "Dallas"], ["bi developer", "Dallas"]]);
    expect(fetchFn.mock.calls[0]![1]).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
  });

  it("sends no place for a remote-only search, and nothing at all for an empty one", async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request) => reply([]));
    await searchAdzuna(settings, { ...emptyCriteria(), keywords: ["designer"], locations: ["Austin"], remoteOnly: true }, fetchFn as typeof fetch);
    expect(new URL(String(fetchFn.mock.calls[0]![0])).searchParams.has("where")).toBe(false);
    fetchFn.mockClear();
    expect(await searchAdzuna(settings, emptyCriteria(), fetchFn as typeof fetch)).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("explains a refused key and a failed request without repeating the key", async () => {
    const refused = (async () => new Response("{}", { status: 401 })) as typeof fetch;
    await expect(checkAdzuna(settings, refused)).rejects.toThrow("Adzuna did not accept that App ID and key.");
    const down = (async () => { throw new TypeError(`Failed to fetch ${adzunaUrl(settings, "", "")}`); }) as typeof fetch;
    const error = await searchAdzuna(settings, { ...emptyCriteria(), keywords: ["x"] }, down).catch((e: Error) => e);
    expect((error as Error).message).toBe("Could not reach Adzuna.");
  });

  it("tries a smaller page when the larger one is refused, and treats 410 as a bad key", async () => {
    const fetchFn = vi.fn(async (url: string | URL | Request) =>
      new URL(String(url)).searchParams.get("results_per_page") === "50" ? new Response("{}", { status: 400 }) : reply([ad("1")]));
    const jobs = await searchAdzuna(settings, { ...emptyCriteria(), keywords: ["nurse"] }, fetchFn as typeof fetch);
    expect(jobs.map((j) => j.id)).toEqual(["adzuna:1"]);
    expect(fetchFn.mock.calls.map((c) => new URL(String(c[0])).searchParams.get("results_per_page"))).toEqual(["50", "20"]);
    await expect(checkAdzuna(settings, (async () => new Response("{}", { status: 410 })) as typeof fetch)).rejects.toThrow("Adzuna did not accept that App ID and key.");
  });

  it("gives the same signature only for the same search", () => {
    const a = { ...emptyCriteria(), keywords: ["data"], locations: ["Dallas"] };
    expect(adzunaSignature(settings, a)).toBe(adzunaSignature(settings, { ...a, exclude: ["senior"] }));
    expect(adzunaSignature(settings, a)).not.toBe(adzunaSignature(settings, { ...a, locations: ["Austin"] }));
  });
});
