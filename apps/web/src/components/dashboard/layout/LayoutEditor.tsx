/**
 * The layout editor of a saved dashboard: a toolbar (screen size, add widget
 * or container, grid options, compact, undo/redo, save) above the grid
 * canvas, and an inspector for the selected item (its fields, place and size
 * as numbers, container, order, duplicate, delete). Every change goes through
 * the same layout functions the MCP tools use (@wexmira/schema), and Save
 * stores the layout with set_dashboard_layout, in the survey draft.
 */
import { useEffect, useMemo, useState } from "react";
import { useBlocker } from "react-router";
import {
  CONTAINER_TYPES,
  KPI_METRICS,
  LAYOUT_MAX_SPAN,
  WIDGET_TYPES,
  addLayoutItem,
  allQuestions,
  columnsAt,
  compactLayout,
  duplicateLayoutItem,
  findLayoutItem,
  isAnswerable,
  moveLayoutItem,
  newLayoutId,
  removeLayoutItem,
  resizeLayoutItem,
  resolveLayout,
  setLayoutOptions,
  updateLayoutItem,
  walkLayout,
  type Breakpoint,
  type ContainerType,
  type DashboardLayout,
  type LayoutItem,
  type LayoutWidget,
  type ResolvedItem,
  type Survey,
  type WidgetType,
} from "@wexmira/schema";
import { errorText } from "../../../api";
import { useMediaPicker } from "../../media/MediaLibrary";
import { LayoutCanvas } from "./LayoutCanvas";
import type { DashboardData } from "./widgets";

const WIDGET_LABEL: Record<WidgetType, string> = { chart: "Chart", nps: "NPS gauge", kpi: "KPI card", table: "Table", crosstab: "Cross-tab", nps_segment: "NPS by segment", text: "Text", image: "Image" };
const CONTAINER_LABEL: Record<ContainerType, string> = { section: "Section", card: "Card", row: "Row", column: "Column", tabs: "Tabs" };
const CHARTS = ["bar", "column", "pie", "doughnut", "histogram", "gauge", "stacked", "wordcloud", "table"] as const;
const CATEGORICAL = new Set(["single_choice", "multiple_choice", "dropdown", "tagbox", "boolean", "rating", "nps", "csat", "ces", "image_picker", "ranking"]);
const METRIC_LABEL: Record<string, string> = { responses: "Responses", completion_rate: "Completion rate", nps: "NPS", csat: "CSAT %", ces: "CES", mean: "Mean", answered: "Answered", top_option: "Top answer %" };

/** Saving failed because the survey changed (an agent or another user) after the editor was opened. */
export class LayoutConflict extends Error {
  constructor() {
    super("This dashboard was changed somewhere else (by an agent or another user) after you opened the editor. Saving now would overwrite that change.");
  }
}

export interface EditorProps {
  surveyId: string;
  survey: Survey;
  initial: DashboardLayout;
  /** Numbers for the layout being edited (the parent reloads them when widgets change). */
  data: DashboardData | null;
  onDraft: (l: DashboardLayout) => void;
  /** force: save even though the survey changed after the editor was opened. Throws LayoutConflict otherwise. */
  onSave: (l: DashboardLayout, force?: boolean) => Promise<void>;
  /** Drop the edits and show the latest saved layout. */
  onReloadLatest: () => Promise<void>;
  onCancel: () => void;
}

