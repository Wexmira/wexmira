/**
 * How a survey looks to respondents, shared by the respondent page (/s/:id),
 * the Preview, Theme and Screens tabs and the screenshot renderer
 * (/__preview): the themed frame (backgrounds, logo, header band, footer,
 * sandboxed custom CSS, web font), designed welcome / end / closed screens
 * with their content blocks and buttons, countdowns and question pictures.
 * The CSS itself comes from @wexmira/schema's themeCss, so the look is the
 * same everywhere.
 */
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { text, themeCss, themeMode, type Background, type ClosedPage, type ContentBlock, type Ending, type QuestionImage, type Survey, type Welcome } from "@wexmira/schema";

type LT = string | Record<string, string> | undefined;
export type Tr = (v: LT) => string;

/** Plain localised text (no piping) for the frame's texts: header, footer. */
export const plainT = (survey: Survey, lang: string): Tr => (v) => text(v, lang, survey.defaultLanguage ?? "en");

export function SurveyFrame({
  survey,
  T,
  background,
  embedded,
  children,
  topRight,
  className,
  label = "Survey",
  forceMode,
  rootLabel,
}: {
  survey: Pick<Survey, "theme" | "title">;
  T: Tr;
  /** The current screen's own background (page, welcome, end, closed), instead of the theme's. */
  background?: Background | undefined;
  /** Inside the admin app (Preview/Theme tabs): no full-height page. */
  embedded?: boolean;
  children: ReactNode;
  topRight?: ReactNode;
  className?: string;
  label?: string;
  forceMode?: "light" | "dark";
  /** aria-label of the whole frame (the element that carries the theme's CSS variables). */
  rootLabel?: string;
}) {
  const raw = useId();
  const id = `wx${raw.replace(/[^A-Za-z0-9]/g, "")}`;
  const theme = survey.theme;
  const css = useMemo(() => themeCss(theme, `[data-wx="${id}"]`, { screenBackground: background, ...(forceMode ? { forceMode } : {}) }), [theme, id, background, forceMode]);
  const h = theme?.header;
  const logo = theme?.logoUrl ? <img className="respond-logo" src={theme.logoUrl} alt={theme.logoAlt ?? ""} /> : null;
  const mode = forceMode ?? themeMode(theme);
  return (
    <div className={`respond wx-survey themed theme-${theme?.preset ?? "light"} mode-${mode}${embedded ? " embedded" : ""} ${className ?? ""}`} data-wx={id} aria-label={rootLabel}>
      <style>{css}</style>
      {theme?.fontUrl && <link rel="stylesheet" href={theme.fontUrl} />}
      {topRight}
      <main className="respond-card wx-card" aria-label={label}>
        {h ? (
          <header className={`wx-header align-${h.align ?? "left"}`}>
            {h.imageUrl && <img className="wx-banner" src={h.imageUrl} alt={h.imageAlt ?? ""} />}
            <div className="wx-header-text">
              {logo}
              {h.title && <div className="wx-header-title">{T(h.title)}</div>}
              {h.showSurveyTitle && <div className="wx-header-title">{T(survey.title)}</div>}
              {h.subtitle && <div className="wx-header-subtitle">{T(h.subtitle)}</div>}
            </div>
          </header>
        ) : (
          logo
        )}
        {children}
      </main>
      {theme?.footer && (
        <footer className={`wx-footer align-${theme.footer.align ?? "center"}`}>
          {theme.footer.text && <p>{T(theme.footer.text)}</p>}
          {!!theme.footer.links?.length && (
            <nav aria-label="Links">
              {theme.footer.links.map((l, i) => (
                <a key={i} href={l.url} target="_blank" rel="noopener noreferrer">
                  {T(l.label)}
                </a>
              ))}
            </nav>
          )}
        </footer>
      )}
      {!theme?.hideBranding && (
        <p className="made-with">
          Made with <a href="https://github.com/Wexmira/wexmira">Wexmira</a>, the free survey builder
        </p>
      )}
    </div>
  );
}

