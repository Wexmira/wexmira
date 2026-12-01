/**
 * The worker against a real SMTP conversation (nodemailer -> SmtpSink on
 * loopback): login checks, one-click unsubscribe headers, retries with
 * backoff on temporary errors, bounce suppression on 550, rate limits.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Secrets, Store } from "@wexmira/db";
import type { Survey } from "@wexmira/schema";
import { createTransport } from "./providers.js";
import { SmtpSink } from "./smtp-sink.js";
import { MailWorker } from "./worker.js";

const survey: Survey = { schemaVersion: 1, id: "fb", title: "Feedback", pages: [{ id: "p1", questions: [{ id: "q1", type: "rating", title: "How was it?" }] }] } as Survey;

const sink = new SmtpSink({
  users: { me: "app-pass" },
  rcptReply: (a) => (a.startsWith("later@") ? { code: 451 } : a.startsWith("gone@") ? { code: 550 } : undefined),
});
let port = 0;
let store: Store;

before(async () => {
  port = await sink.listen();
  store = await Store.open(":memory:", new Secrets("test-secret-0123456789"));
  await store.createSurvey(survey);
  await store.publish("fb");
});
after(async () => {
  await store.close();
  await sink.close();
});

const account = (pass: string, ratePerMinute = 20) =>
  store.addMailAccount({ name: "Local", provider: "smtp", fromEmail: "me@example.com", fromName: "Survey Team", config: { host: "127.0.0.1", port, secure: false, user: "me", pass }, ratePerMinute });

test("login is checked against the server", async () => {
  const good = createTransport("smtp", { host: "127.0.0.1", port, secure: false, user: "me", pass: "app-pass" });
  const bad = createTransport("smtp", { host: "127.0.0.1", port, secure: false, user: "me", pass: "wrong" });
  try {
    await good.verify();
    await assert.rejects(bad.verify(), /535|Invalid login|not accepted/);
  } finally {
    good.close();
    bad.close();
  }
});

test("invitations go out with unsubscribe headers; 451 is retried later, 550 fails and suppresses", async () => {
  const acct = await account("app-pass");
  const list = await store.createList("All");
  const ids = [];
  for (const e of ["ann@example.com", "later@example.com", "gone@example.com"]) ids.push(await store.upsertContact({ email: e, name: e.split("@")[0] }));
  await store.addToList(list, ids);
  const campaign = await store.createCampaign({ surveyId: "fb", listId: list, accountId: acct, subject: "Hi {{first_name}}", bodyHtml: "<p>{{survey_link}}</p>" });
  await store.enqueueCampaign(campaign);

  const worker = new MailWorker(store, { baseUrl: "https://surveys.example.com" });
  try {
    assert.deepEqual(await worker.tick(), { sent: 1, failed: 2, deferred: 0, suppressed: 0 });
  } finally {
    worker.stop();
  }
  const msg = sink.messages.find((m) => m.to[0] === "ann@example.com")!;
  assert.equal(msg.headers.subject, "Hi ann");
  assert.match(msg.headers["list-unsubscribe"]!, /^<https:\/\/surveys\.example\.com\/u\/[\w-]+>$/);
  assert.equal(msg.headers["list-unsubscribe-post"], "List-Unsubscribe=One-Click");
  assert.match(msg.headers.from!, /Survey Team/);
  assert.match(msg.raw, /https:\/\/surveys\.example\.com\/s\/fb\?t=/);

  const rows = await store.listQueue({ campaignId: campaign });
  const later = rows.find((r) => r.toEmail === "later@example.com")!;
  assert.equal(later.status, "queued", "a temporary error is retried");
  assert.match(later.lastError!, /451/);
  assert.ok(later.nextAttemptAt > new Date(Date.now() + 50_000).toISOString(), "after a backoff");
  const gone = rows.find((r) => r.toEmail === "gone@example.com")!;
  assert.equal(gone.status, "failed");
  assert.ok(await store.isSuppressed("gone@example.com"), "a 550 bounce suppresses the address");
  assert.equal((await store.getCampaign(campaign))!.status, "sending", "not done while a retry waits");

  // The retry is due an hour later; the server still says 451, so the attempt count grows.
  const [due] = await store.claimDue(10, 120, new Date(Date.now() + 3_600_000));
  assert.equal(due!.attempts, 2);
  await store.markFailed(due!.id, "451 again");
  assert.ok((await store.findByToken(later.token))!.nextAttemptAt > new Date(Date.now() + 200_000).toISOString(), "the second wait is longer (4 min)");
  await store.cancelQueued(due!.id);
  await store.finishCampaigns();
  assert.equal((await store.getCampaign(campaign))!.status, "done");
});

test("the per-minute rate limit defers the rest", async () => {
  const acct = await account("app-pass", 1);
  const before = sink.messages.length;
  for (const e of ["x1@example.com", "x2@example.com"]) await store.enqueueEmail({ accountId: acct, toEmail: e, subject: "s", bodyHtml: "{{survey_link}}", sendAt: new Date(Date.now() - 1000).toISOString() });
  const worker = new MailWorker(store, { baseUrl: "http://localhost" });
  try {
    assert.deepEqual(await worker.tick(), { sent: 1, failed: 0, deferred: 1, suppressed: 0 });
  } finally {
    worker.stop();
  }
  assert.equal(sink.messages.length, before + 1);
});

test("admin email settings: pause all sending, attempts before failing, no bounce suppression, account defaults", async () => {
  await store.updateSettings({ "email.defaultRatePerMinute": 7, "email.defaultFromName": "CX Team", "email.defaultDailyLimit": 400 });
  const acct = await store.addMailAccount({ name: "Defaults", provider: "smtp", fromEmail: "me@example.com", config: { host: "127.0.0.1", port, secure: false, user: "me", pass: "app-pass" } });
  const a = (await store.listMailAccounts()).find((x) => x.id === acct)!;
  assert.deepEqual([a.ratePerMinute, a.dailyLimit], [7, 400]);
  assert.equal((await store.getMailAccountSecret(acct)).fromName, "CX Team");

  const q = await store.enqueueEmail({ accountId: acct, toEmail: "paused@example.com", kind: "test", subject: "s", bodyHtml: "<p>x</p>", sendAt: new Date(Date.now() - 60_000).toISOString() });
  const worker = new MailWorker(store, { baseUrl: "https://surveys.example.com" });
  try {
    await store.updateSettings({ "email.queuePaused": true });
    assert.deepEqual(await worker.tick(), { sent: 0, failed: 0, deferred: 0, suppressed: 0 });
    assert.equal((await store.findByToken(q.token))!.status, "queued", "paused: the email waits");
    await store.updateSettings({ "email.queuePaused": null });
    assert.equal((await worker.tick()).sent, 1);

    // One attempt only, and a 550 no longer suppresses the address.
    await store.updateSettings({ "email.maxAttempts": 1, "email.suppressHardBounces": false });
    const t = await store.enqueueEmail({ accountId: acct, toEmail: "later@example.com", kind: "test", subject: "s", bodyHtml: "x", sendAt: new Date(Date.now() - 60_000).toISOString() });
    const g = await store.enqueueEmail({ accountId: acct, toEmail: "gone@example.com", kind: "test", subject: "s", bodyHtml: "x", sendAt: new Date(Date.now() - 60_000).toISOString() });
    await store.unsuppress("gone@example.com").catch(() => {});
    await worker.tick();
    assert.equal((await store.findByToken(t.token))!.status, "failed", "451 with maxAttempts 1 fails at once");
    assert.equal((await store.findByToken(g.token))!.status, "failed");
    assert.equal(await store.isSuppressed("gone@example.com"), false);
  } finally {
    worker.stop();
    await store.updateSettings({ "email.maxAttempts": null, "email.suppressHardBounces": null, "email.defaultRatePerMinute": null, "email.defaultFromName": null, "email.defaultDailyLimit": null });
  }
});
