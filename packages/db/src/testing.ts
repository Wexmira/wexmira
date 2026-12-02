/**
 * The storage conformance suite: the same tests run on SQLite in every
 * `npm test` and on each server engine in `npm run test:engines`
 * (docker/test-dbs.compose.yml). Not exported from the package.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sql } from "kysely";
import type { Survey } from "@wexmira/schema";
import { parseDbUrl, type DbConfig } from "./config.js";
import { openKysely } from "./dialects.js";
import { Secrets } from "./secrets.js";
import { Store } from "./store.js";
import { backupDatabase, copyDatabase, restoreDatabase } from "./transfer.js";

/** Child tables first, so deletes and drops never break a foreign key. */
export const TABLES = ["dashboard_shares", "media", "themes", "survey_events", "settings", "sessions", "users", "audit_log", "api_keys", "email_queue", "campaigns", "mail_accounts", "suppressions", "list_members", "lists", "contacts", "quota_counts", "survey_links", "responses", "survey_versions", "surveys"];

/** Remove every Wexmira table (test databases only). */
export async function dropAll(target: string): Promise<void> {
  const db = await openKysely<any>(parseDbUrl(target));
  try {
    for (const t of [...TABLES, "schema_migrations"]) await db.schema.dropTable(t).ifExists().execute();
  } finally {
    await db.destroy();
  }
}

/** SQL Server images start without an application database: create the one named in the URL. */
export async function ensureDatabase(target: string): Promise<void> {
  const c: DbConfig = parseDbUrl(target);
  if (c.dialect !== "mssql") return;
  const u = new URL(c.url!);
  const name = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!name || name === "master") return;
  u.pathname = "/master";
  const db = await openKysely<any>({ ...c, url: u.toString() });
  try {
    await sql`if db_id(${name}) is null exec('create database [' + ${name} + ']')`.execute(db);
  } finally {
    await db.destroy();
  }
}

const secrets = new Secrets("conformance-test-secret-0001");

const feedback: Survey = {
  schemaVersion: 1,
  id: "fb",
  title: "Feedback",
  hiddenFields: [{ id: "staff" }],
  pages: [
    {
      id: "p1",
      questions: [
        { id: "score", type: "rating", title: "Score", required: true, allowComment: true },
        { id: "team", type: "single_choice", title: "Team", enableIf: { hidden: "staff", op: "equals", value: "1" }, defaultValue: "sales", options: [{ id: "sales", label: "Sales" }, { id: "ops", label: "Ops" }] },
      ],
    },
    { id: "p2", showIf: { question: "score", op: "lte", value: 2 }, questions: [{ id: "fix", type: "open_text", title: "What should we fix?", allowComment: true }] },
  ],
};

const quotaSurvey: Survey = {
  schemaVersion: 1,
  id: "qs",
  title: "ප්‍රශ්නාවලිය — Quota survey ✓",
  pages: [{ id: "p1", questions: [{ id: "role", type: "single_choice", title: "Role", required: true, options: [{ id: "buyer", label: "Buyer" }, { id: "user", label: "User" }] }] }],
  endings: [
    { id: "thanks", title: "Thanks" },
    { id: "full", kind: "quota_full", title: "We have enough answers" },
  ],
  quotas: [{ id: "buyers", name: "Buyers", limit: 2, when: { question: "role", op: "equals", value: "buyer" } }],
};

/**
 * Register the suite. `fresh` returns an empty, migrated Store; `reopen`
 * (when given) opens a second Store on the same database to check that
 * migrations are not applied twice.
 */
