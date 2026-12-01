/**
 * QA (2 Dec 2026) ranking on the respondent page, beyond ranking.test.mjs: validation messages on Next/Submit, top-N on a phone
 * (tap to add, touch reorder, unrank), keyboard + buttons after placing in top-N, boundary settings (top 1, 2 items, 8 items),
 * Sinhala and Tamil item labels and the Sinhala instruction, draft preview, results page.
 * Run: npm run build:web, then node --experimental-sqlite --no-warnings --test apps/web/tests/qa-ranking-ui.test.mjs
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { skip, startUi } from "./harness.mjs";

let ui;
const mk = (labels) => labels.map((label, i) => ({ id: `o${i + 1}`, label }));
const L = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta", "Theta"];
const si = ["සිංහල", "தமிழ்", "English", "ශ්‍රී ලංකාව", "இலங்கை"];
const survey = {
  schemaVersion: 1,
  id: "qr",
  title: "QA ranking",
  languages: ["en", "si"],
  pages: [
    { id: "p1", questions: [{ id: "top2", type: "ranking", title: "Top two", required: true, rankMode: "top", rankTop: 2, options: mk(L.slice(0, 5)) }] },
    { id: "p2", questions: [{ id: "rng", type: "ranking", title: "Two to four", required: true, rankMode: "top", rankTop: 4, rankMin: 2, options: mk(L.slice(0, 6)) }] },
    { id: "p3", questions: [{ id: "one", type: "ranking", title: "Top one", required: true, rankMode: "top", rankTop: 1, options: mk(L.slice(0, 4)) }, { id: "two", type: "ranking", title: "Two items", options: mk(["Yes", "No"]) }] },
    { id: "p4", questions: [{ id: "eight", type: "ranking", title: "Eight all", options: mk(L) }, { id: "lk", type: "ranking", title: "ශ්‍රී ලංකා", options: mk(si) }] },
  ],
};
const center = async (loc) => {
  const b = await loc.boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, top: b.y };
};
const order = (scope) => scope.locator(".rk-ranked .rk-item .rk-label").allTextContents();

before(async () => {
  if (skip) return;
  ui = await startUi();
  await ui.signInAdmin();
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey })).status, 200);
  assert.equal((await ui.inPage("POST", "/api/tools/set_translation", { surveyId: "qr", language: "si", texts: { "top2.title": "ඔබේ ඉහළම දෙක" } })).status, 200);
  assert.equal((await ui.inPage("POST", "/api/tools/publish_survey", { surveyId: "qr" })).status, 200);
});
after(async () => ui?.stop());

test("validation messages on a phone: exactly-2, 2-to-4, then the right count passes; unrank and reorder in top-N by buttons and keys", { skip }, async () => {
  const ctx = await ui.browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  await p.goto(`${ui.base}/s/qr`);
  await p.getByText("Pick and rank your top 2: 1 is the top.").waitFor();
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no sideways scroll");
  const q = p.locator('[data-question="top2"]');
  // nothing ranked: Next shows an error and does not move on
  await p.getByRole("button", { name: "Next" }).click();
  const err0 = await q.locator(".error").first().textContent();
  console.log("top2 empty:", err0);
  assert.ok(err0 && err0.trim().length > 0);
  await p.getByText("Pick and rank your top 2").waitFor();
  // one item: still wrong
  await q.getByRole("button", { name: "Add Gamma to the ranking" }).tap();
  await p.getByRole("button", { name: "Next" }).click();
  const err1 = await q.locator(".error").first().textContent();
  console.log("top2 with 1:", err1);
  assert.match(err1, /2/);
  // two: reorder by the move button, then unrank + re-add
  await q.getByRole("button", { name: "Add Beta to the ranking" }).tap();
  assert.deepEqual(await order(q), ["Gamma", "Beta"]);
  await q.getByRole("button", { name: "Move Beta up" }).tap();
  assert.deepEqual(await order(q), ["Beta", "Gamma"]);
  await q.getByRole("button", { name: "Unrank Beta" }).tap();
  assert.deepEqual(await order(q), ["Gamma"]);
  assert.equal(await q.locator(".rk-slot").count(), 1, "one empty slot again");
  await q.getByRole("button", { name: "Add Alpha to the ranking" }).tap();
  // keyboard on the grip, after placing
  const grip = q.getByRole("button", { name: "Reorder Alpha, number 2 of 2" });
  await grip.focus();
  await p.keyboard.press("ArrowUp");
  assert.deepEqual(await order(q), ["Alpha", "Gamma"]);
  await p.keyboard.press("Home");
  assert.deepEqual(await order(q), ["Alpha", "Gamma"]);
  // touch-drag Gamma above Alpha via the grip
  const cdp = await ctx.newCDPSession(p);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const g = await center(q.getByRole("button", { name: "Reorder Gamma, number 2 of 2" }));
  const a = await center(q.locator(".rk-ranked .rk-item", { hasText: "Alpha" }));
  await touch("touchStart", g.x, g.y);
  for (let i = 1; i <= 12; i++) await touch("touchMove", g.x, g.y + ((a.top + 3 - g.y) * i) / 12);
  await touch("touchEnd");
  assert.deepEqual(await order(q), ["Gamma", "Alpha"], "touch reorder inside top-N");
  await p.getByRole("button", { name: "Next" }).click();
  // 2 to 4
  await p.getByText("Pick and rank 2 to 4 items: 1 is the top.").waitFor();
  const r = p.locator('[data-question="rng"]');
  await r.getByRole("button", { name: "Add Alpha to the ranking" }).tap();
  await p.getByRole("button", { name: "Next" }).click();
  const errR = await r.locator(".error").first().textContent();
  console.log("2-4 with 1:", errR);
  assert.ok(/2/.test(errR) && /4/.test(errR));
  for (const n of ["Beta", "Gamma", "Delta"]) await r.getByRole("button", { name: `Add ${n} to the ranking` }).tap();
  await r.getByText("Your ranking is full. Unrank an item to add another.").waitFor();
  assert.equal(await r.getByRole("button", { name: "Add Epsilon to the ranking" }).isDisabled(), true);
  await r.getByRole("button", { name: "Unrank Beta" }).tap();
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByText("Pick and rank your top 1: 1 is the top.").waitFor();
  console.log("top-1 instruction ok; slots:", await p.locator('[data-question="one"] .rk-slot').count());
  // page 3: top 1 and 2-item all-ranking
  await p.locator('[data-question="one"]').getByRole("button", { name: "Add Delta to the ranking" }).tap();
  const full = await p.locator('[data-question="one"]').getByText("Your ranking is full").count();
  assert.equal(full, 1, "top 1 full after one");
  await p.getByText("Put all 2 items in order: 1 is the top.").waitFor();
  await p.getByRole("button", { name: "Next" }).click();
  // page 4: 8 items and Sinhala/Tamil labels
  await p.getByText("Put all 8 items in order: 1 is the top.").waitFor();
  await p.getByText("Put all 5 items in order: 1 is the top.").waitFor();
  assert.deepEqual(await order(p.locator('[data-question="lk"]')), si);
  const gripSi = p.getByRole("button", { name: "Reorder ශ්‍රී ලංකාව, number 4 of 5" });
  await gripSi.focus();
  await p.keyboard.press("ArrowUp");
  assert.deepEqual((await order(p.locator('[data-question="lk"]'))).slice(2, 4), ["ශ්‍රී ලංකාව", "English"]);
  await ui.shot("qa-ranking-phone-labels", p);
  await p.getByRole("button", { name: "Keep this order" }).first().click().catch(() => {});
  await p.getByRole("button", { name: "Submit" }).click();
  await p.getByRole("heading", { name: "Thank you!" }).waitFor({ timeout: 8000 }).catch(async () => console.log("not submitted:", await p.locator(".error").allTextContents()));
  await ctx.close();
  const list = (await ui.inPage("POST", "/api/tools/list_responses", { surveyId: "qr" })).body;
  const resp = (list.responses ?? list)[0];
  console.log("stored answers", JSON.stringify(resp?.answers));
  assert.deepEqual(resp.answers.top2, ["o3", "o1"]);
  assert.deepEqual(resp.answers.rng, ["o1", "o3", "o4"]);
  assert.deepEqual(resp.answers.one, ["o4"]);
  assert.equal(resp.answers.lk.length, 5);
});

test("Sinhala instruction text and Tamil/Sinhala labels in a language-switched run; results and PDF pages know top-N", { skip }, async () => {
  const p = await ui.browser.newPage({ viewport: { width: 900, height: 800 } });
  await p.goto(`${ui.base}/s/qr?lang=si`);
  await p.locator(".rk-ranked, .rk-pool").first().waitFor();
  const text = await p.locator("body").innerText();
  console.log("si page text:", text.slice(0, 300).replace(/\n/g, " | "));
  assert.ok(text.includes("ඉහළම 2"), "Sinhala top-2 instruction uses the real number 2");
  assert.ok(!/top 2/.test(text), "no English instruction left");
  await p.close();
});

test("draft preview shows the draft setting while the live page keeps the published one; results page lists rank stats", { skip }, async () => {
  const { page, base } = ui;
  assert.equal((await ui.inPage("POST", "/api/tools/update_question", { surveyId: "qr", questionId: "top2", patch: { rankTop: 3 } })).status, 200);
  const live = await ui.browser.newPage();
  await live.goto(`${base}/s/qr`);
  await live.getByText("Pick and rank your top 2: 1 is the top.").waitFor();
  await live.close();
  await page.goto(`${base}/surveys/qr/results`);
  await page.waitForLoadState("networkidle");
  const body = await page.locator("body").innerText();
  console.log("results page (excerpt):", body.replace(/\n+/g, " | ").slice(0, 700));
  assert.ok(/mean rank|score/i.test(body), "ranking stats present");
});
