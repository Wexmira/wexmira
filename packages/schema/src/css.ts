/**
 * Custom CSS sandbox for survey themes. checkCustomCss lists what is refused;
 * scopeCss prefixes every selector with the survey's root, so a theme can
 * restyle its own survey but never the rest of the page (the admin app, the
 * site that embeds the survey).
 *
 * Refused: @import and other at-rules that load or reach outside (only @media,
 * @supports, @container, @keyframes and @font-face are kept), url() other than
 * https, /media/ and data:image, expression(), javascript:/vbscript:,
 * behavior/-moz-binding, position: fixed (no full-screen overlays), CSS
 * escapes (they hide all of the above), "</" (it would end a <style> tag) and
 * + or ~ right after html/body/:root (they would reach the survey's siblings).
 */

const KEEP_AT = ["media", "supports", "container"];
const VERBATIM_AT = ["keyframes", "-webkit-keyframes", "font-face"];

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, " ");
}

/** Problems with a custom CSS text; empty when it is fine to use. */
/** The https URLs custom CSS would load from other servers (refused while privacy.allowExternalAssets is off). */
export function externalCssUrls(css: string): string[] {
  return [...stripComments(css).matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi)].map((m) => m[2]!.trim()).filter((u) => /^https:\/\//i.test(u));
}

export function checkCustomCss(css: string): string[] {
  const out: string[] = [];
  const text = stripComments(css);
  if (/\/\*/.test(text)) out.push("A comment is not closed (*/ missing).");
  if (text.includes("\\")) out.push("CSS escapes (backslashes) are not allowed.");
  if (/<\//.test(text) || /<!--|-->/.test(text)) out.push("'</' and HTML comments are not allowed.");
  if (/@import/i.test(text)) out.push("@import is not allowed: put web fonts in the theme's fontUrl.");
  if (/expression\s*\(/i.test(text)) out.push("expression() is not allowed.");
  if (/(java|vb)script\s*:/i.test(text)) out.push("javascript: and vbscript: are not allowed.");
  if (/behaviou?r\s*:|-moz-binding/i.test(text)) out.push("behavior and -moz-binding are not allowed.");
  if (/position\s*:\s*fixed/i.test(text)) out.push("position: fixed is not allowed (use absolute or sticky inside the survey).");
  for (const m of text.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi)) {
    const u = m[2]!.trim();
    if (!/^https:\/\//i.test(u) && !/^\/media\/[A-Za-z0-9_-]+/.test(u) && !/^data:image\/(png|jpeg|gif|webp|svg\+xml)[;,]/i.test(u)) out.push(`url(${u.slice(0, 60)}) is not allowed: use https, a /media/<id> picture or a data:image URL.`);
  }
  for (const m of text.matchAll(/@([A-Za-z-]+)/g)) {
    const name = m[1]!.toLowerCase();
    if (name !== "import" && !KEEP_AT.includes(name) && !VERBATIM_AT.includes(name)) out.push(`@${name} is not allowed.`);
  }
  let depth = 0;
  for (const c of text.replace(/"[^"]*"|'[^']*'/g, "")) {
    if (c === "{") depth++;
    if (c === "}" && --depth < 0) break;
  }
  if (depth !== 0) out.push("Braces { } don't balance.");
  else
    scopeBlock(text, "", (sel) => {
      const rest = rootRest(sel);
      if (rest !== null && leavesRoot(rest)) out.push(`'${sel.slice(0, 60)}' would style elements next to the survey: + and ~ can't follow html, body or :root.`);
      return sel;
    });
  return [...new Set(out)];
}

/** Split at top-level commas (not inside parentheses: :is(a, b)). */
function splitSelectors(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const c of s) {
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (c === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** For a selector starting with :root, html or body: the rest after them (else null). */
function rootRest(sel: string): string | null {
  const m = /^(:root|html|body)\b(.*)$/i.exec(sel);
  return m ? m[2]!.replace(/^\s*body\b/i, "") : null;
}

/**
 * True when the rest after the root reaches the root's siblings: a + or ~
 * combinator right after the root's own part (body + div, html:not(.x) ~ p)
 * or inside :has() on the root (body:has(+ div)).
 */
function leavesRoot(rest: string): boolean {
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "+" || c === "~") {
      if (depth === 0 || /:has\(/i.test(rest.slice(0, i))) return true;
    } else if (depth === 0 && (/\s/.test(c) || c === ">")) {
      const next = rest.slice(i).trimStart()[0];
      return next === "+" || next === "~";
    }
  }
  return false;
}

function scopeSelector(sel: string, scope: string): string {
  // :root, html and body mean the survey's root here.
  const rest = rootRest(sel);
  if (rest !== null) return `${scope}${rest}`;
  return `${scope} ${sel}`;
}

/** Find the matching close brace of the block that opens at text[open] (=== "{"). */
function blockEnd(text: string, open: number): number {
  let depth = 0;
  let quote = "";
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return text.length;
}

function scopeBlock(text: string, scope: string, visit: (sel: string, scope: string) => string = scopeSelector): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("{", i);
    if (open < 0) break;
    const prelude = text.slice(i, open).trim();
    const end = blockEnd(text, open);
    const body = text.slice(open + 1, end);
    i = end + 1;
    if (!prelude) continue;
    if (prelude.startsWith("@")) {
      const name = /^@([A-Za-z-]+)/.exec(prelude)?.[1]?.toLowerCase() ?? "";
      if (KEEP_AT.includes(name)) out += `${prelude}{${scopeBlock(body, scope, visit)}}\n`;
      else if (VERBATIM_AT.includes(name)) out += `${prelude}{${body}}\n`;
      continue; // anything else was refused by checkCustomCss
    }
    out += `${splitSelectors(prelude).map((s) => visit(s, scope)).join(", ")}{${body.trim()}}\n`;
  }
  return out;
}

/**
 * The CSS with every selector limited to `scope` (e.g. ".wx-survey").
 * Returns "" when checkCustomCss finds problems, so unchecked CSS never runs.
 */
export function scopeCss(css: string | undefined, scope: string): string {
  if (!css || checkCustomCss(css).length) return "";
  return scopeBlock(stripComments(css), scope);
}
