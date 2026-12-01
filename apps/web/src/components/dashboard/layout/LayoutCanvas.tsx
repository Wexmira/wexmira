/**
 * The dashboard grid: draws a layout at one screen size (CSS grid, the
 * places come from resolveLayout in @wexmira/schema, the same code the MCP
 * tools and the PDF use) and, in edit mode, lets people move items by their
 * grip, resize them by their right/bottom edges and corner (snapping to whole
 * columns and rows, pushing others down while dragging), and use the keyboard:
 * arrows move, Shift+arrows resize, Delete removes, Ctrl+D duplicates.
 */
import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as RPointerEvent } from "react";
import {
  backgroundRules,
  duplicateLayoutItem,
  findLayoutItem,
  moveLayoutItem,
  removeLayoutItem,
  resizeLayoutItem,
  resolveLayout,
  updateLayoutItem,
  type Breakpoint,
  type DashboardLayout,
  type LayoutContainer,
  type LayoutItem,
  type ResolvedItem,
} from "@wexmira/schema";
import { WidgetBody, widgetTitle, type DashboardData, type Pick } from "./widgets";
import "./layout.css";

export interface CanvasProps extends Pick {
  layout: DashboardLayout;
  bp: Breakpoint;
  data: DashboardData | null;
  editing?: boolean;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  /** A finished change (drag, resize, key). */
  onChange?: (next: DashboardLayout, what: string) => void;
}

interface Drag {
  id: string;
  mode: "move" | "e" | "s" | "se";
  px: number;
  py: number;
  orig: { x: number; y: number; w: number; h: number };
  stepX: number;
  stepY: number;
  cols: number;
  last: string;
}

const tabId = (tabsId: string, itemId: string) => `ltab-${tabsId}-${itemId}`;
const panelId = (tabsId: string) => `lpanel-${tabsId}`;
const LABEL: Record<string, string> = { section: "Section", card: "Card", row: "Row", column: "Column", tabs: "Tabs" };