export function storeSuite(name: string, fresh: () => Promise<Store>, reopen?: () => Promise<Store>): void {
  describe(`storage on ${name}`, () => {
    test("connects, reports its version and applies every migration once", async () => {
      const store = await fresh();
      const info = await store.ping();
      assert.ok(info.version.length > 0);
      assert.deepEqual(await store.migrations(), [1, 2, 3, 4, 5, 6, 7, 8]);
      if (reopen) {
        const again = await reopen();
        assert.deepEqual(await again.migrations(), [1, 2, 3, 4, 5, 6, 7, 8]);
        await again.close();
      }
      await store.close();
    });

    test("survey drafts, revisions, publishing and versions", async () => {
      const store = await fresh();
      const row = await store.createSurvey(quotaSurvey);
      assert.equal(row.title, "ප්‍රශ්නාවලිය — Quota survey ✓", "unicode titles round-trip");
      await assert.rejects(store.createSurvey(quotaSurvey), /already exists/);
      const auto = await store.createSurvey({ ...feedback, id: undefined } as unknown as Survey);
      assert.equal(auto.id, "feedback");
      const auto2 = await store.createSurvey({ ...feedback, id: undefined } as unknown as Survey);
      assert.match(auto2.id, /^feedback-[0-9a-f]{6}$/);

      const { row: r1, survey } = await store.getDraft("qs");
      const saved = await store.saveDraft("qs", { ...survey, description: "v2" } as Survey, r1.revision);
      assert.equal(saved.revision, r1.revision + 1);
      await assert.rejects(store.saveDraft("qs", survey, r1.revision), /changed/);

      assert.equal((await store.publish("qs", "first")).version, 1);
      assert.equal((await store.publish("qs")).version, 2);
      assert.deepEqual(
        (await store.listVersions("qs")).map((v) => [v.version, v.note]),
        [
          [1, "first"],
          [2, null],
        ],
      );
      assert.equal((await store.getPublished("qs")).version, 2);
      assert.equal((await store.getSurveyRow("qs")).status, "open");
      await store.setStatus("feedback", "archived");
      assert.deepEqual((await store.listSurveys()).map((s) => s.id).sort(), [auto2.id, "qs"].sort());
      assert.deepEqual((await store.listSurveys({ status: "archived" })).map((s) => s.id), ["feedback"]);
      await assert.rejects(store.getDraft("nope"), /No survey/);
      await store.close();
    });

    test("responses keep comments and save the engine's accepted answers", async () => {
      const store = await fresh();
      await store.createSurvey(feedback);
      await store.publish("fb");
      const { response } = await store.submitResponse("fb", {
        answers: { score: 5, team: "ops", fix: "forged" },
        comments: { score: "Great service", fix: "never shown" },
      });
      assert.equal(response!.status, "complete");
      assert.deepEqual(response!.answers, { score: 5, team: "sales" }, "read-only default kept, unseen page dropped");
      assert.deepEqual(response!.comments, { score: "Great service" });
      const bad = await store.submitResponse("fb", { answers: {} });
      assert.equal(bad.response, null);
      assert.ok(bad.issues.length > 0);
      await store.close();
    });

    test("responses record quiz score, seed and timings in meta", async () => {
      const store = await fresh();
      await store.createSurvey({
        schemaVersion: 1,
        id: "qz",
        title: "Quiz",
        pages: [{ id: "p1", timeLimitSeconds: 20, questions: [{ id: "two", type: "open_text", inputType: "number", title: "1 + 1?", required: true, correctAnswer: 2 }] }],
      });
      await store.publish("qz");
      const right = (await store.submitResponse("qz", { answers: { two: "2" }, seed: "abc", timings: { p1: 4 } })).response!;
      assert.deepEqual(right.meta, { quiz: { score: 1, maxScore: 1, percent: 100 }, seed: "abc", timings: { p1: 4 } });
      const late = (await store.submitResponse("qz", { answers: {}, timings: { p1: 25 } })).response!;
      assert.equal(late.status, "complete");
      assert.equal(late.meta.timedOut, "page");
      await store.close();
    });

    test("partial responses, quotas, counts, paging and erasure", async () => {
      const store = await fresh();
      await store.createSurvey(quotaSurvey);
      await store.publish("qs");
      await assert.rejects(store.submitResponse("nope", { answers: {} }), /No survey/);
      const partial = (await store.submitResponse("qs", { answers: {}, finished: false })).response!;
      assert.equal(partial.status, "partial");
      const done = (await store.submitResponse("qs", { answers: { role: "buyer" } }, { responseId: partial.id })).response!;
      assert.equal(done.id, partial.id);
      assert.equal(done.status, "complete");
      await assert.rejects(store.submitResponse("qs", { answers: { role: "buyer" } }, { responseId: partial.id }), /already complete/);
      await store.submitResponse("qs", { answers: { role: "buyer" } });
      assert.deepEqual(await store.quotaCounts("qs"), { buyers: 2 });
      const full = (await store.submitResponse("qs", { answers: { role: "buyer" } })).response!;
      assert.equal(full.status, "quota_full");
      await store.submitResponse("qs", { answers: { role: "user" }, language: "si", hidden: { src: "ශ්‍රී" } });

      assert.deepEqual(await store.responseCounts("qs"), { partial: 0, complete: 3, screenout: 0, quota_full: 1 });
      const all = await store.listResponses("qs", { status: ["complete", "quota_full"] });
      assert.equal(all.length, 4);
      assert.deepEqual(all.map((r) => r.answers.role), ["buyer", "buyer", "buyer", "user"], "oldest first");
      assert.equal(all[3]!.hidden.src, "ශ්‍රී");
      const page2 = await store.listResponses("qs", { status: ["complete"], limit: 2, offset: 1 });
      assert.deepEqual(page2.map((r) => r.id), [all[1]!.id, all[3]!.id]);
      assert.equal((await store.listResponses("qs", { since: "2999-01-01" })).length, 0);

      await store.deleteResponse(done.id);
      assert.deepEqual(await store.quotaCounts("qs"), { buyers: 1 }, "erasure gives the quota slot back");
      assert.equal(await store.getResponse(done.id), null);
      await assert.rejects(store.deleteResponse(done.id), /No response/);
      await store.close();
    });

    test("contacts, lists and suppressions ignore email case", async () => {
      const store = await fresh();
      const a = await store.upsertContact({ email: "Ana@Example.com", name: "Ana", attributes: { tier: "gold" } });
      const b = await store.upsertContact({ email: "ana@example.COM", consentSource: "import" });
      assert.equal(a, b);
      const c = await store.getContact(a);
      assert.deepEqual([c!.email, c!.name, c!.attributes], ["Ana@Example.com", "Ana", { tier: "gold" }]);
      await assert.rejects(store.upsertContact({ email: "not-an-email" }), /Invalid email/);

      const list = await store.createList("Customers");
      const z = await store.upsertContact({ email: "zed@example.com" });
      await store.addToList(list, [a, z, a]);
      await store.addToList(list, [z]);

      const q = await store.enqueueEmail({ toEmail: "ZED@example.com", subject: "s", bodyHtml: "b" });
      await store.suppress("Zed@Example.com", "unsubscribe", "test");
      await store.suppress("zed@example.com", "manual");
      assert.ok(await store.isSuppressed("zed@EXAMPLE.com"));
      assert.equal((await store.findByToken(q.token))!.status, "suppressed", "queued mail to the address is stopped");
      assert.deepEqual((await store.listSuppressions()).map((s) => s.reason), ["unsubscribe"]);
      assert.equal((await store.enqueueEmail({ toEmail: "zed@example.com", subject: "s", bodyHtml: "b" }).then((e) => store.findByToken(e.token)))!.status, "suppressed");
      assert.equal((await store.enqueueEmail({ toEmail: "zed@example.com", kind: "test", subject: "s", bodyHtml: "b" }).then((e) => store.findByToken(e.token)))!.status, "queued");
      await store.close();
    });

    test("users, roles, sign-in sessions and the last-admin guard", async () => {
      const store = await fresh();
      assert.equal(await store.countUsers(), 0);
      const admin = await store.createUser({ email: " Admin@Example.com ", name: "Ada", role: "admin", password: "correct horse" });
      assert.equal(admin.email, "admin@example.com", "emails are stored lower-case");
      await assert.rejects(store.createUser({ email: "ADMIN@example.com", role: "viewer", password: "another-pass" }), /already exists/);
      await assert.rejects(store.createUser({ email: "x@example.com", role: "viewer", password: "short" }), /8 characters/);
      await assert.rejects(store.createUser({ email: "not-an-email", role: "viewer", password: "long enough" }), /Invalid email/);
      const ed = await store.createUser({ email: "ed@example.com", role: "editor", password: "editor-pass" });

      assert.equal(await store.verifyLogin("ADMIN@example.com", "wrong pass"), null);
      assert.equal((await store.verifyLogin("ADMIN@example.com", "correct horse"))!.id, admin.id);
      assert.equal(await store.verifyLogin("nobody@example.com", "correct horse"), null);
      assert.ok((await store.getUser(admin.id)).lastLoginAt);

      const s = await store.createSession(ed.id);
      assert.equal((await store.sessionUser(s.token))!.email, "ed@example.com");
      assert.equal(await store.sessionUser(s.token + "x"), null);
      await store.updateUser(ed.id, { password: "new-editor-pass" });
      assert.equal(await store.sessionUser(s.token), null, "a new password ends existing sessions");
      const s2 = await store.createSession(ed.id);
      await store.updateUser(ed.id, { disabled: true });
      assert.equal(await store.sessionUser(s2.token), null);
      assert.equal(await store.verifyLogin("ed@example.com", "new-editor-pass"), null, "disabled users can't sign in");
      const s3 = await store.createSession(admin.id);
      await store.deleteSession(s3.token);
      assert.equal(await store.sessionUser(s3.token), null);
      const old = await store.createSession(admin.id, -1);
      assert.equal(await store.sessionUser(old.token), null, "expired sessions are refused");

      await assert.rejects(store.updateUser(admin.id, { role: "viewer" }), /last active admin/);
      await assert.rejects(store.deleteUser(admin.id), /last active admin/);
      await store.updateUser(ed.id, { disabled: false, role: "admin", name: "Ed" });
      assert.equal((await store.updateUser(admin.id, { role: "viewer" })).role, "viewer");
      await store.deleteUser(admin.id);
      assert.deepEqual((await store.listUsers()).map((u) => [u.email, u.role, u.name]), [["ed@example.com", "admin", "Ed"]]);
      await store.close();
    });

    test("duplicating and deleting surveys", async () => {
      const store = await fresh();
      await store.createSurvey(quotaSurvey);
      const copy = await store.duplicateSurvey("qs");
      assert.equal(copy.title, "ප්‍රශ්නාවලිය — Quota survey ✓ (copy)");
      assert.notEqual(copy.id, "qs");
      assert.equal((await store.getDraft(copy.id)).survey.id, copy.id);
      assert.equal((await store.duplicateSurvey("qs", { newId: "qs-two", title: "Two" })).id, "qs-two");
      // QA retest 1 Dec: a title at the 1000-character limit could not be duplicated (" (copy)" pushed it over)
      await store.createSurvey({ ...quotaSurvey, id: "long", title: "t".repeat(991) + "😀" + "t".repeat(7) });
      const longCopy = await store.duplicateSurvey("long");
      assert.ok(longCopy.title.length <= 1000 && longCopy.title.endsWith("t… (copy)"), longCopy.title.slice(-20));
      assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(longCopy.title), "no broken surrogate pair");
      assert.ok((await store.duplicateSurvey(longCopy.id)).title.length <= 1000);
      await store.deleteSurvey("long");
      await store.publish("qs");
      assert.equal((await store.submitResponse("qs", { answers: { role: "buyer" } })).response!.status, "complete");
      await store.setStatus("qs-two", "archived");
      assert.ok(!(await store.listSurveys()).some((s) => s.id === "qs-two"));
      assert.ok((await store.listSurveys({ includeArchived: true })).some((s) => s.id === "qs-two"));
      await store.deleteSurvey("qs");
      await assert.rejects(store.getDraft("qs"), /No survey/);
      assert.deepEqual(await store.listResponses("qs"), []);
      assert.deepEqual(await store.listVersions("qs"), []);
      await assert.rejects(store.deleteSurvey("qs"), /No survey/);
      await store.close();
    });

    test("mail accounts, campaigns, the queue and reminders", async () => {
      const store = await fresh();
      await store.createSurvey(feedback);
      await store.publish("fb");
      const acct1 = await store.addMailAccount({ name: "Gmail", provider: "gmail", fromEmail: "me@example.com", config: { user: "me", pass: "p@ss ✓" }, isDefault: true });
      const acct2 = await store.addMailAccount({ name: "SMTP", provider: "smtp", fromEmail: "x@example.com", config: { host: "h" }, ratePerMinute: 5, dailyLimit: 100, isDefault: true });
      const accounts = await store.listMailAccounts();
      assert.deepEqual(accounts.map((x) => [x.id, x.isDefault]), [
        [acct1, false],
        [acct2, true],
      ]);
      assert.deepEqual((await store.getMailAccountSecret(acct1)).config, { user: "me", pass: "p@ss ✓" });
      await store.markMailAccountVerified(acct2);
      assert.ok((await store.listMailAccounts())[1]!.verifiedAt);

      const list = await store.createList("All");
      const ids = [];
      for (const e of ["a@example.com", "b@example.com", "c@example.com"]) ids.push(await store.upsertContact({ email: e }));
      await store.addToList(list, ids);
      await store.suppress("C@example.com", "bounce");
      const campaign = await store.createCampaign({ surveyId: "fb", listId: list, accountId: acct2, subject: "Tell us", bodyHtml: "<p>Hi</p>" });
      assert.equal((await store.getCampaign(campaign))!.surveyId, "fb");
      assert.deepEqual(await store.enqueueCampaign(campaign), { queued: 2, skippedSuppressed: 1, skippedDuplicate: 0 });
      assert.deepEqual(await store.enqueueCampaign(campaign), { queued: 0, skippedSuppressed: 1, skippedDuplicate: 2 });

      // A few seconds ahead: the store's strictly increasing clock can run a little ahead of Date.now() in a fast test.
      const soon = new Date(Date.now() + 5000);
      const claimed = await store.claimDue(10, 120, soon);
      assert.equal(claimed.length, 2);
      assert.ok(claimed.every((r) => r.status === "sending" && r.attempts === 1));
      assert.equal((await store.claimDue(10, 120, soon)).length, 0, "locked rows are not claimed twice");
      const [first, second] = claimed;
      await store.markSent(first!.id, "msg-1");
      await store.markFailed(second!.id, "421 try later");
      const retry = await store.findByToken(second!.token);
      assert.equal(retry!.status, "queued");
      assert.equal(retry!.lastError, "421 try later");
      assert.ok(retry!.nextAttemptAt > new Date().toISOString());
      const later = await store.claimDue(10, 120, new Date(Date.now() + 3_600_000));
      assert.deepEqual(later.map((r) => r.id), [second!.id]);
      await store.deferQueued(second!.id, new Date(Date.now() + 60_000).toISOString());
      assert.equal((await store.findByToken(second!.token))!.attempts, 1);
      await store.markFailed(second!.id, "550 no such user", { permanent: true });
      assert.equal((await store.findByToken(second!.token))!.status, "failed");

      assert.equal(await store.sentSince(acct2, new Date(Date.now() - 60_000).toISOString()), 1);
      await store.submitResponse("fb", { answers: { score: 4 } }, { inviteId: first!.token });
      assert.deepEqual(await store.queueStats(campaign), { sent: 1, failed: 1, responded: 1 });
      assert.equal((await store.listQueue({ campaignId: campaign, limit: 1 })).length, 1);
      assert.equal((await store.listQueue({ status: "sent" }))[0]!.id, first!.id);

      // Pretend invites went out a week ago: one reminder for the unresponsive, none twice.
      const fresh2 = await store.enqueueEmail({ campaignId: campaign, accountId: acct2, contactId: ids[1], toEmail: "b@example.com", subject: "Tell us", bodyHtml: "x", kind: "invite" });
      await store.db.updateTable("email_queue").set({ status: "sent", sent_at: new Date(Date.now() - 7 * 86_400_000).toISOString() }).where("id", "=", fresh2.id).execute();
      assert.equal(await store.enqueueReminders(campaign, 3), 1);
      assert.equal(await store.enqueueReminders(campaign, 3), 0);

      await store.setCampaignStatus(campaign, "cancelled");
      assert.equal((await store.queueStats(campaign)).cancelled, 1, "the queued reminder is cancelled");
      await store.audit("test", "done", campaign, { ok: true });
      await store.audit("test", "again");
      const audit = await store.db.selectFrom("audit_log").select(["id", "action"]).orderBy("id").execute();
      assert.deepEqual(audit.map((r) => r.action), ["done", "again"]);
      assert.ok(Number(audit[1]!.id) > Number(audit[0]!.id));
      await store.close();
    });

    test("collection rules: close date, response limit, identification, one response per person, personal links", async () => {
      const store = await fresh();
      await store.createSurvey(feedback);
      assert.equal((await store.collectionStatus("fb")).reason, "not published yet");
      await store.publish("fb");
      const open = await store.collectionStatus("fb");
      assert.deepEqual([open.accepting, open.identification, open.savePartial, open.completes], [true, "anonymous", true, 0]);

      // Personal links for a list; a second call keeps the existing ones.
      const list = await store.createList("Branch staff");
      const ids = [await store.upsertContact({ email: "a@example.com", name: "A" }), await store.upsertContact({ email: "b@example.com", name: "B" })];
      await store.addToList(list, ids);
      assert.deepEqual(await store.createLinks("fb", list, "WhatsApp"), { created: 2, existing: 0 });
      assert.deepEqual(await store.createLinks("fb", list), { created: 0, existing: 2 });
      const links = (await store.listLinks("fb", { listId: list })).sort((x, y) => x.email!.localeCompare(y.email!));
      assert.deepEqual(links.map((l) => [l.email, l.label, l.respondedAt]), [["a@example.com", "WhatsApp", null], ["b@example.com", "WhatsApp", null]]);
      const inv = (await store.findInvite(links[0]!.token))!;
      assert.deepEqual([inv.kind, inv.surveyId, inv.contactId], ["link", "fb", ids[0]]);
      await assert.rejects(store.createLinks("fb", "nope"), /No list/);

      // Anonymous (the default): the response keeps no contact link, but the link is marked as answered.
      const r1 = await store.submitResponse("fb", { answers: { score: 4 } }, { inviteId: links[0]!.token, contactId: ids[0]! });
      assert.deepEqual([r1.response!.contactId, r1.response!.inviteId], [null, null]);
      assert.ok((await store.findInvite(links[0]!.token))!.respondedAt);

      // Identified + one response per person: the second answer through the same link is refused.
      await store.saveDraft("fb", { ...feedback, settings: { identification: "required", oneResponsePerPerson: true } });
      await assert.rejects(store.submitResponse("fb", { answers: { score: 4 } }), (e: Error & { code?: string }) => e.code === "forbidden");
      await assert.rejects(store.submitResponse("fb", { answers: { score: 3 } }, { inviteId: links[0]!.token }), /already answered/);
      const r2 = await store.submitResponse("fb", { answers: { score: 5 } }, { inviteId: links[1]!.token, contactId: ids[1]! });
      assert.deepEqual([r2.response!.contactId, r2.response!.inviteId], [ids[1], links[1]!.token]);
      assert.ok(await store.submitResponse("fb", { answers: { score: 5 } }, { testMode: true }), "test mode ignores the rules");

      // A partial save stays partial even when every question is answered and the engine could end (the runner saves page by page).
      const saved = await store.submitResponse("fb", { answers: { score: 2 }, finished: false }, { testMode: true });
      assert.equal(saved.response!.status, "partial");
      await store.deleteResponse(saved.response!.id);

      // Response limit: new responses stop at the limit; a partial started before may still finish.
      await store.saveDraft("fb", { ...feedback, settings: { responseLimit: 4 } });
      const partial = await store.submitResponse("fb", { answers: {}, finished: false });
      assert.equal(partial.response!.status, "partial");
      await store.submitResponse("fb", { answers: { score: 4 } });
      const full = await store.collectionStatus("fb");
      assert.deepEqual([full.accepting, full.reason, full.completes], [false, "the response limit (4) is reached", 4]);
      await assert.rejects(store.submitResponse("fb", { answers: { score: 4 } }), (e: Error & { code?: string }) => e.code === "closed");
      assert.equal((await store.submitResponse("fb", { answers: { score: 2 } }, { responseId: partial.response!.id })).response!.status, "complete");

      // Close date in the past: nothing more, not even finishing a partial.
      const late = await store.submitResponse("fb", { answers: {}, finished: false }, { testMode: true });
      await store.saveDraft("fb", { ...feedback, settings: { closeAt: new Date(Date.now() - 60_000).toISOString() } });
      assert.match((await store.collectionStatus("fb")).reason!, /close date/);
      await assert.rejects(store.submitResponse("fb", { answers: { score: 1 } }, { responseId: late.response!.id }), /closed on/);
      await assert.rejects(store.submitResponse("other", { answers: {} }, { responseId: late.response!.id }), /No survey/);

      assert.equal(await store.deleteLinks("fb", [links[0]!.token]), 1);
      assert.equal(await store.findInvite(links[0]!.token), null);
      await store.deleteSurvey("fb");
      assert.deepEqual(await store.listLinks("fb"), []);
      await store.close();
    });

    test("managing accounts, contacts, lists, campaigns, retries and suppressions", async () => {
      const store = await fresh();
      await store.createSurvey(feedback);
      await store.publish("fb");
      const acct = await store.addMailAccount({ name: "Gmail", provider: "gmail", fromEmail: "me@example.com", config: { user: "me", pass: "secret-1" } });
      await store.markMailAccountVerified(acct);
      await store.updateMailAccount(acct, { name: "Gmail (team)", fromName: "Team", ratePerMinute: 10, dailyLimit: 400, isDefault: true, config: { user: "me2" } });
      assert.deepEqual((await store.getMailAccountSecret(acct)).config, { user: "me2", pass: "secret-1" }, "the password is kept when only the user changes");
      const a = (await store.listMailAccounts())[0]!;
      assert.deepEqual([a.name, a.ratePerMinute, a.dailyLimit, a.isDefault, a.verifiedAt], ["Gmail (team)", 10, 400, true, null]);

      const list = await store.createList("Customers");
      const other = await store.createList("Staff");
      const ids = [];
      for (const [e, n] of [["ann@example.com", "Ann Perera"], ["bob@example.com", "Bob"], ["chandi@example.com", "චන්දි"]] as const) ids.push(await store.upsertContact({ email: e, name: n, consentSource: "test" }));
      await store.addToList(list, ids);
      await store.addToList(other, [ids[0]!]);
      assert.deepEqual((await store.listLists()).map((l) => [l.name, l.members]), [["Staff", 1], ["Customers", 3]]);
      await store.renameList(other, "Team");
      assert.equal((await store.listContacts({ listId: list })).total, 3);
      assert.deepEqual((await store.listContacts({ search: "ANN" })).contacts.map((c) => c.email), ["ann@example.com"]);
      assert.deepEqual((await store.listContacts({ search: "චන්" })).contacts.map((c) => c.email), ["chandi@example.com"]);
      await store.suppress("BOB@example.com", "manual");
      assert.equal((await store.listContacts({ search: "bob" })).contacts[0]!.suppressed, "manual");

      const campaign = await store.createCampaign({ surveyId: "fb", listId: list, accountId: acct, subject: "Tell us", bodyHtml: "<p>{{survey_link}}</p>" });
      await store.updateCampaign(campaign, { subject: "Two minutes?", reminders: [{ afterDays: 3 }] });
      await assert.rejects(store.deleteList(list), /still uses this list/);
      const [c0] = await store.listCampaigns("fb");
      assert.deepEqual([c0!.subject, c0!.listName, c0!.accountName, c0!.reminders, c0!.status], ["Two minutes?", "Customers", "Gmail (team)", [{ afterDays: 3 }], "draft"]);
      assert.deepEqual(await store.enqueueCampaign(campaign), { queued: 2, skippedSuppressed: 1, skippedDuplicate: 0 });
      await assert.rejects(store.updateCampaign(campaign, { subject: "x" }), /only drafts/);
      await assert.rejects(store.deleteMailAccount(acct), /still has 2 emails waiting/);

      // One email fails for good, one is sent; the campaign is then done. Retrying the failed one reopens it.
      const [e1, e2] = await store.claimDue(10);
      await store.markSent(e1!.id);
      await store.markFailed(e2!.id, "550 mailbox unavailable", { permanent: true });
      await store.finishCampaigns();
      assert.equal((await store.getCampaign(campaign))!.status, "done");
      assert.deepEqual(await store.retryFailed({ campaignId: campaign }), { retried: 1, skippedSuppressed: 0 });
      const again = (await store.findByToken(e2!.token))!;
      assert.deepEqual([again.status, again.attempts], ["queued", 0]);
      assert.equal((await store.getCampaign(campaign))!.status, "sending");
      await assert.rejects(store.retryFailed({ queueId: e2!.id }), /not a failed email/);
      await store.cancelQueued(e2!.id);
      await assert.rejects(store.cancelQueued(e2!.id), /not waiting/);
      assert.deepEqual(await store.queueStats(campaign), { cancelled: 1, sent: 1, responded: 0 });
      const sent = (await store.listQueue({ campaignId: campaign, status: "sent" }))[0]!;
      assert.ok(sent.sentAt && sent.createdAt && sent.respondedAt === null);

      // A failed email to an address suppressed since then is not retried.
      const e3 = await store.enqueueEmail({ campaignId: campaign, accountId: acct, toEmail: "zed@example.com", subject: "s", bodyHtml: "x" });
      await store.claimDue(10);
      await store.markFailed(e3.id, "550", { permanent: true });
      await store.suppress("zed@example.com", "unsubscribe");
      assert.deepEqual(await store.retryFailed(), { retried: 0, skippedSuppressed: 1 });

      // Unsuppress: manual and bounce only.
      await store.unsuppress("Bob@Example.com");
      assert.equal(await store.isSuppressed("bob@example.com"), false);
      await assert.rejects(store.unsuppress("zed@example.com"), /only they can opt in again/);
      await assert.rejects(store.unsuppress("nobody@example.com"), /is not suppressed/);
      assert.equal((await store.listSuppressions())[0]!.reason, "unsubscribe");

      // Erasing a contact cancels its waiting mail and removes it from lists.
      const e4 = await store.enqueueEmail({ campaignId: campaign, accountId: acct, contactId: ids[2], toEmail: "chandi@example.com", subject: "s", bodyHtml: "x" });
      await store.deleteContact(ids[2]!);
      assert.equal((await store.findByToken(e4.token))!.status, "cancelled");
      assert.equal((await store.listContacts({ listId: list })).total, 2);
      assert.equal(await store.removeFromList(list, [ids[0]!]), 1);
      assert.equal((await store.listContacts({ listId: list })).total, 1);

      await store.finishCampaigns();
      await assert.rejects(store.deleteCampaign("nope"), /No campaign/);
      await store.deleteCampaign(campaign);
      assert.deepEqual(await store.listCampaigns(), []);
      await store.deleteList(list);
      assert.deepEqual((await store.listLists()).map((l) => l.name), ["Team"]);
      await store.deleteMailAccount(acct);
      assert.deepEqual(await store.listMailAccounts(), []);
      await store.close();
    });

    test("versions: publish, switch live, restore into the draft, unpublish, compare, responses per version", async () => {
      const store = await fresh();
      await store.createSurvey(quotaSurvey);
      const p1 = await store.publish("qs", "first", "web:a@x.io");
      assert.deepEqual([p1.version, p1.previous, p1.unchanged], [1, null, false]);
      const answer = async () => (await store.submitResponse("qs", { answers: { role: "user" } })).response!;
      assert.equal((await answer()).version, 1);

      const { row, survey } = await store.getDraft("qs");
      await store.saveDraft("qs", { ...survey, description: "second" } as Survey, row.revision);
      assert.equal((await store.draftChanges("qs"))!.changes[0]!.fields![0]!.path, "description");
      const p2 = await store.publish("qs", "with a description", "mcp");
      assert.deepEqual([p2.version, p2.previous, p2.unchanged], [2, 1, false]);
      assert.equal((await store.draftChanges("qs"))!.same, true);
      assert.equal((await answer()).version, 2);

      // Switch live back to v1: new responses use v1, the next publish is still v3.
      const sw = await store.setLiveVersion("qs", 1, "web:a@x.io", "rollback");
      assert.equal(sw.publishedVersion, 1);
      await assert.rejects(store.setLiveVersion("qs", 1), /already live/);
      await assert.rejects(store.setLiveVersion("qs", 9), /no version 9/);
      assert.equal((await answer()).version, 1);
      assert.equal((await store.publish("qs", undefined, "mcp")).version, 3);
      assert.equal((await store.publish("qs")).unchanged, true, "publishing the same content says so");

      const versions = await store.listVersions("qs");
      assert.deepEqual(versions.map((v) => [v.version, v.live, v.responses, v.publishedBy]), [[1, false, 2, "web:a@x.io"], [2, false, 1, "mcp"], [3, false, 0, "mcp"], [4, true, 0, "system"]]);
      assert.equal((await store.listResponses("qs", { versions: [1] })).length, 2);
      assert.deepEqual(await store.responseCountsByVersion("qs"), { 1: 2, 2: 1 });

      // Compare and restore v1 into the draft (the live version is untouched).
      const cmp = await store.compareVersions("qs", 1, 2);
      assert.deepEqual([cmp.from, cmp.to, cmp.summary.changed], [1, 2, 1]);
      assert.equal((await store.compareVersions("qs", "live", "draft")).same, true);
      const before = (await store.getSurveyRow("qs")).revision;
      await assert.rejects(store.restoreToDraft("qs", 1, "x", before - 1), /changed/);
      const restored = await store.restoreToDraft("qs", 1, "web:a@x.io", before);
      assert.equal(restored.revision, before + 1);
      assert.equal(restored.publishedVersion, 4);
      assert.equal((await store.getDraft("qs")).survey.description, undefined);

      // Save draft checkpoint, unpublish and come back by switching.
      const saved = await store.saveDraftCheckpoint("qs", { note: "before review", actor: "web:a@x.io" });
      assert.equal(saved.draftNote, "before review");
      assert.equal(saved.draftSavedRevision, restored.revision);
      const off = await store.unpublish("qs", "web:a@x.io");
      assert.equal(off.status, "draft");
      await assert.rejects(store.submitResponse("qs", { answers: { role: "user" } }), /is draft/);
      await assert.rejects(store.unpublish("qs"), /already unpublished/);
      assert.equal((await store.listVersions("qs")).some((v) => v.live), false);
      const back = await store.setLiveVersion("qs", 2, "web:a@x.io");
      assert.deepEqual([back.status, back.publishedVersion], ["open", 2]);

      const events = await store.surveyEvents("qs");
      assert.deepEqual(
        events.map((e) => e.action),
        ["switch", "unpublish", "save_draft", "restore", "publish", "publish", "switch", "publish", "publish"],
      );
      assert.deepEqual([events[6]!.version, events[6]!.fromVersion, events[6]!.note], [1, 2, "rollback"]);
      await store.deleteSurvey("qs");
      await store.close();
    });

    test("settings: defaults, stored values, environment overrides, masked secrets, checks and password rules", async () => {
      const store = await fresh();
      store.env = { WEXMIRA_BASE_URL: "https://surveys.example.com", WEXMIRA_SETTING_SECURITY_SESSION_HOURS: "12" };
      assert.equal(await store.setting("general.name"), "Wexmira");
      assert.equal(await store.setting("general.baseUrl"), "https://surveys.example.com");
      assert.equal(await store.setting("security.sessionHours"), 12);
      await store.updateSettings({ "general.name": "  CX Lab  ", "email.maxAttempts": 3, "storage.allowedTypes": "pdf, png,pdf", "email.bounceWebhookSecret": "hook-secret-1" }, "web:a@x.io");
      assert.equal(await store.setting("general.name"), "CX Lab");
      assert.equal(await store.setting("email.maxAttempts"), 3);
      assert.deepEqual(await store.setting("storage.allowedTypes"), ["pdf", "png"]);
      assert.equal(await store.setting("email.bounceWebhookSecret"), "hook-secret-1");
      const views = new Map((await store.listSettings()).map((v) => [v.key, v]));
      assert.deepEqual([views.get("email.bounceWebhookSecret")!.value, views.get("email.bounceWebhookSecret")!.isSet], ["••••••••", true]);
      assert.equal(views.get("general.baseUrl")!.source, "env");
      assert.equal(views.get("general.name")!.source, "database");
      assert.equal(views.get("general.name")!.updatedBy, "web:a@x.io");
      assert.equal(views.get("security.passwordMinLength")!.source, "default");
      assert.ok((await store.listSettings({ publicOnly: true })).every((v) => !v.secret && v.key !== "general.baseUrl"));
      const raw = JSON.stringify(await store.db.selectFrom("settings").selectAll().execute());
      assert.ok(!raw.includes("hook-secret-1"), "secrets are stored encrypted");
      const audit = await store.listAudit({ action: "update_settings" });
      assert.equal(audit.total, 1);
      assert.equal((audit.entries[0]!.detail as Record<string, unknown>)["email.bounceWebhookSecret"], "(changed)");

      await assert.rejects(store.updateSettings({ "general.baseUrl": "https://x.io" }), /environment variable WEXMIRA_BASE_URL/);
      await assert.rejects(store.updateSettings({ "email.maxAttempts": 0 }), /at least 1/);
      await assert.rejects(store.updateSettings({ "general.brandColor": "red" }), /colour/);
      await assert.rejects(store.updateSettings({ "nope.x": 1 }), /Unknown setting/);
      await assert.rejects(store.updateSettings({ "general.timezone": "Mars/Base" }), /must be one of/);
      await store.updateSettings({ "general.name": null, "email.bounceWebhookSecret": "" });
      assert.equal(await store.setting("general.name"), "Wexmira");
      assert.equal(await store.setting("email.bounceWebhookSecret"), "");

      await store.updateSettings({ "security.passwordMinLength": 12, "security.passwordRequireMixed": true });
      await assert.rejects(store.createUser({ email: "p@x.io", role: "viewer", password: "short-pass1" }), /at least 12/);
      await assert.rejects(store.createUser({ email: "p@x.io", role: "viewer", password: "onlyletterslong" }), /letters and digits/);
      const u = await store.createUser({ email: "p@x.io", role: "viewer", password: "letters-and-42" });
      const s = await store.createSession(u.id);
      assert.ok(Math.abs(Date.parse(s.expiresAt) - Date.now() - 12 * 3_600_000) < 60_000, "session hours from the setting");
      await store.updateSettings({ "security.passwordMinLength": null, "security.passwordRequireMixed": null });
      await store.deleteUser(u.id);
      await store.close();
    });

    test("API keys and MCP tokens: created once, checked by hash, kind, expiry and revocation", async () => {
      const store = await fresh();
      const a = await store.createApiToken({ name: "CI export", kind: "api", role: "viewer", createdBy: "web:a@x.io" });
      const m = await store.createApiToken({ name: "Claude Code", kind: "mcp", role: "editor" });
      assert.match(a.token, /^wxk_/);
      assert.match(m.token, /^wxm_/);
      assert.equal(a.row.prefix, a.token.slice(0, 10));
      assert.equal((await store.tokenCaller(a.token))!.role, "viewer");
      assert.equal(await store.tokenCaller(a.token, "mcp"), null, "an API key is not an MCP token");
      assert.equal((await store.tokenCaller(m.token, "mcp"))!.name, "Claude Code");
      assert.equal(await store.tokenCaller("wxk_" + "A".repeat(32)), null);
      assert.ok(!JSON.stringify(await store.db.selectFrom("api_keys").selectAll().execute()).includes(a.token.slice(4)), "only the hash is stored");
      assert.deepEqual((await store.listApiTokens({ kind: "mcp" })).map((t) => t.name), ["Claude Code"]);
      assert.ok((await store.listApiTokens({ kind: "api" }))[0]!.lastUsedAt);
      await store.revokeApiToken(a.row.id);
      assert.equal(await store.tokenCaller(a.token), null);
      await assert.rejects(store.revokeApiToken(a.row.id), /No active token/);
      assert.equal((await store.listApiTokens()).length, 1);
      assert.equal((await store.listApiTokens({ includeRevoked: true })).length, 2);
      await assert.rejects(store.createApiToken({ name: "x", kind: "api", role: "viewer", expiresAt: "2001-01-01" }), /future/);
      await assert.rejects(store.createApiToken({ name: " ", kind: "api", role: "viewer" }), /name/);
      // An expired token stops working.
      await store.db.updateTable("api_keys").set({ expires_at: new Date(Date.now() - 1000).toISOString() }).where("id", "=", m.row.id).execute();
      assert.equal(await store.tokenCaller(m.token, "mcp"), null);
      await store.close();
    });

    test("read-only dashboard links: hashed tokens, expiry, revoke, views, cascade with the survey", async () => {
      const store = await fresh();
      await store.createSurvey(quotaSurvey);
      const a = await store.createDashboardShare({ surveyId: "qs", dashboardId: "exec", label: "Board", createdBy: "web:a@x.org" });
      assert.match(a.token, /^wxd_[A-Za-z0-9_-]{32}$/);
      assert.equal(a.row.prefix, a.token.slice(0, 10));
      const stored = JSON.stringify(await store.db.selectFrom("dashboard_shares").selectAll().execute());
      assert.ok(!stored.includes(a.token), "only the hash is stored");
      assert.equal((await store.dashboardShare(a.token))!.dashboardId, "exec");
      assert.equal((await store.dashboardShare(a.token, { count: false }))!.views, 1);
      assert.equal(await store.dashboardShare("wxd_" + "x".repeat(32)), null);
      assert.equal(await store.dashboardShare("nonsense"), null);
      await assert.rejects(store.createDashboardShare({ surveyId: "qs", dashboardId: "exec", expiresAt: "2020-01-01" }), /future/);
      await assert.rejects(store.createDashboardShare({ surveyId: "ghost", dashboardId: "exec" }), /ghost/);
      const b = await store.createDashboardShare({ surveyId: "qs", dashboardId: "other" });
      assert.deepEqual((await store.listDashboardShares("qs", { dashboardId: "exec" })).map((r) => r.label), ["Board"]);
      await store.revokeDashboardShare(a.row.id);
      assert.equal(await store.dashboardShare(a.token), null);
      await assert.rejects(store.revokeDashboardShare(a.row.id), /No active dashboard link/);
      assert.equal((await store.listDashboardShares("qs")).length, 1);
      assert.equal((await store.listDashboardShares("qs", { includeRevoked: true })).length, 2);
      await store.db.updateTable("dashboard_shares").set({ expires_at: new Date(Date.now() - 1000).toISOString() }).where("id", "=", b.row.id).execute();
      assert.equal(await store.dashboardShare(b.token), null, "expired");
      await store.deleteSurvey("qs");
      assert.equal((await store.db.selectFrom("dashboard_shares").selectAll().execute()).length, 0, "deleted with the survey");
      await store.close();
    });

    test("media library and saved themes: checked pictures, dedupe, usage guard, backup", async () => {
      const store = await fresh();
      const png = Buffer.from(PNG_1PX, "base64");
      const a = await store.addMedia({ data: png, name: "C:\\pics\\Logo Final!.PNG", alt: "Brightcart logo", source: "path", createdBy: "test" });
      assert.equal(a.mime, "image/png");
      assert.equal(a.name, "Logo-Final.png");
      assert.deepEqual([a.width, a.height, a.duplicate], [1, 1, false]);
      assert.equal(a.url, `/media/${a.id}/Logo-Final.png`);
      const again = await store.addMedia({ data: png, name: "copy.png", source: "base64" });
      assert.equal(again.id, a.id);
      assert.equal(again.duplicate, true);
      assert.ok((await store.mediaData(a.id)).data.equals(png));
      await assert.rejects(store.addMedia({ data: Buffer.from("<html><script>alert(1)</script></html>"), source: "upload" }), /Not a supported picture/);
      await assert.rejects(store.addMedia({ data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), source: "upload" }), /not safe/);
      await store.updateSettings({ "storage.maxImageMb": 1 });
      await assert.rejects(store.addMedia({ data: Buffer.concat([png, Buffer.alloc(1024 * 1024 + 1)]), source: "upload" }), /largest allowed is 1 MB/);
      const svg = await store.addMedia({ data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="120" height="40" fill="#0c8599"/></svg>'), name: "badge.svg", alt: "Badge", source: "upload" });
      assert.deepEqual([svg.mime, svg.width, svg.height], ["image/svg+xml", 120, 40]);
      assert.equal((await store.listMedia({ search: "logo" })).total, 1);
      assert.equal((await store.listMedia()).items[0]!.id, svg.id, "newest first");
      assert.equal((await store.updateMedia(svg.id, { alt: "Green badge" })).alt, "Green badge");

      // A survey that shows the picture (draft and a published version) keeps it from being deleted.
      await store.createSurvey({ ...feedback, theme: { logoUrl: a.url, logoAlt: "Logo" } } as Survey);
      await store.publish("fb", "v1", "test");
      assert.deepEqual(await store.mediaUsage(a.id), [{ surveyId: "fb", title: "Feedback", draft: true, versions: [1] }]);
      await assert.rejects(store.deleteMedia(a.id), /still used by fb \(draft, v1\)/);
      await store.deleteMedia(svg.id);
      await assert.rejects(store.getMedia(svg.id), /No picture/);

      // Themes and templates: unique names per kind.
      const th = await store.saveTheme({ kind: "theme", name: "Teal", data: { primaryColor: "#0c8599" } });
      await assert.rejects(store.saveTheme({ kind: "theme", name: "Teal", data: {} }), /already exists/);
      const tpl = await store.saveTheme({ kind: "template", name: "Teal", description: "Look + pages", data: { theme: { primaryColor: "#0c8599" }, endings: [] } });
      assert.deepEqual((await store.listThemes("theme")).map((t) => t.id), [th.id]);
      assert.equal((await store.updateTheme(th.id, { data: { primaryColor: "#000000" } })).data.primaryColor, "#000000");
      await store.deleteTheme(tpl.id);
      assert.equal((await store.listThemes()).length, 1);

      // Pictures and themes travel with backups.
      const backup = await backupDatabase(store);
      assert.equal(backup.tables.media!.length, 1);
      assert.equal(backup.tables.themes!.length, 1);
      await restoreDatabase(store, JSON.parse(JSON.stringify(backup)));
      assert.ok((await store.mediaData(a.id)).data.equals(png));
      await store.close();
    });

    test("backup, restore and copy to another database keep every row", async () => {
      const store = await fresh();
      await store.createSurvey(feedback);
      await store.publish("fb", "v1", "mcp");
      await store.submitResponse("fb", { answers: { score: 4 }, comments: { score: "நன்றி ✓" } });
      const list = await store.createList("Team");
      await store.addToList(list, [await store.upsertContact({ email: "amal@example.com", name: "අමල්" })]);
      await store.addMailAccount({ name: "SMTP", provider: "smtp", fromEmail: "s@example.com", config: { host: "localhost", port: 2525, user: "u", pass: "p" } });
      await store.createUser({ email: "admin@x.io", role: "admin", password: "long-enough-1" });
      await store.createApiToken({ name: "t", kind: "mcp", role: "editor" });
      await store.updateSettings({ "general.name": "Backup test" });
      await store.audit("test", "backup_test", "fb");
      const backup = await backupDatabase(store);
      assert.equal(backup.format, "wexmira-backup");
      assert.equal(backup.tables.responses!.length, 1);
      assert.equal(backup.tables.users!.length, 1);
      assert.ok(!JSON.stringify(backup).includes('"pass":"p"'), "mail credentials stay encrypted");

      // Restore into the same database after changes: the changes are gone, the backup's rows are back.
      await store.createSurvey({ ...feedback, id: "later" } as Survey);
      const r = await restoreDatabase(store, JSON.parse(JSON.stringify(backup)));
      assert.equal(r.tables.surveys, 1);
      assert.deepEqual((await store.listSurveys()).map((s) => s.id), ["fb"]);
      assert.equal((await store.listResponses("fb"))[0]!.comments.score, "நன்றி ✓");
      assert.equal((await store.getMailAccountSecret((await store.listMailAccounts())[0]!.id)).config.pass, "p");
      assert.equal(await store.setting("general.name"), "Backup test");
      assert.ok((await store.listAudit({ action: "backup_test" })).total === 1);
      const again = await backupDatabase(store);
      for (const t of Object.keys(backup.tables)) if (t !== "audit_log") assert.deepEqual(again.tables[t], backup.tables[t], t);

      await assert.rejects(restoreDatabase(store, { format: "other" }), /not a Wexmira backup/);
      await assert.rejects(restoreDatabase(store, { ...backup, migrations: [1, 2, 99] }), /newer Wexmira/);
      await assert.rejects(restoreDatabase(store, { ...backup, tables: { ghosts: [] } }), /Unknown table/);

      // Copy into an empty SQLite database (needs node:sqlite, which the engine runs leave out).
      if (await import("node:sqlite").then(() => true, () => false)) {
        const copy = await copyDatabase(store, ":memory:", { secrets });
        assert.equal(copy.tables.responses, 1);
        assert.equal(copy.tables.users, 1);
      }
      await store.close();
    });
  });
}

/** An empty, migrated store on a server engine: deletes every row first. */
export async function freshServerStore(url: string): Promise<Store> {
  const store = await Store.open(url, secrets);
  for (const t of TABLES) await store.db.deleteFrom(t).execute();
  return store;
}

export const testSecrets = secrets;

/** A 1x1 PNG. */
export const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
