/**
 * UI test for accessibility and fit (QA final pass before v0.2.0): text
 * contrast of the app in light and dark mode (WCAG AA, measured on computed
 * colours over the real backgrounds), a survey's tab bar fully visible at
 * 1366 px and smaller, no sideways scrolling of the Users page on tablets,
 * a skip link as the first Tab stop, and no raw {{piping}} in result titles.
 *
 * Run: npm run test:ui (builds first).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { root, skip, startUi } from "./harness.mjs";

const example = JSON.parse(readFileSync(join(root, "packages/schema/examples/cx-nps.json"), "utf8"));
const S = "cx-nps-2027q1";
let ui;

before(async () => {
  if (skip) return;
  ui = await startUi();
  await ui.signInAdmin();
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey: example })).status, 200);
  assert.equal((await ui.inPage("POST", "/api/tools/publish_survey", { surveyId: S })).status, 200);
  for (const [i, nps] of [10, 9, 8, 2, 5, 9].entries()) {
    const r = await ui.inPage("POST", `/api/public/surveys/${S}/responses`, { answers: { role: i % 2 ? "buyer" : "user", nps, ...(nps >= 9 ? { promoter_why: "Fast delivery" } : {}) }, hidden: { segment: "smb" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  assert.ok([200, 201].includes((await ui.inPage("POST", "/api/users", { email: "viewer@example.com", password: "viewer-pass-1", role: "viewer" })).status));
});
after(async () => ui?.stop());

/** Every visible text element whose colour is under AA against what is really behind it. */
function lowContrast() {
  // Any CSS colour (rgb, oklab, color(srgb ...)) through a 1x1 canvas.
  const cx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgba = (s) => {
    if (!s || s === "transparent") return null;
    cx.clearRect(0, 0, 1, 1);
    cx.fillStyle = "rgba(0,0,0,0)";
    cx.fillStyle = s;
    cx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = cx.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const lum = (c) => {
    const [r, g, b] = c.slice(0, 3).map((v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const behind = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.backgroundImage !== "none") return null; // gradients and pictures: can't tell from one colour
      const c = rgba(cs.backgroundColor);
      if (c && c[3] > 0) layers.push(c);
      if (c && c[3] === 1) break;
    }
    return layers.reduceRight((acc, c) => over(c, acc), [255, 255, 255, 1]);
  };
  const out = [];
  const seen = new Set();
  for (const el of document.querySelectorAll("body *")) {
    if (el.closest(".wx-survey, svg, [disabled], [aria-disabled='true'], .lw-body, .skip-link, option")) continue; // survey themes and charts have their own colours
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!own) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility !== "visible" || Number(cs.opacity) < 1) continue;
    let faded = false;
    for (let e = el.parentElement; e; e = e.parentElement) if (Number(getComputedStyle(e).opacity) < 1) faded = true;
    if (faded) continue;
    const bg = behind(el);
    const fg = rgba(cs.color);
    if (!bg || !fg || fg[3] === 0) continue;
    const size = parseFloat(cs.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
    const need = large ? 3 : 4.5;
    const got = ratio(over(fg, bg), bg);
    const text = el.textContent.trim().slice(0, 40);
    if (got < need - 0.01 && !seen.has(text + cs.color)) {
      seen.add(text + cs.color);
      out.push(`${el.tagName.toLowerCase()}.${[...el.classList].join(".")} "${text}" ${got.toFixed(2)}:1 (${cs.color})`);
    }
  }
  return out;
}

const pages = ["/", "/surveys", "/users", `/surveys/${S}/design`, `/surveys/${S}/results`, `/surveys/${S}/versions`, `/surveys/${S}/screens`, "/admin/general", "/admin/overview", "/email"];

for (const mode of ["light", "dark"]) {
  test(`text contrast is AA or better on the main pages (${mode})`, { skip }, async () => {
    const { page, base } = ui;
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto(base + "/");
    await page.evaluate((m) => (m === "dark" ? localStorage.setItem("wexmira.theme", "dark") : localStorage.removeItem("wexmira.theme")), mode);
    const bad = [];
    for (const path of pages) {
      await page.goto(base + path);
      await page.locator("main h1, main h2").first().waitFor();
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), mode);
      bad.push(...(await page.evaluate(lowContrast)).map((b) => `${path}: ${b}`));
    }
    await page.evaluate(() => localStorage.removeItem("wexmira.theme"));
    assert.deepEqual(bad, [], bad.join("\n"));
  });
}

test("a survey's tab bar shows every tab at 1366, 1280, tablet and phone widths", { skip }, async () => {
  const { page, base } = ui;
  for (const [w, h] of [[1366, 768], [1280, 800], [820, 1180], [390, 844]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${base}/surveys/${S}/design`);
    const nav = page.getByRole("navigation", { name: "Survey sections" });
    await nav.getByRole("link", { name: "Export" }).waitFor();
    const r = await nav.evaluate((n) => {
      const box = n.getBoundingClientRect();
      const tabs = [...n.querySelectorAll("a")].map((a) => ({ t: a.textContent.trim(), ...a.getBoundingClientRect().toJSON() }));
      return { clipped: tabs.filter((a) => a.right > box.right + 1 || a.right > innerWidth || a.left < box.left - 1).map((a) => a.t), scroll: n.scrollWidth - n.clientWidth, page: document.documentElement.scrollWidth - innerWidth };
    });
    assert.deepEqual(r.clipped, [], `${w}px: clipped tabs`);
    assert.ok(r.scroll <= 1, `${w}px: tab bar scrolls by ${r.scroll}px`);
    assert.ok(r.page <= 1, `${w}px: page overflows by ${r.page}px`);
  }
  await page.setViewportSize({ width: 1360, height: 860 });
});

test("the Users page does not scroll sideways on a tablet (820 px)", { skip }, async () => {
  const { page, base } = ui;
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto(`${base}/users`);
  await page.getByRole("table", { name: "Users" }).waitFor();
  const o = await page.evaluate(() => ({ page: document.documentElement.scrollWidth - innerWidth, table: document.querySelector("table.table").getBoundingClientRect().right - innerWidth }));
  assert.ok(o.page <= 1 && o.table <= 1, JSON.stringify(o));
  await page.setViewportSize({ width: 1360, height: 860 });
});

test("the first Tab stop is a skip link that moves focus to the page content", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys`);
  await page.getByRole("heading", { name: "Surveys", exact: true }).waitFor();
  await page.keyboard.press("Tab");
  const first = await page.evaluate(() => ({ text: document.activeElement?.textContent?.trim(), visible: document.activeElement?.getBoundingClientRect().top >= 0 }));
  assert.deepEqual(first, { text: "Skip to content", visible: true });
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "main");
});

test("result titles never show raw {{piping}} tokens", { skip }, async () => {
  const { page, base } = ui;
  for (const tab of ["results", "dashboard"]) {
    await page.goto(`${base}/surveys/${S}/${tab}`);
    await page.getByText("What do you like most, [segment] customer?").first().waitFor();
    assert.equal(await page.getByText("{{").count(), 0, `${tab}: raw piping shown`);
  }
});
