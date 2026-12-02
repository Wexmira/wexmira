/**
 * The signed-in app's frame: a sidebar with the main sections (an icon rail
 * on tablets, a drawer on phones), and a top bar with breadcrumbs, quick
 * search, the light/dark switch and the signed-in user.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router";
import { ClipboardList, FileText, House, Image, LogOut, Mail, Menu, Plus, Search, Settings, ShieldCheck, UserRound, Users, type LucideIcon } from "lucide-react";
import { tool, type SurveyRow } from "../api";
import { useAuth, useCan } from "../auth";
import { Brand } from "./Brand";
import { ThemeToggle } from "./ui";

/** The survey tabs, in order (SurveyDetail draws them, the breadcrumbs name them). */
export const SURVEY_TABS: [string, string][] = [
  ["design", "Design"],
  ["logic", "Logic & quotas"],
  ["theme", "Theme"],
  ["screens", "Screens"],
  ["translations", "Translations"],
  ["json", "JSON"],
  ["preview", "Preview"],
  ["versions", "Versions"],
  ["collect", "Collect"],
  ["responses", "Responses"],
  ["results", "Results"],
  ["dashboard", "Dashboard"],
  ["export", "Export"],
  ["privacy", "Privacy"],
];

/** Admin sections (Admin draws the side menu, the breadcrumbs name them). */
export const ADMIN_SECTIONS: [string, string][] = [
  ["overview", "Overview"],
  ["general", "General"],
  ["database", "Database"],
  ["email", "Email"],
  ["users", "Users & roles"],
  ["tokens", "API keys & MCP"],
  ["security", "Security"],
  ["storage", "Storage & uploads"],
  ["exports", "Exports"],
  ["themes", "Themes"],
  ["localisation", "Localisation"],
  ["privacy", "GDPR & privacy"],
  ["audit", "Audit log"],
  ["health", "System health"],
];

/** Sections of the privacy centre (/privacy), for admins and privacy officers. */
export const PRIVACY_SECTIONS: [string, string][] = [
  ["checklist", "Checklist"],
  ["requests", "Requests"],
  ["consent", "Consent records"],
  ["retention", "Retention & backups"],
  ["breaches", "Breaches"],
  ["flows", "Data flows"],
  ["records", "Records & DPIA"],
  ["settings", "Settings"],
];

/* Pages name things the URL can't (a survey's title) for the breadcrumbs. */
const CrumbCtx = createContext<(key: string, label: string | null) => void>(() => {});
export function useCrumbLabel(key: string, label: string | null) {
  const set = useContext(CrumbCtx);
  useEffect(() => {
    set(key, label);
    return () => set(key, null);
  }, [set, key, label]);
}

interface Crumb {
  label: string;
  to?: string;
}

