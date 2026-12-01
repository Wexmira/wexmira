/**
 * Screenshots of a survey screen as respondents see it, for agents checking
 * their design (preview_survey_screenshot) and the docs. It loads the built
 * web app's respondent page (apps/web/dist, route /__preview) in headless
 * Chrome on a private origin: the survey JSON is handed over in the page,
 * the app's files come from webDir and /media/<id> pictures from the media
 * library, so nothing has to be published and no server has to run.
 * https pictures and web fonts load from the internet as usual.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { Survey } from "@wexmira/schema";
import { findBrowser, PdfUnavailable } from "./pdf.js";

export type PreviewScreen = "welcome" | "page" | "ending" | "closed";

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
  media: (id: string) => Promise<{ mime: string; data: Buffer } | null>;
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

export function webBuildReady(webDir: string | undefined): boolean {
  return !!webDir && existsSync(join(webDir, "index.html"));
}

export async function screenshotSurvey(o: ScreenshotOptions): Promise<Screenshot> {
  if (!webBuildReady(o.webDir)) throw new PdfUnavailable(`Screenshots need the built web app at ${o.webDir}: run npm run build:web (or set WEXMIRA_WEB_DIR).`);
  const executablePath = findBrowser();
  if (!executablePath) throw new PdfUnavailable("Screenshots need Chrome, Chromium or Edge on the server. Install one or set WEXMIRA_CHROME to its path.");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const mobile = o.device === "mobile";
    const context = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 860 },
      deviceScaleFactor: mobile ? 2 : 1,
      isMobile: mobile,
      hasTouch: mobile,
      colorScheme: o.colorScheme ?? "light",
      locale: o.language ?? "en",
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
    const data = { survey: o.survey, screen: o.screen, pageId: o.pageId ?? null, endingId: o.endingId ?? null, language: o.language ?? null };
    await page.addInitScript({ content: `window.__WX_PREVIEW__ = ${JSON.stringify(data)};` });
    await page.goto(`${ORIGIN}/__preview`, { waitUntil: "load", timeout: 20_000 });
    await page.waitForSelector("body[data-preview-ready]", { state: "attached", timeout: 15_000 });
    const error = await page.getAttribute("body", "data-preview-error");
    if (error) throw new Error(error);
    // Pictures and web fonts: give them a moment, the screenshot is taken either way.
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
    await page.evaluate("document.fonts.ready.then(() => true)").catch(() => undefined);
    const brokenImages = (await page.evaluate(`[...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.getAttribute("src") || "")`)) as string[];
    const png = await page.screenshot({ fullPage: o.fullPage ?? true, type: "png" });
    const size = (await page.evaluate("({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight })")) as { width: number; height: number };
    const html = o.html ? ((await page.evaluate(STANDALONE_HTML)) as string) : undefined;
    await context.close();
    return { png, width: size.width, height: size.height, brokenImages, ...(html !== undefined ? { html } : {}) };
  } finally {
    await browser.close();
  }
}
