/**
 * Dashboard layouts over MCP: agents lay out a saved dashboard the way people
 * do in the web layout editor (widgets and nestable containers on a grid,
 * sizes in columns and rows, tablet and phone places), look at the result
 * (get_dashboard_layout's text grid, preview_dashboard_screenshot), export it
 * as a PDF and share it as a read-only link. The layout is stored in the
 * dashboard definition (survey metadata), so it is versioned with the survey.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import {
  BREAKPOINTS,
  Condition,
  ContainerInput,
  DashboardLayout,
  Id,
  LanguageCode,
  WidgetInput,
  addLayoutItem,
  columnsAt,
  dashboardLayout,
  defaultLanguage,
  duplicateLayoutItem,
  editDashboardLayout,
  findLayoutItem,
  getDashboard,
  layoutOutline,
  listDashboards,
  moveLayoutItem,
  newLayoutId,
  removeLayoutItem,
  resizeLayoutItem,
  resolveLayout,
  setLayoutOptions,
  text,
  updateLayoutItem,
  type Breakpoint,
  type Dashboard,
  type LayoutItem,
  type Survey,
} from "@wexmira/schema";
import { dashboardData, shareSafeData } from "@wexmira/exports";
import { PdfUnavailable, renderDashboard, webBuildReady } from "@wexmira/pdf";
import { StoreError, type ResponseStatus } from "@wexmira/db";
import { edit, ToolError, type Ctx, visibleResponses } from "../context.js";
import { tool } from "../registry.js";

const surveyId = Id.describe("Survey id.");
const dashboardId = Id.describe("Saved dashboard id (list_dashboards; save_dashboard makes one).");
const itemId = Id.describe("Layout item (widget or container) id, from get_dashboard_layout.");
const expectedRevision = z.number().int().optional();
const breakpoint = z.enum(BREAKPOINTS).optional().describe("desktop (default), tablet or phone. On tablet/phone the change is that screen size's own place/size (the item's at.tablet / at.phone).");
const statuses = z.array(z.enum(["partial", "complete", "screenout", "quota_full"])).optional().describe("Default: the dashboard's statuses, else complete only.");
const filters = z.array(Condition).optional().describe("Default: the dashboard's own filters.");

const wrap = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (e) {
    throw new ToolError(e instanceof Error ? e.message : String(e));
  }
};

const titleOf = (s: Survey) => text(s.title, defaultLanguage(s));

export interface DashboardPayload {
  surveyId: string;
  surveyTitle: string;
  version: number;
  dashboard: { id: string; name: string };
  layout: DashboardLayout;
  data: ReturnType<typeof dashboardData>;
  filters: Condition[];
  status: ResponseStatus[];
  generatedAt: string;
}

export interface PayloadArgs {
  surveyId: string;
  dashboardId?: string | undefined;
  /** An unsaved layout (the editor's), instead of the saved one. */
  layout?: DashboardLayout | undefined;
  filters?: Condition[] | undefined;
  status?: ResponseStatus[] | undefined;
  language?: string | undefined;
  /** For a read-only share link: no free text and nothing based on fewer than privacy.minCellSize responses. */
  shared?: boolean | undefined;
}

/**
 * What a dashboard shows: its layout (from the draft, where dashboards are
 * saved) and the numbers for every widget from the live version's responses.
 */
