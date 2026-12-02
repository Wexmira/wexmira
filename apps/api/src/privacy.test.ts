/**
 * GDPR over HTTP: transport security (HTTPS required off this machine, HSTS), the respondent page's strict
 * content security policy, consent and privacy receipts (view, download, withdraw, correct, delete), the
 * notice page, parental consent, viewers seeing redacted responses and exports, privacy officers, per-survey
 * access, two-factor sign-in (also enforced for admins), and no outbound calls from the code.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Secrets, Store, totpCode } from "@wexmira/db";
import { Survey } from "@wexmira/schema";
import { createApp } from "./app.js";

const store = await Store.open(":memory:", new Secrets("test-secret-0123456789"));
store.env = {};
const webDir = mkdtempSync(join(tmpdir(), "wx-web-gdpr-"));
mkdirSync(join(webDir, "assets"));
writeFileSync(join(webDir, "index.html"), "<!doctype html><div id=root></div>");
const app = createApp({ store, webDir, baseUrl: "https://surveys.example", env: {} });
let base = "";
let port = 0;

before(async () => {
  await new Promise<void>((r) => app.listen(0, "0.0.0.0", r));
  port = (app.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
});
after(async () => {
  app.close();
  await store.close();
  rmSync(webDir, { recursive: true, force: true });
});

function browser() {
  let cookie = "";
  return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const form = typeof body === "string";
    const r = await fetch(base + path, {
      method,
      redirect: "manual",
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": form ? "application/x-www-form-urlencoded" : "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: form ? body : JSON.stringify(body) } : {}),
    });
    const set = r.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!.endsWith("=") ? "" : set.split(";")[0]!;
    const type = r.headers.get("content-type") ?? "";
    const data: any = type.includes("json") ? await r.json() : await r.text();
    return { status: r.status, body: data, headers: r.headers };
  };
}
const admin = browser();
const viewer = browser();
const officer = browser();
const anon = browser();

const survey = Survey.parse({
  schemaVersion: 1,
  id: "kids",
  title: "School survey",
  settings: { identification: "optional" },
  pages: [{ id: "p1", questions: [{ id: "email", type: "open_text", inputType: "email", title: "Your email" }, { id: "fun", type: "rating", title: "How fun was it?" }, { id: "say", type: "open_text", title: "Anything else?" }] }],
  privacy: {
    notice: { short: "Acme School uses your answers to plan activities.", policyVersion: "v3" },
    purposes: [{ id: "plan", text: "Plan activities", lawfulBasis: "consent" }],
    consent: { items: [{ id: "c1", label: "I agree", purposeId: "plan", required: true }] },
    retention: { responsesDays: 90 },
  },
});

test("setup: admin, a viewer and an editor who is a privacy officer; the survey is published", async () => {
  assert.equal((await admin("POST", "/api/auth/setup", { email: "admin@example.com", password: "admin-password-1" })).status, 200);
  const v = await admin("POST", "/api/users", { email: "viewer@example.com", role: "viewer", password: "viewer-password-1" });
  const o = await admin("POST", "/api/users", { email: "officer@example.com", role: "editor", password: "officer-password-1" });
  assert.equal(v.body.personalAccess, "redacted");
  const p = await admin("PATCH", `/api/users/${o.body.id}`, { privacyOfficer: true });
  assert.equal(p.body.privacyOfficer, true);
  assert.equal((await viewer("POST", "/api/auth/login", { email: "viewer@example.com", password: "viewer-password-1" })).status, 200);
  assert.equal((await officer("POST", "/api/auth/login", { email: "officer@example.com", password: "officer-password-1" })).status, 200);
  await store.createSurvey(survey);
  await store.publish("kids");
});

test("HTTPS is required for other machines; HSTS and referrer policy are sent", async () => {
  const h = await anon("GET", "/health");
  assert.match(h.headers.get("strict-transport-security") ?? "", /max-age=31536000/);
  assert.equal(h.headers.get("referrer-policy"), "same-origin");
  const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal);
  if (!lan) return; // no network address on this machine: the loopback case is covered everywhere else
  const r = await fetch(`http://${lan.address}:${port}/api/auth/state`);
  assert.equal(r.status, 403);
  assert.match(await r.text(), /only over HTTPS/);
  assert.equal((await fetch(`http://${lan.address}:${port}/health`)).status, 200);
});

test("respondent pages: strict CSP with no third-party hosts unless the admin allows them", async () => {
  const strict = await anon("GET", "/s/kids");
  const csp = strict.headers.get("content-security-policy")!;
  assert.match(csp, /default-src 'self'/);
  assert.doesNotMatch(csp, /https:|googleapis|bunny/);
  assert.equal(strict.headers.get("referrer-policy"), "no-referrer");
  assert.equal(strict.headers.get("set-cookie"), null, "no cookies on respondent pages");
  await store.updateSettings({ "privacy.allowExternalAssets": true });
  await new Promise((r) => setTimeout(r, 2100));
  assert.match((await anon("GET", "/s/kids")).headers.get("content-security-policy")!, /fonts\.googleapis\.com/);
  await store.updateSettings({ "privacy.allowExternalAssets": null });
  assert.doesNotMatch((await anon("GET", "/surveys")).headers.get("content-security-policy")!, /frame-ancestors \*/, "the admin app keeps its own policy");
});