type ScreenDesign = Pick<Welcome, "image" | "blocks" | "buttons" | "align"> & { title?: LT; message?: LT; layout?: Welcome["layout"]; imageUrl?: string };

/** A designed screen: welcome, end (thank-you, screenout, quota-full) or closed. children go after the content (Start button, redirect notice...). */
export function ScreenContent({ kind, design, T, defaultTitle, children, role }: { kind: "welcome" | "ending" | "closed"; design: ScreenDesign | undefined; T: Tr; defaultTitle?: string; children?: ReactNode; role?: string }) {
  const d = design ?? {};
  const layout = d.layout ?? "standard";
  const align = d.align ?? (layout === "centered" || kind !== "welcome" ? "center" : "left");
  const image = d.image ?? (d.imageUrl ? { url: d.imageUrl, alt: "" } : undefined);
  const pos = d.image?.position ?? "top";
  const pic = image && <ScreenImage image={image} T={T} />;
  const body = (
    <div className="wx-screen-text">
      <h2>{T(d.title) || defaultTitle}</h2>
      {d.message && <Paragraphs text={T(d.message)} />}
      {!!d.blocks?.length && <Blocks blocks={d.blocks} T={T} />}
      {children}
      {!!d.buttons?.length && (
        <div className="wx-buttons">
          {d.buttons.map((b, i) => (
            <LinkButton key={i} b={b} T={T} />
          ))}
        </div>
      )}
    </div>
  );
  return (
    <div className={`screen wx-screen wx-${kind} layout-${layout} align-${align}${kind !== "welcome" ? " end-screen" : ""}${pic && pos === "background" ? " has-bg-image" : ""}`} role={role}>
      {pic && pos === "background" && <div className="wx-screen-bg">{pic}</div>}
      {layout === "split" && pic && pos !== "background" ? (
        <div className="wx-split">
          {pic}
          {body}
        </div>
      ) : (
        <>
          {pic && pos === "top" && pic}
          {body}
          {pic && pos === "bottom" && pic}
        </>
      )}
    </div>
  );
}

function ScreenImage({ image, T }: { image: { url: string; alt: LT; width?: number | undefined; rounded?: boolean | undefined }; T: Tr }) {
  return <img className={`wx-hero${image.rounded === false ? "" : " rounded"}`} src={image.url} alt={T(image.alt)} style={image.width ? { maxWidth: image.width } : undefined} />;
}

function Paragraphs({ text, className }: { text: string; className?: string }) {
  return (
    <>
      {text.split(/\n\s*\n/).map((p, i) => (
        <p key={i} className={className}>
          {p}
        </p>
      ))}
    </>
  );
}

