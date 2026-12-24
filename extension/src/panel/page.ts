// Talks to the page: injects the content script into every frame of the tab
// and calls it. Field IDs are prefixed with the frame they live in, because a
// form is often inside a cross-origin iframe (an embedded Greenhouse board,
// for example) and each frame numbers its own fields.

import type { FormField } from "../core/schema.ts";
import type { ContentApi } from "../content.ts";
import type { ExtractResult } from "../content/extract.ts";
import type { FillItem, FillResult, ResumeFile } from "../content/fill.ts";

export interface Scan {
  tabId: number;
  fields: FormField[];
  hasPassword: boolean;
  page: { url: string; title: string; text: string };
}

const FRAME_TIMEOUT_MS = 30_000;
const PAGE_TEXT_LIMIT = 8000;

type Injected = typeof globalThis & { __fillmore: ContentApi };

function timeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), ms)),
  ]);
}

async function run<Args extends unknown[], Result>(
  tabId: number,
  frameId: number,
  func: (...args: Args) => Result,
  args: Args,
): Promise<Awaited<Result>> {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: func as (...args: unknown[]) => unknown,
    args,
  });
  if (!injection) throw new Error("The frame went away.");
  return injection.result as Awaited<Result>;
}

/** The tab the panel is working on: the active one, or ?tabId= when testing. */
export async function currentTabId(): Promise<number> {
  const override = new URLSearchParams(location.search).get("tabId");
  if (override) return Number(override);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) throw new Error("No active tab.");
  return tab.id;
}

export async function scanPage(tabId: number): Promise<Scan> {
  const frames = (await chrome.webNavigation.getAllFrames({ tabId })) ?? [];
  const frameIds = frames.length > 0 ? frames.map((f) => f.frameId) : [0];

  const results = await Promise.all(
    frameIds.map(async (frameId) => {
      try {
        await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ["content.js"] });
        const result: ExtractResult = await timeout(
          run(tabId, frameId, () => (globalThis as Injected).__fillmore.extract({ probe: true }), []),
          FRAME_TIMEOUT_MS,
        );
        return { frameId, result };
      } catch (err) {
        // Ad and tracker frames often refuse scripts; that is fine. Not being
        // able to read the page itself is not.
        if (frameId === 0) {
          throw new Error("Fillmore can't read this page. Chrome blocks extensions on its own pages and the Web Store.", { cause: err });
        }
        return null;
      }
    }),
  );

  const scanned = results.filter((r) => r !== null).sort((a, b) => a.frameId - b.frameId);
  const top = scanned.find((r) => r.frameId === 0)?.result;
  return {
    tabId,
    fields: scanned.flatMap((r) => r.result.fields.map((f) => ({ ...f, id: `${r.frameId}:${f.id}` }))),
    hasPassword: scanned.some((r) => r.result.hasPassword),
    page: {
      url: top?.url ?? "",
      title: top?.title ?? "",
      text: scanned.map((r) => r.result.text).join("\n\n").slice(0, PAGE_TEXT_LIMIT),
    },
  };
}

export async function fillPage(tabId: number, items: readonly FillItem[], resume: ResumeFile | null): Promise<FillResult[]> {
  const byFrame = new Map<number, FillItem[]>();
  for (const item of items) {
    const [frame = "0", localId = ""] = item.id.split(":");
    const frameId = Number(frame);
    byFrame.set(frameId, [...(byFrame.get(frameId) ?? []), { ...item, id: localId }]);
  }

  const results: FillResult[] = [];
  for (const [frameId, frameItems] of byFrame) {
    // Only hand the resume file to a frame that is going to attach it.
    const needsResume = frameItems.some((i) => i.action === "upload_resume");
    try {
      const frameResults = await run(
        tabId,
        frameId,
        (list: FillItem[], file: ResumeFile | null) => (globalThis as Injected).__fillmore.fill(list, file),
        [frameItems, needsResume ? resume : null],
      );
      results.push(...frameResults.map((r) => ({ ...r, id: `${frameId}:${r.id}` })));
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      results.push(...frameItems.map((i) => ({ id: `${frameId}:${i.id}`, ok: false, shown: "", error })));
    }
  }
  return results;
}