let receipt = "";
test("consent and the privacy receipt: refuse without consent, view, download, withdraw, ask a correction, delete", async () => {
  const no = await anon("POST", "/api/public/surveys/kids/responses", { answers: { fun: 4 } });
  assert.equal(no.status, 403);
  assert.deepEqual(no.body.details, { consent: ["c1"] });
  const ok = await anon("POST", "/api/public/surveys/kids/responses", { answers: { email: "kid@example.com", fun: 4, say: "Great" }, consents: { c1: true } });
  assert.equal(ok.status, 200);
  receipt = ok.body.receipt;
  assert.match(ok.body.receiptUrl, /^\/p\/wxr_/);
  const page = await anon("GET", `/p/${receipt}`);
  assert.equal(page.status, 200);
  assert.match(page.body, /Your privacy receipt/);
  assert.match(page.body, /How fun was it\?<\/th><td>4/);
  assert.match(page.headers.get("content-security-policy")!, /default-src 'none'/);
  const json = await anon("GET", `/p/${receipt}/data.json`);
  assert.equal(json.body.response.answers.find((a: { id: string }) => a.id === "fun").answer, "4");
  assert.match((await anon("GET", `/p/${receipt}/data.csv`)).body, /fun,How fun was it\?,4/);
  const corr = await anon("POST", `/p/${receipt}/correct`, "message=My+rating+was+5");
  assert.equal(corr.status, 303);
  const w = await anon("POST", `/p/${receipt}/withdraw`, "");
  assert.equal(w.status, 303);
  const recs = (await store.db.selectFrom("consent_records").selectAll().execute()).filter((r) => r.withdrawn_at);
  assert.equal(recs.length, 1);
  const reqs = await store.db.selectFrom("subject_requests").select(["type", "status"]).execute();
  assert.deepEqual(reqs.map((r) => r.type).sort(), ["erasure", "rectification"], "withdrawal of the only basis opens an erasure request");
  const del = await anon("POST", `/p/${receipt}/delete`, "confirm=DELETE");
  assert.equal(del.status, 200);
  assert.equal((await anon("GET", `/p/${receipt}`)).status, 404);
  assert.equal((await store.listResponses("kids", { includeRestricted: true })).length, 0);
});

