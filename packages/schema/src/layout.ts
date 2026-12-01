/**
 * Dashboard layouts: where every widget and container of a saved dashboard
 * sits on a grid, for desktop, tablet and phone. A layout is part of the
 * dashboard definition (survey metadata.dashboards[].layout), so it travels
 * with the survey JSON, is versioned with the draft and published versions,
 * and the web layout editor, the MCP tools and the PDF all use the same data.
 *
 * Grid: `columns` columns (default 12) and rows of `rowHeight` px. An item
 * sits at column x, row y (0-based) and spans w columns and h rows. Items
 * never overlap: after every change the ones in the way are pushed down.
 * Containers (section, card, row, column, tabs) hold items of their own:
 * sections and cards are a grid inside the container, rows lay their items
 * out left to right (wrapping), columns stack them, tabs show one at a time.
 * A container without h grows to fit what it holds.
 *
 * Tablet and phone: an item may have its own place there (`at.tablet`,
 * `at.phone`); otherwise it flows in reading order on the narrower grid
 * (tablet: 6 columns, at most two items a row; phone: 1 column, stacked).
 */
import { z } from "zod";
import { Background, HexColor, Id, ImageUrl } from "./survey.js";
import { OpError } from "./ops.js";

export const BREAKPOINTS = ["desktop", "tablet", "phone"] as const;
export type Breakpoint = (typeof BREAKPOINTS)[number];
export const WIDGET_TYPES = ["chart", "nps", "kpi", "table", "crosstab", "nps_segment", "text", "image"] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];
export const CONTAINER_TYPES = ["section", "card", "row", "column", "tabs"] as const;
export type ContainerType = (typeof CONTAINER_TYPES)[number];
export const KPI_METRICS = ["responses", "completion_rate", "nps", "csat", "ces", "mean", "answered", "top_option"] as const;
export type KpiMetric = (typeof KPI_METRICS)[number];
/** Same list as dashboard.ts CHART_TYPES (kept here so the two files don't import each other). */
const LAYOUT_CHART_TYPES = ["bar", "column", "pie", "doughnut", "histogram", "gauge", "stacked", "wordcloud", "table"] as const;

export const LAYOUT_DEFAULTS = { columns: 12, rowHeight: 40, gap: 12, maxWidth: 1200, tablet: 6, phone: 1, padding: 12 } as const;
export const MAX_LAYOUT_ITEMS = 200;
export const MAX_LAYOUT_DEPTH = 4;
/** Container header height in px (title, collapse button, tabs). */
export const HEADER_PX = 36;

const Cell = z.number().int().min(0).max(1000);
/** The largest width or height of an item, in cells (also the editor's cap for typed heights). */
export const LAYOUT_MAX_SPAN = 200;
const Span = z.number().int().min(1).max(LAYOUT_MAX_SPAN);

export const Placement = z
  .object({ x: Cell.optional(), y: Cell.optional(), w: Span.optional(), h: Span.optional(), hidden: z.boolean().optional().describe("Hide the item at this screen size.") })
  .strict()
  .describe("A place for one screen size, in that size's grid columns and rows.");
export type Placement = z.infer<typeof Placement>;

const itemBase = {
  id: Id.describe("Unique within the layout."),
  title: z.string().max(200).optional(),
  x: Cell.optional().describe("Column (0-based). Leave out to put the item in the first free spot."),
  y: Cell.optional().describe("Row (0-based)."),
  w: Span.optional().describe("Width in grid columns (default depends on the type; the grid's column count = full width)."),
  h: Span.optional().describe("Height in grid rows (rowHeight px each). Containers without h grow to fit what they hold."),
  at: z.object({ tablet: Placement.optional(), phone: Placement.optional() }).strict().optional().describe("Own place on tablet / phone. Default: flow in reading order."),
  background: Background.optional(),
  textColor: HexColor.optional(),
  padding: z.number().int().min(0).max(64).optional().describe("Inner padding in px. Default 12."),
};

export interface LayoutWidget {
  id: string;
  kind: "widget";
  type: WidgetType;
  title?: string | undefined;
  x?: number | undefined;
  y?: number | undefined;
  w?: number | undefined;
  h?: number | undefined;
  at?: { tablet?: Placement | undefined; phone?: Placement | undefined } | undefined;
  background?: Background | undefined;
  textColor?: string | undefined;
  padding?: number | undefined;
  question?: string | undefined;
  chart?: (typeof LAYOUT_CHART_TYPES)[number] | undefined;
  metric?: KpiMetric | undefined;
  option?: string | undefined;
  row?: string | undefined;
  column?: string | undefined;
  segment?: string | undefined;
  text?: string | undefined;
  image?: string | undefined;
  alt?: string | undefined;
  fit?: "cover" | "contain" | undefined;
  align?: "left" | "center" | "right" | undefined;
  limit?: number | undefined;
  subtitle?: string | undefined;
}

export interface LayoutContainer {
  id: string;
  kind: "container";
  type: ContainerType;
  title?: string | undefined;
  x?: number | undefined;
  y?: number | undefined;
  w?: number | undefined;
  h?: number | undefined;
  at?: { tablet?: Placement | undefined; phone?: Placement | undefined } | undefined;
  background?: Background | undefined;
  textColor?: string | undefined;
  padding?: number | undefined;
  columns?: number | undefined;
  collapsible?: boolean | undefined;
  collapsed?: boolean | undefined;
  items: LayoutItem[];
}
export type LayoutItem = LayoutWidget | LayoutContainer;