export function LayoutCanvas(p: CanvasProps) {
  const [preview, setPreview] = useState<DashboardLayout | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [tabs, setTabs] = useState<Record<string, string>>({});
  const drag = useRef<Drag | null>(null);
  const editing = !!p.editing;

  // Viewers may collapse sections for themselves; the saved state is the starting point.
  const shown = useMemo(() => {
    let l = preview ?? p.layout;
    if (!editing) for (const [id, c] of Object.entries(collapsed)) if (findLayoutItem(l, id)) l = updateLayoutItem(l, id, { collapsed: c || null });
    return l;
  }, [preview, p.layout, collapsed, editing]);
  const r = useMemo(() => resolveLayout(shown, p.bp), [shown, p.bp]);
  const g = { rowHeight: r.rowHeight, gap: r.gap };
  const css = useMemo(() => {
    const out: string[] = [];
    const walk = (items: LayoutItem[]) =>
      items.forEach((i) => {
        if (i.background) out.push(backgroundRules(i.background, `[data-li="${i.id}"] > .lsurface`));
        if (i.kind === "container") walk(i.items);
      });
    walk(shown.items);
    return out.join("\n");
  }, [shown]);

  const commit = (next: DashboardLayout, what: string) => p.onChange?.(next, what);
  const at = p.bp === "desktop" ? undefined : p.bp;

  const start = (e: RPointerEvent, ri: ResolvedItem, mode: Drag["mode"]) => {
    if (!editing || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const grid = (e.currentTarget as HTMLElement).closest(".litem")?.parentElement as HTMLElement | null;
    if (!grid) return;
    const cols = Number(grid.dataset.cols);
    const width = grid.getBoundingClientRect().width;
    drag.current = { id: ri.item.id, mode, px: e.clientX, py: e.clientY, orig: { x: ri.x, y: ri.y, w: ri.w, h: ri.h }, stepX: (width + g.gap) / cols, stepY: g.rowHeight + g.gap, cols, last: "" };
    p.onSelect?.(ri.item.id);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const move = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = Math.round((e.clientX - d.px) / d.stepX);
    const dy = Math.round((e.clientY - d.py) / d.stepY);
    const o = d.orig;
    let next: DashboardLayout;
    let key: string;
    if (d.mode === "move") {
      const x = Math.max(0, Math.min(d.cols - o.w, o.x + dx));
      const y = Math.max(0, o.y + dy);
      key = `${x},${y}`;
      if (key === d.last) return;
      next = moveLayoutItem(p.layout, d.id, { x, y, ...(at ? { breakpoint: at } : {}) });
    } else {
      const w = d.mode === "s" ? o.w : Math.max(1, Math.min(d.cols - o.x, o.w + dx));
      const h = d.mode === "e" ? o.h : Math.max(1, o.h + dy);
      key = `${w}x${h}`;
      if (key === d.last) return;
      next = resizeLayoutItem(p.layout, d.id, { ...(d.mode !== "s" ? { w } : {}), ...(d.mode !== "e" ? { h } : {}), ...(at ? { breakpoint: at } : {}) });
    }
    d.last = key;
    setPreview(next);
  };
  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (d && preview && d.last) commit(preview, d.mode === "move" ? `Move ${d.id}` : `Resize ${d.id}`);
    setPreview(null);
  };

  const onKey = (e: KeyboardEvent, ri: ResolvedItem, inGrid: boolean, cols: number) => {
    if (!editing || e.target !== e.currentTarget) return;
    const id = ri.item.id;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const a = arrows[e.key];
    try {
      if (a && e.shiftKey) {
        e.preventDefault();
        commit(resizeLayoutItem(p.layout, id, { w: Math.max(1, Math.min(cols - ri.x, ri.w + a[0])), h: Math.max(1, ri.h + a[1]), ...(at ? { breakpoint: at } : {}) }), `Resize ${id}`);
      } else if (a && inGrid) {
        e.preventDefault();
        commit(moveLayoutItem(p.layout, id, { x: Math.max(0, Math.min(cols - ri.w, ri.x + a[0])), y: Math.max(0, ri.y + a[1]), ...(at ? { breakpoint: at } : {}) }), `Move ${id}`);
      } else if (a && !at) {
        // Rows, columns and tabs: arrows change the order.
        e.preventDefault();
        const f = findLayoutItem(p.layout, id)!;
        commit(moveLayoutItem(p.layout, id, { index: Math.max(0, f.index + (a[0] || a[1])) }), `Reorder ${id}`);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        commit(removeLayoutItem(p.layout, id), `Remove ${id}`);
        p.onSelect?.(null);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        const dup = duplicateLayoutItem(p.layout, id);
        commit(dup.layout, `Duplicate ${id}`);
        p.onSelect?.(dup.id);
      } else if (e.key === "Escape") p.onSelect?.(null);
    } catch {
      /* the edit would break a rule (e.g. nesting); ignore the key */
    }
  };

  const grid = (items: ResolvedItem[], cols: number, rows: number, parent: LayoutContainer | null) => {
    const inGrid = !parent || parent.type === "section" || parent.type === "card";
    const activeTab = parent?.type === "tabs" ? (items.find((i) => i.item.id === tabs[parent.id]) ?? items[0])?.item.id : undefined;
    const style = { "--cols": cols, "--rh": `${g.rowHeight}px`, "--gap": `${g.gap}px`, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: rows ? `repeat(${rows}, ${g.rowHeight}px)` : undefined, gap: g.gap } as CSSProperties;
    return (
      <div className={`lgrid${editing && inGrid ? " editing" : ""}`} data-cols={cols} style={style}>
        {items.map((ri) => (activeTab && ri.item.id !== activeTab ? null : cell(ri, cols, inGrid, parent?.type === "tabs" ? `${ri.y + 1} / span ${rows || ri.h}` : undefined)))}
      </div>
    );
  };

  const cell = (ri: ResolvedItem, cols: number, inGrid: boolean, rowOverride?: string) => {
    const it = ri.item;
    const sel = editing && p.selected === it.id;
    const handles = editing && (
      <>
        <span className="lr lr-e" aria-hidden onPointerDown={(e) => start(e, ri, "e")} onPointerMove={move} onPointerUp={end} />
        <span className="lr lr-s" aria-hidden onPointerDown={(e) => start(e, ri, "s")} onPointerMove={move} onPointerUp={end} />
        <span className="lr lr-se" aria-hidden onPointerDown={(e) => start(e, ri, "se")} onPointerMove={move} onPointerUp={end} />
      </>
    );
    const grip = editing && (
      <span
        className={`lw-grip${inGrid ? "" : " fixed"}`}
        title={inGrid ? "Drag to move (or use the arrow keys)" : "Use the arrow keys or the order buttons to reorder"}
        aria-label={`Move ${it.id}`}
        onPointerDown={inGrid ? (e) => start(e, ri, "move") : undefined}
        onPointerMove={move}
        onPointerUp={end}
      >
        ⠿
      </span>
    );
    const style: CSSProperties = { gridColumn: `${ri.x + 1} / span ${ri.w}`, gridRow: rowOverride ?? `${ri.y + 1} / span ${ri.h}`, ...(it.textColor ? { color: it.textColor } : {}) };
    const pad = it.padding !== undefined ? { padding: it.padding } : {};
    return (
      <div
        key={it.id}
        className={`litem ${it.kind}${sel ? " selected" : ""}${drag.current?.id === it.id ? " dragging" : ""}`}
        data-li={it.id}
        style={style}
        tabIndex={editing ? 0 : undefined}
        aria-label={editing ? `${it.kind === "widget" ? "Widget" : "Container"} ${it.id}, column ${ri.x + 1}, row ${ri.y + 1}, ${ri.w} wide, ${ri.h} high` : undefined}
        onPointerDown={editing ? (e) => (e.stopPropagation(), p.onSelect?.(it.id)) : undefined}
        onKeyDown={(e) => onKey(e, ri, inGrid, cols)}
      >
        {it.kind === "widget" ? (
          <section className={`card lw lw-${it.type} lsurface`} aria-label={`Widget ${widgetTitle(it, p.data) || it.id}`} style={pad}>
            {(widgetTitle(it, p.data) || editing) && (
              <div className="card-head lw-head">
                {grip}
                <h3>{widgetTitle(it, p.data) || <span className="muted small">{it.type}</span>}</h3>
                {it.subtitle && <span className="small muted">{it.subtitle}</span>}
              </div>
            )}
            <div className="lw-body">
              <WidgetBody w={it} data={p.data} onPick={editing ? undefined : p.onPick} isOn={p.isOn} />
            </div>
          </section>
        ) : (
          <section className={`lc lc-${it.type}${it.type === "card" ? " card" : ""} lsurface`} aria-label={`${LABEL[it.type]} ${it.title || it.id}`} style={pad}>
            {(it.title || it.collapsible || it.type === "tabs" || editing) && (
              <div className="lc-head">
                {grip}
                {it.title && <h3 className="lc-title">{it.title}</h3>}
                {!it.title && editing && <span className="muted small">{LABEL[it.type]}</span>}
                {it.type === "tabs" && !it.collapsed && ri.inner && (
                  <div className="tabs lc-tabs" role="tablist" aria-label={it.title || "Tabs"}>
                    {ri.inner.items.map((c, i, all) => {
                      const on = (tabs[it.id] ?? all[0]?.item.id) === c.item.id;
                      // WAI-ARIA tabs: arrows, Home and End move between the tabs (and show them).
                      const key = (e: KeyboardEvent<HTMLButtonElement>) => {
                        const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[e.key];
                        if (to === undefined) return;
                        e.preventDefault();
                        e.stopPropagation();
                        const next = all[(to + all.length) % all.length]!.item.id;
                        setTabs({ ...tabs, [it.id]: next });
                        (e.currentTarget.parentElement?.querySelector(`[data-tab="${CSS.escape(next)}"]`) as HTMLElement | null)?.focus();
                      };
                      return (
                        <button
                          key={c.item.id}
                          type="button"
                          role="tab"
                          id={tabId(it.id, c.item.id)}
                          data-tab={c.item.id}
                          aria-selected={on}
                          aria-controls={panelId(it.id)}
                          tabIndex={on ? 0 : -1}
                          className={`tab${on ? " active" : ""}`}
                          onClick={() => setTabs({ ...tabs, [it.id]: c.item.id })}
                          onKeyDown={key}
                        >
                          {c.item.title || (c.item.kind === "widget" ? widgetTitle(c.item, p.data) : "") || `Tab ${i + 1}`}
                        </button>
                      );
                    })}
                  </div>
                )}
                <span className="spacer" />
                {it.collapsible && (
                  <button
                    type="button"
                    className="ghost tiny"
                    aria-expanded={!it.collapsed}
                    aria-label={`${it.collapsed ? "Expand" : "Collapse"} ${it.title || it.id}`}
                    onClick={() => (editing ? commit(updateLayoutItem(p.layout, it.id, { collapsed: it.collapsed ? null : true }), `Collapse ${it.id}`) : setCollapsed({ ...collapsed, [it.id]: !it.collapsed }))}
                  >
                    {it.collapsed ? "▸" : "▾"}
                  </button>
                )}
              </div>
            )}
            {!it.collapsed && ri.inner && (
              <div
                className="lc-body"
                {...(it.type === "tabs" && ri.inner.items.length
                  ? { role: "tabpanel", id: panelId(it.id), "aria-labelledby": tabId(it.id, (ri.inner.items.find((c) => c.item.id === tabs[it.id]) ?? ri.inner.items[0])!.item.id) }
                  : {})}
              >
                {grid(ri.inner.items, ri.inner.columns, ri.inner.rows, it)}
              </div>
            )}
            {editing && ri.inner && ri.inner.items.length === 0 && !it.collapsed && <p className="muted small lc-empty">Empty container: add widgets into it with “Add to”.</p>}
          </section>
        )}
        {handles}
      </div>
    );
  };

  return (
    <div className={`lcanvas${editing ? " editing" : ""}`} onPointerDown={editing ? () => p.onSelect?.(null) : undefined} onPointerMove={move} onPointerUp={end}>
      {css && <style>{css}</style>}
      {grid(r.items, r.columns, r.rows, null)}
      {r.items.length === 0 && <p className="muted lcanvas-empty">{editing ? "Nothing here yet: add a widget or a container." : "This dashboard is empty."}</p>}
    </div>
  );
}
