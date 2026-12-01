import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ops, type Survey } from "@wexmira/schema";
import { analyze } from "@wexmira/exports";
import { findBrowser, htmlToPdf, responseHtml, resultsHtml, surveyHtml } from "./index.js";

const cx = JSON.parse(readFileSync(new URL("../../schema/examples/cx-nps.json", import.meta.url), "utf8")) as Survey;
const si = ops.setTranslations(cx, "si", { "nps.title": "ඔබ අපව නිර්දේශ කිරීමට කෙතරම් ඉඩ තිබේද?", "role.title": "ඔබ කවුද?" });

/** Text of a PDF with poppler's pdftotext when it is installed (Git for Windows has it), else null. */
function pdfText(buf: Buffer): string | null {
  const dir = mkdtempSync(join(tmpdir(), "wx-pdf-"));
  const file = join(dir, "t.pdf");
  writeFileSync(file, buf);
  const r = spawnSync("pdftotext", ["-enc", "UTF-8", file, "-"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout : null;
}

test("paper questionnaire HTML: numbered questions, codes, boxes, routing notes, Sinhala", () => {
  const h = surveyHtml(cx);
  assert.match(h, /<span class="q-no">1\.<\/span>Which best describes you\?/);
  assert.match(h, /I chose or pay for the product<\/span> <span class="code">1<\/span>/);
  assert.match(h, /If role is “Neither” → end the interview \(screenout\)/);
  assert.match(h, /If nps ≤ 6 → set detractor_score, go to /);
  assert.match(h, /Not at all likely/);
  const sh = surveyHtml(si, { language: "si", routing: false });
  assert.match(sh, /lang="si"/);
  assert.ok(sh.includes("ඔබ කවුද?") && !sh.includes('class="note"'));
});

test("filled response HTML marks the answers and leaves out unseen questions", () => {
  const h = responseHtml(cx, { id: "r1", status: "complete", startedAt: "2026-12-01T10:00:00Z", completedAt: "2026-12-01T10:04:00Z", language: "en", answers: { role: "buyer", nps: 9, promoter_why: "Tom & <b>Jerry</b>" }, hidden: { segment: "smb" }, ending: "thanks" });
  assert.match(h, /<span class="box round on"><\/span><span>I chose or pay for the product/);
  assert.match(h, /<span class="pt on">9<\/span>/);
  assert.ok(h.includes("Tom &amp; &lt;b&gt;Jerry&lt;/b&gt;"), "answers are escaped");
  assert.ok(!h.includes("What let you down"), "unseen question left out");
  assert.match(h, /segment<\/td><td>smb/);
  assert.match(h, /What do you like most, smb customer\?/, "piping uses the response");
  assert.match(surveyHtml(cx), /What do you like most, …… customer\?/, "blank on paper");
});

test("results report HTML has NPS with its interval and bars", () => {
  const rows = [10, 9, 8, 3, 10].map((nps, i) => ({ id: `r${i}`, status: "complete", startedAt: "x", completedAt: null, language: "en", answers: { role: i % 2 ? "user" : "buyer", nps } }));
  const h = resultsHtml(cx, { total: 5, ...analyze(cx, rows) });
  assert.match(h, /NPS<b>40<\/b>/);
  assert.match(h, /95% CI -?\d/);
  assert.match(h, /class="fill" style="width:60%"/);
});

test("PDFs print with the installed browser: pages, header/footer and Sinhala text", { skip: findBrowser() ? false : "no Chrome/Edge" }, async () => {
  const blank = await htmlToPdf(surveyHtml(si, { language: "si" }), { header: "CX survey", footer: "Wexmira test" });
  assert.equal(blank.subarray(0, 5).toString(), "%PDF-");
  assert.ok(blank.length > 10_000);
  const letter = await htmlToPdf(surveyHtml(cx), { pageSize: "Letter", landscape: true });
  assert.match(letter.toString("latin1"), /\/MediaBox \[0 0 792 612\]/, "Letter landscape");
  const t = pdfText(blank);
  if (t === null) return console.log("[pdf test] pdftotext not installed: text not checked");
  assert.ok(t.includes("CX survey") && t.includes("Wexmira test"), "header and footer");
  assert.match(t, /1\s*\/\s*\d/);
  assert.ok(t.replace(/\s+/g, "").includes("ඔබකවුද?"), "Sinhala text is real text in the PDF");
});