const widgetFields = {
    type: z.enum(WIDGET_TYPES).describe("chart (question), nps (NPS question: gauge + groups), kpi (metric), table (question: counts or text answers), crosstab (row + column), nps_segment (question + segment), text, image."),
    question: Id.optional().describe("chart, nps, table, nps_segment; kpi metrics nps/csat/ces/mean/answered/top_option."),
    chart: z.enum(LAYOUT_CHART_TYPES).optional().describe("chart: bar, column, pie, doughnut, histogram, gauge, stacked, wordcloud or table. Default: picked by question type."),
    metric: z.enum(KPI_METRICS).optional().describe("kpi: responses (base), completion_rate (% complete of all started), nps, csat (top-two-box %), ces (mean), mean, answered, top_option (most chosen answer and its %)."),
    option: z.string().max(64).optional().describe("kpi top_option: show the % for this option id instead of the most chosen."),
    row: Id.optional().describe("crosstab: question in rows."),
    column: Id.optional().describe("crosstab: question in columns."),
    segment: Id.optional().describe("nps_segment: the segment question."),
    text: z.string().max(20_000).optional().describe("text: lines; '# ' starts a heading, '- ' a bullet, **bold**."),
    image: ImageUrl.optional().describe("image: /media/<id> from upload_image, or an https URL."),
    alt: z.string().max(500).optional(),
    fit: z.enum(["cover", "contain"]).optional(),
    align: z.enum(["left", "center", "right"]).optional(),
    limit: z.number().int().min(1).max(500).optional().describe("table: rows to show (text answers). Default 20."),
    subtitle: z.string().max(300).optional(),
};
export const LayoutWidget = z.object({ ...itemBase, kind: z.literal("widget"), ...widgetFields }).strict() as unknown as z.ZodType<LayoutWidget>;
/** A new widget for add_widget: like a layout widget, without kind and with an optional id. */
export const WidgetInput = z.object({ ...itemBase, id: Id.optional().describe("Default: made from the type, e.g. chart2."), ...widgetFields }).strict();

const containerFields = {
    type: z.enum(CONTAINER_TYPES).describe("section (titled grid area), card (grid area on a card), row (items left to right), column (items stacked), tabs (one item a time; each item's title is its tab)."),
    columns: z.number().int().min(1).max(24).optional().describe("section/card/row: columns of the inner grid. Default: the outer grid's."),
    collapsible: z.boolean().optional(),
    collapsed: z.boolean().optional(),
};
export const LayoutContainer = z
  .object({ ...itemBase, kind: z.literal("container"), ...containerFields, items: z.array(z.lazy(() => LayoutItem)).max(100) })
  .strict() as unknown as z.ZodType<LayoutContainer>;
/** A new container for add_container (its items are added afterwards, or moved in with moveItems). */
export const ContainerInput = z.object({ ...itemBase, id: Id.optional().describe("Default: made from the type, e.g. section2."), ...containerFields }).strict();

export const LayoutItem: z.ZodType<LayoutItem> = z.lazy(() => z.union([LayoutWidget, LayoutContainer])) as z.ZodType<LayoutItem>;

export const DashboardLayout = z
  .object({
    columns: z.number().int().min(1).max(24).optional().describe("Desktop grid columns. Default 12."),
    rowHeight: z.number().int().min(16).max(400).optional().describe("Row height in px. Default 40."),
    gap: z.number().int().min(0).max(48).optional().describe("Space between items in px. Default 12."),
    width: z.enum(["full", "fixed"]).optional().describe("full: use the whole window (default); fixed: at most maxWidth px, centred."),
    maxWidth: z.number().int().min(480).max(4000).optional().describe("fixed width in px. Default 1200."),
    breakpoints: z
      .object({
        tablet: z.object({ columns: z.number().int().min(1).max(24).optional() }).strict().optional(),
        phone: z.object({ columns: z.number().int().min(1).max(24).optional() }).strict().optional(),
      })
      .strict()
      .optional()
      .describe("Grid columns on tablet (default 6) and phone (default 1)."),
    items: z.array(LayoutItem).max(100),
  })
  .strict();
export type DashboardLayout = z.infer<typeof DashboardLayout>;

// ---------------------------------------------------------------------------
// Walking the tree
// ---------------------------------------------------------------------------

export const isContainer = (i: LayoutItem): i is LayoutContainer => i.kind === "container";
/** Containers whose items sit on a free grid (x, y); the others place their items themselves. */
const isGridLevel = (c: LayoutContainer | null) => !c || c.type === "section" || c.type === "card";

export function walkLayout(items: readonly LayoutItem[], fn: (item: LayoutItem, parent: LayoutContainer | null, depth: number) => void, parent: LayoutContainer | null = null, depth = 1): void {
  for (const i of items) {
    fn(i, parent, depth);
    if (isContainer(i)) walkLayout(i.items, fn, i, depth + 1);
  }
}

export function layoutItemIds(layout: DashboardLayout): string[] {
  const out: string[] = [];
  walkLayout(layout.items, (i) => out.push(i.id));
  return out;
}

