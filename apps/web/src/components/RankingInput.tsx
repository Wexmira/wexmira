/**
 * The ranking question as a respondent sees it. Items move by drag and drop
 * (pointer events, so mouse, pen and touch: on touch only the grip starts a
 * drag and the page still scrolls), by the arrow keys on an item's grip, or by
 * the move up / down buttons. "all" mode orders every item; "top" mode picks
 * and orders the top items from a pool, and each ranked item can be unranked.
 * The numbers and the instruction come from rankingLimits(), the rule the
 * engine checks, so the text always matches the question's settings.
 */
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { AnswerValue, Option, Question } from "@wexmira/schema";
import { rankingInstruction, rankingLimits, uiText, type UiKey } from "@wexmira/schema";
import { ArrowDown, ArrowUp, GripVertical, Plus, X } from "lucide-react";

type RankingQuestion = Extract<Question, { type: "ranking" }>;
type Zone = "ranked" | "pool";

interface Props {
  q: RankingQuestion;
  /** The options on offer, already in display order (randomised when asked). */
  options: Option[];
  label: (o: Option) => string;
  lang: string;
  value: AnswerValue | undefined;
  disabled: boolean;
  onChange: (v: AnswerValue | undefined) => void;
}

interface Drag {
  id: string;
  from: Zone;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  /** Pointer offset inside the item and its width, for the floating copy. */
  dx: number;
  dy: number;
  w: number;
  active: boolean;
  /** Touch outside the grip: a tap ranks the item, a swipe scrolls the page as usual. */
  tapOnly?: boolean;
  to: Zone | null;
  index: number;
}

const START_DISTANCE = 5;

const insert = (list: string[], id: string, index: number) => {
  const rest = list.filter((x) => x !== id);
  rest.splice(Math.max(0, Math.min(index, rest.length)), 0, id);
  return rest;
};