function crumbsFor(path: string, labels: Record<string, string>): Crumb[] {
  const [section, id, sub] = path.split("/").filter(Boolean).map(decodeURIComponent);
  const named = (list: [string, string][], key: string | undefined) => list.find(([k]) => k === key)?.[1];
  switch (section) {
    case "surveys": {
      if (!id) return [{ label: "Surveys" }];
      const title = labels[`survey:${id}`] ?? id;
      const tab = named(SURVEY_TABS, sub);
      return [{ label: "Surveys", to: "/surveys" }, tab ? { label: title, to: `/surveys/${encodeURIComponent(id)}` } : { label: title }, ...(tab ? [{ label: tab }] : [])];
    }
    case "admin": {
      const s = named(ADMIN_SECTIONS, id);
      return s ? [{ label: "Admin", to: "/admin" }, { label: s }] : [{ label: "Admin" }];
    }
    case "email":
      return [{ label: "Email" }];
    case "media":
      return [{ label: "Media" }];
    case "users":
      return [{ label: "Users" }];
    case "privacy": {
      const s = named(PRIVACY_SECTIONS, id);
      return s ? [{ label: "Privacy", to: "/privacy" }, { label: s }] : [{ label: "Privacy" }];
    }
    case "account":
      return [{ label: "Your account" }];
    default:
      return [{ label: "Home" }];
  }
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const canEdit = useCan("editor");
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const setLabel = useCallback((key: string, label: string | null) => {
    setLabels((all) => {
      if ((all[key] ?? null) === label) return all;
      const next = { ...all };
      if (label === null) delete next[key];
      else next[key] = label;
      return next;
    });
  }, []);
  // The phone drawer closes after each navigation.
  useEffect(() => setOpen(false), [pathname]);
  if (!user) return null;
  const crumbs = crumbsFor(pathname, labels);
  const nav: [string, string, LucideIcon][] = [
    ["/", "Home", House],
    ["/surveys", "Surveys", ClipboardList],
    ["/email", "Email", Mail],
    ["/media", "Media", Image],
  ];
  const manage: [string, string, LucideIcon][] = [
    ...(user.role === "admin"
      ? ([
          ["/users", "Users", Users],
          ["/admin", "Admin", Settings],
        ] as [string, string, LucideIcon][])
      : []),
    ...(user.role === "admin" || user.privacyOfficer ? ([["/privacy", "Privacy", ShieldCheck]] as [string, string, LucideIcon][]) : []),
  ];
  const initials = (user.name || user.email)
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]!.toUpperCase())
    .join("");

  return (
    <CrumbCtx.Provider value={setLabel}>
      <div className={`app${open ? " nav-open" : ""}`}>
        <a className="skip-link" href="#main" onClick={(e) => (e.preventDefault(), document.getElementById("main")?.focus())}>
          Skip to content
        </a>
        <aside className="sidebar" aria-label="Sidebar">
          <Link to="/" className="brand">
            <Brand size={30} />
          </Link>
          {canEdit && (
            <Link to="/surveys#new" className="button primary side-new" title="New survey">
              <Plus size={17} aria-hidden="true" />
              <span>New survey</span>
            </Link>
          )}
          <div className="nav-label">Workspace</div>
          <nav className="side-nav" aria-label="Main">
            {nav.map(([to, label, Icon]) => (
              <NavLink key={to} to={to} title={label} end={to === "/"}>
                <Icon size={18} strokeWidth={1.9} aria-hidden="true" />
                <span>{label}</span>
              </NavLink>
            ))}
            {manage.length > 0 && <div className="nav-label">Manage</div>}
            {manage.map(([to, label, Icon]) => (
              <NavLink key={to} to={to} title={label}>
                <Icon size={18} strokeWidth={1.9} aria-hidden="true" />
                <span>{label}</span>
              </NavLink>
            ))}
          </nav>
          <div className="sidebar-foot">
            <a className="small muted" href="https://github.com/Wexmira/wexmira" target="_blank" rel="noreferrer" title="Wexmira on GitHub">
              <FileText size={13} aria-hidden="true" style={{ verticalAlign: "-2px", marginRight: 4 }} />
              Docs &amp; source
            </a>
          </div>
        </aside>
        <div className="scrim" onClick={() => setOpen(false)} aria-hidden="true" />
        <div className="app-main">
          <header className="topbar">
            <button type="button" className="icon-btn menu-btn" onClick={() => setOpen(!open)} aria-label="Menu" aria-expanded={open}>
              <Menu size={20} />
            </button>
            <nav className="breadcrumbs" aria-label="Breadcrumb">
              <ol>
                {crumbs.map((c, i) => (
                  <li key={i}>{c.to ? <Link to={c.to}>{c.label}</Link> : <span aria-current="page">{c.label}</span>}</li>
                ))}
              </ol>
            </nav>
            <div className="top-actions">
              <QuickSearch />
              <ThemeToggle />
              <div className="me">
                <NavLink to="/account" className="who" title="Your account">
                  <span className="avatar" aria-hidden="true">
                    {initials || <UserRound size={16} />}
                  </span>
                  <span className="who-name">{user.name || user.email}</span> <span className={`role role-${user.role}`}>{user.role}</span>
                </NavLink>
                <button type="button" className="icon-btn" onClick={() => void logout()} aria-label="Sign out" title="Sign out">
                  <LogOut size={18} />
                </button>
              </div>
            </div>
          </header>
          <main className="app-content" id="main" tabIndex={-1} key={pathname.split("/").slice(0, 3).join("/")}>
            {children}
          </main>
        </div>
      </div>
    </CrumbCtx.Provider>
  );
}

