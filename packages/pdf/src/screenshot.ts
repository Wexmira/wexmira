/**
 * Screenshots of a survey screen as respondents see it, for agents checking
 * their design (preview_survey_screenshot) and the docs. It loads the built
 * web app's respondent page (apps/web/dist, route /__preview) in headless
 * Chrome on a private origin: the survey JSON is handed over in the page,
 * the app's files come from webDir and /media/<id> pictures from the media
 * library, so nothing has to be published and no server has to run.
 * https pictures and web fonts load from the internet as usual.
 *
 * Saved dashboards are drawn the same way (route /__dashboard, the web app's
 * read-only dashboard view with its layout), as a PNG or a PDF.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { Page } from "playwright-core";
import type { Survey } from "@wexmira/schema";
import { findBrowser, PdfUnavailable } from "./pdf.js";

export type PreviewScreen = "welcome" | "page" | "ending" | "closed";

type Media = (id: string) => Promise<{ mime: string; data: Buffer } | null>;

export interface ScreenshotOptions {
  /** The built web app (apps/web/dist). */
  webDir: string;
  survey: Survey;
  screen: PreviewScreen;
  pageId?: string;
  endingId?: string;
  language?: string;
  device?: "desktop" | "mobile";
  colorScheme?: "light" | "dark";
  /** Whole page (default) or just the first screenful. */
  fullPage?: boolean;
  /** Bytes of a media library picture, for /media/<id> URLs. */
  media: Media;
  /** Also return the rendered page as stand-alone HTML (all CSS inlined). */
  html?: boolean;
}

export interface Screenshot {
  png: Buffer;
  width: number;
  height: number;
  html?: string;
  /** Pictures that failed to load (broken URLs, missing media). */
  brokenImages: string[];
}

const ORIGIN = "http://wexmira.preview";

/** In the page: the rendered respondent view as one stand-alone HTML file (every CSS rule inlined, no scripts). */
const STANDALONE_HTML = `(() => {
  const css = [...document.styleSheets].map((s) => { try { return [...s.cssRules].map((r) => r.cssText).join(" "); } catch { return ""; } }).join(" ");
  const root = document.querySelector(".respond");
  return '<!doctype html><html lang="' + document.documentElement.lang + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + document.title.replace(/</g, "&lt;") + '</title><style>' + css + '</style></head><body>' + (root ? root.outerHTML : "") + '</body></html>';
})()`;
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".json": "application/json" };
const BROKEN = `[...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.getAttribute("src") || "")`;
const SIZE = "({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight })";

export function webBuildReady(webDir: string | undefined): boolean {
  return !!webDir && existsSync(join(webDir, "index.html"));
}

interface AppPageOptions {
  webDir: string;
  media: Media;
  width: number;
  height: number;
  mobile?: boolean;
  colorScheme?: "light" | "dark";
  locale?: string;
  /** window[global] = data before the app starts. */
  global: string;
  data: unknown;
  path: string;
}

/**
 * Open one page of the built web app in headless Chrome on the private origin
 * (app files from webDir, /media/<id> from the store), wait until it marks
 * <body data-preview-ready>, and hand the page to `fn`.
 */
