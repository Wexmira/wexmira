/**
 * Invitation templates. Merge tags:
 * {{survey_link}}, {{unsubscribe_link}}, {{name}}, {{first_name}}, {{email}},
 * {{contact.<attribute>}}. Values are HTML-escaped in the HTML body.
 * An invitation must contain {{survey_link}}; an unsubscribe footer is
 * always appended if the template forgot {{unsubscribe_link}}.
 */
export interface MergeData {
  surveyLink: string;
  unsubscribeLink: string;
  /** The survey's privacy notice page (GDPR Art. 14 information at the first contact). */
  privacyLink?: string;
  email: string;
  name?: string | null;
  attributes?: Record<string, string>;
}

const TAG = /\{\{\s*([a-z_]+(?:\.[A-Za-z0-9_-]+)?)\s*\}\}/g;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function value(tag: string, d: MergeData): string | undefined {
  switch (tag) {
    case "survey_link":
      return d.surveyLink;
    case "unsubscribe_link":
      return d.unsubscribeLink;
    case "privacy_link":
      return d.privacyLink ?? "";
    case "email":
      return d.email;
    case "name":
      return d.name ?? "";
    case "first_name":
      return (d.name ?? "").split(/\s+/)[0] ?? "";
  }
  if (tag.startsWith("contact.")) return d.attributes?.[tag.slice(8)] ?? "";
  return undefined;
}

export function render(template: string, d: MergeData, html: boolean): string {
  return template.replace(TAG, (m, tag: string) => {
    const v = value(tag, d);
    if (v === undefined) return m;
    return html && !tag.endsWith("_link") ? escapeHtml(v) : v;
  });
}

export function renderEmail(t: { subject: string; html: string; text?: string | null }, d: MergeData): { subject: string; html: string; text: string } {
  let html = render(t.html, d, true);
  // The plain part is made from the template with raw values, not from the escaped HTML (a name like "Tom & Jerry" stays as typed).
  let text = render(t.text || htmlToText(t.html), d, false);
  if (!t.html.includes("unsubscribe_link")) {
    html += `<p style="font-size:12px;color:#666">Don't want these emails? <a href="${d.unsubscribeLink}">Unsubscribe</a>.</p>`;
  }
  if (!text.includes(d.unsubscribeLink)) text += `\n\nUnsubscribe: ${d.unsubscribeLink}\n`;
  // Why the person gets this email and how their data is used (GDPR Art. 14), unless the template links it already.
  if (d.privacyLink && !t.html.includes("privacy_link")) {
    html += `<p style="font-size:12px;color:#666">Why you received this and how we use your data: <a href="${d.privacyLink}">privacy notice</a>.</p>`;
    if (!text.includes(d.privacyLink)) text += `Privacy notice: ${d.privacyLink}\n`;
  }
  return { subject: render(t.subject, d, false), html, text };
}

export function htmlToText(html: string): string {
  return html
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, "$2 ($1)")
    .replace(/<(br|\/p|\/div|\/h\d|\/li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Merge tags used in a template that we don't know, so agents can fix typos before sending. */
export function unknownTags(template: string): string[] {
  const d: MergeData = { surveyLink: "", unsubscribeLink: "", email: "" };
  return [...template.matchAll(TAG)].map((m) => m[1]!).filter((t) => value(t, d) === undefined);
}