export interface Found {
  item: LayoutItem;
  parent: LayoutContainer | null;
  /** The list holding the item (layout.items or parent.items). */
  list: LayoutItem[];
  index: number;
  /** Columns of the grid the item sits in (desktop). */
  columns: number;
}

export function findLayoutItem(layout: DashboardLayout, id: string): Found | null {
  const search = (list: LayoutItem[], parent: LayoutContainer | null, cols: number): Found | null => {
    for (const [index, item] of list.entries()) {
      if (item.id === id) return { item, parent, list, index, columns: cols };
      if (isContainer(item)) {
        const f = search(item.items, item, innerColumns(item, cols));
        if (f) return f;
      }
    }
    return null;
  };
  return search(layout.items, null, layout.columns ?? LAYOUT_DEFAULTS.columns);
}

function need(layout: DashboardLayout, id: string): Found {
  const f = findLayoutItem(layout, id);
  if (!f) throw new OpError(`No layout item '${id}'. Items: ${layoutItemIds(layout).join(", ") || "none"}.`);
  return f;
}

export const innerColumns = (c: LayoutContainer, parentCols: number) => c.columns ?? parentCols;

/** A deep copy (layouts are plain JSON). */
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** A free id from a prefix: chart, chart2, chart3... */
export function newLayoutId(layout: DashboardLayout, prefix: string): string {
  const taken = new Set(layoutItemIds(layout));
  let base = prefix.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 50);
  if (!/^[A-Za-z]/.test(base)) base = `w_${base}`;
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}${i}`)) return `${base}${i}`;
}

// ---------------------------------------------------------------------------
// Sizes and placement on one grid level
// ---------------------------------------------------------------------------

/** Default width and height (in a 12-column grid) per item type. */
export function defaultSize(item: Pick<LayoutItem, "kind" | "type">, columns: number = LAYOUT_DEFAULTS.columns): { w: number; h: number | undefined } {
  const scale = (w: number) => Math.max(1, Math.min(columns, Math.round((w * columns) / 12)));
  if (item.kind === "container") return { w: columns, h: undefined };
  const size: Record<WidgetType, [number, number]> = { kpi: [3, 3], text: [6, 3], image: [4, 6], chart: [6, 8], nps: [4, 7], table: [6, 8], crosstab: [12, 9], nps_segment: [6, 8] };
  const [w, h] = size[item.type as WidgetType] ?? [6, 8];
  return { w: scale(w), h };
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The first spot (top to bottom, left to right, from row `fromY`) where a w x h box fits. */
function firstFit(placed: Rect[], w: number, h: number, cols: number, fromY = 0): { x: number; y: number } {
  for (let y = fromY; ; y++)
    for (let x = 0; x + w <= cols; x++) {
      const r = { x, y, w, h };
      if (!placed.some((p) => overlaps(p, r))) return { x, y };
    }
}

/**
 * Fill in sizes and places on one free-grid level and push items out of each
 * other's way. Items in `first` keep their place and win; the rest keep theirs
 * when free, else move down. Items without x/y go to the first free spot.
 */
function settleLevel(list: LayoutItem[], cols: number, rowsOf: (i: LayoutItem) => number, first: string[] = []): void {
  for (const i of list) {
    const d = defaultSize(i, cols);
    i.w = Math.min(cols, i.w ?? d.w);
    if (i.kind === "widget" && i.h === undefined) i.h = d.h;
    if (i.x !== undefined) i.x = Math.min(i.x, cols - i.w);
  }
  const placed: (Rect & { id: string })[] = [];
  const box = (i: LayoutItem): Rect => ({ x: i.x ?? 0, y: i.y ?? 0, w: i.w!, h: rowsOf(i) });
  const pinned = list.filter((i) => first.includes(i.id) && i.x !== undefined && i.y !== undefined);
  const fixed = list.filter((i) => !first.includes(i.id) && i.x !== undefined && i.y !== undefined).sort((a, b) => a.y! - b.y! || a.x! - b.x!);
  const loose = list.filter((i) => i.x === undefined || i.y === undefined);
  for (const i of pinned) placed.push({ ...box(i), id: i.id });
  for (const i of fixed) {
    const r = box(i);
    while (placed.some((p) => overlaps(p, r))) r.y++;
    i.y = r.y;
    placed.push({ ...r, id: i.id });
  }
  for (const i of loose) {
    const h = rowsOf({ ...i, x: 0, y: 0 } as LayoutItem);
    const at = firstFit(placed, i.w!, h, cols);
    i.x = at.x;
    i.y = at.y;
    placed.push({ x: at.x, y: at.y, w: i.w!, h, id: i.id });
  }
}

/**
 * The layout with every size and place filled in, items clamped to their grid
 * and no overlaps. `first`: ids that keep their place (the item just moved).
 */
export function normalizeLayout(layout: DashboardLayout, first: string[] = []): DashboardLayout {
  const out = clone(layout);
  const cols = out.columns ?? LAYOUT_DEFAULTS.columns;
  const base = { rowHeight: out.rowHeight ?? LAYOUT_DEFAULTS.rowHeight, gap: out.gap ?? LAYOUT_DEFAULTS.gap };
  const level = (list: LayoutItem[], parent: LayoutContainer | null, c: number) => {
    // Inner levels first: a container's height depends on what it holds.
    for (const i of list) if (isContainer(i)) level(i.items, i, innerColumns(i, c));
    if (isGridLevel(parent)) settleLevel(list, c, (i) => itemRows(i, c, base, "desktop"), first);
    else
      for (const i of list) {
        const d = defaultSize(i, c);
        i.w = Math.min(c, i.w ?? d.w);
        if (i.kind === "widget" && i.h === undefined) i.h = d.h;
      }
  };
  level(out.items, null, cols);
  return out;
}

// ---------------------------------------------------------------------------
// Resolving a layout for one screen size
// ---------------------------------------------------------------------------

export interface ResolvedItem {
  item: LayoutItem;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Containers: the inner grid. */
  inner?: { columns: number; rows: number; items: ResolvedItem[] };
}
export interface ResolvedLayout {
  breakpoint: Breakpoint;
  columns: number;
  rowHeight: number;
  gap: number;
  rows: number;
  items: ResolvedItem[];
}

/** Rows a container needs: header, padding and the rows of its inner grid. */
function containerRows(headerAndPad: number, innerRows: number, g: { rowHeight: number; gap: number }): number {
  const innerPx = innerRows > 0 ? innerRows * g.rowHeight + (innerRows - 1) * g.gap : 0;
  return Math.max(1, Math.ceil((headerAndPad + innerPx + g.gap) / (g.rowHeight + g.gap)));
}
const hasHeader = (c: LayoutContainer) => !!c.title || !!c.collapsible || c.type === "tabs";
const padOf = (i: LayoutItem) => i.padding ?? (i.kind === "container" && (i.type === "row" || i.type === "column" || i.type === "tabs") && !i.background ? 0 : LAYOUT_DEFAULTS.padding);

/** Height in rows of an item at a breakpoint (containers without h: what they hold). */
function itemRows(i: LayoutItem, cols: number, g: { rowHeight: number; gap: number }, bp: Breakpoint): number {
  const own = bp === "desktop" ? undefined : i.at?.[bp]?.h;
  if (!isContainer(i)) return own ?? i.h ?? defaultSize(i, cols).h ?? 8;
  if (i.collapsed) return 1;
  if (own ?? i.h) return (own ?? i.h)!;
  const inner = resolveLevel(i.items, i, innerColumnsAt(i, cols, bp), g, bp);
  return containerRows((hasHeader(i) ? HEADER_PX : 0) + 2 * padOf(i), inner.rows, g);
}

/** A container's inner columns at a breakpoint: desktop's own, scaled down like the outer grid. */
function innerColumnsAt(c: LayoutContainer, outerCols: number, bp: Breakpoint, desktopOuter?: number): number {
  if (bp === "desktop" || c.columns === undefined) return c.columns ?? outerCols;
  return Math.max(1, Math.min(outerCols, Math.round((c.columns * outerCols) / (desktopOuter ?? Math.max(outerCols, c.columns)))));
}

function scaledWidth(w: number, fromCols: number, toCols: number): number {
  if (fromCols === toCols) return Math.min(w, toCols);
  const half = Math.max(1, Math.ceil(toCols / 2));
  return Math.max(Math.min(half, toCols), Math.min(toCols, Math.round((w * toCols) / fromCols)));
}

function resolveLevel(list: LayoutItem[], parent: LayoutContainer | null, cols: number, g: { rowHeight: number; gap: number }, bp: Breakpoint, desktopCols?: number): { rows: number; items: ResolvedItem[] } {
  const visible = list.filter((i) => !(bp !== "desktop" && i.at?.[bp]?.hidden));
  const fromCols = desktopCols ?? cols;
  // A container's inner grid: its own column count (or the outer grid's), scaled down on tablet and phone.
  const inner = (i: LayoutItem) => {
    if (!isContainer(i)) return undefined;
    const c = bp === "desktop" ? innerColumns(i, cols) : innerColumnsAt(i, cols, bp, fromCols);
    const r = i.collapsed ? { rows: 0, items: [] } : resolveLevel(i.items, i, c, g, bp, bp === "desktop" ? undefined : innerColumns(i, fromCols));
    return { columns: c, rows: r.rows, items: r.items };
  };
  const heightOf = (i: LayoutItem, inn: ResolvedItem["inner"]) => {
    const own = bp === "desktop" ? undefined : i.at?.[bp]?.h;
    if (!isContainer(i)) return own ?? i.h ?? defaultSize(i, cols).h ?? 8;
    if (i.collapsed) return 1;
    return own ?? i.h ?? containerRows((hasHeader(i) ? HEADER_PX : 0) + 2 * padOf(i), inn?.rows ?? 0, g);
  };
  const out: ResolvedItem[] = [];

  if (parent && parent.type === "tabs") {
    // Every tab fills the container; the tallest sets the height.
    for (const i of visible) {
      const inn = inner(i);
      out.push({ item: i, x: 0, y: 0, w: cols, h: heightOf(i, inn), ...(inn ? { inner: inn } : {}) });
    }
    return { rows: Math.max(0, ...out.map((r) => r.h)), items: out };
  }
  if (parent && parent.type === "column") {
    let y = 0;
    for (const i of visible) {
      const inn = inner(i);
      const h = heightOf(i, inn);
      out.push({ item: i, x: 0, y, w: cols, h, ...(inn ? { inner: inn } : {}) });
      y += h;
    }
    return { rows: y, items: out };
  }
  if (parent && parent.type === "row") {
    // Left to right in list order, wrapping to a new line when full.
    let x = 0;
    let y = 0;
    let lineH = 0;
    for (const i of visible) {
      const ownW = bp === "desktop" ? undefined : i.at?.[bp]?.w;
      const w = Math.min(cols, ownW ?? (bp === "desktop" ? (i.w ?? defaultSize(i, cols).w) : scaledWidth(i.w ?? defaultSize(i, fromCols).w, fromCols, cols)));
      if (x + w > cols) {
        x = 0;
        y += lineH;
        lineH = 0;
      }
      const inn = inner(i);
      const h = heightOf(i, inn);
      out.push({ item: i, x, y, w, h, ...(inn ? { inner: inn } : {}) });
      x += w;
      lineH = Math.max(lineH, h);
    }
    return { rows: y + lineH, items: out };
  }

  // Free grid (the dashboard itself, sections, cards).
  if (bp === "desktop") {
    for (const i of visible) {
      const w = Math.min(cols, i.w ?? defaultSize(i, cols).w);
      const inn = inner(i);
      out.push({ item: i, x: Math.min(i.x ?? 0, cols - w), y: i.y ?? 0, w, h: heightOf(i, inn), ...(inn ? { inner: inn } : {}) });
    }
    // Containers that grew to fit may now cover items below them: push those down.
    const sorted = [...out].sort((a, b) => a.y - b.y || a.x - b.x);
    const done: ResolvedItem[] = [];
    for (const r of sorted) {
      while (done.some((d) => overlaps(d, r))) r.y++;
      done.push(r);
    }
    return { rows: Math.max(0, ...out.map((r) => r.y + r.h)), items: out };
  }
  // Tablet / phone: items with their own place there first, the rest flow in reading order.
  const order = [...visible].sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0));
  const placed: ResolvedItem[] = [];
  for (const i of order) {
    const p = i.at?.[bp];
    if (p?.x === undefined || p.y === undefined) continue;
    const w = Math.min(cols, p.w ?? scaledWidth(i.w ?? defaultSize(i, fromCols).w, fromCols, cols));
    const inn = inner(i);
    placed.push({ item: i, x: Math.min(p.x, cols - w), y: p.y, w, h: heightOf(i, inn), ...(inn ? { inner: inn } : {}) });
  }
  let cursor = 0;
  for (const i of order) {
    const p = i.at?.[bp];
    if (p?.x !== undefined && p.y !== undefined) continue;
    const w = Math.min(cols, p?.w ?? scaledWidth(i.w ?? defaultSize(i, fromCols).w, fromCols, cols));
    const inn = inner(i);
    const h = heightOf(i, inn);
    const at = firstFit(placed, w, h, cols, cursor);
    placed.push({ item: i, x: at.x, y: at.y, w, h, ...(inn ? { inner: inn } : {}) });
    cursor = at.y;
  }
  return { rows: Math.max(0, ...placed.map((r) => r.y + r.h)), items: placed };
}

/** Columns of the whole grid at a breakpoint. */
export function columnsAt(layout: DashboardLayout, bp: Breakpoint): number {
  const desk = layout.columns ?? LAYOUT_DEFAULTS.columns;
  if (bp === "desktop") return desk;
  return Math.min(desk, layout.breakpoints?.[bp]?.columns ?? (bp === "tablet" ? Math.min(desk, LAYOUT_DEFAULTS.tablet) : LAYOUT_DEFAULTS.phone));
}

/** Where everything sits at one screen size (the web canvas, the PDF and get_dashboard_layout use this). */
export function resolveLayout(layout: DashboardLayout, bp: Breakpoint = "desktop"): ResolvedLayout {
  const n = normalizeLayout(layout);
  const g = { rowHeight: n.rowHeight ?? LAYOUT_DEFAULTS.rowHeight, gap: n.gap ?? LAYOUT_DEFAULTS.gap };
  const cols = columnsAt(n, bp);
  const r = resolveLevel(n.items, null, cols, g, bp, n.columns ?? LAYOUT_DEFAULTS.columns);
  return { breakpoint: bp, columns: cols, ...g, rows: r.rows, items: r.items };
}

/** The breakpoint for a canvas width in px. */
export function breakpointFor(widthPx: number): Breakpoint {
  return widthPx < 600 ? "phone" : widthPx < 1000 ? "tablet" : "desktop";
}

/** A plain-text picture of the resolved grid, for agents (one line per item, indented by nesting). */
export function layoutOutline(r: ResolvedLayout): string {
  const lines = [`${r.breakpoint}: ${r.columns} columns, ${r.rows} rows of ${r.rowHeight}px (gap ${r.gap}px)`];
  const walk = (items: ResolvedItem[], depth: number) => {
    for (const i of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
      const it = i.item;
      const fields = it.kind === "widget" ? (["metric", "question", "row", "column", "segment", "chart"] as const).filter((k) => it[k]).map((k) => ` ${k}=${it[k]}`).join("") : "";
      const what = it.kind === "container" ? `${it.type} container` : `${it.type}${fields}`;
      lines.push(`${"  ".repeat(depth)}- ${it.id} [${what}] x${i.x} y${i.y} w${i.w} h${i.h}${it.title ? ` "${it.title}"` : ""}`);
      if (i.inner) walk(i.inner.items, depth + 1);
    }
  };
  walk(r.items, 1);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Edits (pure: each returns a new, normalised layout)
// ---------------------------------------------------------------------------

export interface AddOptions {
  /** Container id to add into; default the dashboard itself. */
  parent?: string | null | undefined;
  /** Position in the parent's list (order for rows, columns, tabs and the phone). Default: last. */
  index?: number | undefined;
}

export function addLayoutItem(layout: DashboardLayout, item: LayoutItem, o: AddOptions = {}): DashboardLayout {
  const out = clone(layout);
  const ids = new Set(layoutItemIds(out));
  const fresh = clone(item);
  const clash: string[] = [];
  walkLayout([fresh], (i) => {
    if (ids.has(i.id)) clash.push(i.id);
    ids.add(i.id);
  });
  if (clash.length) throw new OpError(`Layout item id '${clash[0]}' is taken; pick another id or leave it out.`);
  const list = o.parent ? containerList(out, o.parent) : out.items;
  list.splice(o.index === undefined ? list.length : Math.max(0, Math.min(o.index, list.length)), 0, fresh);
  checkShape(out);
  return normalizeLayout(out, fresh.x !== undefined && fresh.y !== undefined ? [fresh.id] : []);
}

function containerList(layout: DashboardLayout, id: string): LayoutItem[] {
  const f = need(layout, id);
  if (!isContainer(f.item)) throw new OpError(`'${id}' is a widget, not a container: only containers hold items.`);
  return f.item.items;
}

const FIXED_KEYS = new Set(["id", "kind", "items"]);

/** Change fields of an item (null removes a field). id, kind and items can't change here. */
export function updateLayoutItem(layout: DashboardLayout, id: string, patch: Record<string, unknown>): DashboardLayout {
  const out = clone(layout);
  const f = need(out, id);
  const bad = Object.keys(patch).filter((k) => FIXED_KEYS.has(k));
  if (bad.length) throw new OpError(`${bad.join(", ")} can't be changed with an update: use move_widget to move an item into another container.`);
  const item = f.item as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined) delete item[k];
    else item[k] = v;
  }
  if (f.item.kind === "container" && "type" in patch && !CONTAINER_TYPES.includes(f.item.type)) throw new OpError(`A container's type must be one of ${CONTAINER_TYPES.join(", ")}.`);
  if (f.item.kind === "widget" && "type" in patch && !WIDGET_TYPES.includes(f.item.type)) throw new OpError(`A widget's type must be one of ${WIDGET_TYPES.join(", ")}.`);
  checkShape(out);
  return normalizeLayout(out, [id]);
}

