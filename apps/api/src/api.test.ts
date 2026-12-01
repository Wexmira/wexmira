import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { Store } from "@wexmira/db";
import type { Survey } from "@wexmira/schema";
import { createApp } from "./app.js";

const body = async (r: Response): Promise<any> => r.json();

const store = await Store.open(":memory:");
const app = createApp({ store, apiKey: "k-test" });
let base = "";

before(async () => {
  const survey = JSON.parse(readFileSync(new URL("../../../packages/schema/examples/cx-nps.json", import.meta.url), "utf8")) as Survey;
  await store.createSurvey(survey);
  await store.publish("cx-nps-2027q1");
  await new Promise<void>((r) => app.listen(0, r));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
after(async () => {
  app.close();
  await store.close();
});

test("public survey and response collection", async () => {
  const s = await body(await fetch(`${base}/api/public/surveys/cx-nps-2027q1`));
  assert.equal(s.version, 1);
  const bad = await fetch(`${base}/api/public/surveys/cx-nps-2027q1/responses`, { method: "POST", body: JSON.stringify({ answers: { role: "user" } }) });
  assert.equal(bad.status, 422);
  const ok = await fetch(`${base}/api/public/surveys/cx-nps-2027q1/responses`, { method: "POST", body: JSON.stringify({ answers: { role: "user", nps: 8 } }) });
  assert.deepEqual(await body(ok).then((j) => [j.status, j.ending]), ["complete", "thanks"]);
});

test("partial responses can be continued", async () => {
  const p = await body(await fetch(`${base}/api/public/surveys/cx-nps-2027q1/responses`, { method: "POST", body: JSON.stringify({ answers: { role: "buyer" }, finished: false }) }));
  assert.equal(p.status, "partial");
  const done = await body(await fetch(`${base}/api/public/surveys/cx-nps-2027q1/responses`, { method: "POST", body: JSON.stringify({ responseId: p.responseId, answers: { role: "buyer", nps: 10 } }) }));
  assert.equal(done.status, "complete");
});

test("one-click unsubscribe (RFC 8058) suppresses the address", async () => {
  const { token } = await store.enqueueEmail({ toEmail: "x@example.com", subject: "s", bodyHtml: "b" });
  const page = await fetch(`${base}/u/${token}`);
  assert.match(await page.text(), /Unsubscribe/);
  const r = await fetch(`${base}/u/${token}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
  assert.equal(r.status, 200);
  assert.ok(await store.isSuppressed("X@example.com"));
});

test("admin export needs the API key", async () => {
  assert.equal((await fetch(`${base}/api/surveys/cx-nps-2027q1/export?format=csv`)).status, 401);
  const r = await fetch(`${base}/api/surveys/cx-nps-2027q1/export?format=sav`, { headers: { authorization: "Bearer k-test" } });
  assert.equal(r.status, 200);
  assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0, 4).toString(), "$FL2");
});

test("invitation tokens: personal links fill hidden fields; identification and one response per person are enforced", async () => {
  const list = await store.createList("Pilot");
  const contact = await store.upsertContact({ email: "p@example.com", name: "Pia", attributes: { segment: "smb", customer_id: "C9" } });
  await store.addToList(list, [contact]);
  await store.createLinks("cx-nps-2027q1", list);
  const [link] = await store.listLinks("cx-nps-2027q1");
  const s = await body(await fetch(`${base}/api/public/surveys/cx-nps-2027q1?t=${link!.token}`));
  assert.deepEqual([s.invited, s.hidden.segment, s.hidden.customer_id, s.savePartial], [true, "smb", "C9", true]);
  assert.equal((await body(await fetch(`${base}/api/public/surveys/cx-nps-2027q1?t=wrong`))).invited, false, "an unknown token is just no token");

  const { survey } = await store.getDraft("cx-nps-2027q1");
  await store.saveDraft("cx-nps-2027q1", { ...survey, settings: { ...survey.settings, identification: "required", oneResponsePerPerson: true } });
  assert.equal((await fetch(`${base}/api/public/surveys/cx-nps-2027q1`)).status, 403);
  const post = (b: unknown) => fetch(`${base}/api/public/surveys/cx-nps-2027q1/responses`, { method: "POST", body: JSON.stringify(b) });
  assert.equal((await post({ answers: { role: "user", nps: 8 } })).status, 403);
  const r = await post({ token: link!.token, answers: { role: "user", nps: 8 } });
  assert.equal(r.status, 200);
  const stored = (await store.getResponse((await body(r)).responseId))!;
  assert.deepEqual([stored.contactId, stored.hidden.customer_id], [contact, "C9"]);
  assert.equal((await fetch(`${base}/api/public/surveys/cx-nps-2027q1?t=${link!.token}`)).status, 409, "the link was used");
  assert.equal((await post({ token: link!.token, answers: { role: "user", nps: 9 } })).status, 409);
  await store.saveDraft("cx-nps-2027q1", survey);
});

test("collection rules close the public link with a reason", async () => {
  const { survey } = await store.getDraft("cx-nps-2027q1");
  await store.saveDraft("cx-nps-2027q1", { ...survey, settings: { ...survey.settings, closeAt: "2020-01-01T00:00:00Z" } });
  const r = await fetch(`${base}/api/public/surveys/cx-nps-2027q1`);
  assert.equal(r.status, 410);
  assert.match((await body(r)).error, /close date/);
  await store.saveDraft("cx-nps-2027q1", { ...survey, settings: { ...survey.settings, responseLimit: 1 } });
  assert.match((await body(await fetch(`${base}/api/public/surveys/cx-nps-2027q1`))).error, /response limit \(1\) is reached/);
  await store.saveDraft("cx-nps-2027q1", survey);
  assert.equal((await fetch(`${base}/api/public/surveys/cx-nps-2027q1`)).status, 200);
});

test("export options on the download route: status, date range, questions, header labels, metadata; bad options are 400", async () => {
  const get = (q: string) => fetch(`${base}/api/surveys/cx-nps-2027q1/export?${q}`, { headers: { authorization: "Bearer k-test" } });
  const all = await (await get("format=csv")).text();
  const rows = all.trim().split("\r\n").length - 1;
  assert.ok(rows >= 3);
  const slim = await (await get("format=csv&meta=0&questions=nps,role&header=labels")).text();
  const [head, ...lines] = slim.replace(/^﻿/, "").trim().split("\r\n");
  assert.match(head!, /^customer_id,"?smb or enterprise, from the invitation"?,.*How likely/);
  assert.ok(!head!.includes("Response ID"));
  assert.equal(lines.length, rows);
  assert.equal((await (await get(`format=csv&since=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`)).text()).trim().split("\r\n").length, 1, "nothing changed in the future");
  assert.equal((await (await get("format=csv&until=2020-01-01")).text()).trim().split("\r\n").length, 1);
  const partial = (await (await get("format=csv&status=partial")).text()).trim().split("\r\n").length - 1;
  assert.equal(partial, 0);
  for (const [q, msg] of [["format=pdf", /format must be/], ["format=csv&status=done", /Unknown status: done/], ["format=csv&since=yesterday", /since must be an ISO/], ["format=csv&questions=nope", /Not questions of version 1: nope/], ["format=csv&language=fr", /no 'fr' translation/]] as const) {
    const r = await get(q);
    assert.equal(r.status, 400, q);
    assert.match((await body(r)).error, msg);
  }
  const xlsx = Buffer.from(await (await get("format=xlsx&questions=nps&labels=1")).arrayBuffer());
  assert.equal(xlsx.subarray(0, 2).toString(), "PK");
});