export async function dashboardPayload(ctx: Ctx, a: PayloadArgs): Promise<DashboardPayload> {
  const draft = (await ctx.store.getDraft(a.surveyId)).survey;
  const d: Dashboard = a.dashboardId ? wrap(() => getDashboard(draft, a.dashboardId!)) : { id: "all", name: "All questions" };
  const layout = a.layout ?? dashboardLayout(draft, d);
  let live;
  try {
    live = await ctx.store.getPublished(a.surveyId);
  } catch (e) {
    if (e instanceof StoreError && e.code === "not_found") throw new ToolError("The survey has no published version yet: publish it to collect responses, then the dashboard has numbers to show.");
    throw e;
  }
  const status = a.status ?? (d.status as ResponseStatus[] | undefined) ?? ["complete"];
  const f = a.filters ?? d.filters ?? [];
  if (a.language && !(live.survey.languages ?? [defaultLanguage(live.survey)]).includes(a.language)) throw new ToolError(`The survey has no '${a.language}' texts.`);
  const responses = await visibleResponses(ctx, a.surveyId, live.survey, await ctx.store.listResponses(a.surveyId, { status }), { aggregate: true });
  const counts = await ctx.store.responseCounts(a.surveyId);
  const full = wrap(() => dashboardData(live.survey, responses, layout, { filters: f, counts, ...(a.language ? { language: a.language } : {}) }));
  const data = a.shared ? shareSafeData(full, layout, Number(await ctx.store.setting<number>("privacy.minCellSize")) || 5) : full;
  return { surveyId: a.surveyId, surveyTitle: titleOf(live.survey), version: live.version, dashboard: { id: d.id, name: d.name }, layout, data, filters: f, status, generatedAt: new Date().toISOString() };
}

/** The dashboard as a PNG or PDF, drawn by the web app's read-only view. */
export async function dashboardRender(ctx: Ctx, a: PayloadArgs & { format: "png" | "pdf"; breakpoint?: Breakpoint | undefined; colorScheme?: "light" | "dark" | undefined; pageSize?: "A4" | "Letter" | undefined; landscape?: boolean | undefined }) {
  if (!webBuildReady(ctx.webDir)) throw new ToolError(`Dashboard pictures and PDFs need the built web app (${ctx.webDir ?? "apps/web/dist"}): run npm run build:web, or set WEXMIRA_WEB_DIR.`);
  const payload = await dashboardPayload(ctx, a);
  try {
    const out = await renderDashboard({
      webDir: ctx.webDir!,
      payload,
      format: a.format,
      ...(a.breakpoint ? { breakpoint: a.breakpoint } : {}),
      ...(a.colorScheme ? { colorScheme: a.colorScheme } : {}),
      ...(a.pageSize ? { pageSize: a.pageSize } : {}),
      ...(a.landscape !== undefined ? { landscape: a.landscape } : {}),
      header: `${payload.surveyTitle} · ${payload.dashboard.name}`,
      footer: `Dashboard · ${payload.generatedAt.slice(0, 10)} · base ${payload.data.base} · Wexmira`,
      media: async (id) => {
        const m = await ctx.store.mediaData(id);
        return { mime: m.row.mime, data: m.data };
      },
    });
    return { payload, ...out };
  } catch (e) {
    if (e instanceof PdfUnavailable) throw new ToolError(e.message);
    throw e;
  }
}

/** Apply a layout change to a dashboard in the draft; reply with the new grid as text. */
async function editLayout(ctx: Ctx, sid: string, did: string, fn: Parameters<typeof editDashboardLayout>[2], rev?: number, extra: Record<string, unknown> = {}) {
  const r = await edit(ctx, sid, (s) => editDashboardLayout(s, did, fn), rev);
  const layout = dashboardLayout((await ctx.store.getDraft(sid)).survey, getDashboard((await ctx.store.getDraft(sid)).survey, did));
  return { surveyId: sid, dashboardId: did, revision: r.revision, ...extra, grid: layoutOutline(resolveLayout(layout)), ...(r.errors.length ? { surveyErrors: r.errors.length } : {}) };
}

const placement = {
  x: z.number().int().min(0).optional().describe("Column (0-based). Leave x and y out for the first free spot."),
  y: z.number().int().min(0).optional().describe("Row (0-based)."),
  w: z.number().int().min(1).optional().describe("Width in grid columns."),
  h: z.number().int().min(1).optional().describe("Height in rows."),
  parent: Id.optional().describe("Container id to put it in. Default: the dashboard itself."),
  index: z.number().int().min(0).optional().describe("Position in the parent's list (order in rows, columns and tabs, and on phones). Default last."),
};

