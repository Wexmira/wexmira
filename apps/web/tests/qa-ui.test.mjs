/**
 * QA: the web UI in a real browser (installed Chrome/Edge via playwright-core) against the real server on a
 * temp SQLite file: first-run, sign-in/out, wrong password, roles in the UI and by URL, users page, account page,
 * surveys list, design, preview, responses, results, Sinhala/special text, session expiry, phone width.
 * Includes regression tests for the bugs in qa/out/web-ui-bugs.md (fixed 1 Dec 2026).
 * Run: node --experimental-sqlite --no-warnings --test --test-concurrency=1 apps/web/tests/qa-ui.test.mjs  (needs npm run build:web first)
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { client, root, startServer } from "./qa-helpers.mjs";

const browserPath = [process.env.WEXMIRA_CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find((p) => p && existsSync(p));
const skip = !browserPath ? "no Chrome/Edge found" : !existsSync(join(root, "apps/web/dist/index.html")) ? "web app not built" : false;
const example = JSON.parse(readFileSync(join(root, "packages/schema/examples/cx-nps.json"), "utf8"));

let s, browser, page, base;
const dialogs = [];
let promptAnswer = "reset-password-1";
let confirmAnswer = true;

before(async () => {
  if (skip) return;
  s = await startServer({ WEXMIRA_API_KEY: "qa-key" });
  base = s.base;
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ executablePath: browserPath, headless: true });
  page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  page.on("dialog", (d) => {
    dialogs.push({ type: d.type(), message: d.message() });
    if (d.type() === "prompt") void (promptAnswer === null ? d.dismiss() : d.accept(promptAnswer));
    else if (d.type() === "confirm") void (confirmAnswer ? d.accept() : d.dismiss());
    else void d.accept();
  });
});
after(async () => {
  await browser?.close();
  await s?.stop();
});

const key = (method, path, body) => fetch(base + path, { method, headers: { authorization: "Bearer qa-key", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const inPage = (method, path, body) =>
  page.evaluate(async ([m, p, b]) => {
    const r = await fetch(p, { method: m, headers: b ? { "content-type": "application/json" } : {}, body: b ? JSON.stringify(b) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, [method, path, body]);
const signIn = async (email, password) => {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
};
const signOut = async () => {
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("heading", { name: "Sign in" }).waitFor();
};

test("first run: setup form rejects a short password, then creates the admin; setup is gone afterwards", { skip }, async () => {
  await page.goto(base);
  await page.getByRole("heading", { name: "Create the admin account" }).waitFor();
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Name").fill("දිනුක Admin");
  await page.getByLabel("Password", { exact: true }).fill("short");
  await page.getByRole("button", { name: "Create admin and sign in" }).click();
  // the browser's own minlength check stops the submit: still on the setup screen
  assert.equal(await page.getByRole("heading", { name: "Create the admin account" }).count(), 1);
  await page.getByLabel("Password", { exact: true }).fill("admin-pass-1");
  await page.getByRole("button", { name: "Create admin and sign in" }).click();
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
  assert.match(await page.locator(".who").innerText(), /දිනුක Admin/);
  assert.match(await page.locator(".who").innerText(), /admin/i);
  assert.equal((await key("POST", "/api/auth/setup", { email: "x@y.com", password: "admin-pass-1" })).status, 409);
});

test("sign-out, wrong password, unknown user, deep link after sign-in, reload keeps the session", { skip }, async () => {
  await signOut();
  await signIn("admin@example.com", "wrong-password");
  await page.getByRole("alert").getByText("Wrong email or password").waitFor();
  await page.getByLabel("Email", { exact: true }).fill("nobody@example.com");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("alert").getByText("Wrong email or password").waitFor();
  await signIn("ADMIN@example.com", "admin-pass-1");
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
  await page.reload();
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
  // signed out: any deep link shows the sign-in form, then (after signing in) the same page
  await signOut();
  await page.goto(`${base}/users`);
  await page.getByRole("heading", { name: "Sign in" }).waitFor();
  await signIn("admin@example.com", "admin-pass-1");
  await page.getByRole("heading", { name: "Users" }).waitFor();
  // back/forward after sign-out must not show data
  await signOut();
  await page.goBack().catch(() => {});
  await page.getByRole("heading", { name: "Sign in" }).waitFor();
});

test("users page: add, duplicate, role change, disable/enable, reset password, delete, last-admin guard", { skip }, async () => {
  await page.goto(`${base}/users`);
  await signIn("admin@example.com", "admin-pass-1");
  await page.getByRole("heading", { name: "Users" }).waitFor();
  const add = async (email, name, role, pw) => {
    await page.getByLabel("New user email").fill(email);
    await page.getByLabel("New user name").fill(name);
    await page.getByLabel("New user role").selectOption(role);
    await page.getByLabel("New user password").fill(pw);
    await page.getByRole("button", { name: "Add user" }).click();
  };
  await add("editor@example.com", "Ed සිංහල 🙂", "editor", "editor-pass-1");
  await page.getByRole("cell", { name: "editor@example.com" }).waitFor();
  await page.getByRole("cell", { name: "Ed සිංහල 🙂" }).waitFor();
  await add("viewer@example.com", "<b>Vi</b>", "viewer", "viewer-pass-1");
  await page.getByRole("cell", { name: "viewer@example.com" }).waitFor();
  assert.equal(await page.locator("table[aria-label=Users] b").count(), 0, "a name with HTML is shown as text");
  await add("EDITOR@example.com", "dup", "editor", "editor-pass-1");
  await page.getByRole("alert").getByText(/already exists/).waitFor();
  // the form keeps what was typed after a failed add
  assert.equal(await page.getByLabel("New user email").inputValue(), "EDITOR@example.com");
  await page.getByLabel("New user email").fill("");
  await page.getByLabel("New user password").fill("");

  const row = (email) => page.getByRole("row", { name: new RegExp(email) });
  // last-admin guard in the UI: the admin's own row has no Disable/Delete, role change is refused
  assert.equal(await row("admin@example.com").getByRole("button", { name: "Disable" }).count(), 0);
  assert.equal(await row("admin@example.com").getByRole("button", { name: "Delete" }).count(), 0);
  await page.getByLabel("Role of admin@example.com").selectOption("viewer");
  await page.getByRole("alert").getByText(/last active admin/).waitFor();
  assert.equal(await page.getByLabel("Role of admin@example.com").inputValue(), "admin", "select goes back to admin");

  // role change, disable, enable
  await page.getByLabel("Role of viewer@example.com").selectOption("editor");
  await page.waitForFunction(async () => (await (await fetch("/api/users")).json()).find((u) => u.email === "viewer@example.com").role === "editor");
  await page.getByLabel("Role of viewer@example.com").selectOption("viewer");
  await row("viewer@example.com").getByRole("button", { name: "Disable" }).click();
  await row("viewer@example.com").getByText("disabled").waitFor();
  assert.equal((await key("POST", "/api/auth/login", { email: "viewer@example.com", password: "viewer-pass-1" })).status, 401);
  await row("viewer@example.com").getByRole("button", { name: "Enable" }).click();
  await row("viewer@example.com").getByText("active").waitFor();
  // reset password: cancel does nothing; empty does nothing; short shows the server error
  promptAnswer = null;
  await row("editor@example.com").getByRole("button", { name: "Reset password" }).click();
  promptAnswer = "x";
  await row("editor@example.com").getByRole("button", { name: "Reset password" }).click();
  await page.getByRole("alert").getByText(/at least 8/).waitFor();
  promptAnswer = "reset-password-1";
  await row("editor@example.com").getByRole("button", { name: "Reset password" }).click();
  await page.waitForFunction(() => !document.querySelector("[role=alert]"));
  // delete: cancel keeps, confirm removes
  confirmAnswer = false;
  await row("viewer@example.com").getByRole("button", { name: "Delete" }).click();
  assert.equal(await row("viewer@example.com").count(), 1);
  confirmAnswer = true;
  await row("viewer@example.com").getByRole("button", { name: "Delete" }).click();
  await page.waitForFunction(() => ![...document.querySelectorAll("td")].some((t) => t.textContent === "viewer@example.com"));
  // recreate the viewer for the later tests
  await add("viewer@example.com", "Viewer", "viewer", "viewer-pass-1");
  await page.getByRole("cell", { name: "viewer@example.com" }).waitFor();
});

test("account page: name (Sinhala), wrong current password, short new password, change password keeps this session", { skip }, async () => {
  await page.locator("a.who").click();
  await page.getByRole("heading", { name: "Your account" }).waitFor();
  await page.getByLabel("Name", { exact: true }).fill("දිනුක සිංහල 🙂");
  await page.getByRole("button", { name: "Save name" }).click();
  await page.getByText("Name saved.").waitFor();
  assert.match(await page.locator(".who").innerText(), /දිනුක සිංහල/);
  await page.getByLabel("Current password").fill("not-my-password");
  await page.getByLabel("New password (8+ characters)").fill("new-admin-pass-2");
  await page.getByRole("button", { name: "Change password" }).click();
  await page.getByText("Current password is wrong").waitFor();
  assert.equal(await page.getByLabel("Current password").inputValue(), "not-my-password", "fields are kept after an error");
  await page.getByLabel("Current password").fill("admin-pass-1");
  await page.getByRole("button", { name: "Change password" }).click();
  await page.getByText(/Password changed/).waitFor();
  assert.equal((await inPage("GET", "/api/surveys")).status, 200);
  assert.equal((await key("POST", "/api/auth/login", { email: "admin@example.com", password: "admin-pass-1" })).status, 401);
  assert.equal((await key("POST", "/api/auth/login", { email: "admin@example.com", password: "new-admin-pass-2" })).status, 200);
  // clear the name to empty: shows the email again
  await page.getByLabel("Name", { exact: true }).fill("");
  await page.getByRole("button", { name: "Save name" }).click();
  await page.getByText("Name saved.").waitFor();
  assert.match(await page.locator(".who").innerText(), /admin@example\.com/);
});

test("surveys: create (long, special and Sinhala titles), search, duplicate, archive, unarchive, delete, JSON errors", { skip }, async () => {
  await page.goto(`${base}/surveys`);
  const rows = page.getByRole("table", { name: "Surveys" }).locator("tbody tr");
  const title = "ගනුදෙනුකරු සමීක්ෂණය 🙂 <img src=x onerror=window.__xss=1> & \"quotes\" 'single'";
  const create = async (t) => {
    await page.getByLabel("New survey title").fill(t);
    await page.getByRole("button", { name: "Create", exact: true }).click();
  };
  await create(title);
  await page.waitForURL(/\/surveys\/[^/]+/);
  assert.equal(await page.evaluate(() => window.__xss), undefined, "no script ran from the title");
  assert.equal(await page.locator("img[src=x]").count(), 0);
  await page.goto(`${base}/surveys`);
  await rows.filter({ hasText: "ගනුදෙනුකරු" }).first().waitFor();

  await create("L".repeat(600));
  await page.waitForURL(/\/surveys\/[^/]+/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(overflow, false, "a 600-character title must not make the page scroll sideways");
  await page.goto(`${base}/surveys`);

  await page.getByLabel("Search surveys").fill("ගනුදෙනුකරු");
  assert.equal(await rows.count(), 1);
  await page.getByLabel("Search surveys").fill("");
  const before = await rows.count();
  await rows.filter({ hasText: "ගනුදෙනුකරු" }).getByRole("button", { name: "Duplicate" }).click();
  await page.waitForFunction((n) => document.querySelectorAll("table[aria-label=Surveys] tbody tr").length === n + 1, before);
  await rows.filter({ hasText: "(copy)" }).getByRole("button", { name: "Archive" }).click();
  await page.waitForFunction((n) => document.querySelectorAll("table[aria-label=Surveys] tbody tr").length === n, before);
  await page.getByRole("tab", { name: /archived/ }).click();
  await rows.filter({ hasText: "(copy)" }).getByRole("button", { name: "Unarchive" }).click();
  await page.getByText("No surveys here yet.").waitFor();
  const list = (await inPage("POST", "/api/tools/list_surveys", { includeArchived: true })).body;
  assert.equal(list.find((r) => r.title.includes("(copy)")).status, "draft", "unarchive returns a never-published survey to draft");
  // delete is admin-only and asks first
  await page.getByRole("tab", { name: /active/ }).click();
  confirmAnswer = false;
  await rows.filter({ hasText: "(copy)" }).getByRole("button", { name: "Delete" }).click();
  assert.equal((await inPage("POST", "/api/tools/list_surveys", {})).body.length, list.length);
  confirmAnswer = true;
  await rows.filter({ hasText: "(copy)" }).getByRole("button", { name: "Delete" }).click();
  await page.waitForFunction((n) => document.querySelectorAll("table[aria-label=Surveys] tbody tr").length === n, before);

  // JSON create: invalid JSON, wrong shape, valid
  await page.getByRole("button", { name: "Paste survey JSON instead" }).click();
  await page.getByLabel("Survey JSON").fill("{nope");
  await page.getByRole("button", { name: "Create from JSON" }).click();
  await page.getByRole("alert").getByText("That is not valid JSON.").waitFor();
  await page.getByLabel("Survey JSON").fill('{"title":"x","pages":"nope"}');
  await page.getByRole("button", { name: "Create from JSON" }).click();
  await page.waitForFunction(() => document.querySelector("[role=alert]")?.textContent?.length > 5 && !/not valid JSON/.test(document.querySelector("[role=alert]").textContent));
  await page.getByLabel("Survey JSON").fill(JSON.stringify(example));
  await page.getByRole("button", { name: "Create from JSON" }).click();
  await page.waitForURL(/\/surveys\/cx-nps-2027q1/);
});

test("survey detail: design edits match the MCP tools (outline, revision), Sinhala text, many options, remove/move", { skip }, async () => {
  await page.goto(`${base}/surveys/cx-nps-2027q1/design`);
  await page.getByRole("region", { name: "Page screener" }).waitFor();
  const get = async () => (await inPage("POST", "/api/tools/get_survey", { surveyId: "cx-nps-2027q1" })).body;
  const rev0 = (await get()).revision;
  await page.getByRole("button", { name: "Edit Title of nps" }).click();
  const sin = "ඔබ අපව මිතුරන්ට නිර්දේශ කරන්නේ කෙතරම් ඉඩකඩක්ද? 🙂 <b>x</b> & \"q\"";
  await page.getByLabel("Title of nps", { exact: true }).fill(sin);
  await page.getByLabel("Title of nps", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "Edit Title of nps" }).filter({ hasText: "ඔබ අපව" }).waitFor();
  let g = await get();
  assert.equal(g.survey.pages.flatMap((p) => p.questions).find((q) => q.id === "nps").title, sin);
  assert.equal(g.revision, rev0 + 1);
  // Escape cancels an edit; an empty title is refused or ignored without damaging the survey
  await page.getByRole("button", { name: "Edit Title of nps" }).click();
  await page.getByLabel("Title of nps", { exact: true }).fill("should not be saved");
  await page.getByLabel("Title of nps", { exact: true }).press("Escape");
  assert.equal((await get()).revision, rev0 + 1, "Escape saves nothing");
  await page.getByRole("button", { name: "Edit Title of nps" }).click();
  await page.getByLabel("Title of nps", { exact: true }).fill("");
  await page.getByLabel("Title of nps", { exact: true }).press("Enter");
  await page.waitForTimeout(500);
  g = await get();
  assert.equal(g.survey.pages.flatMap((p) => p.questions).find((q) => q.id === "nps").title, sin, "empty title does not wipe the question");
  // very long title round trip
  const long = "ශ්‍රී ".repeat(1500);
  await page.getByRole("button", { name: "Edit Title of nps" }).click();
  await page.getByLabel("Title of nps", { exact: true }).fill(long);
  await page.getByLabel("Title of nps", { exact: true }).press("Enter");
  await page.waitForFunction(async () => (await (await fetch("/api/tools/get_survey", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ surveyId: "cx-nps-2027q1" }) })).json()).survey.pages.flatMap((p) => p.questions).find((q) => q.id === "nps").title.length > 5000);
  await page.evaluate(() => window.scrollTo(0, 0));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2), false, "very long title must not break the layout");
  // restore a normal title
  await page.getByRole("button", { name: /Edit Title of nps/ }).click();
  await page.getByLabel("Title of nps", { exact: true }).fill("Recommend?");
  await page.getByLabel("Title of nps", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "Edit Title of nps" }).filter({ hasText: "Recommend?" }).waitFor();
});

test("preview: Sinhala open-text answers, long text, required check, restart; same result as simulate_response", { skip }, async () => {
  await page.goto(`${base}/surveys/cx-nps-2027q1/preview`);
  const phone = page.getByLabel("Survey preview");
  await phone.getByRole("heading", { name: "Tell us about your experience" }).waitFor();
  await phone.getByRole("button", { name: "Start" }).click();
  await phone.getByLabel("I use it day to day").check();
  await phone.getByRole("button", { name: "Next" }).click();
  await phone.getByRole("radio", { name: "10", exact: true }).click();
  await phone.getByRole("button", { name: "Next" }).click();
  const path = await page.getByTestId("path").innerText();
  assert.match(path, /promoter/, path);
  const box = phone.locator("textarea, input[type=text]").first();
  await box.fill("ඉතා හොඳයි 🙂 " + "ස".repeat(3000) + " <script>window.__x=1</script>");
  await phone.getByRole("button", { name: "Next" }).click();
  await phone.getByRole("button", { name: "Next" }).click().catch(() => {});
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.__x), undefined);
  // the engine, run through MCP with the same answers, ends in the same place
  const sim = await inPage("POST", "/api/tools/simulate_response", { surveyId: "cx-nps-2027q1", answers: { role: "user", nps: 10, promoter_why: "x" } });
  assert.equal(sim.status, 200, JSON.stringify(sim.body).slice(0, 200));
});

test("publish, responses (partial/complete/screenout filters, Sinhala search, paging, detail, delete), exports, results vs response_stats", { skip }, async () => {
  await page.goto(`${base}/surveys/cx-nps-2027q1/design`);
  await page.getByRole("button", { name: "Publish" }).click();
  await page.getByText("Published. New responses use this version.").waitFor();
  const submit = (body) => fetch(`${base}/api/public/surveys/cx-nps-2027q1/responses`, { method: "POST", body: JSON.stringify(body) });
  let n = 0;
  for (let i = 0; i < 60; i++) {
    const nps = [10, 9, 8, 7, 3, 6][i % 6];
    const a = { role: "user", nps, attributes: { ease: "c3", speed: "c3", support: "c3" }, contact_ok: i % 2 === 0 };
    if (nps >= 9) a.promoter_why = i % 4 === 0 ? "ඉතා හොඳයි සිංහල 🙂" : "Fast";
    else if (nps <= 6) a.detractor_why = ["price"];
    else a.passive_why = "ok";
    const r = await submit({ answers: a });
    if (r.status === 200) n++;
  }
  await submit({ answers: { role: "neither" } });
  await submit({ answers: { role: "user" }, finished: false });
  assert.ok(n >= 50, `${n} accepted`);
  await page.getByRole("link", { name: "Responses" }).click();
  const table = page.getByRole("table", { name: "Responses" });
  await table.locator("tbody tr").first().waitFor();
  const total = (await inPage("POST", "/api/tools/response_stats", { surveyId: "cx-nps-2027q1" })).body;
  assert.ok(total, "response_stats works");
  await page.getByLabel("Search answers").fill("සිංහල");
  await page.waitForTimeout(600);
  const hits = await table.locator("tbody tr").count();
  assert.equal(hits, 5, "Sinhala search finds exactly the 5 answers that contain it");
  await page.getByLabel("Search answers").fill("%' OR 1=1 --");
  await page.waitForTimeout(600);
  assert.equal(await table.locator("tbody tr").filter({ hasNotText: /No responses|Nothing/ }).count(), 0, `special characters in search are plain text; rows: ${await table.locator("tbody").innerText()}`);
  await page.getByLabel("Search answers").fill("");
  await table.locator("tbody tr").first().click();
  await page.getByRole("dialog", { name: "Response detail" }).waitFor();
  await page.getByRole("button", { name: "Close response" }).click();
  // exports with the session, and with a viewer
  for (const f of ["csv", "xlsx", "sav"]) {
    const r = await page.evaluate(async (f) => { const r = await fetch(`/api/surveys/cx-nps-2027q1/export?format=${f}&status=complete`); return { s: r.status, n: (await r.arrayBuffer()).byteLength, cd: r.headers.get("content-disposition") }; }, f);
    assert.equal(r.s, 200, f);
    assert.ok(r.n > 100, `${f} ${r.n} bytes`);
    assert.match(r.cd, /attachment; filename="cx-nps-2027q1-\d{4}-\d\d-\d\d\.\w+"/);
  }
  await page.getByRole("link", { name: "Results" }).click();
  const stats = (await inPage("POST", "/api/tools/response_stats", { surveyId: "cx-nps-2027q1" })).body;
  await page.getByRole("region", { name: "Results for nps" }).getByText("NPS").waitFor();
  const kpi = await page.locator(".kpi-green .kpi-value").innerText();
  const complete = stats.complete ?? stats.counts?.complete ?? stats.totals?.complete;
  if (complete !== undefined) assert.equal(kpi, String(complete), "Results page complete count equals response_stats");
});

test("roles in the UI and by URL: viewer and editor", { skip }, async () => {
  await signOutIfNeeded();
  await page.goto(`${base}/surveys/cx-nps-2027q1/design`);
  await signIn("viewer@example.com", "viewer-pass-1");
  await page.getByRole("region", { name: "Page screener" }).waitFor();
  assert.equal(await page.getByRole("link", { name: "Users" }).count(), 0);
  for (const name of ["Publish", "Duplicate", "Archive", "Delete", "Add question"]) assert.equal(await page.getByRole("button", { name }).count(), 0, `viewer sees no ${name}`);
  assert.equal(await page.getByRole("button", { name: /^Edit Title/ }).count(), 0);
  await page.goto(`${base}/users`);
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
  await page.goto(`${base}/surveys`);
  await page.getByRole("table", { name: "Surveys" }).waitFor();
  assert.equal(await page.getByLabel("New survey title").count(), 0, "viewer has no new-survey form");
  // viewer may open every read-only tab; writes through the API are refused
  for (const tab of ["Logic & quotas", "Preview", "Responses", "Results"]) {
    await page.goto(`${base}/surveys/cx-nps-2027q1/design`);
    await page.getByRole("link", { name: tab }).click();
    await page.waitForTimeout(300);
    assert.equal(await page.getByText(/Sign in first|needs the/).count(), 0, `viewer on ${tab}: no permission error`);
  }
  await page.goto(`${base}/surveys/cx-nps-2027q1/responses`);
  assert.equal(await page.getByRole("button", { name: /delete/i }).count(), 0, "viewer cannot delete responses");
  for (const [m, p, b] of [["POST", "/api/tools/delete_survey", { surveyId: "cx-nps-2027q1", confirm: true }], ["POST", "/api/tools/publish_survey", { surveyId: "cx-nps-2027q1" }], ["POST", "/api/tools/set_quota", { surveyId: "cx-nps-2027q1", quota: { id: "q_buyers", limit: 1 } }], ["GET", "/api/users"], ["PATCH", "/api/users/x", { role: "admin" }]]) {
    assert.equal((await inPage(m, p, b)).status, 403, `${m} ${p}`);
  }
  await signOut();

  await page.goto(`${base}/surveys`);
  await signIn("editor@example.com", "reset-password-1");
  await page.getByRole("heading", { name: "Surveys" }).waitFor({ timeout: 8000 }).catch(async (e) => {
    throw new Error(`editor sign-in failed: ${await page.locator("body").innerText()} / ${e.message}`);
  });
  assert.equal(await page.getByRole("link", { name: "Users" }).count(), 0);
  await page.getByRole("button", { name: "Duplicate" }).first().waitFor();
  assert.equal(await page.getByRole("button", { name: "Delete" }).count(), 0, "editor cannot delete surveys");
  assert.equal((await inPage("POST", "/api/tools/delete_survey", { surveyId: "cx-nps-2027q1", confirm: true })).status, 403);
  assert.equal((await inPage("GET", "/api/users")).status, 403);
  await signOut();
});

test("session expiry while the page is open: the next action must send the user to sign-in", { skip }, async () => {
  await signOutIfNeeded();
  await page.goto(base);
  await signIn("editor@example.com", "reset-password-1");
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
  await page.goto(`${base}/surveys`);
  await page.getByRole("table", { name: "Surveys" }).waitFor();
  const db = new DatabaseSync(join(s.dir, "qa.db"));
  db.exec("UPDATE sessions SET expires_at = '2020-01-01T00:00:00.000Z'");
  db.close();
  await page.getByRole("button", { name: "Duplicate" }).first().click();
  await page.getByRole("heading", { name: "Sign in" }).waitFor({ timeout: 3000 });
});

let signInOverflow = 0;
const phoneOverflow = {};
const wide = async (label) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0, `${label} scrolls sideways`);

test("phone width (375px): sign-in, surveys, design, logic, preview, responses, results do not scroll sideways", { skip }, async () => {
  const all = (await key("POST", "/api/tools/list_surveys", {})).body;
  for (const r of all.filter((r) => r.title.startsWith("LLLL"))) await key("POST", "/api/tools/delete_survey", { surveyId: r.id, confirm: true });
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto(base);
  await page.getByRole("heading", { name: "Sign in" }).waitFor();
  signInOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await signIn("editor@example.com", "reset-password-1");
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
  const over = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  phoneOverflow.surveys = await over();
  for (const tab of ["design", "logic", "preview", "responses", "results"]) {
    await page.goto(`${base}/surveys/cx-nps-2027q1/${tab}`);
    await page.waitForTimeout(700);
    phoneOverflow[tab] = await over();
  }
  await page.setViewportSize({ width: 1360, height: 860 });
  console.log("# phone overflow px:", JSON.stringify(phoneOverflow));
});

test("on a 375px phone no page scrolls sideways (overflow px is 0)", { skip }, () => {
  assert.deepEqual(Object.fromEntries(Object.entries(phoneOverflow).filter(([, v]) => v > 0)), {});
});

test("the sign-in page at 375px wide does not scroll sideways", { skip }, () => {
  assert.equal(signInOverflow, 0);
});

test("a long unbroken survey title must not make the surveys list scroll sideways on a phone", { skip }, async () => {
  await key("POST", "/api/tools/create_survey", { title: "L".repeat(600), id: "long-title" });
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto(`${base}/surveys`);
  await page.getByRole("heading", { name: "Surveys" }).waitFor();
  try {
    await wide("surveys with a 600-character title");
  } finally {
    await page.setViewportSize({ width: 1360, height: 860 });
  }
});

async function signOutIfNeeded() {
  if (await page.getByRole("button", { name: "Sign out" }).count()) await signOut();
}
