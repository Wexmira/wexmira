/** Small shared pieces of the design system: skeletons, empty states, toasts and the light/dark switch. */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { CircleAlert, CircleCheck, Info, Monitor, Moon, Sun, X, type LucideIcon } from "lucide-react";
import { useThemePref, type ThemePref } from "../prefs";

/** A shimmering placeholder bar. */
export function Skeleton({ w = "100%", h = 14, r, style }: { w?: number | string; h?: number; r?: number; style?: CSSProperties }) {
  return <span className="skeleton" aria-hidden="true" style={{ width: w, height: h, ...(r !== undefined ? { borderRadius: r } : {}), ...style }} />;
}

/** Placeholder lines for a card or list that is still loading. */
export function SkeletonLines({ lines = 3 }: { lines?: number }) {
  return (
    <div className="skeleton-stack" aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} w={`${[92, 78, 64, 85, 70][i % 5]}%`} />
      ))}
    </div>
  );
}

/** A whole page loading: title, a meta line and two cards. role=status so screen readers hear "Loading". */
export function PageSkeleton({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="skeleton-page" role="status" aria-label={label}>
      <Skeleton w="38%" h={30} r={8} />
      <Skeleton w="56%" h={14} />
      <div className="card">
        <SkeletonLines lines={4} />
      </div>
      <div className="card">
        <SkeletonLines lines={3} />
      </div>
    </div>
  );
}

/** Nothing to show yet: an icon, a short title, a line of help and maybe an action. */
export function EmptyState({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <span className="empty-icon" aria-hidden="true">
        <Icon size={22} strokeWidth={1.75} />
      </span>
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

/* ---------- Toasts ---------- */

type ToastKind = "success" | "error" | "info";
interface ToastItem {
  id: number;
  text: string;
  kind: ToastKind;
}
type Toast = (text: string, kind?: ToastKind) => void;
const ToastCtx = createContext<Toast>(() => {});

/** Show a short message in the corner: toast("Saved."), toast("Could not save.", "error"). */
export const useToast = () => useContext(ToastCtx);

const ICON: Record<ToastKind, LucideIcon> = { success: CircleCheck, error: CircleAlert, info: Info };

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const close = useCallback((id: number) => setItems((all) => all.filter((t) => t.id !== id)), []);
  const show = useCallback<Toast>((text, kind = "success") => {
    const id = next.current++;
    // The same message again replaces the old one instead of stacking.
    setItems((all) => [...all.filter((t) => t.text !== text).slice(-3), { id, text, kind }]);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      <div className="toasts" aria-live="polite">
        {items.map((t) => (
          <ToastView key={t.id} item={t} onClose={() => close(t.id)} />
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

function ToastView({ item, onClose }: { item: ToastItem; onClose: () => void }) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused) return;
    const t = setTimeout(onClose, item.kind === "error" ? 9000 : 6000);
    return () => clearTimeout(t);
  }, [paused, onClose, item.kind]);
  const Icon = ICON[item.kind];
  return (
    <div className={`toast toast-${item.kind}`} role={item.kind === "error" ? "alert" : "status"} onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <Icon className="toast-icon" size={18} aria-hidden="true" />
      <span className="toast-text">{item.text}</span>
      <button type="button" className="icon-btn" onClick={onClose} aria-label="Dismiss message" title="Dismiss">
        <X size={14} />
      </button>
    </div>
  );
}

/* ---------- Light / dark ---------- */

const MODES: { pref: ThemePref; label: string; icon: LucideIcon }[] = [
  { pref: "light", label: "Light", icon: Sun },
  { pref: "dark", label: "Dark", icon: Moon },
  { pref: "system", label: "Same as device", icon: Monitor },
];

/** One button that steps through light, dark and the device's mode. */
export function ThemeToggle() {
  const [pref, setPref] = useThemePref();
  const i = MODES.findIndex((m) => m.pref === pref);
  const cur = MODES[i]!;
  const nxt = MODES[(i + 1) % MODES.length]!;
  const Icon = cur.icon;
  return (
    <button type="button" className="icon-btn theme-toggle" onClick={() => setPref(nxt.pref)} aria-label={`Colour mode: ${cur.label}. Switch to ${nxt.label.toLowerCase()}`} title={`Colour mode: ${cur.label} (click for ${nxt.label.toLowerCase()})`}>
      <Icon size={18} />
    </button>
  );
}
