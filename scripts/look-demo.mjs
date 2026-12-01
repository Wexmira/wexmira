/**
 * Renders a designed demo survey (Brightcart check-in) to PNG screenshots
 * with the same renderer as preview_survey_screenshot: welcome, a page with
 * question and answer pictures, a thank-you page with a redirect countdown,
 * a quota-full page and the closed page, on desktop and phone, light and dark.
 *   node --experimental-sqlite scripts/look-demo.mjs [outDir]   (default docs/screenshots)
 * Needs Chrome/Edge and the built web app (npm run build:web).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "@wexmira/db";
import { screenshotSurvey } from "@wexmira/pdf";

const out = process.argv[2] ?? fileURLToPath(new URL("../docs/screenshots", import.meta.url));
const webDir = fileURLToPath(new URL("../apps/web/dist", import.meta.url));
mkdirSync(out, { recursive: true });
const store = await Store.open(":memory:");

// Pictures made here (SVG), uploaded to the media library like an agent would.
const svg = (w, h, body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`);
const logo = svg(220, 56, `<rect width="56" height="56" rx="14" fill="#0c8599"/><path d="M14 20h28l-4 18H18z" fill="#fff"/><circle cx="22" cy="43" r="3.5" fill="#fff"/><circle cx="36" cy="43" r="3.5" fill="#fff"/><text x="68" y="37" font-family="Segoe UI, Arial, sans-serif" font-size="26" font-weight="700" fill="#0b4f5c">Brightcart</text>`);
const hero = svg(1200, 600, `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0c8599"/><stop offset="1" stop-color="#66d9e8"/></linearGradient></defs><rect width="1200" height="600" fill="url(#g)"/><g fill="#fff" opacity=".9"><rect x="150" y="250" width="260" height="230" rx="18"/><rect x="470" y="190" width="260" height="290" rx="18"/><rect x="790" y="280" width="260" height="200" rx="18"/></g><g fill="#0c8599" opacity=".55"><circle cx="280" cy="330" r="46"/><circle cx="600" cy="290" r="60"/><circle cx="920" cy="350" r="40"/></g><path d="M0 520 Q300 470 600 520 T1200 520 V600 H0z" fill="#fff9db" opacity=".85"/>`);
const fruit = svg(400, 300, `<rect width="400" height="300" fill="#ebfbee"/><circle cx="150" cy="160" r="70" fill="#f03e3e"/><circle cx="250" cy="170" r="60" fill="#fab005"/><path d="M150 90 q10 -30 30 -35" stroke="#2b8a3e" stroke-width="8" fill="none"/>`);
const bakery = svg(400, 300, `<rect width="400" height="300" fill="#fff4e6"/><ellipse cx="200" cy="170" rx="130" ry="70" fill="#e8590c"/><g stroke="#ffd8a8" stroke-width="10" stroke-linecap="round"><path d="M130 140 l20 50"/><path d="M190 125 l20 60"/><path d="M250 130 l20 55"/></g>`);
const dairy = svg(400, 300, `<rect width="400" height="300" fill="#e7f5ff"/><rect x="150" y="70" width="100" height="180" rx="14" fill="#fff" stroke="#1c7ed6" stroke-width="8"/><rect x="150" y="140" width="100" height="40" fill="#1c7ed6"/>`);
const up = async (data, name, alt) => (await store.addMedia({ data, name, alt, source: "upload" })).url;
const [logoUrl, heroUrl, fruitUrl, bakeryUrl, dairyUrl] = [await up(logo, "brightcart-logo.svg", "Brightcart"), await up(hero, "store-hero.svg", "Brightcart store"), await up(fruit, "fruit.svg", "Fruit"), await up(bakery, "bakery.svg", "Bakery"), await up(dairy, "dairy.svg", "Dairy")];

const survey = {
  schemaVersion: 1,
  id: "brightcart-checkin",
  title: "Brightcart check-in",
  theme: {
    preset: "light",
    mode: "auto",
    primaryColor: "#0c8599",
    dark: { primaryColor: "#66d9e8" },
    radius: 14,
    spacing: "relaxed",
    cardWidth: 720,
    button: { radius: 40 },
    progressBar: { style: "steps" },
    background: { color: "#e3fafc", gradient: { angle: 160, stops: [{ color: "#e3fafc" }, { color: "#fff9db", at: 100 }] } },
    logoUrl,
    logoAlt: "Brightcart",
    logoHeight: 44,
    header: { subtitle: "Customer check-in · two minutes", align: "left" },
    footer: { text: "We never share your answers.", links: [{ label: "Privacy", url: "https://example.com/privacy" }, { label: "Contact us", url: "mailto:hello@example.com" }] },
    customCss: ".q-label { letter-spacing: .005em }",
  },
  welcome: {
    title: "How was your visit today?",
    message: "Tell us in two minutes and help us make Brightcart better for everyone in your neighbourhood.",
    buttonLabel: "Start",
    estimatedMinutes: 2,
    layout: "split",
    image: { url: heroUrl, alt: "Brightcart store" },
    blocks: [{ type: "text", text: "Your answers are anonymous.", muted: true }],
  },
  pages: [
    {
      id: "visit",
      title: "Your visit",
      questions: [
        { id: "sat", type: "rating", title: "How satisfied are you with today's visit?", required: true, max: 5, minLabel: "Not at all", maxLabel: "Very", image: { url: heroUrl, alt: "The store", position: "right", width: 170 } },
        { id: "aisle", type: "image_picker", title: "Which aisle did you like most?", options: [{ id: "fruit", label: "Fruit & veg", imageUrl: fruitUrl }, { id: "bakery", label: "Bakery", imageUrl: bakeryUrl }, { id: "dairy", label: "Dairy", imageUrl: dairyUrl }] },
      ],
    },
    { id: "more", title: "Anything else?", background: { color: "#f8f0fc" }, questions: [{ id: "why", type: "open_text", title: "What should we do better?" }] },
  ],
  endings: [
    { id: "thanks", kind: "complete", title: "Thank you!", message: "Your answers are in. Here's 10% off your next shop.", blocks: [{ type: "heading", text: "BRIGHT10", level: 1 }, { type: "button", label: "See this week's offers", url: "https://example.com/offers" }], redirectUrl: "https://example.com", redirectDelaySeconds: 8, showCountdown: true },
    { id: "full", kind: "quota_full", title: "We have enough answers from your area", message: "Thank you for stopping by. We'll be back with another short check-in soon.", image: { url: heroUrl, alt: "", position: "background" }, buttons: [{ label: "Visit our site", url: "https://example.com", style: "secondary" }] },
  ],
  closedPage: { title: "This check-in is closed", message: "Thanks for your interest. The next one opens in January.", blocks: [{ type: "countdown", until: "2027-01-04T09:00:00+05:30", label: "Next check-in opens in" }], buttons: [{ label: "Visit our site", url: "https://example.com" }] },
};

const media = async (id) => {
  const m = await store.mediaData(id);
  return { mime: m.row.mime, data: m.data };
};
const shots = [
  ["welcome", { screen: "welcome" }],
  ["page", { screen: "page", pageId: "visit" }],
  ["thanks", { screen: "ending", endingId: "thanks" }],
  ["quota-full", { screen: "ending", endingId: "full" }],
  ["closed", { screen: "closed" }],
  ["page-mobile", { screen: "page", pageId: "visit", device: "mobile" }],
  ["welcome-dark", { screen: "welcome", colorScheme: "dark" }],
];
for (const [name, o] of shots) {
  const s = await screenshotSurvey({ webDir, survey, media, ...o });
  writeFileSync(join(out, `look-${name}.png`), s.png);
  console.log(`look-${name}.png ${s.width}x${s.height}${s.brokenImages.length ? ` broken: ${s.brokenImages.join(", ")}` : ""}`);
}
await store.close();
