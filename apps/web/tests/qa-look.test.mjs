/**
 * QA chunk 21 (look and design): pictures (base64, URL from a local test server, size/type limits, hostile
 * files, SVG), media headers, background/theme/page validation, the custom CSS sandbox, roles, drafts vs
 * versions, the preview screenshot (real pixels), Sinhala/Tamil designed pages, quota-full page.
 *
 * Tests marked `todo` document bugs found by QA (they run, but do not fail the suite until fixed;
 * when one starts passing, remove the todo flag).
 *
 * Run: node --experimental-sqlite --no-warnings --test apps/web/tests/qa-look.test.mjs   (needs npm run build:web)
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { after, before, test } from "node:test";
import { client, root, startServer } from "./qa-helpers.mjs";

const crc32 = (buf) => { let c, crc = ~0; for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return ~crc >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([l, td, c]); };
function solid(w, h, [r, g, b]) {
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: w }, () => Buffer.from([r, g, b])))]);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}
const pngDims = (w, h) => { const ihdr = Buffer.alloc(25); ihdr.writeUInt32BE(13, 0); ihdr.write("IHDR", 4); ihdr.writeUInt32BE(w, 8); ihdr.writeUInt32BE(h, 12); ihdr[16] = 8; ihdr[17] = 2; return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), ihdr, Buffer.from("0000000049454e44ae426082", "hex")]); };
const NS = 'xmlns="http://www.w3.org/2000/svg"';
const b64 = (x) => Buffer.from(x).toString("base64");
const RED = [255, 0, 0], BLUE = [0, 0, 255];

let s, admin, hits = [], pics, picsUrl, red, blue, editor, viewer;
const T = (n, a, who = admin) => who("POST", "/api/tools/" + n, a);
const up = (data, name, alt = "alt") => T("upload_image", { base64: b64(data), name, alt });

before(async () => {
  s = await startServer({});
  admin = client(s.base);
  assert.equal((await admin("POST", "/api/auth/setup", { email: "admin@x.com", password: "admin-pass-1" })).status, 200);
  await admin("POST", "/api/users", { email: "ed@x.com", password: "editor-pass-1", role: "editor" });
  await admin("POST", "/api/users", { email: "vw@x.com", password: "viewer-pass-1", role: "viewer" });
  editor = client(s.base); await editor("POST", "/api/auth/login", { email: "ed@x.com", password: "editor-pass-1" });
  viewer = client(s.base); await viewer("POST", "/api/auth/login", { email: "vw@x.com", password: "viewer-pass-1" });
  pics = createServer((req, res) => {
    hits.push(req.url);
    const png = solid(8, 8, RED);
    if (req.url === "/ok") return res.writeHead(200, { "content-type": "text/html" }).end(png); // wrong Content-Type: bytes decide
    if (req.url === "/html") return res.writeHead(200, { "content-type": "image/png" }).end("<html>no</html>");
    if (req.url === "/big") return res.writeHead(200, { "content-type": "image/png" }).end(Buffer.concat([png, Buffer.alloc(7e6)]));
    if (req.url === "/to-metadata") return res.writeHead(302, { location: "http://169.254.169.254/latest" }).end();
    if (req.url === "/loop") return res.writeHead(302, { location: "/loop" }).end();
    res.writeHead(404).end();
  });
  await new Promise((ok) => pics.listen(0, "127.0.0.1", ok));
  picsUrl = `http://127.0.0.1:${pics.address().port}`;
  red = (await up(solid(300, 150, RED), "red.png", "Red")).body;
  blue = (await up(solid(300, 150, BLUE), "blue.png", "Blue")).body;
});
after(async () => { pics?.close(); pics?.closeAllConnections?.(); await s?.stop(); });

test("upload_image: hostile and wrong files are refused by their bytes, not their names", async () => {
  for (const [name, data] of [["exe.png", "MZ\x90\x00" + "x".repeat(100)], ["page.png", "<html><script>alert(1)</script></html>"], ["doc.png", "%PDF-1.4\n1 0 obj"]]) {
    const r = await up(data, name);
    assert.equal(r.status, 400, name);
    assert.match(r.body.error, /Not a supported picture/);
  }
  assert.equal((await T("upload_image", { base64: "", alt: "x" })).status, 400);
  assert.equal((await T("upload_image", { base64: "%%%", alt: "x" })).status, 400);
  assert.equal((await T("upload_image", { alt: "x" })).status, 400, "no source");
  assert.equal((await T("upload_image", { base64: red.sha256 ? b64(solid(2, 2, RED)) : "", url: "https://x.example/a.png", alt: "x" })).status, 400, "two sources");
  assert.equal((await T("upload_image", { base64: b64(solid(2, 2, RED)) })).status, 400, "alt is required (\"\" = decorative)");
  assert.equal((await T("upload_image", { base64: b64(solid(2, 3, RED)), alt: "x".repeat(1001) })).status, 400, "alt over 1000 chars");
  assert.equal((await T("upload_image", { base64: b64(solid(3, 3, RED)), name: "decor.png", alt: "" })).status, 200, "empty alt = decorative is allowed");
  // pixel sizes
  assert.equal((await up(pngDims(20000, 20000), "huge.png")).status, 400);
  assert.equal((await up(pngDims(100000, 1), "wide.png")).status, 400);
  assert.equal((await up(pngDims(12000, 12000), "edge.png")).status, 200, "12000 px is the allowed maximum");
});

test("upload_image: SVG with scripts, handlers, links, entities and styles is refused", async () => {
  const bad = {
    script: `<svg ${NS}><script>alert(1)</script></svg>`,
    SCRIPT: `<svg ${NS}><SCRIPT>alert(1)</SCRIPT></svg>`,
    cdata: `<svg ${NS}><![CDATA[<script>alert(1)</script>]]></svg>`,
    onload: `<svg ${NS} onload="alert(1)"></svg>`,
    onclickSpaced: `<svg ${NS}><rect onclick = "alert(1)"/></svg>`,
    jsHref: `<svg ${NS} xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="javascript:alert(1)"><rect/></a></svg>`,
    entityHref: `<svg ${NS}><a href="jav&#x61;script:alert(1)"><rect/></a></svg>`,
    extImage: `<svg ${NS}><image href="https://evil.example/a.png"/></svg>`,
    extUse: `<svg ${NS}><use href="https://evil.example/x.svg#a"/></svg>`,
    foreign: `<svg ${NS}><foreignObject><iframe src="x"/></foreignObject></svg>`,
    iframe: `<svg ${NS}><iframe xmlns="http://www.w3.org/1999/xhtml" src="javascript:alert(1)"/></svg>`,
    entity: `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg ${NS}><text>&x;</text></svg>`,
    cssImport: `<svg ${NS}><style>@import url(https://evil.example/a.css);</style></svg>`,
    cssUrl: `<svg ${NS}><style>rect{fill:url(https://evil.example/x)}</style></svg>`,
    styleAttrUrl: `<svg ${NS}><rect style="fill:url(//evil.example/x)"/></svg>`,
    animateJs: `<svg ${NS}><a href="#"><animate attributeName="href" values="javascript:alert(1)"/></a></svg>`,
    utf16: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`<svg ${NS}><script>alert(1)</script></svg>`, "utf16le")]),
  };
  for (const [k, v] of Object.entries(bad)) assert.equal((await up(v, k + ".svg")).status, 400, k);
  assert.equal((await up(`<svg ${NS}><script>alert(1)</script></svg>`, "disguised.png")).status, 400, "svg named .png");
  const ok = await up(`<svg ${NS} width="20" height="10"><rect width="20" height="10" fill="#0c8599"/></svg>`, "clean.svg");
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.body.mime, ok.body.width, ok.body.height], ["image/svg+xml", 20, 10]);
  assert.equal((await up(`\ufeff<svg ${NS} width="4" height="4"><rect width="2" height="2"/></svg>`, "bom.svg")).status, 200, "BOM is fine");
});

test("/media/<id>: public, sandboxed, nosniff, cached; odd ids are 404", async () => {
  const svg = await up(`<svg ${NS} width="9" height="9"><rect width="9" height="9"/></svg>`, "evil name <>/..\\x.svg");
  assert.equal(svg.status, 200);
  assert.match(svg.body.url, /^\/media\/m[0-9a-f]{16}\/[A-Za-z0-9._-]+$/, "file name in the URL is made safe");
  for (const u of [svg.body.url, red.url]) {
    const r = await fetch(s.base + u);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-security-policy"), /default-src 'none'.*sandbox/);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r.headers.get("cross-origin-resource-policy"), "cross-origin");
  }
  const et = (await fetch(s.base + red.url)).headers.get("etag");
  assert.equal((await fetch(s.base + red.url, { headers: { "if-none-match": et } })).status, 304);
  for (const p of ["/media/..%2f..%2fetc%2fpasswd", "/media/mZZZZ", "/media/%00", "/media/..%5c..%5cpackage.json"]) assert.equal((await fetch(s.base + p)).status, 404, p);
  assert.equal((await fetch(s.base + "/api/media")).status, 401, "the library list needs a sign-in");
});

test("upload_image from a URL: private addresses refused (also numeric tricks and redirects), bytes decide the type", async () => {
  hits = [];
  for (const u of [`${picsUrl}/ok`, "http://localhost:1/x.png", "http://10.0.0.1/x.png", "http://192.168.1.1/x", "http://169.254.169.254/x", "http://[::1]/x", "http://[::ffff:127.0.0.1]/x", "http://0x7f.1/x", "http://2130706433/x", "http://127.1/x", "http://0/x"])
    assert.equal((await T("upload_image", { url: u, alt: "a" })).status, 400, u);
  for (const u of ["ftp://x/y.png", "file:///C:/Windows/win.ini", "javascript:alert(1)", "gopher://127.0.0.1", "http://user:pw@127.0.0.1/x.png"]) assert.equal((await T("upload_image", { url: u, alt: "a" })).status, 400, u);
  assert.deepEqual(hits, [], "the test server was never contacted while private addresses are refused");
  assert.equal((await T("update_settings", { settings: { "storage.imageFetchPrivate": true } })).status, 200);
  const ok = await T("upload_image", { url: `${picsUrl}/ok`, alt: "served as text/html" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.mime, "image/png");
  assert.equal((await T("upload_image", { url: `${picsUrl}/html`, alt: "a" })).status, 400, "HTML with an image Content-Type");
  assert.equal((await T("upload_image", { url: `${picsUrl}/nope.png`, alt: "a" })).status, 400);
  const big = await T("upload_image", { url: `${picsUrl}/big`, alt: "a" });
  assert.equal(big.status, 400);
  assert.match(big.body.error, /larger than 5 MB/);
  assert.equal((await T("upload_image", { url: `${picsUrl}/to-metadata`, alt: "a" })).status, 400, "redirect to the cloud metadata address");
  assert.match((await T("upload_image", { url: `${picsUrl}/loop`, alt: "a" })).body.error, /Too many redirects/);
  assert.equal((await T("update_settings", { settings: { "storage.imageFetchPrivate": false } })).status, 200);
});

test("upload_image: server file paths are refused over the web API", async () => {
  const r = await T("upload_image", { path: join(root, "package.json"), alt: "x" });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /only works for an MCP server on your own machine/);
  assert.equal((await admin("POST", "/api/media", { path: join(root, "package.json"), alt: "x" })).status, 400);
});

test("settings: maxImageMb has bounds", async () => {
  for (const v of [0, -1, 1000]) assert.equal((await T("update_settings", { settings: { "storage.maxImageMb": v } })).status, 400, String(v));
});

test("question and option pictures, backgrounds, themes, pages: format checks (nothing unsafe is stored)", async () => {
  const survey = { schemaVersion: 1, id: "d", title: "Design", languages: ["en", "si", "ta"], pages: [{ id: "p1", questions: [{ id: "q1", type: "single_choice", title: "Seg?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }, { id: "q2", type: "image_picker", title: "Pick", options: [{ id: "r", label: "Red", imageUrl: red.url }, { id: "b", label: "", imageUrl: blue.url }] }] }], endings: [{ id: "thanks", kind: "complete", title: "Thanks" }] };
  assert.equal((await T("create_survey", { survey })).status, 200);
  const bad = async (n, a) => assert.equal((await T(n, { surveyId: "d", ...a })).status, 400, `${n} ${JSON.stringify(a).slice(0, 90)}`);
  for (const url of ["javascript:alert(1)", "file:///C:/x.png", "//evil.example/x.png", "/media/../../api/users", "data:text/html;base64,AAAA"]) await bad("set_question_image", { questionId: "q1", image: { url, alt: "x" } });
  await bad("set_question_image", { questionId: "q1", image: { url: red.url, alt: "x", width: 99999 } });
  await bad("set_option_image", { questionId: "q2", optionId: "r", imageUrl: "javascript:alert(1)" });
  await bad("set_option_image", { questionId: "q1", optionId: "a", imageUrl: red.url }); // not an image_picker
  await bad("set_background", { target: "survey", background: { color: "red; } body { display:none" } });
  await bad("set_background", { target: "survey", background: { gradient: { angle: 0, stops: [{ color: "#ffffff" }] } } });
  await bad("set_background", { target: "survey", background: { gradient: { angle: 9999, stops: [{ color: "#fff" }, { color: "#000" }] } } });
  await bad("set_background", { target: "survey", background: { image: { url: red.url, opacity: 5 } } });
  await bad("set_background", { target: "survey", background: { image: { url: red.url, blur: 1000 } } });
  await bad("set_background", { target: "survey", background: { image: { url: red.url, position: "0 0; } body{display:none}" } } });
  await bad("set_background", { target: "survey", background: { image: { url: red.url, fit: "stretch" } } });
  await bad("set_background", { target: "survey", background: { overlay: { color: "#000000", opacity: -1 } } });
  await bad("set_background", { target: "welcome", background: { color: "#000000" } }); // no welcome page yet
  await bad("set_background", { target: "page", targetId: "nope", background: { color: "#000000" } });
  await bad("update_survey_theme", { theme: { fontFamily: "Arial; } body{display:none} .x{" } });
  await bad("update_survey_theme", { theme: { fontFamily: "url(https://evil/x)" } });
  await bad("update_survey_theme", { theme: { fontUrl: "https://evil.example/f.css" } });
  await bad("update_survey_theme", { theme: { logoUrl: "javascript:alert(1)" } });
  await bad("update_survey_theme", { theme: { footer: { links: [{ label: "x", url: "javascript:alert(1)" }] } } });
  await bad("update_survey_theme", { theme: { radius: 999 } });
  await bad("update_survey_theme", { theme: { mode: "sepia" } });
  await bad("update_survey_theme", { theme: { nonsense: 1 } });
  await bad("design_welcome_page", { blocks: [{ type: "button", label: "go", url: "javascript:alert(1)" }] });
  await bad("design_welcome_page", { blocks: [{ type: "button", label: "go", url: "data:text/html,<script>alert(1)</script>" }] });
  await bad("design_welcome_page", { blocks: [{ type: "image", url: red.url }] }); // alt required on image blocks
  await bad("design_welcome_page", { blocks: Array.from({ length: 51 }, () => ({ type: "text", text: "x" })) });
  await bad("design_end_page", { endingId: "thanks", redirectDelaySeconds: -1 });
  await bad("design_end_page", { endingId: "thanks", redirectDelaySeconds: 121 });
  await bad("design_end_page", { endingId: "a b/c", kind: "complete", title: "x" });
  await bad("design_closed_page", { blocks: [{ type: "countdown", until: "not-a-date", label: "x" }] });
  assert.equal((await T("design_closed_page", { surveyId: "ghost", title: "x" })).status, 404);
  const look = (await T("get_survey_look", { surveyId: "d" })).body;
  assert.equal(look.theme?.logoUrl, undefined, "no rejected change was partly saved");
  assert.ok(look.welcome == null, "no welcome page was created by a rejected change");
});

test("custom CSS sandbox: escapes, imports, fixed positioning, remote loads, </style> and unbalanced braces are refused", async () => {
  const refused = ["@import url(https://x/y.css);", ".q{position:fixed;inset:0}", ".q{position:FIXED}", ".q{position:  fixed}", "@media print{.q{position:fixed}}", "@keyframes x{from{position:fixed}}", ".q{background:url(javascript:alert(1))}", ".q{width:expression(alert(1))}", "</style><script>alert(1)</script>", ".a{b:c}} body{display:none}", ".q{ pos\\69tion: fixed }", "@font-face{font-family:x;src:url(http://evil/x.woff)}", ".q{background:url(data:text/html;base64,AAAA)}", ".q{background:url(http://evil/x)}", ".q{background:url(//evil/x)}", "@layer x{a{b:c}}", "@page{margin:0}", ".q{behavior:url(x.htc)}", ".q{-moz-binding:url(x)}"];
  for (const css of refused) assert.equal((await T("set_custom_css", { surveyId: "d", css })).status, 400, css);
  assert.equal((await T("set_custom_css", { surveyId: "d", css: "x".repeat(20001) })).status, 400);
  // the other doors into the same field are checked too
  assert.equal((await T("update_survey_theme", { surveyId: "d", theme: { customCss: "@import url(https://evil/x.css)" } })).status, 400);
  assert.equal((await T("create_theme", { name: "evil", theme: { customCss: "@import url(https://evil/x.css)" } })).status, 400);
  const t = (await T("create_theme", { name: "ok-css", theme: { customCss: ".q{color:red}" } })).body;
  assert.equal((await T("update_theme", { themeId: t.id, theme: { customCss: "@import url(https://evil/x.css)" } })).status, 400);
  // what is allowed is scoped to the survey's root
  const ok = await T("set_custom_css", { surveyId: "d", css: "html{display:block} *{margin:0} body .q{color:red} :root{--x:1}" });
  assert.equal(ok.status, 200);
  assert.doesNotMatch(ok.body.scopedCss, /(^|\n)(html|body|:root|\*)\s*[{,]/, "no selector is left unscoped");
  assert.equal((await T("set_custom_css", { surveyId: "d", css: null })).status, 200);
});

// BUG-QA21-1: the scoper maps body/html/:root to the survey root but keeps a sibling combinator,
// so `body + div` becomes `.wx-survey + div` and styles elements next to the survey (outside it).
test("custom CSS sandbox: sibling combinators after body/html/:root must not reach outside the survey", async () => {
  for (const css of ["body + div{color:red}", "html ~ div{color:red}", ":root + *{color:red}", "body:has(+ div){color:red}"]) {
    const r = await T("set_custom_css", { surveyId: "d", css });
    const scoped = r.body.scopedCss ?? "";
    assert.ok(r.status === 400 || !/\]?\s*[+~]\s*(div|\*)/.test(scoped.replace(/^\S+/, (m) => m)) || /\.wx-survey\s+(?!\+|~)/.test(scoped), `${css} -> ${scoped}`);
    assert.ok(r.status === 400 || !/^\S*\.wx-survey\s*[+~]/m.test(scoped), `${css} -> ${scoped}`);
  }
});

test("role matrix for the look tools and routes", async () => {
  const body = { surveyId: "d", target: "survey", background: { color: "#123456" } };
  assert.equal((await T("set_background", body, viewer)).status, 403);
  assert.equal((await T("upload_image", { base64: b64(solid(2, 2, [9, 9, 9])), alt: "x" }, viewer)).status, 403);
  assert.equal((await T("create_theme", { name: "v", theme: { radius: 4 } }, viewer)).status, 403);
  assert.equal((await T("delete_media", { mediaId: red.id }, viewer)).status, 403);
  assert.equal((await T("set_custom_css", { surveyId: "d", css: ".q{color:red}" }, viewer)).status, 403);
  for (const n of ["list_media", "get_survey_look", "list_themes"]) assert.equal((await T(n, n === "get_survey_look" ? { surveyId: "d" } : {}, viewer)).status, 200, n);
  assert.equal((await viewer("GET", "/api/surveys/d/preview.png")).status, 200, "viewer may preview");
  assert.equal((await T("set_background", body, editor)).status, 200);
  assert.equal((await T("upload_image", { base64: b64(solid(2, 2, [8, 8, 8])), alt: "x" }, editor)).status, 200);
  for (const p of ["/api/surveys/d/preview.png", "/api/surveys/d/preview.html"]) assert.equal((await fetch(s.base + p)).status, 401, "signed-out preview " + p);
});

test("media usage guards deletes (draft and published versions); force is the explicit override", async () => {
  const m = (await up(solid(11, 11, [1, 2, 3]), "used.png")).body;
  assert.equal((await T("update_survey_theme", { surveyId: "d", theme: { logoUrl: m.url, logoAlt: "logo" } })).status, 200);
  let r = await T("delete_media", { mediaId: m.id });
  assert.equal(r.status, 409);
  assert.deepEqual(r.body.details[0].draft, true);
  assert.equal((await T("publish_survey", { surveyId: "d" })).status, 200);
  await T("update_survey_theme", { surveyId: "d", theme: { logoUrl: null } });
  r = await T("delete_media", { mediaId: m.id });
  assert.equal(r.status, 409, "still used by the published version");
  assert.deepEqual(r.body.details[0].versions, [1]);
  assert.equal((await T("delete_media", { mediaId: m.id, force: true })).status, 200);
  assert.equal((await fetch(s.base + m.url)).status, 404);
});

test("designs follow drafts and versions: live keeps the published look until republished", async () => {
  await T("create_survey", { survey: { schemaVersion: 1, id: "v", title: "V", languages: ["en", "si", "ta"], pages: [{ id: "p1", questions: [{ id: "q1", type: "single_choice", title: "Seg?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }] }], endings: [{ id: "thanks", kind: "complete", title: "Thanks" }] } });
  await T("set_background", { surveyId: "v", target: "survey", background: { color: "#00ff00" } });
  await T("design_welcome_page", { surveyId: "v", title: "Hello v1", image: { url: red.url, alt: "hero", position: "top" } });
  assert.equal((await T("publish_survey", { surveyId: "v" })).body.version, 1);
  await T("set_background", { surveyId: "v", target: "survey", background: { color: "#0000ff" } });
  await T("design_welcome_page", { surveyId: "v", title: "Hello v2", image: { url: blue.url, alt: "hero2", position: "top" } });
  assert.equal((await T("get_survey_look", { surveyId: "v" })).body.welcome.title, "Hello v2");
  const live = await fetch(`${s.base}/api/public/surveys/v`).then((r) => r.json());
  assert.equal(live.survey.theme.background.color, "#00ff00", "respondents still see v1");
  assert.equal(live.survey.welcome.title, "Hello v1");
  const cmp = (await T("compare_versions", { surveyId: "v", from: 1, to: 1 })).body;
  assert.equal(cmp.same, true);
  assert.equal((await T("publish_survey", { surveyId: "v" })).body.version, 2);
  const diff = (await T("compare_versions", { surveyId: "v", from: 1, to: 2 })).body;
  assert.ok(diff.changes.some((c) => c.area === "theme") && diff.changes.some((c) => c.area === "welcome"));
});

test("preview screenshot: a real PNG whose pixels match draft, live and version", { skip: existsSync(join(root, "apps/web/dist/index.html")) ? false : "web app not built" }, async () => {
  const getPng = async (qs) => { const r = await admin("GET", `/api/surveys/v/preview.png?${qs}`); assert.equal(r.status, 200, qs); assert.match(r.headers.get("content-type"), /image\/png/); assert.equal(r.body.subarray(0, 8).toString("hex"), "89504e470d0a1a0a"); return r.body; };
  const size = (png) => [png.readUInt32BE(16), png.readUInt32BE(20)];
  // The earlier test published v2 (blue background, blue hero); v1 is green with a red hero.
  const png = { v1: await getPng("source=1"), v2: await getPng("source=2"), live: await getPng("source=live"), draft: await getPng("source=draft"), mobile: await getPng("device=mobile") };
  assert.deepEqual(size(png.v1), [1280, 860]);
  assert.equal(size(png.mobile)[0], 780, "mobile is 390 css px at 2x");
  const { chromium } = await import("playwright-core");
  const exe = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => existsSync(p));
  if (!exe) return; // no browser to read pixels with
  const browser = await chromium.launch({ executablePath: exe, headless: true });
  try {
    const page = await browser.newPage();
    const px = (buf, pts) => page.evaluate(async ([b64, pts]) => { const img = new Image(); img.src = "data:image/png;base64," + b64; await img.decode(); const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const x = c.getContext("2d"); x.drawImage(img, 0, 0); return pts.map(([fx, fy]) => Array.from(x.getImageData(Math.floor(fx * (img.width - 1)), Math.floor(fy * (img.height - 1)), 1, 1).data.slice(0, 3))); }, [buf.toString("base64"), pts]);
    const corner = [0.02, 0.9], hero = [0.5, 0.15]; // page background, centre of the hero picture
    assert.deepEqual(await px(png.v1, [corner, hero]), [[0, 255, 0], [255, 0, 0]], "v1: green background, red hero");
    for (const k of ["v2", "live", "draft"]) assert.deepEqual(await px(png[k], [corner, hero]), [[0, 0, 255], [0, 0, 255]], `${k}: blue background, blue hero`);
  } finally { await browser.close(); }
  for (const qs of ["screen=page&pageId=nope", "screen=ending&endingId=nope", "language=xx", "source=99"]) assert.ok([400, 404].includes((await admin("GET", `/api/surveys/v/preview.png?${qs}`)).status), qs);
  const html = await admin("GET", "/api/surveys/v/preview.html?source=1");
  assert.equal(html.status, 200);
  const text = Buffer.from(html.body).toString("utf8");
  assert.match(text, /#00ff00|rgb\(0, 255, 0\)/i, "stand-alone HTML carries version 1's background colour");
  assert.match(text, /Hello v1/);
});

test("Sinhala and Tamil on designed welcome, end, quota-full and closed pages", async () => {
  await T("create_survey", { survey: { schemaVersion: 1, id: "qf", title: "QF", languages: ["en", "si", "ta"], pages: [{ id: "p1", questions: [{ id: "seg", type: "single_choice", title: "Seg?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }] }], endings: [{ id: "thanks", kind: "complete", title: "Thanks" }] } });
  await T("design_end_page", { surveyId: "qf", endingId: "full", kind: "quota_full", title: "Group full", message: "Sorry", buttons: [{ label: "Offers", url: "https://example.com", style: "secondary" }], background: { color: "#fff3bf" } });
  assert.equal((await T("set_quota", { surveyId: "qf", quota: { id: "qa", name: "A", limit: 1, when: { question: "seg", op: "equals", value: "a" }, checkAfterPage: "p1" } })).status, 200);
  await T("design_closed_page", { surveyId: "qf", title: "Closed", message: "See you later", background: { color: "#223344" } });
  const si = { "full.title": "සමූහය පිරී ඇත", "full.message": "සමාවන්න", "full.buttons.0": "දීමනා", "closedPage.title": "වසා ඇත", "closedPage.message": "නැවත හමුවෙමු" };
  const ta = { "full.title": "குழு நிரம்பியது", "full.message": "மன்னிக்கவும்", "full.buttons.0": "சலுகைகள்", "closedPage.title": "மூடப்பட்டது" };
  assert.equal((await T("set_translation", { surveyId: "qf", language: "si", texts: si })).status, 200);
  assert.equal((await T("set_translation", { surveyId: "qf", language: "ta", texts: ta })).status, 200);
  assert.equal((await T("publish_survey", { surveyId: "qf" })).status, 200);
  const post = (answers, lang) => fetch(`${s.base}/api/public/surveys/qf/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers, ...(lang ? { language: lang } : {}) }) }).then((r) => r.json());
  const first = await post({ seg: "a" });
  assert.equal(first.ending, "thanks");
  const second = await post({ seg: "a" });
  assert.equal(second.ending, "full", "the second A hits the quota and gets the designed quota-full page");
  assert.equal((await T("set_survey_status", { surveyId: "qf", status: "closed" })).status, 200);
  const closed = await fetch(`${s.base}/api/public/surveys/qf`);
  assert.equal(closed.status, 410);
  const cb = await closed.json();
  assert.equal(cb.details?.closedPage?.title?.en, "Closed", JSON.stringify(cb).slice(0, 400));
  assert.equal(cb.details.closedPage.title.si, "වසා ඇත");
  assert.equal(cb.details.closedPage.title.ta, "மூடப்பட்டது");
});

// ---- bugs found by QA (todo until fixed) ----

test("BUG-QA21-2: a truncated PNG is refused with a 400, not an internal error", async () => {
  const r = await up(Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), "t.png");
  assert.equal(r.status, 400);
});

test("BUG-QA21-3: a PNG with 0x0 pixels is refused", async () => {
  assert.equal((await up(pngDims(0, 0), "zero.png")).status, 400);
});

test("BUG-QA21-4: SVG checks also catch a namespaced <x:script> and a slash-separated handler", async () => {
  assert.equal((await up(`<svg ${NS} xmlns:x="http://www.w3.org/1999/xhtml"><x:script>alert(1)</x:script></svg>`, "xs.svg")).status, 400);
  assert.equal((await up(`<svg ${NS}><rect/onclick="alert(1)" width="1" height="1"/></svg>`, "sl.svg")).status, 400);
});

test("BUG-QA21-5: web tool upload_image honours the Storage size setting like /api/media (a 2 MB picture under a 5 MB limit works)", async () => {
  const big = Buffer.concat([solid(2, 2, [4, 4, 4]), Buffer.alloc(2e6, 1)]);
  assert.equal((await T("upload_image", { base64: big.toString("base64"), alt: "x" })).status, 200);
});

test("BUG-QA21-6: redirectUrl on an end page must be http(s) (javascript:, data:, file: refused like button links)", async () => {
  assert.equal((await T("design_end_page", { surveyId: "d", endingId: "thanks", redirectUrl: "javascript:alert(1)" })).status, 400);
});

test("BUG-QA21-7: a picture URL pointing at a media id that does not exist is flagged by validate_survey", async () => {
  await T("set_question_image", { surveyId: "d", questionId: "q1", image: { url: "/media/mdeadbeefdeadbeef/x.png", alt: "ghost" } });
  const v = (await T("validate_survey", { surveyId: "d" })).body;
  assert.ok(v.warnings.some((w) => /picture|media|not found|missing/i.test(w.message) && /deadbeef|q1/.test(JSON.stringify(w))), JSON.stringify(v.warnings));
});

test("BUG-QA21-8: button text stays readable on any primary colour (WCAG AA 4.5:1)", async () => {
  const { themeCss } = await import(new URL("../../../packages/schema/dist/look.js", import.meta.url));
  const lum = (h) => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  for (const theme of [{ primaryColor: "#ffd43b" }, { primaryColor: "#74c0fc" }, { primaryColor: "#3b5bdb", mode: "dark" }, { primaryColor: "#3b5bdb", mode: "auto" }]) {
    const css = themeCss(theme, '[data-wx="a"]');
    for (const line of css.split("\n").filter((l) => /--on-brand/.test(l))) {
      const br = /--brand: (#[0-9a-f]{6})/.exec(line)?.[1], on = /--on-brand: (#[0-9a-f]{6})/.exec(line)?.[1];
      if (br && on) assert.ok(ratio(br, on) >= 4.5, `${JSON.stringify(theme)}: ${br} / ${on} = ${ratio(br, on).toFixed(2)}`);
    }
  }
});

test("uploading the same bytes again returns the existing picture and says so (duplicate), the new alt text is not applied (update_media does that)", async () => {
  const data = solid(13, 13, [7, 7, 7]);
  await up(data, "first.png", "first alt");
  const again = (await up(data, "second.png", "second alt")).body;
  assert.equal(again.duplicate, true);
  assert.equal(again.alt, "first alt");
});