export function layoutTools(ctx: Ctx) {
  return [
    tool({
      name: "get_dashboard_layout",
      title: "Get dashboard layout",
      description:
        "A saved dashboard's layout: the stored definition (columns, rowHeight, gap, width, breakpoints, items with x/y/w/h, containers with their items) and a text picture of where everything sits at a screen size (desktop, tablet or phone). Dashboards without a layout show one made from their questions (generated: true); the first layout change saves it.",
      input: z.object({ surveyId, dashboardId, breakpoint }),
      readOnly: true,
      handler: async ({ surveyId, dashboardId, breakpoint: bp }) => {
        const s = (await ctx.store.getDraft(surveyId)).survey;
        const d = wrap(() => getDashboard(s, dashboardId));
        const layout = dashboardLayout(s, d);
        const r = resolveLayout(layout, bp ?? "desktop");
        return { dashboardId, name: d.name, generated: !d.layout, columns: { desktop: columnsAt(layout, "desktop"), tablet: columnsAt(layout, "tablet"), phone: columnsAt(layout, "phone") }, grid: layoutOutline(r), layout };
      },
    }),
    tool({
      name: "set_dashboard_layout",
      title: "Set dashboard layout",
      description: "Replace a dashboard's whole layout (as returned by get_dashboard_layout), or null to go back to the layout made from its questions. Overlaps are resolved by pushing items down; widths are clamped to the grid.",
      input: z.object({ surveyId, dashboardId, layout: DashboardLayout.nullable(), expectedRevision }),
      handler: async ({ surveyId, dashboardId, layout, expectedRevision: rev }) => {
        if (layout === null) {
          const r = await edit(
            ctx,
            surveyId,
            (s) => {
              const d = wrap(() => getDashboard(s, dashboardId));
              const { layout: _drop, ...rest } = d;
              return { ...s, metadata: { ...(s.metadata ?? {}), dashboards: listDashboards(s).map((x) => (x.id === dashboardId ? rest : x)) } };
            },
            rev,
          );
          return { surveyId, dashboardId, revision: r.revision, generated: true };
        }
        return editLayout(ctx, surveyId, dashboardId, () => layout, rev);
      },
    }),
    tool({
      name: "set_layout_options",
      title: "Dashboard grid options",
      description:
        "Grid of a dashboard: columns (desktop, default 12; items are rescaled), rowHeight in px (default 40), gap in px (12), width full (whole window) or fixed (maxWidth px, centred), tabletColumns (6) and phoneColumns (1). compact: true moves everything up to close gaps.",
      input: z.object({
        surveyId,
        dashboardId,
        columns: z.number().int().min(1).max(24).optional(),
        rowHeight: z.number().int().min(16).max(400).optional(),
        gap: z.number().int().min(0).max(48).optional(),
        width: z.enum(["full", "fixed"]).optional(),
        maxWidth: z.number().int().min(480).max(4000).optional(),
        tabletColumns: z.number().int().min(1).max(24).optional(),
        phoneColumns: z.number().int().min(1).max(24).optional(),
        compact: z.boolean().optional(),
        expectedRevision,
      }),
      handler: async ({ surveyId, dashboardId, tabletColumns, phoneColumns, compact, expectedRevision: rev, ...o }) =>
        editLayout(
          ctx,
          surveyId,
          dashboardId,
          (l) => {
            const bps = tabletColumns !== undefined || phoneColumns !== undefined ? { breakpoints: { ...(l.breakpoints ?? {}), ...(tabletColumns !== undefined ? { tablet: { columns: tabletColumns } } : {}), ...(phoneColumns !== undefined ? { phone: { columns: phoneColumns } } : {}) } } : {};
            return setLayoutOptions(l, { ...o, ...bps, ...(compact ? { compact } : {}) });
          },
          rev,
        ),
    }),
    tool({
      name: "add_widget",
      title: "Add dashboard widget",
      description:
        "Add a widget to a dashboard layout. Types: chart (question; chart bar/column/pie/doughnut/histogram/gauge/stacked/wordcloud/table), nps (an NPS question: gauge with promoters/passives/detractors), kpi (metric responses, completion_rate, nps, csat, ces, mean, answered, top_option; question for all but the first two), table (question: counts, or text answers with limit), crosstab (row + column), nps_segment (question + segment), text ('# heading', '- bullet', **bold**), image (/media/<id> from upload_image or https; alt). Size w (columns) x h (rows); default by type (KPI 3x3, chart 6x8, cross-tab 12x9). Leave x/y out for the first free spot; parent puts it in a container. The dashboard's layout is made from its questions first if it has none.",
      input: z.object({ surveyId, dashboardId, widget: WidgetInput, ...placement, expectedRevision }),
      handler: async ({ surveyId, dashboardId, widget, x, y, w, h, parent, index, expectedRevision: rev }) => {
        let id = widget.id;
        return editLayout(
          ctx,
          surveyId,
          dashboardId,
          (l) => {
            id ??= newLayoutId(l, widget.type);
            const item = { ...widget, id, kind: "widget", ...(x !== undefined ? { x } : {}), ...(y !== undefined ? { y } : {}), ...(w !== undefined ? { w } : {}), ...(h !== undefined ? { h } : {}) } as LayoutItem;
            return addLayoutItem(l, item, { parent, index });
          },
          rev,
        ).then((r) => ({ itemId: id, ...r }));
      },
    }),
    tool({
      name: "add_container",
      title: "Add dashboard container",
      description:
        "Add a layout container that groups widgets: section (a titled area with its own grid), card (the same on a card), row (items left to right, wrapping), column (items stacked) or tabs (one item at a time; each item's title is its tab). Options: title, columns (inner grid; default the outer grid's), background (colour, gradient or picture), textColor, padding (px), collapsible / collapsed. Without h it grows to fit what it holds. Containers nest (up to 3 deep). moveItems moves existing items into it, in that order.",
      input: z.object({ surveyId, dashboardId, container: ContainerInput, ...placement, moveItems: z.array(Id).optional(), expectedRevision }),
      handler: async ({ surveyId, dashboardId, container, x, y, w, h, parent, index, moveItems, expectedRevision: rev }) => {
        let id = container.id;
        return editLayout(
          ctx,
          surveyId,
          dashboardId,
          (l) => {
            id ??= newLayoutId(l, container.type);
            const item = { ...container, id, kind: "container", items: [], ...(x !== undefined ? { x } : {}), ...(y !== undefined ? { y } : {}), ...(w !== undefined ? { w } : {}), ...(h !== undefined ? { h } : {}) } as LayoutItem;
            let out = addLayoutItem(l, item, { parent, index });
            for (const m of moveItems ?? []) out = moveLayoutItem(out, m, { parent: id });
            return out;
          },
          rev,
        ).then((r) => ({ itemId: id, ...r }));
      },
    }),
    tool({
      name: "update_layout_item",
      title: "Update dashboard widget or container",
      description:
        "Change fields of a widget or container (null removes a field): title, subtitle, question, chart, metric, option, row, column, segment, text, image, alt, fit, align, limit, background, textColor, padding, at (tablet/phone places), and for containers type, columns, collapsible, collapsed. Use set_widget_size and move_widget for size and place.",
      input: z.object({ surveyId, dashboardId, itemId, set: z.record(z.string(), z.unknown()).describe("Fields to change, e.g. { \"title\": \"Loyalty\", \"chart\": \"pie\" }."), expectedRevision }),
      handler: async ({ surveyId, dashboardId, itemId: id, set, expectedRevision: rev }) => editLayout(ctx, surveyId, dashboardId, (l) => updateLayoutItem(l, id, set), rev, { itemId: id }),
    }),
    tool({
      name: "set_widget_size",
      title: "Set widget size",
      description:
        "Resize a widget or container: w in grid columns, h in rows (rowHeight px each), fullWidth: true spans its grid, autoHeight: true lets a container grow to fit what it holds. Items in the way move down. breakpoint tablet/phone sets that screen size's own size.",
      input: z.object({ surveyId, dashboardId, itemId, w: z.number().int().min(1).max(200).optional(), h: z.number().int().min(1).max(200).optional(), fullWidth: z.boolean().optional(), autoHeight: z.boolean().optional(), breakpoint, expectedRevision }),
      handler: async ({ surveyId, dashboardId, itemId: id, expectedRevision: rev, ...o }) => editLayout(ctx, surveyId, dashboardId, (l) => resizeLayoutItem(l, id, o), rev, { itemId: id }),
    }),
    tool({
      name: "move_widget",
      title: "Move widget",
      description:
        "Move a widget or container: to column x, row y on its grid (it snaps to whole cells; items in the way move down), to another container (parent: container id, or \"root\" for the dashboard itself), or to another position in its list (index: order in rows, columns, tabs and on phones). breakpoint tablet/phone moves it only at that screen size.",
      input: z.object({ surveyId, dashboardId, itemId, x: z.number().int().min(0).optional(), y: z.number().int().min(0).optional(), parent: z.string().optional().describe("Container id, or root."), index: z.number().int().min(0).optional(), breakpoint, expectedRevision }),
      handler: async ({ surveyId, dashboardId, itemId: id, x, y, parent, index, breakpoint: bp, expectedRevision: rev }) =>
        editLayout(ctx, surveyId, dashboardId, (l) => moveLayoutItem(l, id, { x, y, parent: parent === "root" ? null : parent, index, breakpoint: bp }), rev, { itemId: id }),
    }),
    tool({
      name: "duplicate_layout_item",
      title: "Duplicate widget or container",
      description: "Copy a widget or a container with everything in it (new ids: <id>_copy...), right below the original.",
      input: z.object({ surveyId, dashboardId, itemId, newId: Id.optional(), expectedRevision }),
      handler: async ({ surveyId, dashboardId, itemId: id, newId, expectedRevision: rev }) => {
        let made = "";
        return editLayout(
          ctx,
          surveyId,
          dashboardId,
          (l) => {
            const d = duplicateLayoutItem(l, id, newId);
            made = d.id;
            return d.layout;
          },
          rev,
        ).then((r) => ({ itemId: made, ...r }));
      },
    }),
    tool({
      name: "remove_layout_item",
      title: "Remove widget or container",
      description: "Remove a widget, or a container with everything in it (keepChildren: true puts its items where the container was).",
      input: z.object({ surveyId, dashboardId, itemId, keepChildren: z.boolean().optional(), expectedRevision }),
      destructive: true,
      handler: async ({ surveyId, dashboardId, itemId: id, keepChildren, expectedRevision: rev }) => editLayout(ctx, surveyId, dashboardId, (l) => removeLayoutItem(l, id, { keepChildren: !!keepChildren }), rev),
    }),
    tool({
      name: "dashboard_data",
      title: "Dashboard numbers",
      description:
        "Every number a dashboard shows, per widget: question analyses (counts with %, intervals, NPS, CSAT, means, words, text answers), cross-tabs, NPS by segment, KPI card values, plus the base. Default: the saved dashboard's own filters and statuses; pass filters/status to change them, or a layout to compute an unsaved one. Without dashboardId: all questions.",
      input: z.object({ surveyId, dashboardId: dashboardId.optional(), layout: DashboardLayout.optional(), filters, status: statuses, language: LanguageCode.optional() }),
      readOnly: true,
      handler: async (a) => dashboardPayload(ctx, a),
    }),
    tool({
      name: "preview_dashboard_screenshot",
      title: "Dashboard screenshot",
      description:
        "See a saved dashboard as people will: a PNG (returned as an image) of the dashboard drawn with its layout by the web app in headless Chrome, at desktop (1280 px), tablet (820 px) or phone (390 px) width, light or dark. Needs Chrome/Edge and the built web app.",
      input: z.object({ surveyId, dashboardId, breakpoint, colorScheme: z.enum(["light", "dark"]).optional(), filters, status: statuses }),
      readOnly: true,
      handler: async ({ surveyId, dashboardId: did, breakpoint: bp, colorScheme, filters: f, status }) => {
        const r = await dashboardRender(ctx, { surveyId, dashboardId: did, format: "png", breakpoint: bp, colorScheme, filters: f, status });
        return { surveyId, dashboardId: did, breakpoint: bp ?? "desktop", width: r.width, height: r.height, base: r.payload.data.base, widgetErrors: r.payload.data.errors, brokenImages: r.brokenImages, image: { mimeType: "image/png", data: r.png!.toString("base64") } };
      },
    }),
    tool({
      name: "export_dashboard_pdf",
      title: "Export dashboard PDF",
      description: "Write a saved dashboard as a PDF with its layout (landscape A4 by default, the desktop grid scaled to the page). Returns the file path. Needs Chrome/Edge and the built web app.",
      input: z.object({ surveyId, dashboardId, path: z.string().optional().describe("Output file. Default: <export dir>/<survey>-<dashboard>.pdf."), pageSize: z.enum(["A4", "Letter"]).optional(), landscape: z.boolean().optional(), filters, status: statuses }),
      handler: async ({ surveyId, dashboardId: did, path, pageSize, landscape, filters: f, status }) => {
        const r = await dashboardRender(ctx, { surveyId, dashboardId: did, format: "pdf", pageSize, landscape, filters: f, status });
        const out = resolve(path ?? `${ctx.exportDir}/${surveyId}-${did}-${new Date().toISOString().slice(0, 10)}.pdf`);
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, r.pdf!);
        return { path: out, bytes: r.pdf!.length, base: r.payload.data.base, widgetErrors: r.payload.data.errors };
      },
    }),
    tool({
      name: "share_dashboard",
      title: "Share dashboard (read-only link)",
      description:
        "Make a read-only link to a saved dashboard: anyone with the link sees it with its layout and the latest numbers (and can download its PDF) without signing in, but can't change anything or see single responses beyond what the widgets show (text tables show answers). The link is shown once; label and expiresAt (ISO date) are optional. Revoke with revoke_dashboard_share.",
      input: z.object({ surveyId, dashboardId, label: z.string().max(120).optional(), expiresAt: z.string().optional() }),
      handler: async ({ surveyId, dashboardId: did, label, expiresAt }) => {
        const draft = (await ctx.store.getDraft(surveyId)).survey;
        wrap(() => getDashboard(draft, did));
        const { token, row } = await ctx.store.createDashboardShare({ surveyId, dashboardId: did, ...(label ? { label } : {}), ...(expiresAt ? { expiresAt } : {}), createdBy: ctx.actor ?? "mcp" });
        await ctx.store.audit(ctx.actor ?? "mcp", "dashboard_share", surveyId, { dashboardId: did, shareId: row.id });
        return { url: shareUrl(ctx, token), pdf: `${shareUrl(ctx, token).replace("/share/d/", "/api/share/dashboards/")}/pdf`, note: "The link is shown only now; anyone with it can view the dashboard.", share: row };
      },
    }),
    tool({
      name: "list_dashboard_shares",
      title: "List dashboard links",
      description: "Read-only links of a survey's dashboards (label, created, expiry, views; the links themselves are not stored, only their first characters).",
      input: z.object({ surveyId, dashboardId: dashboardId.optional(), includeRevoked: z.boolean().optional() }),
      readOnly: true,
      handler: async ({ surveyId, dashboardId: did, includeRevoked }) => ctx.store.listDashboardShares(surveyId, { ...(did ? { dashboardId: did } : {}), ...(includeRevoked ? { includeRevoked } : {}) }),
    }),
    tool({
      name: "revoke_dashboard_share",
      title: "Revoke dashboard link",
      description: "Turn off a read-only dashboard link (its id from list_dashboard_shares). The link stops working at once.",
      input: z.object({ surveyId, shareId: z.string().min(1).max(64) }),
      destructive: true,
      handler: async ({ surveyId, shareId }) => {
        const row = await ctx.store.revokeDashboardShare(shareId, surveyId);
        await ctx.store.audit(ctx.actor ?? "mcp", "dashboard_share_revoke", surveyId, { shareId });
        return row;
      },
    }),
  ];
}

export const shareUrl = (ctx: Ctx, token: string) => `${ctx.baseUrl.replace(/\/+$/, "")}/share/d/${token}`;
