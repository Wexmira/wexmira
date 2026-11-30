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
