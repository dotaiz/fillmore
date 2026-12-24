// The Settings tab: the optional AI key, and what Fillmore stores and sends.

import { listModels, PROVIDERS, type AiSettings, type ProviderId } from "../core/ai/provider.ts";
import { ADZUNA_COUNTRIES, ADZUNA_KEYS_URL, checkAdzuna, type AdzunaSettings } from "../core/jobs/adzuna.ts";
import { store } from "./storage.ts";
import { errorMessage, h, labelled, statusLine } from "./ui.ts";

export function createSettingsView(onChange: () => void): HTMLElement {
  const provider = h("select", {}, ...Object.entries(PROVIDERS).map(([id, p]) => h("option", { value: id }, p.label)));
  // type=password keeps the key off the screen; it is never written back into the page.
  const key = h("input", { type: "password", autocomplete: "off", spellcheck: false });
  const model = h("input", { type: "text", autocomplete: "off", spellcheck: false });
  model.setAttribute("list", "models");
  const models = h("datalist", { id: "models" });
  const keysLink = h("a", { target: "_blank", rel: "noopener noreferrer" }, "Where do I get a key?");
  const status = statusLine();
  const remove = h("button", { type: "button", class: "link danger", hidden: true, onclick: () => void removeKey() }, "Remove my key");
  let saved: AiSettings | null = null;

  const selected = () => provider.value as ProviderId;

  function showProvider(): void {
    const p = PROVIDERS[selected()];
    keysLink.href = p.keysUrl;
    model.placeholder = p.defaultModel;
    const sameProvider = saved?.provider === selected();
    model.value = sameProvider ? saved!.model : "";
    key.placeholder = sameProvider ? `Saved, ends in ${saved!.apiKey.slice(-4)}` : "Paste your key";
    models.replaceChildren();
  }

  async function load(): Promise<void> {
    saved = await store.ai();
    if (saved) provider.value = saved.provider;
    key.value = "";
    remove.hidden = saved === null;
    showProvider();
  }

  async function save(): Promise<void> {
    const typed = key.value.trim();
    const apiKey = typed || (saved?.provider === selected() ? saved.apiKey : "");
    if (!apiKey) {
      status.set("Paste a key first.", "error");
      return;
    }
    const settings: AiSettings = { provider: selected(), apiKey, model: model.value.trim() || PROVIDERS[selected()].defaultModel };
    status.set(`Checking the key with ${PROVIDERS[settings.provider].label}…`, "busy");
    try {
      const available = await listModels(settings);
      await store.saveAi(settings);
      await load();
      models.replaceChildren(...available.slice(0, 50).map((id) => h("option", { value: id })));
      status.set(
        available.includes(settings.model)
          ? `Key works. Using ${settings.model}.`
          : `Key works, but it has no model called "${settings.model}". Pick one from the list.`,
        available.includes(settings.model) ? "ok" : "error",
      );
      onChange();
    } catch (err) {
      status.set(errorMessage(err), "error");
    }
  }

  async function removeKey(): Promise<void> {
    await store.removeAi();
    await load();
    status.set("Key removed.");
    onChange();
  }

  provider.addEventListener("change", showProvider);

  // Local job search through Adzuna, with the user's own free key.
  const adzunaId = h("input", { type: "text", autocomplete: "off", spellcheck: false });
  const adzunaKey = h("input", { type: "password", autocomplete: "off", spellcheck: false });
  const adzunaCountry = h("select", {}, ...ADZUNA_COUNTRIES.map(([code, name]) => h("option", { value: code }, name)));
  const adzunaStatus = statusLine();
  const adzunaRemove = h("button", { type: "button", class: "link danger", hidden: true, onclick: () => void removeAdzuna() }, "Remove my Adzuna key");
  let savedAdzuna: AdzunaSettings | null = null;

  async function loadAdzuna(): Promise<void> {
    savedAdzuna = await store.adzuna();
    adzunaId.value = savedAdzuna?.appId ?? "";
    adzunaKey.value = "";
    adzunaKey.placeholder = savedAdzuna ? `Saved, ends in ${savedAdzuna.appKey.slice(-4)}` : "Paste your App key";
    if (savedAdzuna) adzunaCountry.value = savedAdzuna.country;
    adzunaRemove.hidden = savedAdzuna === null;
  }

  async function saveAdzuna(): Promise<void> {
    const settings: AdzunaSettings = { appId: adzunaId.value.trim(), appKey: adzunaKey.value.trim() || (savedAdzuna?.appKey ?? ""), country: adzunaCountry.value };
    if (!settings.appId || !settings.appKey) {
      adzunaStatus.set("Paste both the App ID and the App key.", "error");
      return;
    }
    adzunaStatus.set("Checking the key with Adzuna…", "busy");
    try {
      await checkAdzuna(settings);
      await store.saveAdzuna(settings);
      await loadAdzuna();
      adzunaStatus.set("Key works. Job searches now include Adzuna.", "ok");
      onChange();
    } catch (err) {
      adzunaStatus.set(errorMessage(err), "error");
    }
  }

  async function removeAdzuna(): Promise<void> {
    await store.removeAdzuna();
    await loadAdzuna();
    adzunaStatus.set("Adzuna key removed.");
    onChange();
  }

  let armed = false;
  const wipe = h("button", { type: "button", class: "danger", onclick: () => {
    if (!armed) {
      armed = true;
      wipe.textContent = "Click again to delete everything";
      return;
    }
    void store.clearAll().then(() => location.reload());
  } }, "Delete everything Fillmore has stored");

  void load();
  void loadAdzuna();
  return h("div", { class: "view" },
    h("section", {}, h("h2", {}, "AI key (optional)"),
      h("p", { class: "blurb" }, "Without a key, Fillmore finds jobs with your filters. With your own key it also ranks jobs against your resume, reads your resume into a profile, and suggests answers for application forms."),
      labelled("Provider", provider, true),
      labelled("API key", key, true),
      labelled("Model", model, true), models,
      h("div", { class: "row-actions" },
        h("button", { type: "button", class: "primary", onclick: () => void save() }, "Save and check key"),
        keysLink),
      status.element,
      remove),
    h("section", { class: "adzuna" }, h("h2", {}, "Local job search (optional)"),
      h("p", { class: "blurb" }, "The built-in listings are mostly remote jobs and jobs in Europe. For jobs in your own city, add a free Adzuna key. When it is set, each search sends what you are searching for and the place you typed to Adzuna. If you leave the keywords empty, that is the job titles from your profile. Nothing else about you is sent."),
      labelled("Adzuna App ID", adzunaId, true),
      labelled("Adzuna App key", adzunaKey, true),
      labelled("Country", adzunaCountry, true),
      h("div", { class: "row-actions" },
        h("button", { type: "button", class: "primary", onclick: () => void saveAdzuna() }, "Save and check Adzuna key"),
        h("a", { href: ADZUNA_KEYS_URL, target: "_blank", rel: "noopener noreferrer" }, "Get a free key")),
      adzunaStatus.element,
      adzunaRemove),
    h("section", {}, h("h2", {}, "Your privacy"),
      h("ul", { class: "plain" },
        h("li", {}, "Your profile, resume, saved answers and key are stored in this browser only. Fillmore has no server and no account."),
        h("li", {}, "Job listings are downloaded whole from public job boards and filtered here, so your keywords and location are not sent to them. Two exceptions: the name of a company you add to watch is looked up on Greenhouse, Lever and Ashby, and the LinkedIn and Google links carry your search when you click them."),
        h("li", {}, "If you add an Adzuna key, your keywords and the place you typed are sent to Adzuna with each new search, along with that key. With no keywords typed, the job titles from your profile are sent in their place. Your name, contact details, employers, skills and resume are not."),
        h("li", {}, "With a key, the provider you chose receives your resume when you ask Fillmore to read it, your profile and relevant saved answers with a form's questions (to suggest answers), and your skills and job titles with job listings (to rank them). Ranking sends no contact details. A saved answer about gender, disability, pay and the like is sent only for a form that asks about it. The provider bills you for that use."),
        h("li", {}, "Fillmore never submits an application, never types a password, and never ticks an agreement for you."))),
    h("section", {}, h("h2", {}, "Your data"), wipe));
}
