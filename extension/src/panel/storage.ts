// Everything Fillmore remembers lives in chrome.storage.local, in this
// browser. The background worker limits that storage to the extension's own
// pages, so scripts running in web pages cannot read it.

import type { AiSettings } from "../core/ai/provider.ts";
import type { AdzunaSettings } from "../core/jobs/adzuna.ts";
import type { Rank } from "../core/ai/tasks.ts";
import { defaultAnswers, emptyCriteria } from "../core/constants.ts";
import type { Company, Criteria, Job, Profile, SavedAnswer } from "../core/schema.ts";
import type { ResumeFile } from "../content/fill.ts";

export interface JobsCache {
  fetchedAt: number;
  /** Which company boards the cache covers ("board:slug"), to notice when the list changes. */
  companies: string[];
  jobs: Job[];
  failed: string[];
}

export interface PlaceCache {
  /** The search these came from; a different search asks Adzuna again. */
  signature: string;
  fetchedAt: number;
  jobs: Job[];
}

export interface RankCache {
  /** What the ranks were worked out for; a different search starts afresh. */
  signature: string;
  byId: Record<string, Rank>;
}

interface Stored {
  profile: Profile;
  answers: SavedAnswer[];
  resume: ResumeFile;
  ai: AiSettings;
  criteria: Criteria;
  companies: Company[];
  jobsCache: JobsCache;
  ranks: RankCache;
  adzuna: AdzunaSettings;
  placeCache: PlaceCache;
  hidden: string[];
  welcomed: boolean;
}

const MAX_HIDDEN = 500;

async function get<K extends keyof Stored>(key: K): Promise<Stored[K] | undefined> {
  const result = await chrome.storage.local.get(key);
  return result[key] as Stored[K] | undefined;
}

function set<K extends keyof Stored>(key: K, value: Stored[K]): Promise<void> {
  return chrome.storage.local.set({ [key]: value });
}

export const store = {
  profile: () => get("profile"),
  saveProfile: (profile: Profile) => set("profile", profile),

  resume: () => get("resume"),
  saveResume: (resume: ResumeFile) => set("resume", resume),

  /** Saved answers, with any preset question not stored yet added blank. */
  async answers(): Promise<SavedAnswer[]> {
    const saved = (await get("answers")) ?? [];
    const missing = defaultAnswers().filter((preset) => !saved.some((a) => a.key === preset.key));
    return [...missing, ...saved].sort((a, b) => presetRank(a.key) - presetRank(b.key));
  },
  saveAnswers: (answers: SavedAnswer[]) => set("answers", answers),

  /** The user's AI key and model, or null when they have not added one. */
  async ai(): Promise<AiSettings | null> {
    const ai = await get("ai");
    return ai?.apiKey ? ai : null;
  },
  saveAi: (ai: AiSettings) => set("ai", ai),
  removeAi: () => chrome.storage.local.remove(["ai", "ranks"]),

  async criteria(): Promise<Criteria> {
    return { ...emptyCriteria(), ...(await get("criteria")) };
  },
  saveCriteria: (criteria: Criteria) => set("criteria", criteria),

  async companies(): Promise<Company[]> {
    return (await get("companies")) ?? [];
  },
  saveCompanies: (companies: Company[]) => set("companies", companies),

  jobsCache: () => get("jobsCache"),
  saveJobsCache: (cache: JobsCache) => set("jobsCache", cache),

  /** The user's Adzuna key, or null when they have not added one. */
  async adzuna(): Promise<AdzunaSettings | null> {
    const adzuna = await get("adzuna");
    return adzuna?.appId && adzuna.appKey ? adzuna : null;
  },
  saveAdzuna: (adzuna: AdzunaSettings) => set("adzuna", adzuna),
  removeAdzuna: () => chrome.storage.local.remove(["adzuna", "placeCache"]),

  placeCache: () => get("placeCache"),
  savePlaceCache: (cache: PlaceCache) => set("placeCache", cache),

  ranks: () => get("ranks"),
  saveRanks: (ranks: RankCache) => set("ranks", ranks),

  async hidden(): Promise<string[]> {
    return (await get("hidden")) ?? [];
  },
  async hide(jobId: string): Promise<void> {
    const hidden = (await get("hidden")) ?? [];
    await set("hidden", [...hidden.filter((id) => id !== jobId), jobId].slice(-MAX_HIDDEN));
  },

  async welcomed(): Promise<boolean> {
    return (await get("welcomed")) === true;
  },
  setWelcomed: () => set("welcomed", true),

  clearAll: () => chrome.storage.local.clear(),
};

const PRESET_ORDER = defaultAnswers().map((a) => a.key);

function presetRank(key: string): number {
  const i = PRESET_ORDER.indexOf(key);
  return i === -1 ? PRESET_ORDER.length : i;
}

export function isPreset(key: string): boolean {
  return PRESET_ORDER.includes(key);
}