export interface MoveOptions {
  x?: number | undefined;
  y?: number | undefined;
  /** Container to move into; null (or "root") for the dashboard itself. Leave out to stay. */
  parent?: string | null | undefined;
  /** Position in the parent's list. */
  index?: number | undefined;
  /** Move only on tablet or phone (saved in the item's at.tablet / at.phone). */
  breakpoint?: Breakpoint | undefined;
}

export function moveLayoutItem(layout: DashboardLayout, id: string, o: MoveOptions): DashboardLayout {
  let out = clone(layout);
  const f = need(out, id);
  if (o.breakpoint && o.breakpoint !== "desktop") {
    if (o.parent !== undefined || o.index !== undefined) throw new OpError("On tablet and phone an item can only change its place (x, y), not its container or order.");
    const cur = placeAt(out, id, o.breakpoint);
    const at = { ...(f.item.at ?? {}) };
    at[o.breakpoint] = { ...(at[o.breakpoint] ?? {}), x: o.x ?? cur.x, y: o.y ?? cur.y, w: at[o.breakpoint]?.w ?? cur.w };
    f.item.at = at;
    return normalizeLayout(out);
  }
  const target = o.parent === "root" ? null : o.parent;
  if (target !== undefined && target !== (f.parent?.id ?? null)) {
    if (target) {
      const t = need(out, target);
      if (!isContainer(t.item)) throw new OpError(`'${target}' is a widget, not a container.`);
      let inside = false;
      walkLayout([f.item], (i) => (inside ||= i.id === target));
      if (inside) throw new OpError(`Can't move '${id}' into itself or one of its own containers.`);
    }
    f.list.splice(f.index, 1);
    const moved = f.item;
    // A new grid: keep the size (clamped later), take the place given or the first free spot.
    moved.x = o.x;
    moved.y = o.y;
    delete moved.at;
    const list = target ? containerList(out, target) : out.items;
    list.splice(o.index === undefined ? list.length : Math.max(0, Math.min(o.index, list.length)), 0, moved);
    checkShape(out);
    return normalizeLayout(out, o.x !== undefined && o.y !== undefined ? [id] : []);
  }
  if (o.index !== undefined) {
    f.list.splice(f.index, 1);
    f.list.splice(Math.max(0, Math.min(o.index, f.list.length)), 0, f.item);
  }
  if (o.x !== undefined) f.item.x = o.x;
  if (o.y !== undefined) f.item.y = o.y;
  out = normalizeLayout(out, o.x !== undefined || o.y !== undefined ? [id] : []);
  return out;
}