export function LayoutEditor(p: EditorProps) {
  const [hist, setHist] = useState<{ past: DashboardLayout[]; now: DashboardLayout; future: DashboardLayout[] }>({ past: [], now: p.initial, future: [] });
  const [bp, setBp] = useState<Breakpoint>("desktop");
  const [selected, setSelected] = useState<string | null>(null);
  const [target, setTarget] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const { pick, dialog } = useMediaPicker(p.surveyId);
  const layout = hist.now;
  const dirty = JSON.stringify(layout) !== JSON.stringify(p.initial);

  useEffect(() => p.onDraft(layout), [layout]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  // Links inside the app (sidebar, tabs) ask too, while the edits are unsaved.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !saving && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (confirm("You have unsaved layout changes. Leave and lose them?")) blocker.proceed();
    else blocker.reset();
  }, [blocker]);

  const change = (next: DashboardLayout) => {
    setError("");
    setHist((h) => ({ past: [...h.past.slice(-49), h.now], now: next, future: [] }));
  };
  const attempt = (fn: () => DashboardLayout) => {
    try {
      change(fn());
    } catch (e) {
      setError(errorText(e));
    }
  };
  const undo = () => setHist((h) => (h.past.length ? { past: h.past.slice(0, -1), now: h.past.at(-1)!, future: [h.now, ...h.future] } : h));
  const redo = () => setHist((h) => (h.future.length ? { past: [...h.past, h.now], now: h.future[0]!, future: h.future.slice(1) } : h));

  const qs = useMemo(() => allQuestions(p.survey).filter(isAnswerable), [p.survey]);
  const nps = qs.filter((q) => q.type === "nps");
  const cats = qs.filter((q) => CATEGORICAL.has(q.type));
  const containers = useMemo(() => {
    const out: { id: string; label: string }[] = [];
    walkLayout(layout.items, (i, _p, depth) => i.kind === "container" && out.push({ id: i.id, label: `${"— ".repeat(depth - 1)}${i.title || i.id} (${CONTAINER_LABEL[i.type]})` }));
    return out;
  }, [layout]);

  const addWidget = async (type: WidgetType) => {
    const base: Partial<LayoutWidget> = {};
    if (type === "chart" || type === "table") base.question = qs[0]?.id;
    if (type === "nps") base.question = nps[0]?.id;
    if (type === "kpi") base.metric = "responses";
    if (type === "crosstab") Object.assign(base, { row: cats[0]?.id, column: cats[1]?.id ?? cats[0]?.id });
    if (type === "nps_segment") Object.assign(base, { question: nps[0]?.id, segment: cats.find((q) => q.type !== "nps")?.id });
    if (type === "text") base.text = "# Heading\nWrite a note for readers here.";
    if (type === "image") {
      const url = await pick();
      if (!url) return;
      Object.assign(base, { image: url, alt: "" });
    }
    const id = newLayoutId(layout, type);
    attempt(() => addLayoutItem(layout, { id, kind: "widget", type, ...base } as LayoutItem, { parent: target || null }));
    setSelected(id);
  };
  const addContainer = (type: ContainerType) => {
    const id = newLayoutId(layout, type);
    attempt(() => addLayoutItem(layout, { id, kind: "container", type, ...(type === "section" ? { title: "New section" } : {}), items: [] }, { parent: target || null }));
    setSelected(id);
    setTarget(id);
  };

  const save = async (force = false) => {
    setSaving(true);
    setError("");
    setConflict(false);
    try {
      await p.onSave(layout, force);
    } catch (e) {
      if (e instanceof LayoutConflict) setConflict(true);
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const cols = columnsAt(layout, bp);
  return (
    <div className="ledit">
      {dialog}
      <div className="ledit-stage">
        <div className="card ledit-bar" role="toolbar" aria-label="Layout editor">
          <span className="seg" role="group" aria-label="Screen size">
            {(["desktop", "tablet", "phone"] as Breakpoint[]).map((b) => (
              <button key={b} type="button" className="small" aria-pressed={bp === b} onClick={() => setBp(b)}>
                {b[0]!.toUpperCase() + b.slice(1)}
              </button>
            ))}
          </span>
          <label className="row small">
            Add to
            <select aria-label="Add to" value={target} onChange={(e) => setTarget(e.target.value)} disabled={bp !== "desktop"}>
              <option value="">Dashboard</option>
              {containers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <select aria-label="Add widget" value="" disabled={bp !== "desktop"} onChange={(e) => e.target.value && void addWidget(e.target.value as WidgetType)}>
            <option value="">+ Widget…</option>
            {WIDGET_TYPES.map((t) => (
              <option key={t} value={t} disabled={(t === "nps" || t === "nps_segment") && !nps.length}>
                {WIDGET_LABEL[t]}
              </option>
            ))}
          </select>
          <select aria-label="Add container" value="" disabled={bp !== "desktop"} onChange={(e) => e.target.value && addContainer(e.target.value as ContainerType)}>
            <option value="">+ Container…</option>
            {CONTAINER_TYPES.map((t) => (
              <option key={t} value={t}>
                {CONTAINER_LABEL[t]}
              </option>
            ))}
          </select>
          <button type="button" className="small" onClick={() => attempt(() => compactLayout(layout))} title="Move everything up to close gaps">
            Compact
          </button>
          <button type="button" className="small ghost" onClick={undo} disabled={!hist.past.length} aria-label="Undo">
            ↶ Undo
          </button>
          <button type="button" className="small ghost" onClick={redo} disabled={!hist.future.length} aria-label="Redo">
            ↷ Redo
          </button>
          <span className="spacer" />
          {dirty && <span className="pill pill-changes ledit-unsaved">Unsaved changes</span>}
          <button type="button" className="small" onClick={p.onCancel}>
            {dirty ? "Discard" : "Done"}
          </button>
          <button type="button" className="small primary" onClick={() => void save()} disabled={!dirty || saving}>
            {saving ? "Saving…" : "Save layout"}
          </button>
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
            {conflict && (
              <div className="row" style={{ marginTop: 8 }}>
                <button type="button" className="small" onClick={() => void p.onReloadLatest()}>
                  Load the latest layout (drop my edits)
                </button>
                <button type="button" className="small danger" onClick={() => void save(true)} disabled={saving}>
                  Overwrite with my layout
                </button>
              </div>
            )}
          </div>
        )}
        <p className="small muted no-print">
          {bp === "desktop"
            ? `Drag a widget by its ⠿ grip, resize it by its right or bottom edge or its corner. ${cols} columns; arrows move the selected item, Shift+arrows resize, Delete removes, Ctrl+D duplicates.`
            : `${bp[0]!.toUpperCase() + bp.slice(1)}: ${cols} column${cols > 1 ? "s" : ""}. Items flow in reading order unless you move or resize them here; that place is used only at this size.`}
        </p>
        <div className={`ledit-frame bp-${bp}`}>
          <LayoutCanvas layout={layout} bp={bp} data={p.data} editing selected={selected} onSelect={setSelected} onChange={(l) => change(l)} />
        </div>
      </div>
      <aside className="ledit-side" aria-label="Layout properties">
        {selected && findLayoutItem(layout, selected) ? (
          <Inspector key={selected} layout={layout} id={selected} bp={bp} qs={qs} nps={nps} cats={cats} containers={containers} attempt={attempt} pick={pick} onSelect={setSelected} />
        ) : (
          <section className="card">
            <h4>Grid</h4>
            <GridOptions layout={layout} attempt={attempt} />
            <p className="small muted">Select a widget or container to change it.</p>
          </section>
        )}
      </aside>
    </div>
  );
}