test("notice page and parental consent: the child's link works only after a parent confirms", async () => {
  const n = await anon("GET", "/p/notice/kids");
  assert.match(n.body, /Acme School uses your answers/);
  assert.match(n.body, /Consent \(Art\. 6\(1\)\(a\)\)/);
  const { survey: draft } = await store.getDraft("kids");
  await store.saveDraft("kids", { ...draft, privacy: { ...draft.privacy!, audience: { parentalConsent: true, childrenLikely: true, minAge: 8 } } });
  await store.publish("kids");
  const req = await admin("POST", "/api/tools/request_parental_consent", { surveyId: "kids", parentEmail: "parent@example.com", childLabel: "Class 4B", sendEmail: false });
  assert.equal(req.status, 200);
  const token = new URL(req.body.childLink).searchParams.get("t")!;
  const before = await anon("POST", "/api/public/surveys/kids/responses", { token, answers: { fun: 5 }, consents: { c1: true } });
  assert.equal(before.status, 403);
  assert.match(before.body.error, /parent/);
  const pc = await anon("GET", new URL(req.body.confirmUrl).pathname);
  assert.match(pc.body, /Consent for your child/);
  assert.equal((await anon("POST", new URL(req.body.confirmUrl).pathname, "decision=give")).status, 303);
  const afterConsent = await anon("POST", "/api/public/surveys/kids/responses", { token, answers: { fun: 5 }, consents: { c1: true } });
  assert.equal(afterConsent.status, 200);
});

test("viewers see redacted responses and exports; downloads are audited; privacy tools need an admin or a privacy officer", async () => {
  await anon("POST", "/api/public/surveys/kids/responses", { answers: { email: "second@example.com", fun: 3, say: "mail me at second@example.com" }, consents: { c1: true } }).catch(() => null);
  await store.updateSettings({ "privacy.publishCheck": "warn" });
  const { survey: draft } = await store.getDraft("kids");
  await store.saveDraft("kids", { ...draft, privacy: { ...draft.privacy!, audience: {} } });
  await store.publish("kids");
  await anon("POST", "/api/public/surveys/kids/responses", { answers: { email: "second@example.com", fun: 3, say: "mail me at second@example.com" }, consents: { c1: true } });
  const v = await viewer("GET", "/api/surveys/kids/responses");
  const row = v.body.find((r: { answers: Record<string, unknown> }) => r.answers.fun === 3);
  assert.deepEqual([row.answers.email, row.answers.say], ["[redacted]", "mail me at [email]"]);
  const a = await admin("GET", "/api/surveys/kids/responses");
  assert.equal(a.body.find((r: { answers: Record<string, unknown> }) => r.answers.fun === 3).answers.email, "second@example.com");
  const csv = await viewer("GET", "/api/surveys/kids/export?format=csv");
  assert.doesNotMatch(csv.body, /second@example\.com/);
  const excl = await admin("GET", "/api/surveys/kids/export?format=csv&excludePersonal=1&pseudonymise=1");
  assert.doesNotMatch(excl.body.split("\n")[0], /email/);
  assert.match(excl.body, /p_[0-9a-f]{16}/);
  const audit = await store.listAudit({ action: "download_export" });
  assert.deepEqual(audit.entries.map((e) => [e.actor, (e.detail as { personal: boolean }).personal]), [["web:admin@example.com", false], ["web:viewer@example.com", false]]);
  assert.equal((await viewer("POST", "/api/tools/list_subject_requests", {})).status, 403);
  assert.equal((await officer("POST", "/api/tools/list_subject_requests", {})).status, 200);
  assert.equal((await officer("GET", "/api/privacy/ropa?format=md")).status, 200);
  assert.equal((await officer("GET", "/api/privacy/settings")).status, 200);
  assert.equal((await officer("PATCH", "/api/privacy/settings", { "general.name": "x" })).status, 403);
  assert.equal((await officer("PATCH", "/api/privacy/settings", { "privacy.controllerName": "Acme School" })).status, 200);
  assert.equal((await officer("GET", "/api/admin/settings")).status, 403);
  const ex = await officer("GET", "/api/privacy/subject-export?email=second@example.com&format=csv");
  assert.match(ex.body, /second@example\.com/);
  const tools = (await viewer("GET", "/api/tools")).body as { name: string; allowed: boolean; role: string }[];
  assert.deepEqual(tools.filter((t) => t.role === "privacy" && t.allowed), []);
});