export interface ResizeOptions {
  w?: number | undefined;
  h?: number | undefined;
  /** Span the whole width of its grid. */
  fullWidth?: boolean | undefined;
  /** Containers: grow to fit what they hold (drops h). */
  autoHeight?: boolean | undefined;
  breakpoint?: Breakpoint | undefined;
}

export function resizeLayoutItem(layout: DashboardLayout, id: string, o: ResizeOptions): DashboardLayout {
  const out = clone(layout);
  const f = need(out, id);
  if (o.autoHeight && !isContainer(f.item)) throw new OpError("autoHeight is for containers; give a widget a height in rows (h).");
  if (o.breakpoint && o.breakpoint !== "desktop") {
    const cur = placeAt(out, id, o.breakpoint);
    const cols = cur.columns;
    const at = { ...(f.item.at ?? {}) };
    const p = { ...(at[o.breakpoint] ?? {}) };
    if (o.fullWidth) p.w = cols;
    else if (o.w !== undefined) p.w = Math.min(cols, o.w);
    if (o.h !== undefined) p.h = Math.min(LAYOUT_MAX_SPAN, o.h);
    if (o.autoHeight) delete p.h;
    at[o.breakpoint] = p;
    f.item.at = at;
    return normalizeLayout(out);
  }
  if (o.fullWidth) {
    f.item.w = f.columns;
    f.item.x = 0;
  } else if (o.w !== undefined) f.item.w = Math.min(f.columns, o.w);
  if (o.h !== undefined) f.item.h = Math.min(LAYOUT_MAX_SPAN, o.h);
  if (o.autoHeight) delete f.item.h;
  return normalizeLayout(out, [id]);
}