async function withAppPage<T>(o: AppPageOptions, fn: (page: Page) => Promise<T>): Promise<T> {
  if (!webBuildReady(o.webDir)) throw new PdfUnavailable(`Screenshots need the built web app at ${o.webDir}: run npm run build:web (or set WEXMIRA_WEB_DIR).`);
  const executablePath = findBrowser();
  if (!executablePath) throw new PdfUnavailable("Screenshots need Chrome, Chromium or Edge on the server. Install one or set WEXMIRA_CHROME to its path.");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: o.width, height: o.height },
      deviceScaleFactor: o.mobile ? 2 : 1,
      isMobile: !!o.mobile,
      hasTouch: !!o.mobile,
      colorScheme: o.colorScheme ?? "light",
      locale: o.locale ?? "en",
      serviceWorkers: "block",
    });
    const root = resolve(o.webDir);
    await context.route(`${ORIGIN}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname;
      const m = /^\/media\/([A-Za-z0-9_-]{1,64})/.exec(path);
      if (m) {
        const pic = await o.media(m[1]!).catch(() => null);
        return pic ? route.fulfill({ status: 200, contentType: pic.mime, body: pic.data }) : route.fulfill({ status: 404, body: "" });
      }
      let file = normalize(join(root, decodeURIComponent(path)));
      if (file !== root && !file.startsWith(root + sep)) return route.fulfill({ status: 404, body: "" });
      if (!existsSync(file) || !statSync(file).isFile()) file = join(root, "index.html");
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] ?? "application/octet-stream", body: readFileSync(file) });
    });
    const page = await context.newPage();
    await page.addInitScript({ content: `window.${o.global} = ${JSON.stringify(o.data).replace(/</g, "\\u003c")};` });
    await page.goto(`${ORIGIN}${o.path}`, { waitUntil: "load", timeout: 20_000 });
    await page.waitForSelector("body[data-preview-ready]", { state: "attached", timeout: 15_000 });
    const error = await page.getAttribute("body", "data-preview-error");
    if (error) throw new Error(error);
    // Pictures and web fonts: give them a moment, the screenshot is taken either way.
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
    await page.evaluate("document.fonts.ready.then(() => true)").catch(() => undefined);
    const out = await fn(page);
    await context.close();
    return out;
  } finally {
    await browser.close();
  }
}

export async function screenshotSurvey(o: ScreenshotOptions): Promise<Screenshot> {
  const mobile = o.device === "mobile";
  const data = { survey: o.survey, screen: o.screen, pageId: o.pageId ?? null, endingId: o.endingId ?? null, language: o.language ?? null };
  return withAppPage(
    { webDir: o.webDir, media: o.media, width: mobile ? 390 : 1280, height: mobile ? 844 : 860, mobile, colorScheme: o.colorScheme ?? "light", locale: o.language ?? "en", global: "__WX_PREVIEW__", data, path: "/__preview" },
    async (page) => {
      const brokenImages = (await page.evaluate(BROKEN)) as string[];
      const png = await page.screenshot({ fullPage: o.fullPage ?? true, type: "png" });
      const size = (await page.evaluate(SIZE)) as { width: number; height: number };
      const html = o.html ? ((await page.evaluate(STANDALONE_HTML)) as string) : undefined;
      return { png, width: size.width, height: size.height, brokenImages, ...(html !== undefined ? { html } : {}) };
    },
  );
}

/** Canvas widths per screen size (the web app picks the breakpoint from the width). */
export const DASHBOARD_WIDTHS = { desktop: 1280, tablet: 820, phone: 390 } as const;

export interface DashboardRenderOptions {
  webDir: string;
  media: Media;
  /** What the read-only dashboard page shows: { title, dashboard, layout, data, ... } (apps/web DashboardFrame). */
  payload: unknown;
  breakpoint?: keyof typeof DASHBOARD_WIDTHS;
  colorScheme?: "light" | "dark";
  format: "png" | "pdf";
  pageSize?: "A4" | "Letter";
  /** PDF: default true (dashboards are wide). */
  landscape?: boolean;
  header?: string;
  footer?: string;
}

export interface DashboardRender {
  png?: Buffer;
  pdf?: Buffer;
  width: number;
  height: number;
  brokenImages: string[];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A saved dashboard drawn with its layout by the web app's read-only view, as a PNG or a PDF. */
export async function renderDashboard(o: DashboardRenderOptions): Promise<DashboardRender> {
  const bp = o.breakpoint ?? "desktop";
  const width = DASHBOARD_WIDTHS[bp];
  return withAppPage(
    { webDir: o.webDir, media: o.media, width, height: 900, mobile: bp === "phone", colorScheme: o.colorScheme ?? "light", global: "__WX_DASHBOARD__", data: o.payload, path: "/__dashboard" },
    async (page) => {
      const brokenImages = (await page.evaluate(BROKEN)) as string[];
      const size = (await page.evaluate(SIZE)) as { width: number; height: number };
      if (o.format === "png") return { png: await page.screenshot({ fullPage: true, type: "png" }), ...size, brokenImages };
      // Laid out at the canvas width and scaled to the paper, so the PDF keeps the grid.
      const landscape = o.landscape ?? true;
      const paperMm = (o.pageSize ?? "A4") === "A4" ? (landscape ? 297 : 210) : landscape ? 279.4 : 215.9;
      const printablePx = ((paperMm - 20) / 25.4) * 96;
      const font = 'font-family: "Segoe UI", "Nirmala UI", "Noto Sans", sans-serif; font-size: 7.5pt; color: #777; width: 100%; padding: 0 10mm;';
      const pdf = await page.pdf({
        format: o.pageSize ?? "A4",
        landscape,
        printBackground: true,
        scale: Math.max(0.1, Math.min(1, printablePx / width)),
        displayHeaderFooter: true,
        headerTemplate: `<div style='${font}'>${esc(o.header ?? "")}</div>`,
        footerTemplate: `<div style='${font} display: flex; justify-content: space-between;'><span>${esc(o.footer ?? "Made with Wexmira")}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
        margin: { top: "14mm", bottom: "14mm", left: "10mm", right: "10mm" },
      });
      return { pdf, ...size, brokenImages };
    },
  );
}