export function RankingInput({ q, options, label, lang, value, disabled, onChange }: Props) {
  const ui = (key: UiKey, vars?: Record<string, string | number>) => uiText(lang, key, vars);
  const uid = useId();
  const ids = options.map((o) => o.id);
  const byId = new Map(options.map((o) => [o.id, o]));
  const lim = rankingLimits(q, ids.length);
  const top = lim.mode === "top";
  const saved = (Array.isArray(value) ? value.map(String) : []).filter((id, i, a) => byId.has(id) && a.indexOf(id) === i);
  // all: the shown order is the answer once the respondent touches it; top: only the picked items are ranked.
  const confirmed = saved.length > 0;
  const ranked = top ? saved.slice(0, lim.max) : [...saved, ...ids.filter((id) => !saved.includes(id))];
  const pool = top ? ids.filter((id) => !ranked.includes(id)) : [];
  const full = top && ranked.length >= lim.max;

  const [drag, setDrag] = useState<Drag | null>(null);
  const [announce, setAnnounce] = useState("");
  const [focus, setFocus] = useState<{ id: string; part: string } | null>(null);
  const rankedRef = useRef<HTMLOListElement>(null);
  const poolRef = useRef<HTMLUListElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const name = (id: string) => label(byId.get(id)!);

  const commit = useCallback((next: string[]) => onChange(next.length ? next : undefined), [onChange]);

  const moveTo = (id: string, index: number) => {
    const next = insert(ranked, id, index);
    commit(next);
    setAnnounce(ui("rankMoved", { item: name(id), n: next.indexOf(id) + 1, total: top ? lim.max : next.length }));
  };
  const add = (id: string, index = ranked.length) => {
    if (full || ranked.includes(id)) return;
    const next = insert(ranked, id, index);
    commit(next);
    setAnnounce(ui("rankAdded", { item: name(id), n: next.indexOf(id) + 1 }));
  };
  const unrank = (id: string) => {
    commit(ranked.filter((x) => x !== id));
    setAnnounce(ui("rankRemoved", { item: name(id) }));
  };

  // Keep keyboard focus on the item that moved (React may re-create or move its node).
  useEffect(() => {
    if (!focus || !rootRef.current) return;
    const want = rootRef.current.querySelector<HTMLElement>(`[data-rk-focus="${CSS.escape(`${focus.id}:${focus.part}`)}"]`);
    const el = want && !(want as HTMLButtonElement).disabled ? want : rootRef.current.querySelector<HTMLElement>(`[data-rk-focus="${CSS.escape(`${focus.id}:handle`)}"], [data-rk-focus="${CSS.escape(`${focus.id}:add`)}"]`);
    el?.focus();
    setFocus(null);
  }, [focus]);

  // Where the pointer would drop: the ranked list (with an index) or the pool.
  const target = useCallback(
    (d: Drag, x: number, y: number): Pick<Drag, "to" | "index"> => {
      const inside = (el: Element | null, pad: number) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
      };
      if (inside(rankedRef.current, 28) && !(d.from === "pool" && full)) {
        const others = [...rankedRef.current!.querySelectorAll<HTMLElement>("[data-rk-id]")].filter((el) => el.dataset.rkId !== d.id);
        const index = others.filter((el) => {
          const r = el.getBoundingClientRect();
          return r.top + r.height / 2 < y;
        }).length;
        return { to: "ranked", index };
      }
      if (top && inside(poolRef.current ?? rootRef.current?.querySelector(".rk-pool") ?? null, 28)) return { to: "pool", index: 0 };
      return { to: null, index: 0 };
    },
    [full, top],
  );

  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== drag.pointerId) return;
      const far = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > START_DISTANCE;
      if (!drag.active && !far) return;
      if (drag.tapOnly) return setDrag(null);
      e.preventDefault();
      // Scroll the page while dragging near the top or bottom edge (long lists on phones).
      if (e.clientY < 56) window.scrollBy(0, -14);
      else if (e.clientY > window.innerHeight - 56) window.scrollBy(0, 14);
      setDrag({ ...drag, active: true, x: e.clientX, y: e.clientY, ...target(drag, e.clientX, e.clientY) });
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== drag.pointerId) return;
      setDrag(null);
      if (!drag.active) {
        // A tap on an item in the pool ranks it.
        if (drag.from === "pool") add(drag.id);
        return;
      }
      if (drag.to === "ranked") {
        if (drag.from === "ranked") moveTo(drag.id, drag.index);
        else add(drag.id, drag.index);
      } else if (drag.to === "pool" && drag.from === "ranked") unrank(drag.id);
    };
    const cancel = (e: PointerEvent | globalThis.KeyboardEvent) => {
      if ("key" in e && e.key !== "Escape") return;
      setDrag(null);
    };
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", cancel);
    };
  });

  const startDrag = (e: ReactPointerEvent<HTMLElement>, id: string, from: Zone) => {
    if (disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
    const t = e.target as Element;
    if (t.closest("button:not(.rk-handle)")) return;
    // On touch screens only the grip drags, so the rest of the item still scrolls the page.
    if (e.pointerType === "touch" && !t.closest(".rk-handle")) {
      if (from === "pool") setDrag({ id, from, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, dx: 0, dy: 0, w: 0, active: false, tapOnly: true, to: null, index: 0 });
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    if (e.pointerType !== "touch") e.preventDefault();
    setDrag({ id, from, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width, active: e.pointerType === "touch", to: from, index: ranked.indexOf(id) });
  };

  const onHandleKey = (e: KeyboardEvent, id: string) => {
    const i = ranked.indexOf(id);
    let to: number | null = null;
    if (e.key === "ArrowUp" || e.key === "ArrowLeft") to = i - 1;
    else if (e.key === "ArrowDown" || e.key === "ArrowRight") to = i + 1;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = ranked.length - 1;
    else if (top && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      unrank(id);
      setFocus({ id, part: "add" });
      return;
    }
    if (to === null) return;
    e.preventDefault();
    if (to < 0 || to >= ranked.length || to === i) return;
    moveTo(id, to);
    setFocus({ id, part: "handle" });
  };

  // While dragging, show the item where it would land.
  const dragging = drag?.active ? drag : null;
  let shown = ranked;
  if (dragging?.to === "ranked") shown = insert(ranked, dragging.id, dragging.index);
  else if (dragging?.from === "ranked" && dragging.to === "pool") shown = ranked.filter((x) => x !== dragging.id);
  const poolShown = dragging?.to === "ranked" && dragging.from === "pool" ? pool.filter((x) => x !== dragging.id) : pool;
  const slots = top ? Math.max(0, lim.max - shown.length) : 0;
  const hintId = `${uid}-hint`;
  const keysId = `${uid}-keys`;

  const item = (id: string, i: number) => {
    const isRanked = ranked.includes(id) || dragging?.id === id;
    return (
      <li
        key={id}
        data-rk-id={id}
        className={`rk-item wx-option${top || confirmed ? " on" : ""}${dragging?.id === id ? " rk-dragging" : ""}`}
        onPointerDown={(e) => startDrag(e, id, "ranked")}
      >
        <button
          type="button"
          className="rk-handle"
          data-rk-focus={`${id}:handle`}
          disabled={disabled}
          aria-label={ui("rankHandle", { item: name(id), n: i + 1, total: top ? lim.max : shown.length })}
          aria-describedby={keysId}
          onKeyDown={(e) => onHandleKey(e, id)}
        >
          <GripVertical size={18} aria-hidden />
        </button>
        <span className="rk-num">{i + 1}</span>
        <span className="rk-label">{name(id)}</span>
        {isRanked && (
          <span className="rk-actions">
            <button type="button" className="rk-btn" data-rk-focus={`${id}:up`} disabled={disabled || i === 0} aria-label={ui("rankUp", { item: name(id) })} onClick={() => (moveTo(id, i - 1), setFocus({ id, part: "up" }))}>
              <ArrowUp size={16} aria-hidden />
            </button>
            <button type="button" className="rk-btn" data-rk-focus={`${id}:down`} disabled={disabled || i === shown.length - 1} aria-label={ui("rankDown", { item: name(id) })} onClick={() => (moveTo(id, i + 1), setFocus({ id, part: "down" }))}>
              <ArrowDown size={16} aria-hidden />
            </button>
            {top && (
              <button type="button" className="rk-btn rk-remove" data-rk-focus={`${id}:remove`} disabled={disabled} aria-label={ui("rankUnrank", { item: name(id) })} onClick={() => (unrank(id), setFocus({ id, part: "add" }))}>
                <X size={16} aria-hidden />
              </button>
            )}
          </span>
        )}
      </li>
    );
  };

  return (
    <div className={`rk rk-${lim.mode}${dragging ? " rk-is-dragging" : ""}`} ref={rootRef} data-rank-mode={lim.mode} data-rank-min={lim.min} data-rank-max={lim.max}>
      <p className="rk-hint small muted" id={hintId}>
        {rankingInstruction(lang, lim)}
      </p>
      <p className="sr-only" id={keysId}>
        {ui("rankKeys")}
      </p>
      <div className={`rk-zone rk-ranked${dragging?.to === "ranked" ? " over" : ""}`}>
        {top && <div className="rk-zone-title">{ui("rankYours")}</div>}
        <ol className={`rk-list${!top && !confirmed ? " rk-unset" : ""}`} ref={rankedRef} aria-describedby={hintId} aria-label={top ? ui("rankYours") : undefined}>
          {shown.map((id, i) => item(id, i))}
          {Array.from({ length: slots }, (_, i) => (
            <li key={`slot-${i}`} className="rk-slot" aria-hidden>
              <span className="rk-num">{shown.length + i + 1}</span>
              <span className="rk-label">{ui("rankEmptySlot")}</span>
            </li>
          ))}
        </ol>
      </div>
      {!top && !confirmed && (
        <button type="button" className="ghost small rk-keep" disabled={disabled} onClick={() => commit(ranked)}>
          {ui("rankKeep")}
        </button>
      )}
      {top && (pool.length > 0 || dragging?.from === "ranked") && (
        <div className={`rk-zone rk-pool${dragging?.to === "pool" ? " over" : ""}`}>
          <div className="rk-zone-title">{ui("rankItems")}</div>
          <ul className="rk-list" ref={poolRef} aria-label={ui("rankItems")}>
            {poolShown.map((id) => (
              <li key={id} className={`rk-item rk-pool-item${full ? " rk-full" : ""}`} onPointerDown={(e) => startDrag(e, id, "pool")}>
                <span className="rk-handle" aria-hidden>
                  <GripVertical size={18} />
                </span>
                <span className="rk-label">{name(id)}</span>
                <button type="button" className="rk-btn rk-add" data-rk-focus={`${id}:add`} disabled={disabled || full} aria-label={ui("rankAdd", { item: name(id) })} onClick={() => (add(id), setFocus({ id, part: "handle" }))}>
                  <Plus size={16} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          {full && pool.length > 0 && <p className="small muted rk-full-note">{ui("rankFull")}</p>}
        </div>
      )}
      <div className="sr-only" aria-live="polite">
        {announce}
      </div>
      {dragging && (
        <div className="rk-item rk-ghost wx-option on" style={{ left: dragging.x - dragging.dx, top: dragging.y - dragging.dy, width: dragging.w || undefined }} aria-hidden>
          <span className="rk-handle">
            <GripVertical size={18} />
          </span>
          {dragging.to === "ranked" && <span className="rk-num">{dragging.index + 1}</span>}
          <span className="rk-label">{name(dragging.id)}</span>
        </div>
      )}
    </div>
  );
}