function findResolved(r: { items: ResolvedItem[] }, id: string): ResolvedItem | null {
  for (const i of r.items) {
    if (i.item.id === id) return i;
    const inner = i.inner ? findResolved(i.inner, id) : null;
    if (inner) return inner;
  }
  return null;
}

/** Where an item is at a breakpoint (in that breakpoint's columns). */
function placeAt(layout: DashboardLayout, id: string, bp: Breakpoint): Rect & { columns: number } {
  const r = resolveLayout(layout, bp);
  let hit: (Rect & { columns: number }) | null = null;
  const walk = (items: ResolvedItem[], cols: number) => {
    for (const i of items) {
      if (i.item.id === id) hit = { x: i.x, y: i.y, w: i.w, h: i.h, columns: cols };
      if (i.inner) walk(i.inner.items, i.inner.columns);
    }
  };
  walk(r.items, r.columns);
  if (!hit) throw new OpError(`'${id}' is hidden on ${bp}; show it there first (set at.${bp}.hidden to false).`);
  return hit;
}

export function removeLayoutItem(layout: DashboardLayout, id: string, o: { keepChildren?: boolean } = {}): DashboardLayout {
  const out = clone(layout);
  const f = need(out, id);
  f.list.splice(f.index, 1);
  if (o.keepChildren && isContainer(f.item)) {
    // The items go where the container was, below one another.
    const kids = f.item.items.map((k) => ({ ...k, x: undefined, y: undefined }) as LayoutItem);
    f.list.splice(f.index, 0, ...kids);
  }
  return normalizeLayout(out);
}

