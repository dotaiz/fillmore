// End-to-end check in a real Chromium with a throwaway profile: loads the
// built extension and drives the side panel through a whole first use, from
// finding jobs with no AI key to filling a React + react-select form that
// sits in a cross-origin iframe.
//
// Nothing here touches the internet. Every outside address the extension asks
// for is answered by this script: the job feeds from small fixtures, and the
// two AI providers by a scripted stand-in that sometimes misbehaves on
// purpose, to show the extension's rules hold regardless. So this exercises
// everything except the models themselves.
//
//   npm run test:e2e            (first: npx playwright install chromium)
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const extensionDir = path.join(root, "dist/extension");
const tmp = path.join(here, ".tmp");
const headed = process.argv.includes("--headed");

const PROFILE = {
  contact: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com", phone: "+44 20 7946 0000", addressLine: "", city: "London", state: "", postalCode: "", country: "United Kingdom" },
  links: { linkedin: "https://www.linkedin.com/in/ada-example", github: "", portfolio: "", other: [] },
  headline: "Staff Engineer",
  summary: "",
  work: [{ company: "Analytical Engines Ltd", title: "Staff Engineer", location: "London", startDate: "2017-03", endDate: "", current: true, description: "Led the ordering platform." }],
  education: [{ school: "University of London", degree: "MSc", field: "Mathematics", startDate: "", endDate: "2016", gpa: "" }],
  skills: ["PostgreSQL", "Kubernetes"],
  certifications: [],
  languages: [],
};

const PDF_BYTES = "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
const ESSAY = "I have spent nine years building ordering systems, and Example Co's work for independent bakeries is the kind of problem I like most.";

