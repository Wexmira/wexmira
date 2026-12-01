import assert from "node:assert/strict";
import { test } from "node:test";
import { htmlToText, renderEmail } from "./template.js";

const links = { surveyLink: "https://x.test/s/a?t=1&l=si", unsubscribeLink: "https://x.test/u/1", email: "t@example.com" };

test("the plain-text part keeps names as typed; only the HTML part is escaped (QA 1 Dec 2026)", () => {
  for (const name of ["Tom & Jerry", "<script>alert(1)</script> Bob", `O'Neil "Q"`]) {
    const m = renderEmail({ subject: "Hi {{name}}", html: '<p>Hello {{name}} &amp; team</p><p><a href="{{survey_link}}">Start</a></p>' }, { ...links, name });
    assert.ok(m.text.includes(`Hello ${name} & team`), m.text);
    assert.ok(!m.text.includes("&amp;") && !m.text.includes("&lt;"), m.text);
    assert.ok(m.text.includes(`Start (${links.surveyLink})`), "link keeps its raw query string");
    assert.ok(!m.html.includes("<script>"));
    assert.equal(m.subject, `Hi ${name}`);
  }
});

test("an explicit text body is used as is", () => {
  const m = renderEmail({ subject: "S", html: "<p>{{survey_link}}</p>", text: "Go: {{survey_link}} {{name}}" }, { ...links, name: "A & B" });
  assert.match(m.text, /^Go: https:\/\/x\.test\/s\/a\?t=1&l=si A & B/);
});

test("htmlToText decodes the common entities", () => {
  assert.equal(htmlToText("<p>a &lt;b&gt; &quot;c&quot; &#39;d&#39; &amp;amp;</p>"), `a <b> "c" 'd' &amp;`);
});
