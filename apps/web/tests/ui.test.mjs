/**
 * UI test: a real browser (the installed Chrome or Edge, driven by
 * playwright-core) against the real server (apps/api + the built web app)
 * on a temporary SQLite file. Covers first-run setup, the surveys list,
 * editing, logic and quota views, the engine preview, publishing,
 * responses, results, user management, the viewer role, session expiry,
 * phone width and self-demotion.
 *
 * Run: npm run test:ui (builds first). Set WEXMIRA_CHROME to pick a browser.
 * With WEXMIRA_SHOTS=<dir> (npm run screenshots) it also saves screenshots.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const example = JSON.parse(readFileSync(join(root, "packages/schema/examples/cx-nps.json"), "utf8"));
const shots = process.env.WEXMIRA_SHOTS;
const browserPath = [
  process.env.WEXMIRA_CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((p) => p && existsSync(p));
const skip = !browserPath ? "no Chrome/Edge found (set WEXMIRA_CHROME)" : !existsSync(join(root, "apps/web/dist/index.html")) ? "web app not built (npm run build:web)" : false;

const dir = mkdtempSync(join(tmpdir(), "wx-ui-"));
let server;
let browser;
let page;
let base = "";

const freePort = () =>
  new Promise((ok) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

async function shot(name) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(shots, `web-${name}.png`) });
}

/** Call an API route with the page's session cookie. */
const inPage = (method, path, body) =>
  page.evaluate(
    async ([m, p, b]) => {
      const r = await fetch(p, { method: m, headers: b ? { "content-type": "application/json" } : {}, body: b ? JSON.stringify(b) : undefined });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    [method, path, body],
  );

before(async () => {
  if (skip) return;
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["--experimental-sqlite", "--no-warnings", join(root, "apps/api/dist/server.js")], {
    env: { ...process.env, PORT: String(port), WEXMIRA_DB_URL: `sqlite:${join(dir, "ui.db")}`, WEXMIRA_BASE_URL: base, WEXMIRA_SECRET: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((ok, fail) => {
    const t = setTimeout(() => fail(new Error("server did not start")), 20_000);
    server.stdout.on("data", (d) => String(d).includes("Wexmira on") && (clearTimeout(t), ok()));
    server.on("exit", (code) => fail(new Error(`server exited ${code}`)));
  });
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ executablePath: browserPath, headless: true });
  page = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: shots ? 1.5 : 1 });
  page.on("dialog", (d) => void d.accept(d.type() === "prompt" ? "reset-password-1" : undefined));
});

// On a failure, keep a screenshot of the page for debugging.
afterEach(async (t) => {
  if (page && process.env.WEXMIRA_UI_DEBUG) await page.screenshot({ path: join(process.env.WEXMIRA_UI_DEBUG, `${t.name.slice(0, 30).replace(/\W+/g, "-")}.png`) });
});