function num(v: string): number | undefined {
  const n = Number(v);
  return v.trim() === "" || !Number.isFinite(n) ? undefined : Math.round(n);
}

/** A number field that commits on blur or Enter (so typing "12" doesn't apply "1" first). */
function NumField({ label, value, min, max, onCommit, disabled }: { label: string; value: number | undefined; min?: number; max?: number; onCommit: (n: number | undefined) => void; disabled?: boolean }) {
  const [v, setV] = useState(value === undefined ? "" : String(value));
  useEffect(() => setV(value === undefined ? "" : String(value)), [value]);
  const commit = () => {
    const raw = num(v);
    const n = raw === undefined ? undefined : Math.max(min ?? -Infinity, Math.min(max ?? Infinity, raw));
    setV(n === undefined ? (value === undefined ? "" : String(value)) : String(n));
    if (n !== value) onCommit(n);
  };
  return (
    <label>
      {label}
      <input type="text" inputMode="numeric" aria-label={label} value={v} disabled={disabled} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
    </label>
  );
}

function GridOptions({ layout, attempt }: { layout: DashboardLayout; attempt: (fn: () => DashboardLayout) => void }) {
  const set = (o: Parameters<typeof setLayoutOptions>[1]) => attempt(() => setLayoutOptions(layout, o));
  return (
    <div className="ledit-fields">
      <NumField label="Columns" value={layout.columns ?? 12} min={1} max={24} onCommit={(n) => set({ columns: n ?? null } as never)} />
      <NumField label="Row height (px)" value={layout.rowHeight ?? 40} min={16} max={400} onCommit={(n) => set({ rowHeight: n ?? null } as never)} />
      <NumField label="Gap (px)" value={layout.gap ?? 12} min={0} max={48} onCommit={(n) => set({ gap: n ?? null } as never)} />
      <label>
        Width
        <select aria-label="Width" value={layout.width ?? "full"} onChange={(e) => set({ width: e.target.value as "full" | "fixed" })}>
          <option value="full">Full width</option>
          <option value="fixed">Fixed width</option>
        </select>
      </label>
      {layout.width === "fixed" && <NumField label="Max width (px)" value={layout.maxWidth ?? 1200} min={480} max={4000} onCommit={(n) => set({ maxWidth: n ?? null } as never)} />}
      <NumField label="Tablet columns" value={layout.breakpoints?.tablet?.columns ?? 6} min={1} max={24} onCommit={(n) => set({ breakpoints: { ...(layout.breakpoints ?? {}), tablet: n ? { columns: n } : {} } })} />
      <NumField label="Phone columns" value={layout.breakpoints?.phone?.columns ?? 1} min={1} max={24} onCommit={(n) => set({ breakpoints: { ...(layout.breakpoints ?? {}), phone: n ? { columns: n } : {} } })} />
    </div>
  );
}

