import { createAnswersView } from "./panel/answers-view.ts";
import { createFillView } from "./panel/fill-view.ts";
import { createJobsView } from "./panel/jobs-view.ts";
import { createProfileView } from "./panel/profile-view.ts";
import { createSettingsView } from "./panel/settings-view.ts";
import { h } from "./panel/ui.ts";

const TABS = [
  ["jobs", "Jobs"],
  ["apply", "Apply"],
  ["profile", "Profile"],
  ["answers", "Answers"],
  ["settings", "Settings"],
] as const;

const buttons = new Map<string, HTMLButtonElement>();
const views = new Map<string, HTMLElement>();

function openTab(name: string): void {
  for (const [key, button] of buttons) button.setAttribute("aria-selected", String(key === name));
  for (const [key, view] of views) {
    view.hidden = key !== name;
    if (key === name) view.dispatchEvent(new Event("fillmore:show"));
  }
}

/** The key or the profile changed, so job matches may rank differently. */
const changed = () => views.get("jobs")?.dispatchEvent(new Event("fillmore:changed"));

views.set("jobs", createJobsView(openTab));
views.set("apply", createFillView(openTab));
views.set("profile", createProfileView(openTab, changed));
views.set("answers", createAnswersView());
views.set("settings", createSettingsView(changed));

const nav = h("nav", { role: "tablist" },
  ...TABS.map(([key, label]) => {
    const button = h("button", { type: "button", role: "tab", onclick: () => openTab(key) }, label);
    buttons.set(key, button);
    return button;
  }));

document.getElementById("app")!.append(
  h("header", {}, h("h1", {}, "Fillmore"), nav),
  h("main", {}, ...views.values()),
);
openTab("jobs");