/** Stands in for the model. Some answers break the rules on purpose. */
function scriptedMapping(field) {
  const base = { fieldId: field.id, action: "fill", values: [], source: "profile", answerKey: "", confidence: "high", note: "" };
  const fill = (...values) => ({ ...base, values });
  switch (field.label) {
    case "First Name": return fill("Ada");
    case "Last Name": return fill("Lovelace");
    case "Email": return fill("ada@example.com");
    case "Phone": return fill("+44 20 7946 0000");
    case "Country": return fill("United Kingdom");
    case "Location (City)": return fill("London");
    case "Resume/CV": return { ...base, action: "upload_resume" };
    case "Cover Letter": return { ...base, action: "skip" };
    case "LinkedIn Profile": return fill("https://www.linkedin.com/in/ada-example");
    case "Years of professional experience": return { ...fill("9"), confidence: "medium", note: "2017 to now." };
    case "Are you legally authorized to work in the United Kingdom?":
      return { ...fill("Yes"), source: "saved_answer", answerKey: "work_authorization" };
    // Rule-breaking: a sponsorship answer worked out from the resume.
    case "Will you now or in the future require visa sponsorship?": return fill("No");
    case "Why do you want to work at Example Co?": return { ...fill(ESSAY), source: "drafted", confidence: "medium" };
    // Not the option's exact text: "Master's" has to resolve to "Master's Degree".
    case "Highest degree": return fill("Master's");
    case "Have you worked at Example Co before?": return { ...base, action: "ask_user", note: "Your resume doesn't say." };
    case "Which of these have you used in production?": return fill("PostgreSQL", "Kubernetes");
    // Rule-breaking: ticking a consent box.
    case "I agree to the privacy policy": return fill("true");
    // Rule-breaking: passing off a guess as the saved work-authorization answer.
    case "Gender": return { ...fill("Female"), source: "saved_answer", answerKey: "work_authorization" };
    default: return { ...base, action: "skip" };
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (n) => new Date(Date.now() - n * DAY_MS).toISOString();
const INJECTION = '<img src=x onerror="document.title=\'pwned\'">';

// Job feeds, in the shapes the real ones send.
const FEEDS = {
  "remoteok.com": [
    { legal: "API Terms of Service…" },
    { id: "101", date: daysAgo(2), company: "Loaf Systems", position: "Staff Backend Engineer", location: "Worldwide", url: "https://remoteok.com/remote-jobs/101", description: "<p>Own our ordering APIs. We run <b>PostgreSQL</b>.</p><script>document.title='pwned'</script>" },
    { id: "102", date: daysAgo(4), company: "Crumb Inc", position: "Engineering Manager", location: "Worldwide", url: "https://remoteok.com/remote-jobs/102", description: "Lead a team of eight." },
    { id: "103", date: daysAgo(1), company: "Crumb Inc", position: "Account Executive", location: "Worldwide", url: "https://remoteok.com/remote-jobs/103", description: "Sell to bakeries." },
    { id: "104", date: daysAgo(1), company: "Shady", position: "Principal Engineer", location: "Worldwide", url: "javascript:alert(1)", description: "A listing with a link that is not https." },
  ],
  "jobicy.com": { jobs: [
    { id: 201, url: "https://jobicy.com/jobs/201-data-engineer", jobTitle: "Data Engineer", companyName: "Proof Analytics", jobGeo: "Anywhere", pubDate: daysAgo(3), jobDescription: "<p>Pipelines on PostgreSQL and Kubernetes.</p>" },
    { id: 202, url: "https://jobicy.com/jobs/202-junior-engineer-intern", jobTitle: "Junior Engineer Intern", companyName: "Proof Analytics", jobGeo: "Anywhere", pubDate: daysAgo(3), jobDescription: "<p>Learn on the job.</p>" },
  ] },
  "www.arbeitnow.com": { data: [
    { slug: "werkstudent-marketing-berlin-1", company_name: "Zirkla GmbH", title: "Werkstudent Marketing (m/w/d)", description: "<p>Deine Mission.</p>", remote: false, url: "https://www.arbeitnow.com/jobs/companies/zirkla-gmbh/werkstudent-marketing-berlin-1", location: "Berlin", created_at: Math.floor((Date.now() - 2 * DAY_MS) / 1000) },
  ] },
  "boards-api.greenhouse.io": { jobs: [
    { id: 301, title: "Platform Engineer", company_name: "Example Co", absolute_url: "https://job-boards.greenhouse.io/exampleco/jobs/301", location: { name: "Remote" }, first_published: daysAgo(5), content: "&lt;p&gt;Keep the ovens online.&lt;/p&gt;" },
  ] },
};

/** Stands in for the model when ranking. One reason carries markup, and one rank is for a job never sent. */
function scriptedRanks(jobs) {
  const score = (title) => (title === "Data Engineer" ? 91 : title === "Staff Backend Engineer" ? 78 : 40);
  return [
    ...jobs.map((j) => ({ jobId: j.id, reason: j.title === "Data Engineer" ? `Your PostgreSQL and Kubernetes work is what this team runs on. ${INJECTION}` : `Scripted reason for ${j.title}.`, score: score(j.title) })),
    { jobId: "remoteok:999", reason: "A job that was never sent.", score: 100 },
  ];
}

// Every request the extension makes to an AI provider, as the stand-in saw it.
const ai = [];
const VALID_KEYS = { "api.anthropic.com": "sk-ant-e2e-valid-key-AAAA", "api.openai.com": "sk-openai-e2e-valid-key-BBBB" };

/** Works out the reply to a structured-output request from the name of its top-level property. */
function scriptedOutput(kind, userText) {
  if (kind === "contact") return PROFILE;
  const payload = JSON.parse(userText.split("\n\n<page_text>")[0]);
  if (kind === "ranks") return { ranks: scriptedRanks(payload.jobs) };
  return {
    mappings: [
      ...payload.fields.map(scriptedMapping),
      // Rule-breaking: a mapping for a field that does not exist.
      { fieldId: "9:f99", action: "fill", values: ["x"], source: "profile", answerKey: "", confidence: "high", note: "" },
    ],
  };
}

// A stand-in for Adzuna, the one job source that is sent the search.
const ADZUNA = {
  appId: "e2eid01",
  appKey: "adzuna-e2e-key-ZZZZ",
  reply: { results: [
    { id: "501", title: "Senior <strong>Data</strong> Analyst", description: "Build dashboards for the <strong>analytics</strong> team.", created: new Date(Date.now() - 2 * 86400000).toISOString(), redirect_url: "https://www.adzuna.com/land/ad/501", company: { display_name: "Lone Star Foods" }, location: { display_name: "Dallas, Dallas County", area: ["US", "Texas", "Dallas County", "Dallas"] }, salary_min: 90000, salary_max: 110000, salary_is_predicted: "0" },
    { id: "502", title: "Forklift Operator", description: "Warehouse role.", created: new Date().toISOString(), redirect_url: "https://www.adzuna.com/land/ad/502", company: { display_name: "Depot" }, location: { display_name: "Dallas, Dallas County", area: ["US", "Texas", "Dallas County", "Dallas"] } },
    { id: "503", title: "Data Analyst", description: "x", redirect_url: "javascript:alert(1)", location: { display_name: "Dallas" } },
  ] },
};

async function answerAi(route) {
  const request = route.request();
  const url = new URL(request.url());
  const headers = request.headers();
  const body = request.postDataJSON();
  const key = (headers.authorization ?? "").replace(/^Bearer /, "") || headers["x-api-key"] || "";
  const json = (status, data) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
  const anthropic = url.host === "api.anthropic.com";

  if (key !== VALID_KEYS[url.host]) {
    ai.push({ host: url.host, path: url.pathname, kind: "rejected" });
    return json(401, anthropic ? { type: "error", error: { type: "authentication_error", message: "invalid key" } } : { error: { message: "Incorrect API key provided." } });
  }
  if (url.pathname === "/v1/models") {
    ai.push({ host: url.host, path: url.pathname, kind: "models" });
    return json(200, anthropic
      ? { data: [{ id: "claude-opus-5-6", type: "model", display_name: "Claude Opus 5.6", created_at: "2026-01-01T00:00:00Z" }], has_more: false, first_id: "claude-opus-5-6", last_id: "claude-opus-5-6" }
      : { object: "list", data: [{ id: "gpt-6.3-astra", object: "model", created: 5, owned_by: "openai" }, { id: "text-embedding-3", object: "model", created: 9, owned_by: "openai" }] });
  }

  const schema = anthropic ? body.output_config.format.schema : body.response_format.json_schema.schema;
  const kind = Object.keys(schema.properties)[0];
  const parts = body.messages.at(-1).content;
  const userText = parts.filter((p) => p.type === "text").map((p) => p.text).join("");
  ai.push({ host: url.host, path: url.pathname, kind, body, userText, headers });
  const output = JSON.stringify(scriptedOutput(kind, userText));
  if (anthropic && url.pathname === "/v1/messages") {
    return json(200, { id: "msg_e2e", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: output }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
  }
  if (!anthropic && url.pathname === "/v1/chat/completions") {
    return json(200, { id: "chatcmpl_e2e", object: "chat.completion", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: output, refusal: null } }] });
  }
  return json(404, {});
}

