/**
 * Ranking on the respondent page (regression: it always said "rank 3" and
 * had no drag and drop): the instruction follows the question's setting,
 * items move by mouse drag, by touch drag on the grip (phone viewport), by the
 * arrow keys and by the move buttons; top-N picks from a pool, can unrank and
 * stops at N; a multi-select stops at maxSelect. The editor sets "rank how
 * many" too. Answers must be accepted by the server's engine.
 *
 * Run: npm run test:ui (builds first).
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { skip, startUi } from "./harness.mjs";

let ui;
const names = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"];
const items = (n) => names.slice(0, n).map((label) => ({ id: label.toLowerCase(), label }));
const survey = {
  schemaVersion: 1,
  id: "rank",
  title: "Ranking",
  pages: [
    { id: "p1", questions: [{ id: "full", type: "ranking", title: "Order these", required: true, options: items(5) }] },
    {
      id: "p2",
      questions: [
        { id: "top", type: "ranking", title: "Your top three", required: true, rankMode: "top", rankTop: 3, options: items(6) },
        { id: "pick", type: "multiple_choice", title: "Pick two at most", maxSelect: 2, options: items(4) },
      ],
    },
  ],
};

const order = (p, scope = p) => scope.locator(".rk-ranked .rk-item .rk-label").allTextContents();
const center = async (loc) => {
  const b = await loc.boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, top: b.y, bottom: b.y + b.height };
};
async function mouseDrag(p, from, toY) {
  const a = await center(from);
  await p.mouse.move(a.x, a.y);
  await p.mouse.down();
  for (let i = 1; i <= 12; i++) await p.mouse.move(a.x, a.y + ((toY - a.y) * i) / 12);
  await p.mouse.up();
}

before(async () => {
  if (skip) return;
  ui = await startUi();
  await ui.signInAdmin();
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey })).status, 200);
  assert.equal((await ui.inPage("POST", "/api/tools/publish_survey", { surveyId: "rank" })).status, 200);
});
after(async () => ui?.stop());

test("desktop: drag, keys and buttons order every item; top 3 from a pool with unrank; maxSelect stops at 2", { skip }, async () => {
  const { browser, base } = ui;
  const p = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await p.goto(`${base}/s/rank`);
  await p.getByText("Put all 5 items in order: 1 is the top.").waitFor();
  assert.equal(await p.getByText(/rank 3/i).count(), 0, "never a fixed 'rank 3'");
  assert.deepEqual(await order(p), ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"]);
  assert.deepEqual(await p.locator(".rk-ranked .rk-num").allTextContents(), ["1", "2", "3", "4", "5"]);

  // Mouse: Epsilon to the top.
  const alpha = await center(p.locator(".rk-item", { hasText: "Alpha" }));
  await mouseDrag(p, p.locator(".rk-item", { hasText: "Epsilon" }).locator(".rk-label"), alpha.top + 4);
  assert.deepEqual(await order(p), ["Epsilon", "Alpha", "Beta", "Gamma", "Delta"]);
  // Keyboard on the grip: Alpha one down, then End.
  const grip = p.getByRole("button", { name: "Reorder Alpha, number 2 of 5" });
  await grip.focus();
  await p.keyboard.press("ArrowDown");
  assert.deepEqual(await order(p), ["Epsilon", "Beta", "Alpha", "Gamma", "Delta"]);
  await p.keyboard.press("End");
  assert.deepEqual(await order(p), ["Epsilon", "Beta", "Gamma", "Delta", "Alpha"]);
  assert.match(await p.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? ""), /Reorder Alpha, number 5 of 5/, "focus stays on the moved item");
  // Buttons: Beta up.
  await p.getByRole("button", { name: "Move Beta up" }).click();
  assert.deepEqual(await order(p), ["Beta", "Epsilon", "Gamma", "Delta", "Alpha"]);
  await p.getByRole("button", { name: "Next" }).click();

  // Top 3 of 6.
  await p.getByText("Pick and rank your top 3: 1 is the top.").waitFor();
  const q = p.locator('[data-question="top"]');
  assert.equal(await q.locator(".rk-slot").count(), 3, "three empty numbered slots");
  await q.getByRole("button", { name: "Add Gamma to the ranking" }).click();
  // Drag Zeta from the pool to the top of the ranking.
  const first = await center(q.locator(".rk-ranked .rk-item").first());
  await mouseDrag(p, q.locator(".rk-pool .rk-item", { hasText: "Zeta" }).locator(".rk-label"), first.top + 4);
  assert.deepEqual(await order(p, q), ["Zeta", "Gamma"]);
  // A tap (click) on a pool item ranks it too.
  await q.locator(".rk-pool .rk-item", { hasText: "Alpha" }).locator(".rk-label").click();
  assert.deepEqual(await order(p, q), ["Zeta", "Gamma", "Alpha"]);
  await q.getByText("Your ranking is full. Unrank an item to add another.").waitFor();
  assert.equal(await q.getByRole("button", { name: "Add Beta to the ranking" }).isDisabled(), true);
  await q.getByRole("button", { name: "Unrank Gamma" }).click();
  assert.deepEqual(await order(p, q), ["Zeta", "Alpha"]);
  // Drag a ranked item back to the pool: unranked.
  const pool = await center(q.locator(".rk-pool"));
  await mouseDrag(p, q.locator(".rk-ranked .rk-item", { hasText: "Alpha" }).locator(".rk-label"), pool.y);
  assert.deepEqual(await order(p, q), ["Zeta"]);
  await q.getByRole("button", { name: "Add Delta to the ranking" }).click();
  await q.getByRole("button", { name: "Add Beta to the ranking" }).click();
  assert.deepEqual(await q.locator(".rk-ranked .rk-num").allTextContents(), ["1", "2", "3"]);

  // maxSelect 2: the third box is disabled, the hint says so.
  const pick = p.locator('[data-question="pick"]');
  await pick.getByText("Choose up to 2").waitFor();
  await pick.getByText("Alpha").click();
  await pick.getByText("Beta").click();
  assert.equal(await pick.getByRole("checkbox").nth(2).isDisabled(), true);
  await pick.getByText("Beta").click();
  assert.equal(await pick.getByRole("checkbox").nth(2).isDisabled(), false, "unticking frees a place");
  await pick.getByText("Delta").click();
  await ui.shot("ranking-top3", p);
  await p.getByRole("button", { name: "Submit" }).click();
  await p.getByRole("heading", { name: "Thank you!" }).waitFor();
  await p.close();

  const list = (await ui.inPage("POST", "/api/tools/list_responses", { surveyId: "rank" })).body;
  const r = (list.responses ?? list)[0];
  assert.equal(r.status, "complete");
  assert.deepEqual(r.answers.full, ["beta", "epsilon", "gamma", "delta", "alpha"]);
  assert.deepEqual(r.answers.top, ["zeta", "delta", "beta"]);
  assert.deepEqual(r.answers.pick, ["alpha", "delta"]);
});

test("phone: touch drag on the grip, nothing wider than the screen, Keep this order", { skip }, async () => {
  const { browser, base } = ui;
  const ctx = await browser.newContext({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  await p.goto(`${base}/s/rank`);
  await p.getByText("Put all 5 items in order: 1 is the top.").waitFor();
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no sideways scrolling");
  const cdp = await ctx.newCDPSession(p);
  const touch = async (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const grip = await center(p.getByRole("button", { name: "Reorder Delta, number 4 of 5" }));
  const alpha = await center(p.locator(".rk-item", { hasText: "Alpha" }));
  await touch("touchStart", grip.x, grip.y);
  for (let i = 1; i <= 12; i++) await touch("touchMove", grip.x, grip.y + ((alpha.top + 4 - grip.y) * i) / 12);
  await touch("touchEnd");
  assert.deepEqual(await order(p), ["Delta", "Alpha", "Beta", "Gamma", "Epsilon"]);
  await ui.shot("ranking-phone", p);
  await p.getByRole("button", { name: "Next" }).click();
  await p.getByText("Pick and rank your top 3: 1 is the top.").waitFor();
  await p.getByRole("button", { name: "Back" }).click();
  await p.getByText("Put all 5 items in order: 1 is the top.").waitFor();
  assert.deepEqual(await order(p), ["Delta", "Alpha", "Beta", "Gamma", "Epsilon"], "the order is kept when coming back");
  await ctx.close();

  // Agreeing with the shown order needs one click on Keep this order.
  const p2 = await browser.newPage({ viewport: { width: 800, height: 800 } });
  await p2.goto(`${base}/s/rank`);
  await p2.getByRole("button", { name: "Next" }).click();
  await p2.locator(".error").first().waitFor();
  await p2.getByRole("button", { name: "Keep this order" }).click();
  await p2.getByRole("button", { name: "Next" }).click();
  await p2.getByText("Pick and rank your top 3: 1 is the top.").waitFor();
  await p2.close();
});

test("editor: rank how many (all items or top N with a minimum)", { skip }, async () => {
  const { page, base } = ui;
  const get = async () => (await ui.inPage("POST", "/api/tools/get_survey", { surveyId: "rank" })).body;
  await page.goto(`${base}/surveys/rank/design`);
  const q = page.getByRole("listitem", { name: "Question full" });
  await q.getByText("rank all 5").waitFor();
  let rev = (await get()).revision;
  await q.getByLabel("Ranking mode of full").selectOption("top");
  await page.waitForFunction(async (r) => (await (await fetch("/api/tools/get_survey", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ surveyId: "rank" }) })).json()).revision > r, rev);
  await q.getByText("rank top 3").waitFor();
  rev = (await get()).revision;
  await q.getByLabel("Top N of full").fill("4");
  await q.getByLabel("Top N of full").press("Enter");
  await page.waitForFunction(async (r) => (await (await fetch("/api/tools/get_survey", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ surveyId: "rank" }) })).json()).revision > r, rev);
  rev = (await get()).revision;
  await q.getByLabel("Fewest to rank in full").fill("2");
  await q.getByLabel("Fewest to rank in full").press("Enter");
  await page.waitForFunction(async (r) => (await (await fetch("/api/tools/get_survey", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ surveyId: "rank" }) })).json()).revision > r, rev);
  await q.getByText("Pick and rank 2 to 4 items: 1 is the top.", { exact: false }).waitFor();
  let full = (await get()).survey.pages[0].questions[0];
  assert.deepEqual([full.rankMode, full.rankTop, full.rankMin], ["top", 4, 2]);
  await ui.shot("ranking-editor", page);
  rev = (await get()).revision;
  await q.getByLabel("Ranking mode of full").selectOption("all");
  await page.waitForFunction(async (r) => (await (await fetch("/api/tools/get_survey", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ surveyId: "rank" }) })).json()).revision > r, rev);
  full = (await get()).survey.pages[0].questions[0];
  assert.deepEqual([full.rankMode, full.rankTop, full.rankMin], [undefined, undefined, undefined]);
});
