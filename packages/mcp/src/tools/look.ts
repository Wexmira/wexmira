/**
 * The look of surveys, for agents: the media library (upload_image from a
 * local file, a URL or base64; list, describe, delete), backgrounds, the
 * survey's theme (colours, dark mode, fonts, buttons, progress bar, logo,
 * header, footer, sandboxed custom CSS), saved themes and design templates,
 * designed welcome / end / quota-full / closed pages, pictures on questions
 * and image-picker answers, and screenshots to check the result.
 * Every survey change is a draft edit like any other: publish to make it live,
 * and compare_versions / restore_version work for the look too.
 */
import { readFile, stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { decodeBase64, type MediaRow } from "@wexmira/db";
import { PdfUnavailable, screenshotSurvey, webBuildReady } from "@wexmira/pdf";
import { Background, ContentBlock, Id, ImageUrl, LocalizedText, LanguageCode, PageButton, QuestionImage, RedirectUrl, Theme, ops, scopeCss, checkCustomCss, type Survey } from "@wexmira/schema";
import { z } from "zod";
import { edit, missingMediaWarnings, ToolError, type Ctx } from "../context.js";
import { FetchImageError, fetchImage } from "../fetch-image.js";
import { tool } from "../registry.js";
import { BUILTIN_THEMES } from "../themes.js";

const surveyId = Id.describe("Survey id (see list_surveys).");
const expectedRevision = z.number().int().optional().describe("Revision you last read; the edit is refused if someone saved in between.");
const mediaId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).describe("Media library id (from upload_image or list_media).");
const IMAGE_EXT = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg"];
const DESIGN_PART = z.enum(ops.DESIGN_PARTS);

/** Survey fields of a screen patch: every key optional, null removes it. */
const nullable = <T extends z.ZodType>(t: T) => t.nullable().optional();

const screenFields = {
  image: nullable(QuestionImage.omit({ position: true }).extend({ position: z.enum(["top", "bottom", "background"]).optional() })).describe("Hero picture { url, alt, position: top|bottom|background, width, rounded }. null removes it."),
  blocks: nullable(z.array(ContentBlock).max(50)).describe("Rich content after the message, replacing the current blocks: heading, text, image, button, divider, spacer, countdown. null removes them."),
  buttons: nullable(z.array(PageButton).max(6)).describe("Link buttons at the bottom [{ label, url, style: primary|secondary|link, newTab }]."),
  background: nullable(Background).describe("Background while this screen shows (overrides the theme's)."),
  align: nullable(z.enum(["left", "center", "right"])),
};

function mediaOut(m: MediaRow, baseUrl: string) {
  return { ...m, absoluteUrl: `${baseUrl.replace(/\/$/, "")}${m.url}` };
}