/* ---------- Quick search: surveys and pages, Ctrl+K or / ---------- */

interface Hit {
  key: string;
  label: string;
  sub: string;
  to: string;
  icon: LucideIcon;
}

function QuickSearch() {
  const { user } = useAuth();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const [surveys, setSurveys] = useState<SurveyRow[] | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    tool<SurveyRow[]>("list_surveys", { includeArchived: true })
      .then(setSurveys)
      .catch(() => setSurveys([]));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el.closest("input, textarea, select, [contenteditable]");
      if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") || (e.key === "/" && !typing)) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const hits = useMemo<Hit[]>(() => {
    const needle = q.trim().toLowerCase();
    const pages: Hit[] = [
      { key: "p-home", label: "Home", sub: "Page", to: "/", icon: House },
      { key: "p-surveys", label: "Surveys", sub: "Page", to: "/surveys", icon: ClipboardList },
      { key: "p-email", label: "Email", sub: "Page", to: "/email", icon: Mail },
      { key: "p-media", label: "Media library", sub: "Page", to: "/media", icon: Image },
      { key: "p-account", label: "Your account", sub: "Page", to: "/account", icon: UserRound },
      ...(user?.role === "admin"
        ? [
            { key: "p-users", label: "Users", sub: "Page", to: "/users", icon: Users },
            ...ADMIN_SECTIONS.map(([k, l]) => ({ key: `p-admin-${k}`, label: `Admin › ${l}`, sub: "Admin", to: `/admin/${k}`, icon: Settings })),
          ]
        : []),
    ];
    const s: Hit[] = (surveys ?? []).map((r) => ({ key: `s-${r.id}`, label: r.title, sub: r.status, to: `/surveys/${encodeURIComponent(r.id)}`, icon: ClipboardList }));
    const match = (h: Hit) => !needle || `${h.label} ${h.to}`.toLowerCase().includes(needle);
    return [...s.filter(match).slice(0, 7), ...pages.filter(match).slice(0, needle ? 6 : 3)];
  }, [q, surveys, user?.role]);

  const go = (h: Hit | undefined) => {
    if (!h) return;
    setOpen(false);
    setQ("");
    input.current?.blur();
    nav(h.to);
  };

  return (
    <div className="quick">
      <label className="quick-box" title="Search surveys and pages (Ctrl+K)">
        <Search size={16} aria-hidden="true" />
        <input
          ref={input}
          type="search"
          role="combobox"
          aria-label="Quick search"
          aria-expanded={open}
          aria-controls="quick-list"
          aria-autocomplete="list"
          aria-activedescendant={open && hits[sel] ? `qh-${hits[sel].key}` : undefined}
          placeholder="Search…"
          value={q}
          onFocus={() => {
            setOpen(true);
            if (!surveys) load();
          }}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((i) => Math.min(i + 1, hits.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              go(hits[sel]);
            } else if (e.key === "Escape") {
              setOpen(false);
              input.current?.blur();
            }
          }}
        />
        <kbd>Ctrl K</kbd>
      </label>
      {open && (
        <ul className="quick-list" id="quick-list" role="listbox" aria-label="Search results">
          {hits.length ? (
            hits.map((h, i) => {
              const Icon = h.icon;
              return (
                <li key={h.key} id={`qh-${h.key}`} role="option" aria-selected={i === sel} onMouseEnter={() => setSel(i)} onMouseDown={(e) => (e.preventDefault(), go(h))}>
                  <Icon size={16} aria-hidden="true" />
                  <span className="q-main">{h.label}</span>
                  <span className="q-sub">{h.sub}</span>
                </li>
              );
            })
          ) : (
            <li className="quick-empty" role="option" aria-selected={false} aria-disabled="true">
              {surveys ? "Nothing matches." : "Loading…"}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