test("per-survey access: a survey with an access list is hidden from users not on it", async () => {
  const users = (await admin("GET", "/api/users")).body as { id: string; email: string }[];
  const officerId = users.find((u) => u.email === "officer@example.com")!.id;
  assert.equal((await admin("POST", "/api/tools/set_survey_access", { surveyId: "kids", userId: officerId, access: "edit" })).status, 200);
  assert.equal((await viewer("GET", "/api/surveys/kids")).status, 403);
  assert.equal((await viewer("POST", "/api/tools/get_survey", { surveyId: "kids" })).status, 403);
  assert.deepEqual(((await viewer("POST", "/api/tools/list_surveys", {})).body as { id: string }[]).map((s) => s.id), []);
  assert.equal((await officer("GET", "/api/surveys/kids")).status, 200);
  await admin("POST", "/api/tools/set_survey_access", { surveyId: "kids", userId: officerId, access: null });
  assert.equal((await viewer("GET", "/api/surveys/kids")).status, 200);
});

test("two-factor sign-in: set up, required at sign-in, recovery code, enforced for admins", async () => {
  const setup = await viewer("POST", "/api/me/2fa", {});
  const secret = setup.body.secret as string;
  const conf = await viewer("POST", "/api/me/2fa/confirm", { code: totpCode(secret) });
  assert.equal(conf.body.recoveryCodes.length, 10);
  const fresh = browser();
  const step1 = await fresh("POST", "/api/auth/login", { email: "viewer@example.com", password: "viewer-password-1" });
  assert.deepEqual([step1.body.twoFactor, step1.body.user], ["required", undefined]);
  assert.equal((await fresh("GET", "/api/surveys")).status, 401, "no session before the second step");
  assert.equal((await fresh("POST", "/api/auth/2fa", { ticket: step1.body.ticket, code: "000000" })).status, 401);
  const step2 = await fresh("POST", "/api/auth/2fa", { ticket: step1.body.ticket, code: conf.body.recoveryCodes[0] });
  assert.equal(step2.status, 200);
  assert.equal((await fresh("GET", "/api/surveys")).status, 200);

  await store.updateSettings({ "security.require2faAdmins": true });
  await new Promise((r) => setTimeout(r, 2100));
  const adm = browser();
  const s1 = await adm("POST", "/api/auth/login", { email: "admin@example.com", password: "admin-password-1" });
  assert.equal(s1.body.twoFactor, "setup");
  assert.match(s1.body.uri, /^otpauth:\/\/totp\//);
  const s2 = await adm("POST", "/api/auth/2fa", { ticket: s1.body.ticket, code: totpCode(s1.body.secret) });
  assert.equal(s2.body.user.totpEnabled, true);
  assert.equal(s2.body.recoveryCodes.length, 10);
  const failed = await store.listAudit({ action: "login_failed" });
  assert.ok(failed.total >= 1);
  await store.updateSettings({ "security.require2faAdmins": null });
});

test("no telemetry: the server code makes no outbound calls except mail, databases and the picture importer an agent asks for", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const allowed = new Set(["packages/mcp/src/fetch-image.ts", "packages/mail/src/providers.ts", "packages/mail/src/smtp-sink.ts", "packages/db/src/dialects.ts", "packages/pdf/src/pdf.ts", "packages/pdf/src/screenshot.ts"]);
  const hits: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(join(root, d))) {
      const rel = `${d}/${f}`;
      if (statSync(join(root, rel)).isDirectory()) walk(rel);
      else if (/\.tsx?$/.test(f) && !/\.test\.ts$/.test(f) && !allowed.has(rel)) {
        const src = readFileSync(join(root, rel), "utf8");
        if (/\bfetch\(\s*["'`]https?:|https?\.request\(|http\.get\(|net\.connect\(|new WebSocket\(|sendBeacon/.test(src)) hits.push(rel);
      }
    }
  };
  for (const d of ["packages/schema/src", "packages/db/src", "packages/exports/src", "packages/mail/src", "packages/mcp/src", "packages/pdf/src", "apps/api/src", "apps/web/src"]) walk(d);
  assert.deepEqual(hits, []);
});