after(async () => {
  await browser?.close();
  if (server && server.exitCode === null) await new Promise((ok) => (server.once("exit", ok), server.kill()));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test("first run: create the admin account", { skip }, async () => {
  await page.goto(base);
  await page.getByRole("heading", { name: "Create the admin account" }).waitFor();
  await shot("1-setup");
  await page.getByLabel("Email", { exact: true }).fill("dinuka@example.com");
  await page.getByLabel("Name").fill("Dinuka");
  await page.getByLabel("Password", { exact: true }).fill("wexmira-admin-1");
  await page.getByRole("button", { name: "Create admin and sign in" }).click();
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
  assert.match(await page.locator(".who").innerText(), /Dinuka/);
});

test("surveys list: create from JSON, duplicate, archive, delete", { skip }, async () => {
  // A few more surveys so the list has something to show.
  for (const [title, id] of [["Employee pulse – December", "pulse-dec"], ["Website feedback", "web-feedback"]]) {
    assert.equal((await inPage("POST", "/api/tools/create_survey", { title, id })).status, 200);
  }
  await inPage("POST", "/api/tools/add_page", { surveyId: "web-feedback", page: { id: "p2", questions: [{ id: "found", type: "boolean", title: "Did you find what you needed?" }] } });
  await inPage("POST", "/api/tools/publish_survey", { surveyId: "web-feedback" });
  await inPage("POST", "/api/tools/set_survey_status", { surveyId: "web-feedback", status: "closed" });

  await page.goto(`${base}/surveys`);
  await page.getByRole("button", { name: "Paste survey JSON instead" }).click();
  await page.getByLabel("Survey JSON").fill(JSON.stringify(example));
  await page.getByRole("button", { name: "Create from JSON" }).click();
  await page.waitForURL(/\/surveys\/cx-nps-2027q1\/design$/);
  await page.getByRole("region", { name: "Page drivers" }).waitFor();
  assert.equal(await page.locator(".page-card").count(), 6);

  await page.getByRole("link", { name: "Surveys" }).first().click();
  const rows = page.getByRole("table", { name: "Surveys" }).locator("tbody tr");
  await rows.filter({ hasText: "How are we doing?" }).getByRole("button", { name: "Duplicate" }).click();
  await rows.filter({ hasText: "How are we doing? (copy)" }).waitFor();
  assert.equal(await rows.count(), 4);
  await shot("2-surveys");

  await rows.filter({ hasText: "(copy)" }).getByRole("button", { name: "Archive" }).click();
  await page.waitForFunction(() => document.querySelectorAll("table[aria-label=Surveys] tbody tr").length === 3);
  await page.getByRole("tab", { name: /archived/ }).click();
  await rows.filter({ hasText: "(copy)" }).getByRole("button", { name: "Delete" }).click();
  await page.getByText("No surveys here yet.").waitFor();
  await page.getByRole("tab", { name: /active/ }).click();
  await page.getByPlaceholder("Search surveys").fill("pulse");
  assert.equal(await rows.count(), 1);
});

test("home: welcome, key numbers, recent surveys, quick actions; light mode by default even on a dark device", { skip }, async () => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => localStorage.removeItem("wexmira.theme"));
  await page.goto(base);
  await page.getByRole("heading", { name: /^Good (morning|afternoon|evening), Dinuka$/ }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
  await page.getByRole("heading", { name: "Recent surveys" }).waitFor();
  await page.locator(".recent-list").getByRole("link", { name: /How are we doing\?/ }).waitFor();
  for (const label of ["Surveys", "Responses", "Completed", "Today"]) assert.equal(await page.locator(".stat-label", { hasText: label }).count(), 1, label);
  await page.getByRole("link", { name: /^Connect an agent/ }).waitFor();
  await page.getByRole("link", { name: "Home", exact: true }).waitFor();
  // New survey from home opens the list with the title field focused; Import JSON opens the JSON box.
  await page.locator(".home-hero").getByRole("link", { name: "New survey" }).click();
  await page.waitForURL(/\/surveys#new$/);
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "New survey title");
  await page.goto(base);
  await page.locator(".home-hero").getByRole("link", { name: "Import JSON" }).click();
  await page.getByLabel("Survey JSON").waitFor();
  // Dark stays a choice.
  await page.evaluate(() => localStorage.setItem("wexmira.theme", "dark"));
  await page.goto(base);
  await page.getByRole("heading", { name: "Recent surveys" }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
  await page.evaluate(() => localStorage.removeItem("wexmira.theme"));
  await page.emulateMedia({ colorScheme: "light" });
});

test("survey detail: edit titles, options and questions through the tools", { skip }, async () => {
  await page.goto(`${base}/surveys/cx-nps-2027q1/design`);
  await page.getByRole("button", { name: "Edit Title of nps" }).click();
  await page.getByLabel("Title of nps", { exact: true }).fill("How likely are you to recommend Wexmira?");
  await page.getByLabel("Title of nps", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "Edit Title of nps" }).filter({ hasText: "Wexmira" }).waitFor();

  const q = page.getByRole("listitem", { name: "Question detractor_why" });
  await q.getByRole("button", { name: "+ Add option" }).click();
  await q.getByRole("button", { name: "Edit Option opt5 of detractor_why" }).click();
  await q.getByLabel("Option opt5 of detractor_why", { exact: true }).fill("Onboarding");
  await q.getByLabel("Option opt5 of detractor_why", { exact: true }).press("Enter");
  await q.getByText("Onboarding").waitFor();

  const promoter = page.getByRole("region", { name: "Page promoter" });
  await promoter.getByLabel("New question type on promoter").selectOption("rating");
  await promoter.getByLabel("New question text on promoter").fill("How easy was it to get started?");
  await promoter.getByRole("button", { name: "Add question" }).click();
  await promoter.getByText("How easy was it to get started?").waitFor();

  const s = await inPage("POST", "/api/tools/get_survey", { surveyId: "cx-nps-2027q1" });
  const all = s.body.survey.pages.flatMap((p) => p.questions);
  assert.equal(all.find((x) => x.id === "nps").title, "How likely are you to recommend Wexmira?");
  assert.deepEqual(all.find((x) => x.id === "detractor_why").options.map((o) => o.label).at(-1), "Onboarding");
  assert.equal(all.find((x) => x.title === "How easy was it to get started?").type, "rating");
  assert.equal(s.body.revision, 5, "create + title + add option + option label + add question");
  await page.getByRole("region", { name: "Page screener" }).scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot("3-design");

  // An agent edits over MCP in the meantime: the UI's next edit is refused, then reloaded.
  await inPage("POST", "/api/tools/update_page", { surveyId: "cx-nps-2027q1", pageId: "drivers", title: "Drivers" });
  await page.getByRole("button", { name: "Edit Title of contact_ok" }).click();
  await page.getByLabel("Title of contact_ok", { exact: true }).fill("May we follow up?");
  await page.getByLabel("Title of contact_ok", { exact: true }).press("Enter");
  await page.getByText("Someone else changed this survey").waitFor();
  await page.getByRole("button", { name: "Edit Page drivers title" }).filter({ hasText: "Drivers" }).waitFor();
});

test("logic and quotas view", { skip }, async () => {
  await page.getByRole("link", { name: "Logic & quotas" }).click();
  await page.getByText("jump to page detractor").waitFor();
  await page.getByText("end with screenout (screenout)").waitFor();
  const quota = page.getByRole("region", { name: "Quota q_buyers" });
  await quota.getByText("0 of").waitFor();
  await quota.getByRole("button", { name: "Edit Limit of q_buyers" }).click();
  await quota.getByLabel("Limit of q_buyers", { exact: true }).fill("150");
  await quota.getByLabel("Limit of q_buyers", { exact: true }).press("Enter");
  await quota.getByText("150 left").waitFor();
  await shot("4-logic");
});

test("preview runs the draft with the engine: required checks, branching, endings", { skip }, async () => {
  await page.getByRole("link", { name: "Preview" }).click();
  const phone = page.getByLabel("Survey preview");
  await phone.getByRole("heading", { name: "Tell us about your experience" }).waitFor();
  await phone.getByRole("button", { name: "Start" }).click();
  await phone.getByRole("button", { name: "Next" }).click();
  await phone.getByRole("alert").waitFor();
  await phone.getByLabel("I use it day to day").check();
  await phone.getByRole("button", { name: "Next" }).click();
  await phone.getByRole("radio", { name: "3", exact: true }).click();
  await phone.getByRole("button", { name: "Next" }).click();
  await phone.getByText("What let you down?").waitFor();
  assert.match(await page.getByTestId("path").innerText(), /screener → loyalty → detractor ←/);
  await phone.getByLabel("Price").check();
  await phone.getByLabel("Onboarding").check();
  await shot("5-preview");
  await phone.getByRole("button", { name: "Next" }).click();
  await phone.getByText("How satisfied are you with...").waitFor();
  await phone.getByRole("button", { name: "Next" }).click();
  await phone.getByRole("heading", { name: "Thank you!" }).waitFor();
  assert.match(await page.getByTestId("path").innerText(), /end: thanks/);

  await phone.getByRole("button", { name: "Start again" }).click();
  await phone.getByRole("button", { name: "Start" }).click();
  await phone.getByLabel("Neither").check();
  await phone.getByRole("button", { name: "Next" }).click();
  await phone.getByRole("heading", { name: "Thanks for your time" }).waitFor();
});

test("publish, collect responses, filter them and see results", { skip }, async () => {
  await page.getByRole("button", { name: "Publish" }).click();
  await page.getByText("Published. New responses use this version.").waitFor();
  assert.match(await page.locator(".survey-head .pill").innerText(), /open/);

  // 40 respondents through the public API (the same path a respondent's browser takes).
  let rnd = 7;
  const next = (n) => ((rnd = (rnd * 48271) % 2147483647), rnd % n);
  const roles = ["buyer", "user", "user", "neither"];
  const why = ["Fast and simple", "Great support team", "Exports to SPSS", "Works in Sinhala", "Good value"];
  for (let i = 0; i < 40; i++) {
    const role = roles[next(4)];
    const nps = [10, 9, 9, 8, 7, 10, 6, 3, 9, 8][next(10)];
    const answers = { role, nps, attributes: { ease: `c${2 + next(4)}`, speed: `c${1 + next(5)}`, support: `c${3 + next(3)}` }, contact_ok: next(2) === 0 };
    if (nps <= 6) answers.detractor_why = [["price", "support", "quality"][next(3)]];
    else if (nps >= 9) answers.promoter_why = why[next(5)];
    else answers.passive_why = "More integrations";
    const finished = i % 9 !== 4;
    const r = await fetch(`${base}/api/public/surveys/cx-nps-2027q1/responses`, { method: "POST", body: JSON.stringify(finished ? { answers, hidden: { segment: i % 3 ? "smb" : "enterprise" } } : { answers: { role }, finished: false }) });
    assert.equal(r.status, 200, await r.text());
  }

  await page.getByRole("link", { name: "Responses" }).click();
  const table = page.getByRole("table", { name: "Responses" });
  await table.locator("tbody tr").first().waitFor();
  await page.getByText(/^1–\d+ of \d+$/).waitFor();
  const complete = await table.locator("tbody tr").count();
  assert.ok(complete > 20, `${complete} complete`);
  await page.getByText(/^1–\d+ of \d+$/).waitFor();

  await page.locator(".chip", { hasText: "partial" }).click();
  await page.locator(".chip", { hasText: "screenout" }).click();
  await page.waitForFunction((n) => document.querySelectorAll("table[aria-label=Responses] tbody tr").length > n, complete);
  await page.getByLabel("Search answers").fill("Sinhala");
  const hits = await table.locator("tbody tr").count();
  assert.ok(hits >= 1 && hits < complete, `${hits} search hits`);
  await page.getByLabel("Search answers").fill("");
  await table.locator("tbody tr").first().click();
  await page.getByRole("dialog", { name: "Response detail" }).waitFor();
  await shot("6-responses");
  await page.getByRole("button", { name: "Close response" }).click();
  const csv = await inPage("GET", "/api/surveys/cx-nps-2027q1/export?format=csv&status=complete");
  assert.equal(csv.status, 200, "exports download with the session cookie");

  await page.getByRole("link", { name: "Results" }).click();
  // The complete count on the results page matches the table.
  await page.waitForFunction((n) => document.querySelector(".kpi-green .kpi-value")?.textContent === String(n), complete);
  await page.getByRole("region", { name: "Results for nps" }).getByText("NPS").waitFor();
  await page.getByRole("region", { name: "Results for attributes" }).locator("table").waitFor();
  await shot("7-results");
});

test("users page: add people, change roles; viewers can only look", { skip }, async () => {
  await page.getByRole("link", { name: "Users" }).click();
  await page.getByLabel("New user email").fill("analyst@example.com");
  await page.getByLabel("New user name").fill("Analyst");
  await page.getByLabel("New user role").selectOption("viewer");
  await page.getByLabel("New user password").fill("viewer-pass-1");
  await page.getByRole("button", { name: "Add user" }).click();
  await page.getByRole("cell", { name: "analyst@example.com" }).waitFor();
  await page.getByLabel("New user email").fill("editor@example.com");
  await page.getByLabel("New user name").fill("Survey Editor");
  await page.getByLabel("New user role").selectOption("editor");
  await page.getByLabel("New user password").fill("editor-pass-1");
  await page.getByRole("button", { name: "Add user" }).click();
  await page.getByRole("cell", { name: "editor@example.com" }).waitFor();
  await page.getByRole("row", { name: /editor@example.com/ }).getByRole("button", { name: "Reset password" }).click();
  await shot("8-users");

  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("heading", { name: "Sign in" }).waitFor();
  await page.getByLabel("Email", { exact: true }).fill("analyst@example.com");
  await page.getByLabel("Password", { exact: true }).fill("wrong-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByText("Wrong email or password").waitFor();
  await page.getByLabel("Password", { exact: true }).fill("viewer-pass-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
  assert.equal(await page.getByRole("link", { name: "Users" }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Duplicate" }).count(), 0);
  await page.getByRole("link", { name: "How are we doing?" }).click();
  await page.getByRole("region", { name: "Page screener" }).waitFor();
  assert.equal(await page.getByRole("button", { name: /Publish/ }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Edit Title of nps" }).count(), 0);
  const denied = await inPage("POST", "/api/tools/update_question", { surveyId: "cx-nps-2027q1", questionId: "nps", patch: { title: "x" } });
  assert.equal(denied.status, 403);
  await page.goto(`${base}/users`);
  await page.getByRole("heading", { name: "Surveys" }).waitFor();

  // The password the admin reset works for the editor.
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("heading", { name: "Sign in" }).waitFor();
  await page.getByLabel("Email", { exact: true }).fill("editor@example.com");
  await page.getByLabel("Password", { exact: true }).fill("reset-password-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
});

/** A second, API-only session (its own cookie jar), e.g. an admin acting while the page is open. */
async function apiSession(email, password) {
  const ctx = await browser.newContext({ baseURL: base });
  const r = await ctx.request.post("/api/auth/login", { data: { email, password } });
  assert.equal(r.status(), 200, `sign in ${email}`);
  return ctx.request;
}
const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test("a session that ends while the page is open sends the user to sign-in, then back to the same page", { skip }, async () => {
  // The editor from the last test is signed in on the page.
  await page.goto(`${base}/surveys`);
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
  const admin = await apiSession("dinuka@example.com", "wexmira-admin-1");
  const editor = (await (await admin.get("/api/users")).json()).find((u) => u.email === "editor@example.com");
  assert.equal((await admin.patch(`/api/users/${editor.id}`, { data: { disabled: true } })).status(), 200);
  await page.getByRole("button", { name: "Duplicate" }).first().click();
  await page.getByRole("heading", { name: "Sign in" }).waitFor({ timeout: 5000 });
  await page.getByText("Your session has ended. Sign in again to continue.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Sign out" }).count(), 0, "no app shell left behind");

  assert.equal((await admin.patch(`/api/users/${editor.id}`, { data: { disabled: false } })).status(), 200);
  await page.getByLabel("Email", { exact: true }).fill("editor@example.com");
  await page.getByLabel("Password", { exact: true }).fill("reset-password-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/surveys");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("heading", { name: "Sign in" }).waitFor();
  assert.equal(await page.getByText("Your session has ended").count(), 0, "a normal sign-out shows no notice");
});

test("phone width (375px): sign-in, admin's surveys and users pages and every survey tab fit the screen", { skip }, async () => {
  await page.setViewportSize({ width: 375, height: 800 });
  try {
    await page.goto(base);
    await page.getByRole("heading", { name: "Sign in" }).waitFor();
    assert.equal(await overflow(), 0, "sign-in");
    await page.getByLabel("Email", { exact: true }).fill("dinuka@example.com");
    await page.getByLabel("Password", { exact: true }).fill("wexmira-admin-1");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("heading", { name: "Surveys" }).waitFor();
    await inPage("POST", "/api/tools/create_survey", { title: "W".repeat(400), id: "very-long-title" });
    await page.reload();
    await page.getByRole("heading", { name: "Surveys" }).waitFor();
    assert.equal(await overflow(), 0, "home (with a 400-character title)");
    await page.goto(`${base}/surveys`);
    await page.getByRole("table", { name: "Surveys" }).waitFor();
    assert.equal(await overflow(), 0, "surveys list (with a 400-character title)");
    await page.goto(`${base}/users`);
    await page.getByRole("heading", { name: "Users" }).waitFor();
    assert.equal(await overflow(), 0, "users");
    for (const tab of ["design", "logic", "preview", "collect", "responses", "results", "export"]) {
      await page.goto(`${base}/surveys/cx-nps-2027q1/${tab}`);
      await page.waitForTimeout(500);
      assert.equal(await overflow(), 0, tab);
    }
    await inPage("POST", "/api/tools/delete_survey", { surveyId: "very-long-title", confirm: true });
  } finally {
    await page.setViewportSize({ width: 1360, height: 860 });
  }
});

test("an admin who demotes themselves sees the new role at once (no Users page, no stale top bar)", { skip }, async () => {
  const admin = await apiSession("dinuka@example.com", "wexmira-admin-1");
  assert.equal((await admin.post("/api/users", { data: { email: "admin2@example.com", role: "admin", password: "admin2-pass-1" } })).status(), 201);
  await page.goto(`${base}/users`);
  await page.getByRole("heading", { name: "Users" }).waitFor();
  await page.getByLabel("Role of dinuka@example.com").selectOption("editor");
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
  assert.equal(await page.getByRole("link", { name: "Users" }).count(), 0);
  assert.match(await page.locator(".who").innerText(), /editor/i);
  assert.equal(await page.getByRole("alert").count(), 0, "no error banner");
  // The other admin restores the role.
  const admin2 = await apiSession("admin2@example.com", "admin2-pass-1");
  const me = (await (await admin2.get("/api/users")).json()).find((u) => u.email === "dinuka@example.com");
  assert.equal((await admin2.patch(`/api/users/${me.id}`, { data: { role: "admin" } })).status(), 200);
});