interface InspectorProps {
  layout: DashboardLayout;
  id: string;
  bp: Breakpoint;
  qs: ReturnType<typeof allQuestions>;
  nps: ReturnType<typeof allQuestions>;
  cats: ReturnType<typeof allQuestions>;
  containers: { id: string; label: string }[];
  attempt: (fn: () => DashboardLayout) => void;
  pick: () => Promise<string | null>;
  onSelect: (id: string | null) => void;
}

function Inspector({ layout, id, bp, qs, nps, cats, containers, attempt, pick, onSelect }: InspectorProps) {
  const f = findLayoutItem(layout, id)!;
  const it = f.item;
  const set = (patch: Record<string, unknown>) => attempt(() => updateLayoutItem(layout, id, patch));
  const at = bp === "desktop" ? undefined : bp;
  // The item's place at this screen size.
  const place = useMemo(() => {
    let hit: ResolvedItem | null = null;
    const walk = (items: ResolvedItem[]) => items.forEach((i) => (i.item.id === id ? (hit = i) : i.inner && walk(i.inner.items)));
    walk(resolveLayout(layout, bp).items);
    return hit as ResolvedItem | null;
  }, [layout, bp, id]);
  const inGrid = !f.parent || f.parent.type === "section" || f.parent.type === "card";
  const own = at ? it.at?.[at] : undefined;
  const inside = new Set<string>();
  walkLayout([it], (i) => inside.add(i.id));
  const qSelect = (label: string, key: "question" | "row" | "column" | "segment", list: typeof qs) => (
    <label className="wide">
      {label}
      <select aria-label={label} value={(it as LayoutWidget)[key] ?? ""} onChange={(e) => set({ [key]: e.target.value || null })}>
        <option value="">(choose)</option>
        {list.map((q) => (
          <option key={q.id} value={q.id}>
            {q.id}
          </option>
        ))}
      </select>
    </label>
  );
  const metric = it.kind === "widget" ? (it.metric ?? "responses") : "responses";

  return (
    <>
      <section className="card" aria-label="Selected item">
        <div className="row">
          <h4 style={{ margin: 0 }}>{it.kind === "widget" ? WIDGET_LABEL[it.type] : CONTAINER_LABEL[it.type]}</h4>
          <code className="small">{it.id}</code>
          <span className="spacer" />
          <button type="button" className="ghost tiny" onClick={() => onSelect(null)} aria-label="Close properties">
            ×
          </button>
        </div>
        <div className="ledit-fields">
          <label className="wide">
            Title
            <input aria-label="Title" value={it.title ?? ""} onChange={(e) => set({ title: e.target.value || null })} />
          </label>
          {it.kind === "widget" && (
            <>
              {(it.type === "chart" || it.type === "table") && qSelect("Question", "question", qs)}
              {it.type === "chart" && (
                <label className="wide">
                  Chart type
                  <select aria-label="Chart type" value={it.chart ?? ""} onChange={(e) => set({ chart: e.target.value || null })}>
                    <option value="">Automatic</option>
                    {CHARTS.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {it.type === "table" && <NumField label="Rows shown" value={it.limit ?? 20} min={1} max={500} onCommit={(n) => set({ limit: n ?? null })} />}
              {(it.type === "nps" || it.type === "nps_segment") && qSelect("NPS question", "question", nps)}
              {it.type === "nps_segment" && qSelect("Segment", "segment", cats)}
              {it.type === "crosstab" && (
                <>
                  {qSelect("Rows", "row", cats)}
                  {qSelect("Columns", "column", cats)}
                </>
              )}
              {it.type === "kpi" && (
                <>
                  <label className="wide">
                    Metric
                    <select aria-label="Metric" value={metric} onChange={(e) => set({ metric: e.target.value, ...(["responses", "completion_rate"].includes(e.target.value) ? { question: null } : {}) })}>
                      {KPI_METRICS.map((m) => (
                        <option key={m} value={m}>
                          {METRIC_LABEL[m]}
                        </option>
                      ))}
                    </select>
                  </label>
                  {!["responses", "completion_rate"].includes(metric) && qSelect("Question", "question", metric === "nps" ? nps : metric === "csat" || metric === "ces" ? qs.filter((q) => q.type === metric) : qs)}
                  {metric === "top_option" && (
                    <label className="wide">
                      Option id (empty: most chosen)
                      <input aria-label="Option id" value={it.option ?? ""} onChange={(e) => set({ option: e.target.value || null })} />
                    </label>
                  )}
                </>
              )}
              {it.type === "text" && (
                <>
                  <label className="wide">
                    Text (# heading, - bullet, **bold**)
                    <textarea aria-label="Text" rows={5} value={it.text ?? ""} onChange={(e) => set({ text: e.target.value || " " })} />
                  </label>
                  <label>
                    Align
                    <select aria-label="Align" value={it.align ?? "left"} onChange={(e) => set({ align: e.target.value === "left" ? null : e.target.value })}>
                      <option value="left">Left</option>
                      <option value="center">Centre</option>
                      <option value="right">Right</option>
                    </select>
                  </label>
                </>
              )}
              {it.type === "image" && (
                <>
                  <div className="wide ledit-field">
                    Picture
                    <div className="row">
                      <button type="button" className="small" onClick={async () => { const url = await pick(); if (url) set({ image: url }); }}>
                        Choose…
                      </button>
                      <code className="small" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{it.image}</code>
                    </div>
                  </div>
                  <label className="wide">
                    Alt text
                    <input aria-label="Alt text" value={it.alt ?? ""} onChange={(e) => set({ alt: e.target.value || null })} />
                  </label>
                  <label>
                    Fit
                    <select aria-label="Fit" value={it.fit ?? "contain"} onChange={(e) => set({ fit: e.target.value })}>
                      <option value="contain">Whole picture</option>
                      <option value="cover">Fill</option>
                    </select>
                  </label>
                </>
              )}
            </>
          )}
          {it.kind === "container" && (
            <>
              <label>
                Kind
                <select aria-label="Container kind" value={it.type} onChange={(e) => set({ type: e.target.value })}>
                  {CONTAINER_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {CONTAINER_LABEL[t]}
                    </option>
                  ))}
                </select>
              </label>
              <NumField label="Inner columns" value={it.columns} min={1} max={24} onCommit={(n) => set({ columns: n ?? null })} />
              <label className="check">
                <input type="checkbox" checked={!!it.collapsible} onChange={(e) => set({ collapsible: e.target.checked || null, ...(e.target.checked ? {} : { collapsed: null }) })} /> Collapsible
              </label>
              <label className="check">
                <input type="checkbox" checked={!!it.collapsed} disabled={!it.collapsible} onChange={(e) => set({ collapsed: e.target.checked || null })} /> Collapsed
              </label>
            </>
          )}
          <label>
            Background
            <input type="color" aria-label="Background colour" value={it.background?.color ?? "#ffffff"} onChange={(e) => set({ background: { ...(it.background ?? {}), color: e.target.value } })} />
          </label>
          <label>
            Text colour
            <input type="color" aria-label="Text colour" value={it.textColor ?? "#171a24"} onChange={(e) => set({ textColor: e.target.value })} />
          </label>
          <NumField label="Padding (px)" value={it.padding} min={0} max={64} onCommit={(n) => set({ padding: n ?? null })} />
          {(it.background || it.textColor) && (
            <button type="button" className="small ghost" onClick={() => set({ background: null, textColor: null })}>
              Reset colours
            </button>
          )}
        </div>
      </section>

      <section className="card" aria-label="Place and size">
        <h4>
          Place and size {at ? `(${bp})` : ""}
        </h4>
        <div className="ledit-fields">
          <NumField label="X (column)" value={place?.x} min={0} max={1000} disabled={!inGrid || !place} onCommit={(n) => n !== undefined && attempt(() => moveLayoutItem(layout, id, { x: n, ...(at ? { breakpoint: at } : {}) }))} />
          <NumField label="Y (row)" value={place?.y} min={0} max={1000} disabled={!inGrid || !place} onCommit={(n) => n !== undefined && attempt(() => moveLayoutItem(layout, id, { y: n, ...(at ? { breakpoint: at } : {}) }))} />
          <NumField label="Width (columns)" value={place?.w} min={1} disabled={!place} onCommit={(n) => n !== undefined && attempt(() => resizeLayoutItem(layout, id, { w: n, ...(at ? { breakpoint: at } : {}) }))} />
          <NumField label="Height (rows)" value={place?.h} min={1} max={LAYOUT_MAX_SPAN} disabled={!place} onCommit={(n) => n !== undefined && attempt(() => resizeLayoutItem(layout, id, { h: n, ...(at ? { breakpoint: at } : {}) }))} />
        </div>
        <div className="ledit-actions" style={{ marginTop: 8 }}>
          <button type="button" className="small" onClick={() => attempt(() => resizeLayoutItem(layout, id, { fullWidth: true, ...(at ? { breakpoint: at } : {}) }))}>
            Full width
          </button>
          {it.kind === "container" && !at && it.h !== undefined && (
            <button type="button" className="small" onClick={() => attempt(() => resizeLayoutItem(layout, id, { autoHeight: true }))}>
              Fit contents
            </button>
          )}
          {at && (
            <>
              <label className="check small row">
                <input type="checkbox" checked={!!own?.hidden} onChange={(e) => set({ at: { ...(it.at ?? {}), [at]: { ...(own ?? {}), hidden: e.target.checked || undefined } } })} /> Hide on {bp}
              </label>
              {own && (
                <button type="button" className="small ghost" onClick={() => { const next = { ...(it.at ?? {}) }; delete next[at]; set({ at: Object.keys(next).length ? next : null }); }}>
                  Automatic place
                </button>
              )}
            </>
          )}
        </div>
      </section>

      {!at && (
        <section className="card" aria-label="Arrange">
          <h4>Arrange</h4>
          <div className="ledit-fields">
            <label className="wide">
              Inside
              <select aria-label="Inside" value={f.parent?.id ?? ""} onChange={(e) => attempt(() => moveLayoutItem(layout, id, { parent: e.target.value || null }))}>
                <option value="">Dashboard</option>
                {containers.filter((c) => !inside.has(c.id)).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="ledit-actions" style={{ marginTop: 8 }}>
            <button type="button" className="small" disabled={f.index === 0} onClick={() => attempt(() => moveLayoutItem(layout, id, { index: f.index - 1 }))} aria-label="Earlier in order">
              ↑ Earlier
            </button>
            <button type="button" className="small" disabled={f.index >= f.list.length - 1} onClick={() => attempt(() => moveLayoutItem(layout, id, { index: f.index + 1 }))} aria-label="Later in order">
              ↓ Later
            </button>
            <button
              type="button"
              className="small"
              onClick={() => {
                try {
                  const d = duplicateLayoutItem(layout, id);
                  attempt(() => d.layout);
                  onSelect(d.id);
                } catch {
                  /* shown by attempt */
                }
              }}
            >
              Duplicate
            </button>
            <button
              type="button"
              className="small danger"
              onClick={() => {
                attempt(() => removeLayoutItem(layout, id));
                onSelect(null);
              }}
            >
              Delete
            </button>
            {it.kind === "container" && it.items.length > 0 && (
              <button
                type="button"
                className="small ghost"
                onClick={() => {
                  attempt(() => removeLayoutItem(layout, id, { keepChildren: true }));
                  onSelect(null);
                }}
              >
                Ungroup
              </button>
            )}
          </div>
        </section>
      )}
    </>
  );
}
