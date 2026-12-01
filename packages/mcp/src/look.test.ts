/**
 * End-to-end over stdio, like Claude Code, Antigravity or Codex: an agent
 * uploads pictures (file, URL, base64), designs a survey's theme, backgrounds,
 * welcome / end / quota-full / closed pages and question pictures, saves and
 * reuses themes and templates, checks the look with a screenshot, and the
 * draft/version rules apply to all of it.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { findBrowser } from "@wexmira/pdf";
import { PNG_1PX } from "@wexmira/db/testing";

const dir = mkdtempSync(join(tmpdir(), "wx-look-"));
const png = Buffer.from(PNG_1PX, "base64");
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="80" viewBox="0 0 240 80"><rect width="240" height="80" rx="12" fill="#0c8599"/><text x="120" y="50" font-size="28" text-anchor="middle" fill="#fff" font-family="sans-serif">Brightcart</text></svg>');
let client: Client;
let pictures: Server;
let picturesUrl = "";

type R = { isError?: boolean; content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] };

async function raw(name: string, args: Record<string, unknown> = {}): Promise<R> {
  return (await client.callTool({ name, arguments: args })) as R;
}
async function call<T = Record<string, any>>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = await raw(name, args);
  const text = r.content.find((c) => c.type === "text") as { text: string };
  const body = JSON.parse(text.text);
  if (r.isError) throw new Error(`${name}: ${JSON.stringify(body)}`);
  return body as T;
}
async function fails(name: string, args: Record<string, unknown>, why: RegExp): Promise<void> {
  const r = await raw(name, args);
  assert.equal(r.isError, true, `${name} should fail`);
  assert.match((r.content[0] as { text: string }).text, why);
}

before(async () => {
  writeFileSync(join(dir, "logo.svg"), svg);
  writeFileSync(join(dir, "pixel.png"), png);
  writeFileSync(join(dir, "secrets.env"), "WEXMIRA_SECRET=x");
  pictures = createServer((req, res) => {
    if (req.url === "/hero.png") return res.writeHead(200, { "content-type": "image/png" }).end(png);
    if (req.url === "/moved") return res.writeHead(302, { location: "/hero.png" }).end();
    if (req.url === "/page.html") return res.writeHead(200, { "content-type": "image/png" }).end("<html>not a picture</html>");
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => pictures.listen(0, "127.0.0.1", ok));
  picturesUrl = `http://127.0.0.1:${(pictures.address() as { port: number }).port}`;
  client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--experimental-sqlite", "--no-warnings", fileURLToPath(new URL("./index.js", import.meta.url))],
      env: { ...(process.env as Record<string, string>), WEXMIRA_DB_URL: join(dir, "look.db"), WEXMIRA_SECRET: "test-secret-0123456789", WEXMIRA_BASE_URL: "https://surveys.test" },
      stderr: "ignore",
    }),
  );
});

after(async () => {
  await client.close();
  pictures.close();
  rmSync(dir, { recursive: true, force: true });
});

let logoUrl = "";
let heroUrl = "";

test("upload_image: local file, base64 and URL, with type, size and address checks", async () => {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  for (const n of ["upload_image", "list_media", "get_media", "update_media", "delete_media", "get_survey_look", "update_survey_theme", "set_background", "set_custom_css", "design_welcome_page", "design_end_page", "design_closed_page", "set_question_image", "set_option_image", "list_themes", "get_theme", "create_theme", "update_theme", "delete_theme", "apply_theme", "save_design_template", "apply_design_template", "preview_survey_screenshot"])
    assert.ok(names.includes(n), `missing ${n}`);
  assert.ok(tools.find((t) => t.name === "delete_media")!.annotations?.destructiveHint);

  const logo = await call("upload_image", { path: join(dir, "logo.svg"), alt: "Brightcart logo" });
  assert.equal(logo.mime, "image/svg+xml");
  assert.match(logo.url, /^\/media\/m[0-9a-f]{16}\/logo\.svg$/);
  assert.equal(logo.absoluteUrl, `https://surveys.test${logo.url}`);
  assert.deepEqual([logo.width, logo.height], [240, 80]);
  logoUrl = logo.url;
  const b64 = await call("upload_image", { base64: `data:image/png;base64,${PNG_1PX}`, name: "pixel.png", alt: "" });
  assert.equal(b64.mime, "image/png");

  await fails("upload_image", { path: join(dir, "secrets.env"), alt: "x" }, /Only picture files/);
  await fails("upload_image", { path: join(dir, "missing.png"), alt: "x" }, /No file/);
  await fails("upload_image", { base64: "%%%", alt: "x" }, /not valid base64/);
  await fails("upload_image", { base64: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>").toString("base64"), alt: "x" }, /not safe/);
  await fails("upload_image", { alt: "x" }, /exactly one/);
  // Local addresses are refused until an admin allows them.
  await fails("upload_image", { url: `${picturesUrl}/hero.png`, alt: "Hero" }, /private or local address/);
  await fails("upload_image", { url: "file:///etc/passwd", alt: "x" }, /Only http and https/);
  await call("update_settings", { settings: { "storage.imageFetchPrivate": true } });
  const hero = await call("upload_image", { url: `${picturesUrl}/moved`, alt: "Hero", name: "hero" });
  assert.equal(hero.duplicate, true, "same bytes as the base64 upload");
  assert.equal(hero.id, b64.id);
  heroUrl = hero.url;
  await fails("upload_image", { url: `${picturesUrl}/page.html`, alt: "x" }, /Not a supported picture/);
  await fails("upload_image", { url: `${picturesUrl}/nope.png`, alt: "x" }, /HTTP 404/);

  const list = await call("list_media", { withUsage: true });
  assert.equal(list.total, 2);
  assert.deepEqual(list.items[0].usedBy, []);
  assert.equal((await call("update_media", { mediaId: logo.id, alt: "Brightcart logo, teal" })).alt, "Brightcart logo, teal");
});

test("design a survey's look: theme, backgrounds, pages, pictures, custom CSS", async () => {
  await call("create_survey", {
    survey: {
      schemaVersion: 1,
      id: "look",
      title: "Brightcart check-in",
      pages: [
        { id: "p1", title: "Your visit", questions: [{ id: "sat", type: "rating", title: "How was your visit?", max: 5 }, { id: "fav", type: "image_picker", title: "Favourite aisle", options: [{ id: "fruit", label: "Fruit", imageUrl: "https://example.com/fruit.png" }, { id: "bakery", label: "Bakery", imageUrl: "https://example.com/bakery.png" }] }] },
        { id: "p2", questions: [{ id: "why", type: "open_text", title: "Why?" }] },
      ],
      endings: [{ id: "thanks", kind: "complete", title: "Thanks!" }],
    },
  });
  let r = await call("update_survey_theme", { surveyId: "look", theme: { primaryColor: "#0c8599", mode: "auto", dark: { primaryColor: "#66d9e8" }, logoUrl, logoAlt: "Brightcart", logoPosition: "center", button: { style: "filled", radius: 40 }, progressBar: { style: "steps" }, header: { title: "Brightcart", textColor: "#ffffff" }, footer: { text: "We never share your answers.", links: [{ label: "Privacy", url: "https://example.com/privacy" }] } } });
  assert.equal(r.ok, true);
  await fails("update_survey_theme", { surveyId: "look", theme: { primaryColor: "teal" } }, /does not fit the survey format/);
  r = await call("set_background", { surveyId: "look", target: "survey", background: { color: "#e3fafc", gradient: { angle: 160, stops: [{ color: "#e3fafc" }, { color: "#fff9db" }] } } });
  r = await call("set_background", { surveyId: "look", target: "header", background: { color: "#0b7285", image: { url: heroUrl, fit: "cover", opacity: 0.4 } } });
  r = await call("set_background", { surveyId: "look", target: "page", targetId: "p2", background: { image: { url: heroUrl, blur: 8 }, overlay: { color: "#000000", opacity: 0.3 } } });
  await fails("set_background", { surveyId: "look", target: "welcome", background: { color: "#000000" } }, /no welcome page yet/);
  await fails("set_background", { surveyId: "look", target: "page", targetId: "p9", background: { color: "#000000" } }, /No page 'p9'/);

  await call("design_welcome_page", { surveyId: "look", title: "Two minutes about your visit", message: "Help us make Brightcart better.", layout: "centered", estimatedMinutes: 2, image: { url: heroUrl, alt: "Our store", position: "top" }, blocks: [{ type: "heading", text: "What we ask", level: 3 }, { type: "text", text: "Three short questions." }] });
  await call("set_background", { surveyId: "look", target: "welcome", background: { color: "#fff9db" } });
  await call("design_end_page", { surveyId: "look", endingId: "thanks", message: "Your answers are in.", blocks: [{ type: "button", label: "Back to the shop", url: "https://example.com" }], redirectUrl: "https://example.com/thanks", redirectDelaySeconds: 5, showCountdown: true });
  await call("design_end_page", { surveyId: "look", endingId: "full", kind: "quota_full", title: "We have enough answers from your group", buttons: [{ label: "See our offers", url: "https://example.com/offers", style: "secondary" }] });
  await call("design_closed_page", { surveyId: "look", title: "This check-in is closed", blocks: [{ type: "countdown", until: "2027-01-04T09:00:00+05:30", label: "The next one opens in", doneText: "Open now" }] });
  await call("set_question_image", { surveyId: "look", questionId: "sat", image: { url: heroUrl, alt: "The checkout", position: "right", width: 160 } });
  await call("set_option_image", { surveyId: "look", questionId: "fav", optionId: "fruit", imageUrl: heroUrl });
  await fails("set_option_image", { surveyId: "look", questionId: "sat", optionId: "x", imageUrl: heroUrl }, /convert_question/);

  await fails("set_custom_css", { surveyId: "look", css: "@import url(https://x.example/a.css); .q { position: fixed }" }, /@import[\s\S]*position: fixed/);
  const css = await call("set_custom_css", { surveyId: "look", css: ".q-label { letter-spacing: .01em } body { font-feature-settings: 'ss01' }" });
  assert.match(css.scopedCss, /\.wx-survey \.q-label\{letter-spacing: \.01em\}/);

  const look = await call("get_survey_look", { surveyId: "look" });
  assert.equal(look.theme.logoUrl, logoUrl);
  assert.equal(look.welcome.layout, "centered");
  assert.deepEqual(look.endings.map((e: { id: string }) => e.id), ["thanks", "full"]);
  assert.equal(look.closedPage.blocks[0].type, "countdown");
  assert.deepEqual(Object.keys(look.pageBackgrounds), ["p2"]);
  assert.equal(look.media.length, 2);
  assert.ok(look.pictures.some((p: { where: string }) => p.where === "sat.image"));
  assert.deepEqual(look.customCssProblems, []);

  // The media library now knows who uses what, and guards deletes.
  const logoId = logoUrl.split("/")[2]!;
  assert.deepEqual((await call("get_media", { mediaId: logoId })).usedBy, [{ surveyId: "look", title: "Brightcart check-in", draft: true, versions: [] }]);
  await fails("delete_media", { mediaId: logoId }, /still used by look \(draft\)/);

  // Translations cover the new texts.
  const t = await call("get_translations", { surveyId: "look", language: "si", missingOnly: true });
  const keys = t.texts.map((x: { key: string }) => x.key);
  for (const k of ["welcome.blocks.1.text", "welcome.image.alt", "thanks.blocks.0.label", "full.buttons.0", "closedPage.blocks.0.label", "theme.header.title", "theme.footer.links.0", "sat.image.alt"]) assert.ok(keys.includes(k), k);
});

test("themes and templates: built-in, saved, applied, reused", async () => {
  const list = await call("list_themes");
  assert.ok(list.themes.some((x: { id: string }) => x.id === "builtin:lagoon"));
  const saved = await call("create_theme", { name: "Brightcart", fromSurveyId: "look", description: "Teal, centred logo" });
  assert.equal(saved.data.primaryColor, "#0c8599");
  const night = await call("create_theme", { name: "Brightcart night", basedOn: "builtin:night", theme: { primaryColor: "#66d9e8" } });
  assert.equal(night.data.preset, "dark");
  await fails("create_theme", { name: "Bad", theme: { radius: 99 } }, /does not fit the format/);
  await fails("create_theme", { name: "Brightcart", theme: { radius: 4 } }, /already exists/);
  await fails("update_theme", { themeId: "builtin:night", name: "x" }, /can't be changed/);
  assert.equal((await call("update_theme", { themeId: night.id, theme: { radius: 20 } })).data.radius, 20);

  await call("create_survey", { title: "Second survey", id: "second" });
  await call("update_survey_theme", { surveyId: "second", theme: { logoUrl, logoAlt: "Logo", primaryColor: "#000000" } });
  await call("apply_theme", { surveyId: "second", themeId: night.id, keep: ["logo"] });
  let look = await call("get_survey_look", { surveyId: "second" });
  assert.equal(look.theme.primaryColor, "#66d9e8");
  assert.equal(look.theme.logoUrl, logoUrl, "kept");
  await call("apply_theme", { surveyId: "second", themeId: "builtin:minimal" });
  assert.equal((await call("get_survey_look", { surveyId: "second" })).theme.logoUrl, undefined);

  const tpl = await call("save_design_template", { surveyId: "look", name: "Brightcart pages", description: "Theme, welcome, end and closed pages" });
  assert.deepEqual(Object.keys(tpl.data).sort(), ["closedPage", "endings", "theme", "welcome"]);
  assert.deepEqual((await call("list_themes", { kind: "template" })).templates.map((x: { name: string }) => x.name), ["Brightcart pages"]);
  await call("apply_design_template", { surveyId: "second", templateId: tpl.id });
  look = await call("get_survey_look", { surveyId: "second" });
  assert.equal(look.welcome.title, "Two minutes about your visit");
  assert.deepEqual(look.endings.map((e: { id: string }) => e.id), ["thanks", "full"]);
  await fails("apply_theme", { surveyId: "second", themeId: tpl.id }, /design template/);
  await call("delete_theme", { themeId: night.id });
  assert.ok(!(await call("list_themes", { includeBuiltIn: false })).themes.some((x: { id: string }) => x.id === night.id));
});

test("design changes are draft edits: publish, compare, roll back", async () => {
  await call("publish_survey", { surveyId: "look", note: "Brightcart look" });
  await call("update_survey_theme", { surveyId: "look", theme: { primaryColor: "#c2410c" } });
  await call("design_end_page", { surveyId: "look", endingId: "thanks", title: "Thank you so much!" });
  const diff = await call("compare_versions", { surveyId: "look", from: 1, to: "draft" });
  const areas = diff.changes.map((c: { area: string }) => c.area);
  assert.ok(areas.includes("theme") && areas.includes("ending"), JSON.stringify(areas));
  // The live version keeps the old look until the next publish.
  const live = await call("get_version", { surveyId: "look", version: 1 });
  assert.equal(live.survey.theme.primaryColor, "#0c8599");
  await call("restore_version", { surveyId: "look", version: 1, target: "draft" });
  assert.equal((await call("get_survey_look", { surveyId: "look" })).theme.primaryColor, "#0c8599");
  const logoId = logoUrl.split("/")[2]!;
  assert.deepEqual((await call("get_media", { mediaId: logoId })).usedBy[0].versions, [1]);
});

test("pictures missing from the media library are flagged by edits, validate_survey, publish_survey and saved themes (QA21-7)", async () => {
  await call("create_survey", { title: "Ghost pictures", id: "ghost" });
  const page = (await call("get_survey", { surveyId: "ghost" })).survey.pages[0].id;
  await call("add_question", { surveyId: "ghost", pageId: page, question: { id: "q1", type: "open_text", title: "Q" } });
  const edited = await call("set_question_image", { surveyId: "ghost", questionId: "q1", image: { url: "/media/mdeadbeefdeadbeef/x.png", alt: "ghost" } });
  const ghost = (w: { path: string; message: string }[]) => w.find((x) => /not in the media library/.test(x.message) && /mdeadbeefdeadbeef/.test(x.message));
  assert.match(ghost(edited.warnings)?.path ?? "", /^\$\.pages\[0\]\.questions\[\d+\]\.image\.url$/, JSON.stringify(edited.warnings));
  assert.ok(ghost((await call("validate_survey", { surveyId: "ghost" })).warnings));
  assert.ok(ghost((await call("publish_survey", { surveyId: "ghost" })).warnings), "publish still works but says so");
  // A real picture is not flagged.
  await call("set_question_image", { surveyId: "ghost", questionId: "q1", image: { url: logoUrl, alt: "logo" } });
  assert.equal(ghost((await call("validate_survey", { surveyId: "ghost" })).warnings), undefined);
  const t = await call("create_theme", { name: "Ghost logo", theme: { logoUrl: "/media/mdeadbeefdeadbeef/l.png", logoAlt: "x" } });
  assert.equal(ghost(t.warnings)?.path, "$.theme.logoUrl");
  assert.ok(ghost((await call("update_theme", { themeId: t.id, name: "Ghost logo 2" })).warnings));
  await call("delete_theme", { themeId: t.id });
});

test("QA21 smaller points: UNC paths, duplicate alt, end-page typos, closed page after publish, forced deletes, long messages", async () => {
  await fails("upload_image", { path: "\\\\fileserver\\share\\logo.png", alt: "x" }, /Network paths/);
  await fails("upload_image", { path: "//fileserver/share/logo.png", alt: "x" }, /Network paths/);
  // Same bytes again with another alt: the old alt stays and the reply says how to change it.
  const pic = Buffer.concat([png, Buffer.from("dup")]).toString("base64");
  const first = await call("upload_image", { base64: pic, alt: "Pixel A", name: "dup.png" });
  const again = await call("upload_image", { base64: pic, alt: "Pixel B", name: "dup.png" });
  assert.deepEqual([again.duplicate, again.alt], [true, first.alt]);
  assert.match(again.note, /keeps its alt text "Pixel A".*update_media/);

  await call("create_survey", { title: "Small points", id: "small" });
  const made = await call("design_end_page", { surveyId: "small", endingId: "thnaks", title: "Typo" });
  assert.equal(made.created, "thnaks");
  assert.match(made.note, /Existing end pages/);
  assert.equal((await call("get_survey_look", { surveyId: "small" })).endings.find((e: { id: string }) => e.id === "thnaks").kind, "complete");
  assert.equal((await call("design_end_page", { surveyId: "small", endingId: "thnaks", title: "Fixed" })).created, undefined, "editing an existing one is not 'created'");
  await call("remove_ending", { surveyId: "small", endingId: "thnaks" });

  assert.equal((await call("design_closed_page", { surveyId: "small", title: "Closed" })).note, undefined, "never published: nothing to warn about");
  await call("publish_survey", { surveyId: "small" });
  assert.match((await call("design_closed_page", { surveyId: "small", title: "Closed for now" })).note, /until publish_survey/);

  await fails("design_welcome_page", { surveyId: "small", title: "Hi", message: "x".repeat(20_001) }, /20000|too big|Too big|at most/i);
  await fails("design_end_page", { surveyId: "small", endingId: "e2", title: "Bye", blocks: [{ type: "text", text: { en: "x".repeat(20_001) } }] }, /20000|too big|Too big|at most/i);

  // Forcing a delete of a picture in a published version says which versions now show a broken picture.
  const used = await call("upload_image", { base64: Buffer.concat([png, Buffer.from("tail")]).toString("base64"), alt: "used" });
  await call("update_survey_theme", { surveyId: "small", theme: { logoUrl: used.url, logoAlt: "Logo" } });
  const v = (await call("publish_survey", { surveyId: "small" })).version;
  const del = await call("delete_media", { mediaId: used.id, force: true });
  assert.match(del.warning, new RegExp(`small \\(v${v}\\)`));
});

const canShoot = !!findBrowser() && existsSync(fileURLToPath(new URL("../../../apps/web/dist/index.html", import.meta.url)));

test("preview_survey_screenshot returns a PNG the agent can look at", { skip: canShoot ? false : "needs Chrome/Edge and the built web app (npm run build:web)" }, async () => {
  const r = await raw("preview_survey_screenshot", { surveyId: "look", screen: "welcome", device: "mobile" });
  assert.ok(!r.isError, JSON.stringify(r.content));
  const img = r.content.find((c) => c.type === "image") as { data: string; mimeType: string };
  assert.equal(img.mimeType, "image/png");
  const bytes = Buffer.from(img.data, "base64");
  assert.equal(bytes.subarray(1, 4).toString(), "PNG");
  const info = JSON.parse((r.content.find((c) => c.type === "text") as { text: string }).text);
  assert.equal(info.screen, "welcome");
  assert.deepEqual(info.brokenImages, []);
  const both = await call("preview_survey_screenshot", { surveyId: "look", screen: "ending", endingId: "full", format: "html" });
  assert.match(both.html, /We have enough answers from your group/);
  assert.equal(both.image, undefined);
  await fails("preview_survey_screenshot", { surveyId: "look", screen: "page", pageId: "nope" }, /No page 'nope'/);
});