function listen(server, host) {
  return new Promise((resolve) => server.listen(0, host, () => resolve(server.address().port)));
}

function staticServer(files) {
  return http.createServer((req, res) => {
    const file = files[new URL(req.url, "http://x").pathname];
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": file.type }).end(file.body);
  });
}

const steps = [];
async function step(name, fn) {
  try {
    await fn();
    steps.push(`  ok    ${name}`);
  } catch (err) {
    steps.push(`  FAIL  ${name}\n        ${String(err.message).split("\n").join("\n        ")}`);
    throw err;
  }
}

const servers = [];
let context;
let userDataDir;
let failed = false;
try {
  await mkdir(tmp, { recursive: true });
  await esbuild.build({
    entryPoints: [path.join(here, "fixture/form.jsx")],
    outfile: path.join(tmp, "form.js"),
    bundle: true,
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });

  // The page and the form are on different origins (127.0.0.1 and localhost).
  const formServer = staticServer({
    "/form.html": { type: "text/html", body: await readFile(path.join(here, "fixture/form.html")) },
    "/form.js": { type: "text/javascript", body: await readFile(path.join(tmp, "form.js")) },
  });
  servers.push(formServer);
  const formPort = await listen(formServer, "localhost");
  const hostHtml = (await readFile(path.join(here, "fixture/host.html"), "utf8")).replace("__FORM_ORIGIN__", `http://localhost:${formPort}`);
  const hostServer = staticServer({ "/job.html": { type: "text/html", body: hostHtml } });
  servers.push(hostServer);
  const hostPort = await listen(hostServer, "127.0.0.1");
  const jobUrl = `http://127.0.0.1:${hostPort}/job.html`;

  // A fresh, empty browser profile, deleted afterwards. Not anyone's own browser.
  userDataDir = await mkdtemp(path.join(os.tmpdir(), "fillmore-e2e-"));
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: !headed,
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      // The browser cannot look up any outside name, so a request this script
      // fails to answer goes nowhere instead of to the real site.
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
    ],
  });

  // Answer every outside address the extension asks for, and keep a list.
  const outside = [];
  await context.route(/^https:\/\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    // A tab the user opened on a job site is that site's business, not the extension's.
    if (!(request.frame()?.url() ?? "").startsWith("chrome-extension://")) return route.abort();
    outside.push(url);
    if (url.host in VALID_KEYS) return answerAi(route);
    if (url.host === "api.adzuna.com") {
      const ok = url.searchParams.get("app_id") === ADZUNA.appId && url.searchParams.get("app_key") === ADZUNA.appKey && url.pathname === "/v1/api/jobs/us/search/1";
      return route.fulfill({ status: ok ? 200 : 401, contentType: "application/json", body: JSON.stringify(ok ? ADZUNA.reply : { exception: "AUTH_FAIL" }) });
    }
    const boardKnown = url.host !== "boards-api.greenhouse.io" || url.pathname === "/v1/boards/exampleco/jobs";
    if (url.host in FEEDS && boardKnown) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FEEDS[url.host]) });
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });

  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const extensionId = new URL(worker.url()).host;

  const job = await context.newPage();
  await job.goto(jobUrl);
  const form = job.frameLocator("#board");
  await form.locator("#first_name").waitFor();
  const formState = async () => JSON.parse(await form.locator("#state").textContent());

  const tabId = await worker.evaluate(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url)?.id, jobUrl);
  assert.ok(tabId, "found the job page's tab");

  const panel = await context.newPage();
  const panelErrors = [];
  panel.on("pageerror", (e) => panelErrors.push(e.message));
  panel.on("console", (m) => m.type() === "error" && panelErrors.push(m.text()));
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tabId=${tabId}`);
  const tab = (name) => panel.getByRole("tab", { name }).click();
  const stored = (key) => panel.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);
  // Jobs and Apply each have a summary line; this is the one on the open tab.
  const summary = () => panel.locator(".view:not([hidden]) .summary");
  const jobTitles = () => panel.locator(".job .job-title").allTextContents();
  const findJobs = async () => {
    await panel.getByRole("button", { name: "Find jobs" }).click();
    await summary().waitFor();
    await panel.locator(".status.busy").waitFor({ state: "detached" });
  };
  const screenshot = async (name) => {
    if (!process.env.FILLMORE_E2E_SCREENSHOTS) return;
    await panel.setViewportSize({ width: 400, height: 900 });
    await panel.screenshot({ path: path.join(tmp, `${name}.png`), fullPage: true });
  };

  // ------------------------------------------------------------ without a key

  await step("first run: opens on Jobs with a welcome, and has asked the internet for nothing", async () => {
    await panel.getByRole("heading", { name: "Welcome" }).waitFor();
    assert.equal(await panel.getByRole("tab", { name: "Jobs" }).getAttribute("aria-selected"), "true");
    assert.deepEqual(outside, []);
    await screenshot("1-welcome");
  });

  await step("jobs without a key: finds listings by keyword and filters them in the browser", async () => {
    await panel.getByLabel("Job titles or keywords").fill("engineer");
    await findJobs();
    assert.deepEqual(await jobTitles(), ["Staff Backend Engineer", "Data Engineer", "Junior Engineer Intern", "Engineering Manager"]);
    assert.equal(await summary().textContent().then((t) => t.split(" from ")[0]), "4 matches");
    assert.equal(await panel.getByRole("heading", { name: "Welcome" }).count(), 0, "welcome goes away after the first search");
    // Ranked by plain code, and saying so.
    assert.equal(await panel.locator(".score.ai").count(), 0);
    await panel.getByText("Add an AI key and Fillmore ranks them against your resume").waitFor();
    assert.equal(await panel.locator(".job", { hasText: "Staff Backend Engineer" }).locator(".job-why").textContent(), 'Title matches "engineer".');
    assert.equal(await panel.locator(".job", { hasText: "Data Engineer" }).locator(".source").textContent(), "via Jobicy");
    await screenshot("2-jobs-no-key");
  });

  await step("the search words were not sent to any job site, and no AI provider was contacted", async () => {
    assert.deepEqual(outside.map((u) => u.host).sort(), ["jobicy.com", "remoteok.com", "www.arbeitnow.com"]);
    assert.ok(outside.every((u) => !decodeURIComponent(u.href).toLowerCase().includes("engineer")));
    assert.deepEqual(ai, []);
  });

  await step("jobs: more filters narrow the list, and a hidden job stays hidden", async () => {
    await panel.getByText("More filters").click();
    await panel.getByLabel("Leave out titles or companies containing").fill("intern");
    await findJobs();
    assert.deepEqual(await jobTitles(), ["Staff Backend Engineer", "Data Engineer", "Engineering Manager"]);
    await panel.locator(".job", { hasText: "Engineering Manager" }).getByRole("button", { name: "Not for me" }).click();
    await findJobs();
    assert.deepEqual(await jobTitles(), ["Staff Backend Engineer", "Data Engineer"]);
    assert.equal(outside.length, 3, "listings came from the cache, not a second download");
  });

  await step("jobs: a company's own board can be added and its jobs appear", async () => {
    await panel.getByPlaceholder("Company name").fill("Example Co");
    await panel.getByRole("button", { name: "Add", exact: true }).click();
    await panel.getByText("Watching Example Co (Greenhouse).").waitFor();
    await findJobs();
    assert.deepEqual(await jobTitles(), ["Staff Backend Engineer", "Data Engineer", "Platform Engineer"]);
    assert.equal(await panel.locator(".job", { hasText: "Platform Engineer" }).locator(".source").textContent(), "via Example Co");
    await panel.getByPlaceholder("Company name").fill("Nobody Inc");
    await panel.getByRole("button", { name: "Add", exact: true }).click();
    await panel.getByText('No public board found for "Nobody Inc"').waitFor();
  });

  await step("jobs: a listing opens its original posting in a new tab", async () => {
    const posting = "https://jobicy.com/jobs/201-data-engineer";
    const [opened] = await Promise.all([
      context.waitForEvent("page"),
      panel.locator(".job", { hasText: "Data Engineer" }).getByRole("button", { name: "Open job" }).click(),
    ]);
    // The posting cannot load here (no outside access), so ask the browser where the tab was sent.
    const urls = await worker.evaluate(async () => (await chrome.tabs.query({})).map((t) => t.pendingUrl || t.url));
    assert.ok(urls.includes(posting), `a tab was opened on the posting (tabs: ${urls.join(", ")})`);
    await opened.close();
    await panel.bringToFront();
  });

  await step("apply and profile without a key: say what a key adds, and send nothing", async () => {
    await tab("Apply");
    await panel.getByRole("button", { name: "Suggest answers for this page" }).click();
    await panel.getByText("Working out your answers to a form's questions takes a language model").waitFor();

    await tab("Profile");
    const pdf = path.join(tmp, "Ada-Lovelace-Resume.pdf");
    await writeFile(pdf, PDF_BYTES);
    await panel.locator('input[type="file"]').setInputFiles(pdf);
    await panel.getByText("Saved. Reading a resume into a profile takes a language model").waitFor();
    assert.equal((await stored("resume")).name, "Ada-Lovelace-Resume.pdf");
    assert.deepEqual(ai, []);
  });

  await step("jobs with an unread resume and nothing typed: says the resume has not been read, and offers both ways on", async () => {
    await tab("Jobs");
    const before = await panel.getByLabel("Job titles or keywords").inputValue();
    await panel.getByLabel("Job titles or keywords").fill("");
    await findJobs();
    await panel.getByText("Your resume is saved but has not been read").waitFor();
    await panel.getByRole("button", { name: "Enter title and skills" }).waitFor();
    assert.equal(await panel.locator(".basis").count(), 0);
    await panel.getByLabel("Job titles or keywords").fill(before);
    await findJobs();
  });

  // --------------------------------------------------------------- with a key

  await step("settings: a wrong key is refused and not saved; a good key is checked, saved and never shown", async () => {
    await tab("Settings");
    await panel.getByLabel("API key").fill("sk-ant-wrong");
    await panel.getByRole("button", { name: "Save and check key" }).click();
    await panel.getByText("Anthropic (Claude) rejected the key. Check it in Settings.").waitFor();
    assert.equal(await stored("ai"), undefined);

    await panel.getByLabel("API key").fill(VALID_KEYS["api.anthropic.com"]);
    await panel.getByRole("button", { name: "Save and check key" }).click();
    await panel.getByText("Key works. Using claude-opus-5-6.").waitFor();
    assert.deepEqual(await stored("ai"), { provider: "anthropic", apiKey: VALID_KEYS["api.anthropic.com"], model: "claude-opus-5-6" });
    assert.equal(await panel.getByLabel("API key").inputValue(), "");
    assert.equal(await panel.getByLabel("API key").getAttribute("placeholder"), "Saved, ends in AAAA");
    assert.ok(!(await panel.content()).includes(VALID_KEYS["api.anthropic.com"]), "the key is nowhere in the page");
    await screenshot("3-settings");
  });

  await step("profile: reads the stored resume with the user's model and shows it for editing", async () => {
    await tab("Profile");
    await panel.getByRole("button", { name: "Read my resume into a profile" }).click();
    await panel.getByLabel("First name", { exact: true }).waitFor();
    assert.equal(await panel.getByLabel("First name", { exact: true }).inputValue(), "Ada");
    const call = ai.find((c) => c.kind === "contact");
    assert.equal(call.host, "api.anthropic.com");
    assert.equal(call.body.model, "claude-opus-5-6");
    const [document] = call.body.messages[0].content;
    assert.equal(document.type, "document");
    assert.equal(Buffer.from(document.source.data, "base64").toString(), PDF_BYTES, "the PDF arrived intact");
    // An edit is kept.
    await panel.getByLabel("City", { exact: true }).fill("Greater London");
    await panel.getByText("Saved", { exact: true }).waitFor();
  });

  await step("answers: saves a work-authorization answer", async () => {
    await tab("Answers");
    await panel.getByLabel("Are you legally authorized to work").fill("Yes");
    await panel.waitForTimeout(600);
  });

  await step("jobs with a key: the model ranks the matches against the profile, and says why", async () => {
    await tab("Jobs");
    await findJobs();
    await panel.locator(".score.ai").first().waitFor();
    assert.deepEqual(await jobTitles(), ["Data Engineer", "Staff Backend Engineer", "Platform Engineer"]);
    assert.deepEqual(await panel.locator(".score.ai").allTextContents(), ["91", "78", "40"]);
    assert.equal(await panel.getByText("Add an AI key and Fillmore ranks them").count(), 0);
    await screenshot("4-jobs-with-key");
  });

  await step("ranking sent skills and titles but nothing that identifies the user", async () => {
    const call = ai.findLast((c) => c.kind === "ranks");
    assert.deepEqual(JSON.parse(call.userText).jobs.map((j) => j.id).sort(), ["greenhouse:exampleco:301", "jobicy:201", "remoteok:101"]);
    assert.match(call.userText, /Kubernetes/);
    assert.match(call.userText, /Staff Engineer/);
    for (const secret of ["Ada", "Lovelace", "ada@example.com", "7946", "linkedin", "London", "Analytical Engines", "legally authorized"]) {
      assert.ok(!call.userText.includes(secret), `ranking request does not contain "${secret}"`);
    }
  });

  await step("text from a listing or from the model is shown as text, never run", async () => {
    const why = panel.locator(".job", { hasText: "Data Engineer" }).locator(".job-why");
    assert.match(await why.textContent(), /<img src=x onerror=/, "the markup is visible as characters");
    assert.equal(await panel.locator(".job img, .job script").count(), 0);
    assert.equal(await panel.title(), "Fillmore");
    assert.ok(!(await jobTitles()).includes("Principal Engineer"), "the listing with a javascript: link was dropped");
    assert.equal(await panel.getByText("A job that was never sent.").count(), 0);
  });

  await step("a search already ranked is not sent to the model again", async () => {
    const before = ai.filter((c) => c.kind === "ranks").length;
    await findJobs();
    assert.equal(ai.filter((c) => c.kind === "ranks").length, before);
    assert.equal(await panel.locator(".score.ai").count(), 3);
  });

  await step("apply: suggests answers and writes nothing to the page yet", async () => {
    await tab("Apply");
    await panel.getByRole("button", { name: "Suggest answers for this page" }).click();
    await summary().waitFor({ timeout: 60_000 });
    assert.equal(await summary().textContent(), "13 suggestions · 4 need you · 1 left alone");
    const state = await formState();
    assert.deepEqual(Object.keys(state).filter((k) => k !== "submitted" && state[k] !== "" && state[k] != null && !(Array.isArray(state[k]) && state[k].length === 0)), []);
    assert.equal(await form.locator("[data-fillmore-mark]").count(), 0);
    assert.equal(await form.locator('[role="listbox"]').count(), 0, "no dropdown left open by the scan");
    await screenshot("5-apply-suggestions");
  });

  await step("the model received the fields, the edited profile and only answered questions", async () => {
    const call = ai.find((c) => c.kind === "mappings");
    const request = JSON.parse(call.userText.split("\n\n<page_text>")[0]);
    assert.equal(request.fields.length, 18);
    assert.ok(request.fields.every((f) => /^\d+:f\d+$/.test(f.id)));
    assert.equal(request.profile.contact.city, "Greater London");
    assert.deepEqual(request.answers.map((a) => a.key), ["work_authorization"]);
    assert.match(call.userText, /independent bakeries/);
    assert.equal(request.page.title, "Staff Engineer at Example Co");
    const byLabel = Object.fromEntries(request.fields.map((f) => [f.label, f]));
    assert.deepEqual(byLabel["Gender"].options, ["Male", "Female", "Decline To Self Identify"]);
    assert.equal(byLabel["Country"].optionsComplete, false);
    assert.equal(byLabel["Country"].optionCount, 76);
    assert.equal(byLabel["Resume/CV"].type, "file");
    assert.equal(byLabel["Resume/CV"].required, true);
  });

  await step("the user unticks one suggestion, edits another, and only then is the page filled", async () => {
    const proposal = (label) => panel.locator(".row.proposal", { hasText: label });
    await proposal("LinkedIn Profile").getByRole("checkbox").uncheck();
    await proposal("Years of professional experience").locator('input[type="text"]').fill("10");
    assert.equal(await proposal("Why do you want to work at Example Co?").locator(".badge").textContent(), "Check this");
    assert.equal(await proposal("Resume/CV").locator(".row-value").textContent(), "Attach Ada-Lovelace-Resume.pdf");
    assert.equal(await proposal("Highest degree").locator("select").inputValue(), "Master's Degree", "a near-match from the model is shown as the option it resolves to");
    await panel.getByRole("button", { name: "Fill the ticked answers" }).click();
    await panel.locator(".group.filled").waitFor({ timeout: 60_000 });

    const state = await formState();
    assert.equal(state.first_name, "Ada");
    assert.equal(state.last_name, "Lovelace");
    assert.equal(state.email, "ada@example.com");
    assert.equal(state.phone, "+44 20 7946 0000");
    assert.equal(state.country, "United Kingdom", "picked from a 76-entry react-select by searching");
    assert.equal(state.location, "London, England, United Kingdom", "picked from an async react-select");
    assert.equal(state.linkedin, undefined, "the unticked suggestion was not filled");
    assert.equal(state.years, "10", "the edited answer was used");
    assert.equal(state.authorized, "Yes");
    assert.equal(state.why, ESSAY);
    assert.equal(state.degree, "ms");
    assert.deepEqual([...state.tools].sort(), ["Kubernetes", "PostgreSQL"]);
    assert.deepEqual(state.resume, { name: "Ada-Lovelace-Resume.pdf", size: PDF_BYTES.length, type: "application/pdf" }, "the stored PDF arrived byte for byte in size");
  });

  await step("the rules held against the misbehaving model, and nothing was submitted", async () => {
    const state = await formState();
    assert.equal(state.sponsorship, undefined, "sponsorship not answered from the resume");
    assert.equal(state.consent, undefined, "consent box not ticked");
    assert.equal(state.gender, undefined, "gender not answered by citing an unrelated saved answer");
    assert.equal(state.worked_before, undefined);
    assert.equal(state.cover_letter, undefined);
    assert.equal(state.submitted, false);
    assert.equal(await form.locator('[role="listbox"]').count(), 0, "no dropdown left open");
  });

  await step("the panel reports what was filled, what to check and what needs the user", async () => {
    assert.equal(await summary().textContent(), "12 filled (1 to check) · 4 need you · 2 left alone");
    const asks = await panel.locator(".group.ask .row-label").allTextContents();
    assert.deepEqual(asks.map((t) => t.replace(/ required$/, "")), [
      "Will you now or in the future require visa sponsorship?",
      "Have you worked at Example Co before?",
      "I agree to the privacy policy",
      "Gender",
    ]);
    assert.deepEqual(await panel.locator(".group.review .row-label").allTextContents(), ["Why do you want to work at Example Co?"]);
    assert.match(await panel.locator(".group.ask").textContent(), /only answers sponsorship questions from your saved answers/);
    // No guess is pre-selected for a sensitive question, and an agreement cannot be saved.
    assert.equal(await panel.locator(".group.ask .row", { hasText: "Gender" }).locator("select").inputValue(), "");
    assert.equal(await panel.locator(".group.ask .row", { hasText: "visa sponsorship" }).locator("select").inputValue(), "");
    assert.equal(await panel.locator(".group.ask .row", { hasText: "privacy policy" }).getByLabel("Remember this answer").count(), 0);
    await screenshot("6-apply-filled");
  });

  await step("fields are outlined on the page by outcome", async () => {
    assert.equal(await form.locator("#first_name").getAttribute("data-fillmore-mark"), "filled");
    assert.equal(await form.locator("#why").getAttribute("data-fillmore-mark"), "review");
    assert.equal(await form.locator('[data-fillmore-mark="ask"]').count(), 4);
  });

  await step("answering in the panel fills the page and can be remembered", async () => {
    const row = panel.locator(".group.ask .row", { hasText: "Gender" });
    await row.locator("select").selectOption("Decline To Self Identify");
    await row.getByLabel("Remember this answer").check();
    await row.getByRole("button", { name: "Fill" }).click();
    await panel.locator(".group.filled .row", { hasText: "Gender" }).waitFor();
    assert.equal((await formState()).gender, "Decline To Self Identify");
    const answers = await stored("answers");
    assert.deepEqual(answers.find((a) => a.key === "custom_gender"), { key: "custom_gender", question: "Gender", answer: "Decline To Self Identify" });
  });

  await step("a second pass leaves filled fields alone and asks the model only about the rest", async () => {
    await panel.getByRole("button", { name: "Suggest answers for this page" }).click();
    await summary().waitFor({ timeout: 60_000 });
    const second = JSON.parse(ai.findLast((c) => c.kind === "mappings").userText.split("\n\n<page_text>")[0]);
    assert.deepEqual(second.fields.map((f) => f.label).sort(), [
      "Cover Letter",
      "Have you worked at Example Co before?",
      "I agree to the privacy policy",
      "LinkedIn Profile",
      "Will you now or in the future require visa sponsorship?",
    ]);
    const state = await formState();
    assert.equal(state.first_name, "Ada");
    assert.equal(state.country, "United Kingdom");
    assert.equal(state.linkedin, undefined, "still only a suggestion");
    assert.equal(state.submitted, false);
  });

  // ------------------------------------------------------- the other provider

  await step("settings: switching to OpenAI checks and saves that key instead", async () => {
    await tab("Settings");
    await panel.getByLabel("Provider").selectOption("openai");
    assert.equal(await panel.getByLabel("API key").getAttribute("placeholder"), "Paste your key");
    await panel.getByLabel("API key").fill(VALID_KEYS["api.openai.com"]);
    await panel.getByRole("button", { name: "Save and check key" }).click();
    await panel.getByText("Key works. Using gpt-6.3-astra.").waitFor();
    assert.deepEqual(await stored("ai"), { provider: "openai", apiKey: VALID_KEYS["api.openai.com"], model: "gpt-6.3-astra" });
  });

  await step("jobs: the same search is ranked through OpenAI with a strict schema", async () => {
    await tab("Jobs");
    await findJobs();
    await panel.locator(".score.ai").first().waitFor();
    const call = ai.findLast((c) => c.kind === "ranks");
    assert.equal(call.host, "api.openai.com");
    assert.equal(call.path, "/v1/chat/completions");
    assert.equal(call.headers.authorization, `Bearer ${VALID_KEYS["api.openai.com"]}`);
    assert.equal(call.body.model, "gpt-6.3-astra");
    assert.equal(call.body.response_format.json_schema.strict, true);
    assert.deepEqual(await jobTitles(), ["Data Engineer", "Staff Backend Engineer", "Platform Engineer"]);
  });

  // ------------------------------------------------------- local job search

  await step("local search: off until an Adzuna key is added; a wrong key is refused and not saved", async () => {
    assert.equal(outside.filter((u) => u.host === "api.adzuna.com").length, 0, "nothing was sent to Adzuna before a key was added");
    await tab("Settings");
    await panel.getByLabel("Adzuna App ID").fill(ADZUNA.appId);
    await panel.getByLabel("Adzuna App key").fill("wrong");
    await panel.getByRole("button", { name: "Save and check Adzuna key" }).click();
    await panel.getByText("Adzuna did not accept that App ID and key.").waitFor();
    assert.equal(await stored("adzuna"), undefined);
    await panel.getByLabel("Adzuna App key").fill(ADZUNA.appKey);
    await panel.getByRole("button", { name: "Save and check Adzuna key" }).click();
    await panel.getByText("Key works. Job searches now include Adzuna.").waitFor();
    assert.deepEqual(await stored("adzuna"), { appId: ADZUNA.appId, appKey: ADZUNA.appKey, country: "us" });
    assert.ok(!(await panel.content()).includes(ADZUNA.appKey), "the key is nowhere in the page");
  });

  await step("local search: a search by city brings Adzuna's jobs for that place, credited to Adzuna", async () => {
    await tab("Jobs");
    await panel.getByLabel("Job titles or keywords").fill("data analytics");
    await panel.getByLabel("Where (cities, countries or regions)").fill("Dallas, USA");
    await findJobs();
    const titles = await jobTitles();
    assert.equal(titles[0], "Senior Data Analyst", "the job in the place asked for comes first, with markup in its title removed");
    assert.ok(!titles.includes("Forklift Operator"), "Adzuna results are still filtered by the keywords here");
    const card = panel.locator(".job", { hasText: "Senior Data Analyst" });
    assert.match(await card.locator(".job-facts").textContent(), /Lone Star Foods · Dallas, Dallas County, Texas, US · 90k to 110k/);
    assert.equal(await card.locator(".source.credit").textContent(), "Adzuna");
    assert.equal(await panel.locator(".job", { hasText: "Senior Data Analyst" }).count(), 1, "the listing without an https link was dropped");

    const sent = () => outside.filter((u) => u.host === "api.adzuna.com" && u.searchParams.get("what") === "data analytics");
    const searches = sent();
    assert.equal(searches.length, 1);
    assert.equal(searches[0].searchParams.get("what"), "data analytics");
    assert.equal(searches[0].searchParams.get("where"), "Dallas");
    assert.deepEqual([...searches[0].searchParams.keys()].sort(), ["app_id", "app_key", "content-type", "distance", "max_days_old", "results_per_page", "what", "where"], "only the search, its filters and the key are sent");

    await findJobs();
    assert.equal(sent().length, 1, "the same search is not sent again");
    await screenshot("6-local-search");
  });

  await step("jobs with nothing typed: searches for the job titles in the profile, and sends Adzuna only those", async () => {
    await panel.getByLabel("Job titles or keywords").fill("");
    await panel.getByLabel("Where (cities, countries or regions)").fill("");
    await findJobs();
    assert.match(await panel.locator(".basis").textContent(), /^Matching your profile: Engineer\./);
    const titles = await jobTitles();
    assert.ok(titles.length > 0 && titles.every((t) => /engineer/i.test(t)), `only engineer titles: ${titles.join(" | ")}`);
    assert.equal(await panel.getByLabel("Job titles or keywords").inputValue(), "", "the box stays as the user left it");
    const last = outside.filter((u) => u.host === "api.adzuna.com").at(-1);
    assert.equal(last.searchParams.get("what"), "Engineer");
    assert.equal(last.searchParams.has("where"), false);
    const sent = decodeURIComponent(last.href);
    for (const secret of ["Ada", "Lovelace", "ada@example.com", "Analytical Engines", "Kubernetes"]) assert.ok(!sent.includes(secret), `Adzuna was not sent ${secret}`);
  });

  await step("jobs: looser matches stay folded away until asked for", async () => {
    await panel.getByLabel("Job titles or keywords").fill("backend engineer");
    await findJobs();
    const main = await panel.locator(".results > .job .job-title").allTextContents();
    assert.deepEqual(main, ["Staff Backend Engineer"]);
    const fold = panel.locator("details.related");
    assert.equal(await fold.getAttribute("open"), null);
    await fold.locator("summary").click();
    const related = await fold.locator(".job .job-title").allTextContents();
    assert.ok(related.length > 0 && related.every((t) => /engineer/i.test(t) && t !== "Staff Backend Engineer"), `related: ${related.join(" | ")}`);
    assert.match(await fold.locator("summary").textContent(), new RegExp(`^Show ${related.length} related jobs?$`));
    await screenshot("7-related");
  });

  // ------------------------------------------------------------------- safety

  await step("each key went only to its own provider", async () => {
    for (const call of ai.filter((c) => c.headers)) {
      const sent = JSON.stringify(call.headers) + JSON.stringify(call.body);
      const other = call.host === "api.anthropic.com" ? "api.openai.com" : "api.anthropic.com";
      assert.ok(!sent.includes(VALID_KEYS[other]), `${call.host} never saw the other provider's key`);
      assert.ok(!JSON.stringify(call.body).includes(VALID_KEYS[call.host]), "a key is only ever in a header");
    }
    const feedRequests = outside.filter((u) => !(u.host in VALID_KEYS));
    assert.ok(feedRequests.every((u) => !Object.values(VALID_KEYS).some((k) => u.href.includes(k))));
    assert.ok(outside.every((u) => u.host === "api.adzuna.com" || !u.href.includes(ADZUNA.appKey)), "the Adzuna key went only to Adzuna");
  });

  await step("the extension only ever contacted the job boards and the two providers", async () => {
    const allowed = new Set(["remoteok.com", "jobicy.com", "www.arbeitnow.com", "boards-api.greenhouse.io", "api.lever.co", "api.ashbyhq.com", "api.adzuna.com", "api.anthropic.com", "api.openai.com"]);
    const hosts = [...new Set(outside.map((u) => u.host))];
    assert.deepEqual(hosts.filter((h) => !allowed.has(h)), []);
    // The open feeds ask not to be polled: one download each for the whole session.
    for (const host of ["remoteok.com", "jobicy.com", "www.arbeitnow.com"]) {
      assert.equal(outside.filter((u) => u.host === host).length, 1, `${host} was downloaded once`);
    }
  });

  await step("a script inside a web page cannot read what Fillmore stores", async () => {
    const result = await worker.evaluate(async (id) => {
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId: id },
        func: async () => {
          try {
            return Object.keys(await chrome.storage.local.get(null));
          } catch (err) {
            return `blocked: ${err.message}`;
          }
        },
      });
      return injection.result;
    }, tabId);
    assert.match(String(result), /^blocked: /, `content scripts are denied storage (got ${JSON.stringify(result)})`);
  });

  await step("the side panel raised no script errors", async () => {
    assert.deepEqual(panelErrors.filter((e) => !/status of 40[14]/.test(e)), []);
  });

  await step("settings: delete everything empties the browser's copy", async () => {
    await tab("Settings");
    await panel.getByRole("button", { name: "Delete everything Fillmore has stored" }).click();
    await panel.getByRole("button", { name: "Click again to delete everything" }).click();
    await panel.getByRole("heading", { name: "Welcome" }).waitFor();
    assert.deepEqual(await panel.evaluate(async () => Object.keys(await chrome.storage.local.get(null))), []);
  });

  if (process.env.FILLMORE_E2E_SCREENSHOTS) {
    await job.bringToFront();
    await job.screenshot({ path: path.join(tmp, "page.png"), fullPage: true });
  }
} catch (err) {
  failed = true;
  if (!steps.some((s) => s.startsWith("  FAIL"))) steps.push(`  FAIL  setup\n        ${err.stack}`);
} finally {
  await context?.close();
  servers.forEach((s) => s.close());
  if (userDataDir) await rm(userDataDir, { recursive: true, force: true });
  await rm(path.join(tmp, "form.js"), { force: true });
}

console.log(steps.join("\n"));
console.log(failed ? "\nEnd-to-end check FAILED" : "\nEnd-to-end check passed");
process.exit(failed ? 1 : 0);