/** A copy of an item (and everything inside it) with new ids, right below the original. */
export function duplicateLayoutItem(layout: DashboardLayout, id: string, newId?: string): { layout: DashboardLayout; id: string } {
  const out = normalizeLayout(layout);
  const f = need(out, id);
  const copy = clone(f.item);
  const taken = new Set(layoutItemIds(out));
  if (newId && taken.has(newId)) throw new OpError(`Layout item id '${newId}' is taken.`);
  walkLayout([copy], (i) => {
    const want = i === copy && newId ? newId : `${i.id}_copy`;
    let nid = want.slice(0, 64);
    for (let n = 2; taken.has(nid); n++) nid = `${want.slice(0, 60)}${n}`;
    taken.add(nid);
    i.id = nid;
  });
  // Right below the original (a container's height may be "fit what it holds").
  const level = f.parent ? findResolved(resolveLayout(out), f.parent.id)?.inner?.items : resolveLayout(out).items;
  const was = level?.find((r) => r.item.id === id);
  copy.y = was ? was.y + was.h : (f.item.y ?? 0) + (f.item.h ?? 1);
  delete copy.at;
  f.list.splice(f.index + 1, 0, copy);
  return { layout: normalizeLayout(out, [copy.id]), id: copy.id };
}

/** Move every item on the free grids up as far as it goes (no gaps). */
export function compactLayout(layout: DashboardLayout): DashboardLayout {
  const out = normalizeLayout(layout);
  const g = { rowHeight: out.rowHeight ?? LAYOUT_DEFAULTS.rowHeight, gap: out.gap ?? LAYOUT_DEFAULTS.gap };
  const level = (list: LayoutItem[], parent: LayoutContainer | null, cols: number) => {
    for (const i of list) if (isContainer(i)) level(i.items, i, innerColumns(i, cols));
    if (!isGridLevel(parent)) return;
    const placed: Rect[] = [];
    for (const i of [...list].sort((a, b) => a.y! - b.y! || a.x! - b.x!)) {
      const r = { x: i.x!, y: 0, w: i.w!, h: itemRows(i, cols, g, "desktop") };
      while (placed.some((p) => overlaps(p, r))) r.y++;
      i.y = r.y;
      placed.push(r);
    }
  };
  level(out.items, null, out.columns ?? LAYOUT_DEFAULTS.columns);
  return out;
}