function LinkButton({ b, T }: { b: { label: LT; url: string; style?: "primary" | "secondary" | "link" | undefined; newTab?: boolean | undefined }; T: Tr }) {
  const cls = b.style === "link" ? "wx-link" : `wx-btn button ${b.style === "secondary" ? "secondary" : "primary"}`;
  return (
    <a className={cls} href={b.url} {...(b.newTab ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
      {T(b.label)}
    </a>
  );
}

export function Blocks({ blocks, T }: { blocks: ContentBlock[]; T: Tr }) {
  return (
    <div className="wx-blocks">
      {blocks.map((b, i) => {
        const align = "align" in b && b.align ? ` align-${b.align}` : "";
        switch (b.type) {
          case "heading": {
            const H = (["h2", "h3", "h4"] as const)[(b.level ?? 2) - 1]!;
            return (
              <H key={i} className={`wx-block wx-heading${align}`}>
                {T(b.text)}
              </H>
            );
          }
          case "text":
            return (
              <div key={i} className={`wx-block wx-text${align}${b.muted ? " muted" : ""}`}>
                <Paragraphs text={T(b.text)} />
              </div>
            );
          case "image":
            return (
              <figure key={i} className={`wx-block wx-figure${align}`}>
                <img className={b.rounded === false ? "" : "rounded"} src={b.url} alt={T(b.alt)} style={b.width ? { maxWidth: b.width } : undefined} />
                {b.caption && <figcaption className="small muted">{T(b.caption)}</figcaption>}
              </figure>
            );
          case "button":
            return (
              <div key={i} className={`wx-block${align}`}>
                <LinkButton b={b} T={T} />
              </div>
            );
          case "divider":
            return <hr key={i} className="wx-block wx-divider" />;
          case "spacer":
            return <div key={i} className="wx-block" style={{ height: b.height }} aria-hidden="true" />;
          case "countdown":
            return <Countdown key={i} until={b.until} label={T(b.label)} doneText={T(b.doneText)} className={`wx-block${align}`} />;
        }
      })}
    </div>
  );
}

/** Time left until a moment: "2d 03:12:09", or doneText once it has passed. */
export function Countdown({ until, label, doneText, className }: { until: string; label?: string; doneText?: string; className?: string }) {
  const end = Date.parse(until);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, Math.floor((end - now) / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  const shown = `${left >= 86400 ? `${Math.floor(left / 86400)}d ` : ""}${pad(Math.floor((left % 86400) / 3600))}:${pad(Math.floor((left % 3600) / 60))}:${pad(left % 60)}`;
  return (
    <div className={`wx-countdown ${className ?? ""}`} role="timer" aria-live="off">
      {left === 0 && doneText ? (
        <strong>{doneText}</strong>
      ) : (
        <>
          {label && <span className="wx-countdown-label">{label} </span>}
          <strong className="mono">{shown}</strong>
        </>
      )}
    </div>
  );
}

/** "Taking you on in N s" and then the redirect (live only: previews just show the notice). */
export function RedirectNotice({ ending, ui, live }: { ending: Ending; ui: (key: "redirecting" | "redirectIn", vars?: Record<string, string | number>) => string; live: boolean }) {
  const delay = ending.redirectDelaySeconds ?? 2;
  const [left, setLeft] = useState(delay);
  useEffect(() => {
    // Only http(s): the schema refuses other schemes, this also guards versions saved before it did.
    if (!live || !ending.redirectUrl || !/^https?:\/\//i.test(ending.redirectUrl)) return;
    if (left <= 0) {
      location.assign(ending.redirectUrl);
      return;
    }
    const t = setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [left, live, ending.redirectUrl]);
  if (!ending.redirectUrl) return null;
  const countdown = ending.showCountdown ?? ending.redirectDelaySeconds !== undefined;
  return <p className="muted small wx-redirect">{countdown && delay > 0 ? ui("redirectIn", { n: Math.max(0, left) }) : ui("redirecting")}</p>;
}

/** A question's header picture around its title. */
export function QuestionPicture({ image, T }: { image: QuestionImage; T: Tr }) {
  return <img className={`q-image${image.rounded === false ? "" : " rounded"}`} src={image.url} alt={T(image.alt)} style={image.width ? { width: image.width, maxWidth: "100%" } : undefined} />;
}

/** The background a screen brings with it, if any. */
export function screenBackground(survey: Survey, screen: { kind: "welcome" } | { kind: "page"; pageId: string } | { kind: "ending"; endingId: string | null } | { kind: "closed" }): Background | undefined {
  switch (screen.kind) {
    case "welcome":
      return survey.welcome?.background;
    case "page":
      return survey.pages.find((p) => p.id === screen.pageId)?.background;
    case "ending":
      return survey.endings?.find((e) => e.id === screen.endingId)?.background;
    case "closed":
      return survey.closedPage?.background;
  }
}

/** The closed screen (survey closed, past its close date, at its limit). */
export function ClosedScreen({ page, T, defaultTitle, defaultText }: { page: ClosedPage | undefined | null; T: Tr; defaultTitle: string; defaultText: string }) {
  return <ScreenContent kind="closed" design={page ? { ...page, message: page.message ?? (page.title ? undefined : defaultText) } : { message: defaultText }} T={T} defaultTitle={defaultTitle} role="status" />;
}
