// Injected into every frame of the tab when the user starts a scan. It does
// nothing on its own: the side panel calls these functions through
// chrome.scripting.executeScript, which runs in this same isolated world.

import { extractFields } from "./content/extract.ts";
import { clearMarks, fillFields } from "./content/fill.ts";

const api = {
  extract: extractFields,
  fill: fillFields,
  clearMarks: () => clearMarks(),
};

export type ContentApi = typeof api;

const scope = globalThis as typeof globalThis & { __fillmore?: ContentApi };
scope.__fillmore ??= api;
