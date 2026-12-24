// The Profile tab: keep a resume file for attaching to applications, and a
// profile of facts. With an AI key the profile is read from the resume;
// without one it is typed in by hand.

import { emptyProfile } from "../core/constants.ts";
import type { Profile } from "../core/schema.ts";
import { PROVIDERS } from "../core/ai/provider.ts";
import { parseResume } from "../core/ai/tasks.ts";
import { store } from "./storage.ts";
import { debounce, errorMessage, h, labelled, setChildren } from "./ui.ts";

// The file is kept base64-encoded (a third larger) in chrome.storage.local,
// which holds about 10 MB in total.
const MAX_RESUME_BYTES = 5 * 1024 * 1024;

async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

const lines = (value: string) => value.split("\n").map((s) => s.trim()).filter(Boolean);

export function createProfileView(goTo: (tab: string) => void, onChange: () => void): HTMLElement {
  const root = h("div", { class: "view" });
  const status = h("p", { class: "status", role: "status" });
  const saved = h("span", { class: "saved" });
  let profile: Profile | undefined;

  const persist = debounce(() => {
    if (!profile) return;
    void store.saveProfile(profile).then(() => {
      saved.textContent = "Saved";
      setTimeout(() => (saved.textContent = ""), 1500);
    });
  }, 400);

  function text<T extends object>(target: T, key: { [K in keyof T]: T[K] extends string ? K : never }[keyof T], label: string, multiline = false): HTMLElement {
    const record = target as Record<string, string>;
    const control = multiline
      ? h("textarea", { rows: 4, value: record[key as string] ?? "" })
      : h("input", { type: "text", value: record[key as string] ?? "" });
    control.addEventListener("input", () => {
      record[key as string] = control.value;
      persist();
    });
    return labelled(label, control, multiline);
  }

  function list(label: string, get: () => string[], set: (v: string[]) => void): HTMLElement {
    const control = h("textarea", { rows: 3, value: get().join("\n") });
    control.addEventListener("input", () => {
      set(lines(control.value));
      persist();
    });
    return labelled(`${label} (one per line)`, control, true);
  }

  function cards<T extends object>(title: string, items: T[], blank: () => T, body: (item: T) => HTMLElement[], heading: (item: T) => string): HTMLElement {
    const section = h("section", { class: "cards" });
    const draw = () => {
      section.replaceChildren(
        h("h2", {}, title),
        ...items.map((item, i) =>
          h("details", { class: "card", open: heading(item) === "" },
            h("summary", {}, heading(item) || `New entry`),
            h("div", { class: "grid" }, ...body(item)),
            h("button", { type: "button", class: "link danger", onclick: () => {
              items.splice(i, 1);
              persist();
              draw();
            } }, "Remove"))),
        h("button", { type: "button", class: "link", onclick: () => {
          items.push(blank());
          persist();
          draw();
        } }, `Add ${title.toLowerCase()} entry`),
      );
    };
    draw();
    return section;
  }

  function say(text: string, kind: "" | "busy" | "error" = ""): void {
    status.textContent = text;
    status.className = `status ${kind}`.trim();
  }

  /** Has the user's model read the stored resume into a profile. */
  async function readResume(): Promise<void> {
    const ai = await store.ai();
    const resume = await store.resume();
    if (!ai || !resume) return;
    say(`Sending your resume to ${PROVIDERS[ai.provider].label} to read it. This can take a minute…`, "busy");
    try {
      profile = await parseResume(ai, { name: resume.name, base64: resume.base64 });
      await store.saveProfile(profile);
      say("");
      onChange();
    } catch (err) {
      say(errorMessage(err), "error");
    }
    await draw();
  }

  async function upload(file: File): Promise<void> {
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      say("Choose a PDF. Other formats aren't supported yet.", "error");
      return;
    }
    if (file.size > MAX_RESUME_BYTES) {
      say("That file is over 5 MB. Choose a smaller PDF.", "error");
      return;
    }
    // The file is kept whatever happens next, so it can be attached to forms.
    await store.saveResume({ name: file.name, type: "application/pdf", base64: await toBase64(file) });
    say("");
    if (await store.ai()) await readResume();
    else await draw();
  }

  async function draw(): Promise<void> {
    const resume = await store.resume();
    const picker = h("input", { type: "file", accept: "application/pdf,.pdf", hidden: true });
    picker.addEventListener("change", () => {
      const file = picker.files?.[0];
      if (file) void upload(file);
    });
    const choose = h("button", { type: "button", class: resume || profile ? "" : "primary", onclick: () => picker.click() },
      resume ? "Replace resume" : "Choose your resume (PDF)");

    const hasKey = (await store.ai()) !== null;
    const top = h("div", { class: "resume-bar" },
      resume ? h("span", { class: "file-name" }, resume.name) : null, choose,
      resume && hasKey && profile ? h("button", { type: "button", title: "Replaces the profile below with a fresh reading of the file", onclick: () => void readResume() }, "Read it again") : null,
      picker, saved);

    if (!profile) {
      setChildren(root,
        h("p", { class: "lede" }, "Add your resume as a PDF. It stays in this browser, ready to attach to applications."),
        top, status,
        resume && hasKey ? h("button", { type: "button", class: "primary", onclick: () => void readResume() }, "Read my resume into a profile") : null,
        resume && !hasKey
          ? h("div", { class: "tip" },
              h("p", {}, "Saved. Reading a resume into a profile takes a language model, so that needs your own AI key. You can also type the profile in."),
              h("button", { type: "button", class: "link", onclick: () => goTo("settings") }, "Add an AI key"))
          : null,
        h("button", { type: "button", class: "link", onclick: () => {
          profile = emptyProfile();
          void store.saveProfile(profile).then(draw).then(onChange);
        } }, "Fill in the profile by hand"),
      );
      return;
    }

    const p = profile;
    setChildren(root,
      top, status,
      h("section", {}, h("h2", {}, "Contact"),
        h("div", { class: "grid" },
          text(p.contact, "firstName", "First name"), text(p.contact, "lastName", "Last name"),
          text(p.contact, "email", "Email"), text(p.contact, "phone", "Phone"),
          text(p.contact, "addressLine", "Street address"), text(p.contact, "city", "City"),
          text(p.contact, "state", "State or region"), text(p.contact, "postalCode", "Postal code"),
          text(p.contact, "country", "Country"))),
      h("section", {}, h("h2", {}, "Links"),
        h("div", { class: "grid" },
          text(p.links, "linkedin", "LinkedIn"), text(p.links, "github", "GitHub"), text(p.links, "portfolio", "Website or portfolio"),
          list("Other links", () => p.links.other, (v) => (p.links.other = v)))),
      h("section", {}, h("h2", {}, "About"),
        h("div", { class: "grid" }, text(p, "headline", "Current title"), text(p, "summary", "Summary", true))),
      cards("Work", p.work,
        () => ({ company: "", title: "", location: "", startDate: "", endDate: "", current: false, description: "" }),
        (w) => {
          const current = h("input", { type: "checkbox", checked: w.current });
          current.addEventListener("change", () => {
            w.current = current.checked;
            persist();
          });
          return [
            text(w, "company", "Company"), text(w, "title", "Title"), text(w, "location", "Location"),
            text(w, "startDate", "Start (YYYY-MM)"), text(w, "endDate", "End (YYYY-MM)"),
            h("label", { class: "field check" }, current, " I work here now"),
            text(w, "description", "What you did", true),
          ];
        },
        (w) => [w.title, w.company].filter(Boolean).join(", ")),
      cards("Education", p.education,
        () => ({ school: "", degree: "", field: "", startDate: "", endDate: "", gpa: "" }),
        (e) => [
          text(e, "school", "School"), text(e, "degree", "Degree"), text(e, "field", "Field of study"),
          text(e, "startDate", "Start (YYYY-MM)"), text(e, "endDate", "End (YYYY-MM)"), text(e, "gpa", "GPA"),
        ],
        (e) => [e.degree, e.school].filter(Boolean).join(", ")),
      h("section", {}, h("h2", {}, "Skills and more"),
        h("div", { class: "grid" },
          list("Skills", () => p.skills, (v) => (p.skills = v)),
          list("Certifications", () => p.certifications, (v) => (p.certifications = v)),
          list("Languages", () => p.languages, (v) => (p.languages = v)))),
    );
  }

  // A key added on the Settings tab changes what this tab offers.
  root.addEventListener("fillmore:show", () => void draw());
  void store.profile().then((stored) => {
    profile = stored;
    return draw();
  });
  return root;
}
