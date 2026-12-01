/**
 * Print HTML to PDF with the installed Chrome or Edge (headless, through
 * playwright-core; no browser download). Chrome shapes Sinhala and Tamil
 * correctly, which PDF libraries that draw text themselves can't yet.
 * Page size, margins, and a header and page-numbered footer on every page.
 */
import { existsSync } from "node:fs";

const CANDIDATES = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
];

/** The browser used for PDFs: WEXMIRA_CHROME, else the first installed Chrome/Chromium/Edge. */
export function findBrowser(): string | null {
  const env = process.env.WEXMIRA_CHROME;
  if (env) return existsSync(env) ? env : null;
  return CANDIDATES.find((p) => existsSync(p)) ?? null;
}

export class PdfUnavailable extends Error {}

export interface PdfOptions {
  pageSize?: "A4" | "Letter";
  landscape?: boolean;
  /** Small text at the top of every page (e.g. the survey title). */
  header?: string;
  /** Left footer text; the page number "n / total" is always on the right. */
  footer?: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export async function htmlToPdf(html: string, opts: PdfOptions = {}): Promise<Buffer> {
  const executablePath = findBrowser();
  if (!executablePath) throw new PdfUnavailable("PDFs need Chrome, Chromium or Edge on the server. Install one or set WEXMIRA_CHROME to its path.");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    // No scripts: the HTML is ours, but it carries respondents' text.
    const page = await browser.newPage({ javaScriptEnabled: false });
    // External pictures (logos, image questions) get a few seconds; the PDF is made either way.
    await page.setContent(html, { waitUntil: "load", timeout: 15_000 }).catch(() => undefined);
    const font = 'font-family: "Segoe UI", "Nirmala UI", "Noto Sans", sans-serif; font-size: 7.5pt; color: #777; width: 100%; padding: 0 16mm;';
    return await page.pdf({
      format: opts.pageSize ?? "A4",
      landscape: opts.landscape ?? false,
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: `<div style='${font}'>${esc(opts.header ?? "")}</div>`,
      footerTemplate: `<div style='${font} display: flex; justify-content: space-between;'><span>${esc(opts.footer ?? "Made with Wexmira")}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
      margin: { top: "18mm", bottom: "18mm", left: "0", right: "0" },
    });
  } finally {
    await browser.close();
  }
}