/** Grid options: columns (items are scaled to the new count), row height, gap, width, breakpoints. */
export function setLayoutOptions(layout: DashboardLayout, o: Partial<Omit<DashboardLayout, "items">> & { compact?: boolean }): DashboardLayout {
  let out = clone(layout);
  const { compact, ...opts } = o;
  const was = out.columns ?? LAYOUT_DEFAULTS.columns;
  for (const [k, v] of Object.entries(opts)) {
    if (v === null || v === undefined) delete (out as Record<string, unknown>)[k];
    else (out as Record<string, unknown>)[k] = v;
  }
  const now = out.columns ?? LAYOUT_DEFAULTS.columns;
  if (now !== was)
    for (const i of out.items) {
      // Rescale the top level; containers with their own column count keep theirs.
      if (i.w !== undefined) i.w = Math.max(1, Math.min(now, Math.round((i.w * now) / was)));
      if (i.x !== undefined) i.x = Math.min(now - 1, Math.round((i.x * now) / was));
    }
  checkShape(out);
  out = normalizeLayout(out);
  return compact ? compactLayout(out) : out;
}

/** Limits that the zod shape can't express. */
function checkShape(layout: DashboardLayout): void {
  let n = 0;
  let deep = 0;
  walkLayout(layout.items, (i, _p, depth) => {
    n++;
    // A container at the deepest level could only hold items deeper still.
    deep = Math.max(deep, isContainer(i) ? depth + 1 : depth);
  });
  if (n > MAX_LAYOUT_ITEMS) throw new OpError(`A dashboard holds at most ${MAX_LAYOUT_ITEMS} widgets and containers.`);
  if (deep > MAX_LAYOUT_DEPTH) throw new OpError(`Containers nest at most ${MAX_LAYOUT_DEPTH - 1} deep.`);
}

// ---------------------------------------------------------------------------
// Checks against the survey
// ---------------------------------------------------------------------------

/** What each widget type needs, as messages (empty: fine). `question(id)` gives the question's type or null. */
export function layoutProblems(layout: DashboardLayout, question: (id: string) => string | null): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  let n = 0;
  walkLayout(layout.items, (i, _p, depth) => {
    n++;
    if (seen.has(i.id)) problems.push(`layout: the id '${i.id}' is used twice.`);
    seen.add(i.id);
    if ((isContainer(i) ? depth + 1 : depth) > MAX_LAYOUT_DEPTH) problems.push(`layout.${i.id}: containers nest at most ${MAX_LAYOUT_DEPTH - 1} deep.`);
    if (i.kind !== "widget") return;
    const at = `layout.${i.id}`;
    const q = (id: string | undefined, what: string, type?: string[]) => {
      if (!id) return problems.push(`${at}: a ${i.type} widget needs ${what}.`);
      const t = question(id);
      if (t === null) problems.push(`${at}: no answerable question '${id}'.`);
      else if (type && !type.includes(t)) problems.push(`${at}: '${id}' is a ${t} question; ${what} must be ${type.join(" or ")}.`);
    };
    switch (i.type) {
      case "chart":
      case "table":
        q(i.question, "a question");
        break;
      case "nps":
        q(i.question, "an NPS question", ["nps"]);
        break;
      case "nps_segment":
        q(i.question, "an NPS question", ["nps"]);
        q(i.segment, "a segment question");
        break;
      case "crosstab":
        q(i.row, "a row question");
        q(i.column, "a column question");
        break;
      case "kpi": {
        const m = i.metric ?? "responses";
        if (m === "nps") q(i.question, "an NPS question", ["nps"]);
        else if (m === "csat") q(i.question, "a CSAT question", ["csat"]);
        else if (m === "ces") q(i.question, "a CES question", ["ces"]);
        else if (m === "mean" || m === "answered" || m === "top_option") q(i.question, "a question");
        break;
      }
      case "text":
        if (!i.text) problems.push(`${at}: a text widget needs text.`);
        break;
      case "image":
        if (!i.image) problems.push(`${at}: an image widget needs image (a /media/<id> from upload_image or an https URL).`);
        break;
    }
  });
  if (n > MAX_LAYOUT_ITEMS) problems.push(`layout: at most ${MAX_LAYOUT_ITEMS} widgets and containers.`);
  return problems;
}

/** Question ids a layout reads (for loading only what's needed). */
export function layoutQuestionIds(layout: DashboardLayout): string[] {
  const out = new Set<string>();
  walkLayout(layout.items, (i) => {
    if (i.kind !== "widget") return;
    for (const id of [i.question, i.row, i.column, i.segment]) if (id) out.add(id);
  });
  return [...out];
}