/** Theme JSON that fits the format, or a ToolError listing what doesn't. */
function checkTheme(theme: unknown): Survey["theme"] {
  const r = Theme.safeParse(theme);
  if (!r.success) throw new ToolError("That theme does not fit the format; nothing was saved.", r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  return r.data;
}

/** A saved theme, plus warnings when its pictures (logo, header, background) are missing from the media library. */
async function withMediaWarnings<T extends { data: unknown }>(ctx: Ctx, row: T): Promise<T & { warnings?: { path: string; message: string }[] }> {
  const warnings = await missingMediaWarnings(ctx.store, row.data);
  return warnings.length ? { ...row, warnings: warnings.map((w) => ({ ...w, path: w.path.replace(/^\$/, "$.theme") })) } : row;
}

async function themeById(ctx: Ctx, themeId: string): Promise<{ id: string; name: string; theme: NonNullable<Survey["theme"]> }> {
  const b = BUILTIN_THEMES.find((t) => t.id === themeId);
  if (b) return { id: b.id, name: b.name, theme: b.theme };
  const row = await ctx.store.getTheme(themeId);
  if (row.kind !== "theme") throw new ToolError(`'${themeId}' is a design template: use apply_design_template.`);
  return { id: row.id, name: row.name, theme: row.data as NonNullable<Survey["theme"]> };
}

const KEEP = ["logo", "header", "footer", "background", "customCss", "fonts"] as const;
const KEEP_KEYS: Record<(typeof KEEP)[number], string[]> = {
  logo: ["logoUrl", "logoAlt", "logoPosition", "logoHeight"],
  header: ["header"],
  footer: ["footer"],
  background: ["background"],
  customCss: ["customCss"],
  fonts: ["fontFamily", "headingFontFamily", "fontUrl"],
};

export function lookTools(ctx: Ctx) {
  return [
    // ---------------------------------------------------------------- media library
    tool({
      name: "upload_image",
      title: "Upload image",
      description:
        "Add a picture to the media library from ONE source: path (a local file on the machine running this MCP server; not over remote HTTP MCP), url (http/https; private and local network addresses are refused) or base64 (plain base64 or a data:image URL). PNG, JPEG, GIF, WebP, AVIF and SVG (scripts and external links refused); the type is checked from the bytes, the size against Admin > Settings > Storage (default 5 MB). Returns the picture's url (/media/<id>/<name>): use it as imageUrl/url/logoUrl in any design tool. The same picture twice returns the existing one.",
      input: z.object({
        path: z.string().max(1000).optional().describe("Local file path (png, jpg, jpeg, gif, webp, avif, svg)."),
        url: z.string().max(2000).optional().describe("http(s) URL to download."),
        base64: z.string().max(40_000_000).optional().describe("Base64 bytes or a data:image/...;base64,... URL."),
        name: z.string().max(200).optional().describe("File name to show in the library. Default: from the path or URL."),
        alt: z.string().max(1000).describe("What the picture shows, for screen readers (e.g. 'Brightcart logo'). Use \"\" only for decoration. Design tools still take their own alt text."),
        surveyId: surveyId.optional().describe("The survey it is for (only a filter in list_media; any survey may use any picture)."),
      }),
      handler: async ({ path, url, base64, name, alt, surveyId }) => {
        const given = [path, url, base64].filter((x) => x !== undefined).length;
        if (given !== 1) throw new ToolError("Give exactly one of path, url or base64.");
        const maxMb = Number(await ctx.store.setting("storage.maxImageMb")) || 5;
        let data: Buffer;
        let source: "path" | "url" | "base64";
        let fileName = name;
        let sourceUrl: string | undefined;
        if (path !== undefined) {
          if (ctx.remote) throw new ToolError("path only works for an MCP server on your own machine (stdio). Over remote MCP or the web UI, send base64 or a url.");
          // Network shares would make this machine log in to another host (SMB): local files only.
          if (/^(\\\\|\/\/)/.test(path) || /^\\\\/.test(resolve(path))) throw new ToolError("Network paths (\\\\host\\share\\...) are not read: copy the picture to this machine, or send base64 or a url.");
          const full = resolve(path);
          if (!IMAGE_EXT.includes(extname(full).toLowerCase())) throw new ToolError(`Only picture files can be read (${IMAGE_EXT.join(", ")}).`);
          const info = await stat(full).catch(() => null);
          if (!info?.isFile()) throw new ToolError(`No file at ${full}.`);
          if (info.size > maxMb * 1024 * 1024) throw new ToolError(`The file is ${(info.size / 1024 / 1024).toFixed(1)} MB; the largest allowed is ${maxMb} MB.`);
          data = await readFile(full);
          source = "path";
          fileName ??= full;
        } else if (url !== undefined) {
          try {
            const got = await fetchImage(url, { maxBytes: maxMb * 1024 * 1024, allowPrivate: !!(await ctx.store.setting("storage.imageFetchPrivate")) });
            data = got.data;
            fileName ??= got.name;
            sourceUrl = got.finalUrl;
          } catch (e) {
            if (e instanceof FetchImageError) throw new ToolError(e.message);
            throw e;
          }
          source = "url";
        } else {
          const bytes = decodeBase64(base64!);
          if (!bytes) throw new ToolError("base64 is not valid base64 (or a data: URL).");
          if (bytes.length > maxMb * 1024 * 1024) throw new ToolError(`The picture is ${(bytes.length / 1024 / 1024).toFixed(1)} MB; the largest allowed is ${maxMb} MB (Admin > Settings > Storage).`);
          data = bytes;
          source = "base64";
        }
        const row = await ctx.store.addMedia({ data, ...(fileName ? { name: fileName } : {}), alt, ...(surveyId ? { surveyId } : {}), source, ...(sourceUrl ? { sourceUrl } : {}), createdBy: ctx.actor ?? "mcp" });
        if (row.duplicate && alt && row.alt !== alt) return { ...mediaOut(row, ctx.baseUrl), note: `This picture was already in the library (${row.id}); it keeps its alt text "${row.alt}". To change it: update_media { mediaId: "${row.id}", alt }.` };
        return { ...mediaOut(row, ctx.baseUrl), next: "Use url in design tools, e.g. set_background { image: { url } }, set_question_image, set_option_image, update_survey_theme { logoUrl }." };
      },
    }),
    tool({
      name: "list_media",
      title: "List media",
      description: "Pictures in the media library, newest first: id, url, name, type, size, width x height, alt text. withUsage adds which surveys (draft, versions) show each one.",
      input: z.object({
        search: z.string().max(200).optional().describe("Matches name, alt text or id."),
        surveyId: surveyId.optional().describe("Only pictures uploaded for this survey."),
        limit: z.number().int().min(1).max(200).optional().describe("Default 50."),
        offset: z.number().int().min(0).optional(),
        withUsage: z.boolean().optional(),
      }),
      readOnly: true,
      handler: async ({ search, surveyId, limit, offset, withUsage }) => {
        const r = await ctx.store.listMedia({ ...(search ? { search } : {}), ...(surveyId ? { surveyId } : {}), ...(limit ? { limit } : {}), ...(offset ? { offset } : {}) });
        const items = await Promise.all(r.items.map(async (m) => ({ ...mediaOut(m, ctx.baseUrl), ...(withUsage ? { usedBy: await ctx.store.mediaUsage(m.id) } : {}) })));
        return { total: r.total, items };
      },
    }),
    tool({
      name: "get_media",
      title: "Get media item",
      description: "One picture's details and the surveys (draft and published versions) that show it.",
      input: z.object({ mediaId }),
      readOnly: true,
      handler: async ({ mediaId }) => ({ ...mediaOut(await ctx.store.getMedia(mediaId), ctx.baseUrl), usedBy: await ctx.store.mediaUsage(mediaId) }),
    }),
    tool({
      name: "update_media",
      title: "Update media item",
      description: "Change a picture's alt text or file name in the library (the url keeps working; the id doesn't change). Surveys keep their own alt texts.",
      input: z.object({ mediaId, alt: z.string().max(1000).nullable().optional(), name: z.string().min(1).max(200).optional() }),
      handler: async ({ mediaId, alt, name }) => mediaOut(await ctx.store.updateMedia(mediaId, { ...(alt !== undefined ? { alt } : {}), ...(name ? { name } : {}) }, ctx.actor ?? "mcp"), ctx.baseUrl),
    }),
    tool({
      name: "delete_media",
      title: "Delete media item",
      description: "Delete a picture from the library. Refused while a survey draft or published version shows it (the reply lists them); force: true deletes anyway and those surveys show a broken picture.",
      input: z.object({ mediaId, force: z.boolean().optional() }),
      destructive: true,
      handler: async ({ mediaId, force }) => {
        const r = await ctx.store.deleteMedia(mediaId, { ...(force ? { force } : {}), actor: ctx.actor ?? "mcp" });
        const published = r.usedBy.filter((u) => u.versions.length);
        if (!published.length) return r;
        return { ...r, warning: `Published versions showed this picture and now show a broken one: ${published.map((u) => `${u.surveyId} (${u.versions.map((v) => `v${v}`).join(", ")})`).join("; ")}. Put a new picture in the draft and publish_survey again.` };
      },
    }),

    // ---------------------------------------------------------------- the survey's look
    tool({
      name: "get_survey_look",
      title: "Get survey look",
      description: "Everything about how a survey looks, in one reply: its theme, welcome page, end pages, closed page, page backgrounds, question and answer pictures, and the media library pictures it uses (with alt texts and sizes).",
      input: z.object({ surveyId }),
      readOnly: true,
      handler: async ({ surveyId }) => {
        const { row, survey } = await ctx.store.getDraft(surveyId);
        const pictures: { where: string; url: string }[] = [];
        for (const p of survey.pages) {
          for (const q of p.questions.flatMap((x) => [x, ...(x.type === "panel" ? x.questions : x.type === "dynamic_panel" ? x.template : [])])) {
            const qq = q as { id: string; image?: { url: string }; imageUrl?: string; options?: { id: string; imageUrl?: string }[] };
            if (qq.image) pictures.push({ where: `${qq.id}.image`, url: qq.image.url });
            if (qq.imageUrl) pictures.push({ where: `${qq.id}.imageUrl`, url: qq.imageUrl });
            qq.options?.forEach((o) => o.imageUrl && pictures.push({ where: `${qq.id}.options.${o.id}`, url: o.imageUrl.startsWith("data:") ? "data:… (inline)" : o.imageUrl }));
          }
        }
        const media = await Promise.all(ops.mediaIds(survey).map((id) => ctx.store.getMedia(id).then((m) => mediaOut(m, ctx.baseUrl), () => ({ id, missing: true }))));
        return {
          surveyId,
          revision: row.revision,
          theme: survey.theme ?? null,
          welcome: survey.welcome ?? null,
          endings: survey.endings ?? [],
          closedPage: survey.closedPage ?? null,
          pageBackgrounds: Object.fromEntries(survey.pages.filter((p) => p.background).map((p) => [p.id, p.background])),
          pictures,
          media,
          customCssProblems: survey.theme?.customCss ? checkCustomCss(survey.theme.customCss) : [],
        };
      },
    }),
    tool({
      name: "update_survey_theme",
      title: "Update survey theme",
      description:
        "Design the survey's theme by patching it: colours (primaryColor, backgroundColor, textColor, surfaceColor, mutedColor, borderColor, fieldColor, buttonTextColor, errorColor), mode light|dark|auto with 'dark' colours, fontFamily/headingFontFamily/fontUrl (Google or Bunny Fonts), fontSize, radius, spacing, cardWidth, cardShadow, button {style filled|outline|soft, radius, uppercase, fullWidth}, progressBar {style bar|steps|text, position, color, height}, background, logoUrl/logoAlt/logoPosition/logoHeight, header {title, subtitle, imageUrl, background, textColor, height, align, showSurveyTitle}, footer {text, links}, customCss, hideBranding. Objects merge key by key; null removes a key; replace: true starts from an empty theme. See get_survey_format part 'theme'.",
      input: z.object({ surveyId, theme: z.record(z.string(), z.unknown()).describe("Theme patch."), replace: z.boolean().optional(), expectedRevision }),
      handler: async ({ surveyId, theme, replace, expectedRevision }) => edit(ctx, surveyId, (s) => ops.updateTheme(s, theme, { ...(replace ? { replace } : {}) }), expectedRevision),
    }),
    tool({
      name: "set_background",
      title: "Set background",
      description:
        "Set or remove (background: null) a background: target survey (the theme's page background), page (targetId = page id), welcome, ending (targetId = end page id), closed (the closed page) or header (the header band). A background is { color, gradient: { type linear|radial, angle, stops: [{color, at}] }, image: { url, position, fit cover|contain|repeat|auto, fixed, opacity, blur }, overlay: { color, opacity } }. Upload pictures with upload_image first.",
      input: z.object({ surveyId, target: z.enum(ops.BACKGROUND_TARGETS as [ops.BackgroundTarget, ...ops.BackgroundTarget[]]), targetId: Id.optional(), background: Background.nullable(), expectedRevision }),
      handler: async ({ surveyId, target, targetId, background, expectedRevision }) => edit(ctx, surveyId, (s) => ops.setBackground(s, target, background, targetId), expectedRevision),
    }),
    tool({
      name: "set_custom_css",
      title: "Set custom CSS",
      description:
        "Add extra CSS to the survey's theme (css: null removes it). It runs sandboxed: every selector is limited to this survey, and @import, url() other than https / /media/ / data:image, expression(), javascript:, behavior, position: fixed and CSS escapes are refused (the reply lists problems and saves nothing). Useful classes: .wx-card, .wx-header, .wx-footer, .wx-screen, .q, .q-label, .wx-option, .wx-block, button.primary, .progress. The reply shows the scoped CSS that will run.",
      input: z.object({ surveyId, css: z.string().max(20_000).nullable(), expectedRevision }),
      handler: async ({ surveyId, css, expectedRevision }) => {
        if (css !== null) {
          const problems = checkCustomCss(css);
          if (problems.length) throw new ToolError("The CSS was not saved.", problems);
        }
        const r = await edit(ctx, surveyId, (s) => ops.updateTheme(s, { customCss: css }), expectedRevision);
        return { ...r, scopedCss: css ? scopeCss(css, ".wx-survey") : null };
      },
    }),
    tool({
      name: "design_welcome_page",
      title: "Design welcome page",
      description:
        "Design the welcome page (created when missing; then title is needed). Fields merge into the current page; null removes one: title, message, buttonLabel, estimatedMinutes, layout standard|centered|split, image (hero picture with alt), blocks (headings, text, images, buttons, dividers, spacers, countdowns), buttons, background, align, enabled. set_welcome_page replaces it whole instead.",
      input: z.object({
        surveyId,
        title: LocalizedText.optional(),
        message: nullable(LocalizedText),
        buttonLabel: nullable(LocalizedText),
        estimatedMinutes: nullable(z.number().int().min(1)),
        layout: nullable(z.enum(["standard", "centered", "split"])),
        enabled: nullable(z.boolean()),
        ...screenFields,
        replace: z.boolean().optional().describe("true: the welcome page becomes exactly the fields given (title needed) instead of merging."),
        expectedRevision,
      }),
      handler: async ({ surveyId, expectedRevision, replace, ...patch }) => edit(ctx, surveyId, (s) => ops.designWelcome(s, patch, { ...(replace ? { replace } : {}) }), expectedRevision),
    }),
    tool({
      name: "design_end_page",
      title: "Design end page",
      description:
        "Design an end page by id: kind complete (thank-you), screenout (not eligible) or quota_full (their group is full). Created when missing (title needed; kind defaults to complete). Fields merge; null removes one: title, message, image, blocks, buttons, background, align, redirectUrl with redirectDelaySeconds and showCountdown ('Taking you on in N s'). Point logic rules (end action) and quotas (ending) at its id.",
      input: z.object({
        surveyId,
        endingId: Id,
        kind: nullable(z.enum(["complete", "screenout", "quota_full"])),
        title: LocalizedText.optional(),
        message: nullable(LocalizedText),
        redirectUrl: nullable(RedirectUrl),
        redirectDelaySeconds: nullable(z.number().int().min(0).max(120)),
        showCountdown: nullable(z.boolean()),
        ...screenFields,
        replace: z.boolean().optional().describe("true: the end page becomes exactly the fields given (title needed) instead of merging."),
        expectedRevision,
      }),
      handler: async ({ surveyId, endingId, expectedRevision, replace, ...patch }) => {
        const before = (await ctx.store.getDraft(surveyId)).survey.endings ?? [];
        const r = await edit(ctx, surveyId, (s) => ops.designEnding(s, endingId, patch, { ...(replace ? { replace } : {}) }), expectedRevision);
        if (before.some((e) => e.id === endingId)) return r;
        // A typo in endingId makes a stray end page: say so, with the ones that already existed.
        return { ...r, created: endingId, note: `Created a new end page '${endingId}' (kind ${patch.kind ?? "complete"}). Existing end pages: ${before.map((e) => e.id).join(", ") || "none"}. If you meant one of those, remove_ending '${endingId}' and design that one.` };
      },
    }),
    tool({
      name: "design_closed_page",
      title: "Design closed page",
      description:
        "Design what people see when the survey is closed, past its close date or at its response limit: title, message, image, blocks (e.g. a countdown to the next wave), buttons, background, align. Fields merge; null removes one; remove: true deletes the closed page (the default 'This survey is closed' shows). Published with the survey like any change.",
      input: z.object({ surveyId, title: nullable(LocalizedText), message: nullable(LocalizedText), ...screenFields, remove: z.boolean().optional(), replace: z.boolean().optional().describe("true: the closed page becomes exactly the fields given instead of merging."), expectedRevision }),
      handler: async ({ surveyId, remove, replace, expectedRevision, ...patch }) => {
        const r = await edit(ctx, surveyId, (s) => ops.designClosedPage(s, remove ? null : patch, { ...(replace ? { replace } : {}) }), expectedRevision);
        const live = (await ctx.store.getDraft(surveyId)).row.publishedVersion;
        // The closed page shows exactly when a survey is live but closed, so an unpublished change is easy to miss.
        return live ? { ...r, note: `Saved in the draft. People reaching the closed survey still see v${live}'s closed page until publish_survey.` } : r;
      },
    }),
    tool({
      name: "set_question_image",
      title: "Set question picture",
      description: "Put a picture in a question's header, { url, alt, position above|below|left|right, width, rounded }, or remove it (image: null). For a picture with no question use add_question with type 'image'.",
      input: z.object({ surveyId, questionId: Id, image: QuestionImage.nullable(), expectedRevision }),
      handler: async ({ surveyId, questionId, image, expectedRevision }) => edit(ctx, surveyId, (s) => ops.setQuestionImage(s, questionId, image), expectedRevision),
    }),
    tool({
      name: "set_option_image",
      title: "Set answer picture",
      description: "Set the picture of an image_picker answer option (a new optionId adds the option; label is its alt text and export label). For other choice questions, convert_question to image_picker first.",
      input: z.object({ surveyId, questionId: Id, optionId: Id, imageUrl: ImageUrl, label: LocalizedText.optional(), expectedRevision }),
      handler: async ({ surveyId, questionId, optionId, imageUrl, label, expectedRevision }) => edit(ctx, surveyId, (s) => ops.setOptionImage(s, questionId, optionId, imageUrl, label), expectedRevision),
    }),

    // ---------------------------------------------------------------- saved themes and templates
    tool({
      name: "list_themes",
      title: "List themes",
      description: "Themes to apply: the built-in ones (ids builtin:...) and the saved ones, with their settings. kind 'template' lists saved design templates (theme + welcome + end + closed pages) instead.",
      input: z.object({ kind: z.enum(["theme", "template"]).optional().describe("Default theme."), includeBuiltIn: z.boolean().optional().describe("Default true.") }),
      readOnly: true,
      handler: async ({ kind, includeBuiltIn }) => {
        const saved = await ctx.store.listThemes(kind ?? "theme");
        if ((kind ?? "theme") === "template") return { templates: saved.map((t) => ({ id: t.id, name: t.name, description: t.description, parts: Object.keys(t.data), updatedAt: t.updatedAt })) };
        return {
          themes: [
            ...(includeBuiltIn === false ? [] : BUILTIN_THEMES.map((b) => ({ id: b.id, name: b.name, description: b.description, builtIn: true, theme: b.theme }))),
            ...saved.map((t) => ({ id: t.id, name: t.name, description: t.description, builtIn: false, theme: t.data, updatedAt: t.updatedAt })),
          ],
        };
      },
    }),
    tool({
      name: "get_theme",
      title: "Get theme",
      description: "One saved or built-in theme, or a design template, with all its settings.",
      input: z.object({ themeId: z.string().min(1).max(100) }),
      readOnly: true,
      handler: async ({ themeId }) => {
        const b = BUILTIN_THEMES.find((t) => t.id === themeId);
        return b ? { ...b, builtIn: true, kind: "theme" } : { ...(await ctx.store.getTheme(themeId)), builtIn: false };
      },
    }),
    tool({
      name: "create_theme",
      title: "Create theme",
      description: "Save a reusable theme: give theme (the same fields as update_survey_theme), or fromSurveyId to save a survey's current theme, or basedOn (a theme id, e.g. builtin:lagoon) plus theme as changes. Apply it to surveys with apply_theme.",
      input: z.object({
        name: z.string().min(1).max(200),
        description: z.string().max(1000).optional(),
        theme: z.record(z.string(), z.unknown()).optional(),
        fromSurveyId: surveyId.optional(),
        basedOn: z.string().max(100).optional(),
      }),
      handler: async ({ name, description, theme, fromSurveyId, basedOn }) => {
        let data: Record<string, unknown> = {};
        if (fromSurveyId) data = ((await ctx.store.getDraft(fromSurveyId)).survey.theme ?? {}) as Record<string, unknown>;
        if (basedOn) data = (await themeById(ctx, basedOn)).theme as Record<string, unknown>;
        if (theme) data = ops.deepMerge(data, theme);
        if (!Object.keys(data).length) throw new ToolError("Give theme, fromSurveyId (a survey with a theme) or basedOn.");
        const row = await ctx.store.saveTheme({ kind: "theme", name, ...(description ? { description } : {}), data: checkTheme(data) as Record<string, unknown>, createdBy: ctx.actor ?? "mcp" });
        return withMediaWarnings(ctx, row);
      },
    }),
    tool({
      name: "update_theme",
      title: "Update saved theme",
      description: "Change a saved theme: name, description, and theme as a patch (objects merge, null removes a key; replace: true sets it whole). Surveys that applied it keep their copy until apply_theme is run again. Built-in themes can't change: create_theme with basedOn.",
      input: z.object({ themeId: z.string().min(1).max(100), name: z.string().min(1).max(200).optional(), description: z.string().max(1000).nullable().optional(), theme: z.record(z.string(), z.unknown()).optional(), replace: z.boolean().optional() }),
      handler: async ({ themeId, name, description, theme, replace }) => {
        if (themeId.startsWith("builtin:")) throw new ToolError("Built-in themes can't be changed: create_theme with basedOn to make your own copy.");
        const row = await ctx.store.getTheme(themeId);
        if (row.kind !== "theme") throw new ToolError(`'${themeId}' is a design template, not a theme.`);
        const data = theme ? (checkTheme(replace ? theme : ops.deepMerge(row.data, theme)) as Record<string, unknown>) : undefined;
        return withMediaWarnings(ctx, await ctx.store.updateTheme(themeId, { ...(name ? { name } : {}), ...(description !== undefined ? { description } : {}), ...(data ? { data } : {}) }, ctx.actor ?? "mcp"));
      },
    }),
    tool({
      name: "delete_theme",
      title: "Delete saved theme or template",
      description: "Delete a saved theme or design template. Surveys that used it keep their own copy of the look.",
      input: z.object({ themeId: z.string().min(1).max(100) }),
      destructive: true,
      handler: async ({ themeId }) => {
        if (themeId.startsWith("builtin:")) throw new ToolError("Built-in themes can't be deleted.");
        await ctx.store.deleteTheme(themeId, ctx.actor ?? "mcp");
        return { deleted: themeId };
      },
    }),
    tool({
      name: "apply_theme",
      title: "Apply theme",
      description: "Give a survey a theme: themeId (saved or builtin:...) or a full theme object. It replaces the survey's theme, except the parts listed in keep (logo, header, footer, background, customCss, fonts), which stay as they are. A draft change: publish to make it live.",
      input: z.object({ surveyId, themeId: z.string().max(100).optional(), theme: z.record(z.string(), z.unknown()).optional(), keep: z.array(z.enum(KEEP)).optional(), expectedRevision }),
      handler: async ({ surveyId, themeId, theme, keep, expectedRevision }) => {
        if (!themeId === !theme) throw new ToolError("Give themeId or theme.");
        const next = themeId ? (await themeById(ctx, themeId)).theme : checkTheme(theme)!;
        return edit(
          ctx,
          surveyId,
          (s) => {
            const kept: Record<string, unknown> = {};
            const cur = (s.theme ?? {}) as Record<string, unknown>;
            for (const k of keep ?? []) for (const key of KEEP_KEYS[k]) if (cur[key] !== undefined) kept[key] = cur[key];
            return ops.updateTheme(s, { ...structuredClone(next as Record<string, unknown>), ...kept }, { replace: true });
          },
          expectedRevision,
        );
      },
    }),
    tool({
      name: "save_design_template",
      title: "Save design template",
      description: "Save a survey's design as a reusable template: its theme, welcome page, end pages and closed page (or only the parts listed). Apply it to other surveys with apply_design_template.",
      input: z.object({ surveyId, name: z.string().min(1).max(200), description: z.string().max(1000).optional(), parts: z.array(DESIGN_PART).min(1).optional() }),
      handler: async ({ surveyId, name, description, parts }) => {
        const { survey } = await ctx.store.getDraft(surveyId);
        const data = ops.designOf(survey, parts ?? ops.DESIGN_PARTS);
        if (!Object.keys(data).length) throw new ToolError("The survey has none of those parts to save yet.");
        return ctx.store.saveTheme({ kind: "template", name, ...(description ? { description } : {}), data: data as Record<string, unknown>, createdBy: ctx.actor ?? "mcp" });
      },
    }),
    tool({
      name: "apply_design_template",
      title: "Apply design template",
      description: "Give a survey a saved design template (or only some parts of it). Theme, welcome page and closed page replace the survey's; end pages merge by id (same id replaced, new ones added, others kept so logic still reaches them). A draft change.",
      input: z.object({ surveyId, templateId: z.string().min(1).max(100), parts: z.array(DESIGN_PART).min(1).optional(), expectedRevision }),
      handler: async ({ surveyId, templateId, parts, expectedRevision }) => {
        const row = await ctx.store.getTheme(templateId);
        if (row.kind !== "template") throw new ToolError(`'${templateId}' is a theme: use apply_theme.`);
        return edit(ctx, surveyId, (s) => ops.applyDesign(s, row.data as Partial<Pick<Survey, ops.DesignPart>>, parts ?? ops.DESIGN_PARTS), expectedRevision);
      },
    }),

    // ---------------------------------------------------------------- check the result
    tool({
      name: "preview_survey_screenshot",
      title: "Preview screenshot",
      description:
        "See a survey screen as respondents will: a PNG screenshot (returned as an image) of the welcome page, a page (pageId; default the first), an end page (endingId) or the closed page, rendered by the real respondent page in headless Chrome. Default: the draft, desktop, light. device mobile|desktop, colorScheme light|dark (for mode auto), language, source draft|live|<version>. format html (or both) also returns the rendered page as one stand-alone HTML file. brokenImages lists pictures that didn't load. Needs Chrome/Edge and the built web app.",
      input: z.object({
        surveyId,
        screen: z.enum(["welcome", "page", "ending", "closed"]).optional().describe("Default: welcome if there is one, else page."),
        pageId: Id.optional(),
        endingId: Id.optional(),
        source: z.union([z.enum(["draft", "live"]), z.number().int().min(1)]).optional().describe("Default draft."),
        device: z.enum(["desktop", "mobile"]).optional(),
        colorScheme: z.enum(["light", "dark"]).optional(),
        language: LanguageCode.optional(),
        fullPage: z.boolean().optional().describe("Default true: the whole page, not only the first screenful."),
        format: z.enum(["png", "html", "both"]).optional().describe("Default png."),
      }),
      readOnly: true,
      handler: async ({ surveyId, screen, pageId, endingId, source, device, colorScheme, language, fullPage, format }) => {
        const survey = source === undefined || source === "draft" ? (await ctx.store.getDraft(surveyId)).survey : (await ctx.store.getPublished(surveyId, source === "live" ? undefined : source)).survey;
        const shown = screen ?? (survey.welcome && survey.welcome.enabled !== false ? "welcome" : "page");
        if (shown === "welcome" && !survey.welcome) throw new ToolError("The survey has no welcome page: design_welcome_page adds one.");
        if (pageId && !survey.pages.some((p) => p.id === pageId)) throw new ToolError(`No page '${pageId}'. Pages: ${survey.pages.map((p) => p.id).join(", ")}.`);
        if (shown === "ending" && endingId && !survey.endings?.some((e) => e.id === endingId)) throw new ToolError(`No end page '${endingId}'. End pages: ${(survey.endings ?? []).map((e) => e.id).join(", ") || "none"}.`);
        if (language && !(survey.languages ?? [survey.defaultLanguage ?? "en"]).includes(language)) throw new ToolError(`The survey has no '${language}' texts. Languages: ${(survey.languages ?? [survey.defaultLanguage ?? "en"]).join(", ")}.`);
        if (!webBuildReady(ctx.webDir)) throw new ToolError(`Screenshots need the built web app (${ctx.webDir ?? "apps/web/dist"}): run npm run build:web, or set WEXMIRA_WEB_DIR.`);
        let shot;
        try {
          shot = await screenshotSurvey({
            webDir: ctx.webDir!,
            survey,
            screen: shown,
            ...(pageId ? { pageId } : {}),
            ...(endingId ? { endingId } : {}),
            ...(language ? { language } : {}),
            device: device ?? "desktop",
            colorScheme: colorScheme ?? "light",
            fullPage: fullPage ?? true,
            html: format === "html" || format === "both",
            media: async (id) => {
              const m = await ctx.store.mediaData(id);
              return { mime: m.row.mime, data: m.data };
            },
          });
        } catch (e) {
          if (e instanceof PdfUnavailable) throw new ToolError(e.message);
          throw e;
        }
        const info = { surveyId, screen: shown, ...(pageId ? { pageId } : {}), ...(endingId ? { endingId } : {}), source: source ?? "draft", device: device ?? "desktop", colorScheme: colorScheme ?? "light", width: shot.width, height: shot.height, brokenImages: shot.brokenImages };
        return {
          ...info,
          ...(shot.html !== undefined ? { html: shot.html } : {}),
          ...(format === "html" ? {} : { image: { mimeType: "image/png", data: shot.png.toString("base64") } }),
        };
      },
    }),
  ];
}



