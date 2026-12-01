/**
 * Home: the signed-in landing page. A welcome, the workspace's key numbers,
 * responses over the last 14 days, recent surveys and quick actions.
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { ArrowRight, BarChart3, Bot, CheckCircle2, ClipboardList, FileJson, Image, Inbox, Mail, Plus, Settings, Sparkles, type LucideIcon } from "lucide-react";
import { tool, type SurveyRow } from "../api";
import { useAuth, useCan } from "../auth";
import { Skeleton } from "../components/ui";

type Counts = { complete?: number; partial?: number; screenout?: number; quota_full?: number };
interface Summary {
  counts: Counts;
  started: number;
  completionRate: number | null;
}
interface Overview {
  summaries: Record<string, Summary>;
  /** Responses started per day, oldest first (14 days ending today). */
  days: { day: string; n: number }[];
}

const DAYS = 14;
const ALL = ["complete", "partial", "screenout", "quota_full"];

function dayKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function greeting(h: number) {
  return h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

function ago(iso: string) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!Number.isFinite(s)) return "";
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return d === 1 ? "yesterday" : d < 30 ? `${d} days ago` : new Date(iso).toLocaleDateString();
}

/** Response counts for the published surveys, and starts per day (at most 12 surveys, the most recently changed). */
async function loadOverview(rows: SurveyRow[]): Promise<Overview> {
  const live = rows.filter((r) => r.publishedVersion).slice(0, 12);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (DAYS - 1));
  const per = await Promise.all(
    live.map(async (r) => {
      const [summary, recent] = await Promise.all([
        tool<Summary>("response_summary", { surveyId: r.id }).catch(() => null),
        tool<{ startedAt: string }[]>("list_responses", { surveyId: r.id, status: ALL, since: start.toISOString(), limit: 500 }).catch(() => []),
      ]);
      return { id: r.id, summary, recent };
    }),
  );
  const byDay = new Map<string, number>();
  for (let i = 0; i < DAYS; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    byDay.set(dayKey(d), 0);
  }
  const summaries: Record<string, Summary> = {};
  for (const p of per) {
    if (p.summary) summaries[p.id] = p.summary;
    for (const r of p.recent) {
      const k = dayKey(new Date(r.startedAt));
      if (byDay.has(k)) byDay.set(k, byDay.get(k)! + 1);
    }
  }
  return { summaries, days: [...byDay].map(([day, n]) => ({ day, n })) };
}

export function Home() {
  const { user } = useAuth();
  const canEdit = useCan("editor");
  const [rows, setRows] = useState<SurveyRow[] | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);

  useEffect(() => {
    let live = true;
    tool<SurveyRow[]>("list_surveys", {})
      .then(async (list) => {
        const sorted = [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        if (!live) return;
        setRows(sorted);
        const o = await loadOverview(sorted);
        if (live) setOverview(o);
      })
      .catch(() => live && (setRows([]), setOverview({ summaries: {}, days: [] })));
    return () => {
      live = false;
    };
  }, []);

  const totals = useMemo(() => {
    const t = { started: 0, complete: 0, week: 0, today: 0 };
    if (!overview) return t;
    for (const s of Object.values(overview.summaries)) {
      t.started += s.started;
      t.complete += s.counts.complete ?? 0;
    }
    t.week = overview.days.slice(-7).reduce((a, d) => a + d.n, 0);
    t.today = overview.days.at(-1)?.n ?? 0;
    return t;
  }, [overview]);

  const first = (user?.name || user?.email || "").split(/[\s@]+/)[0];
  const now = new Date();
  const open = rows?.filter((r) => r.status === "open").length ?? 0;
  const drafts = rows?.filter((r) => r.status === "draft").length ?? 0;
  const rate = totals.started ? Math.round((totals.complete / totals.started) * 100) : null;

  return (
    <div className="home">
      <section className="home-hero">
        <div className="home-hero-text">
          <p className="eyebrow">{now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</p>
          <h1>
            {greeting(now.getHours())}
            {first ? `, ${first}` : ""}
          </h1>
          <p className="home-lede">
            {rows === null
              ? "Loading your workspace…"
              : rows.length
                ? `${open} open, ${drafts} in draft${totals.today ? `, ${totals.today} new response${totals.today === 1 ? "" : "s"} today` : ""}. Here is how your workspace is doing.`
                : "Welcome to Wexmira. Create your first survey, or ask your coding agent to build one over MCP."}
          </p>
        </div>
        {canEdit && (
          <div className="home-hero-actions">
            <Link to="/surveys#new" className="button primary lg">
              <Plus size={18} aria-hidden="true" />
              New survey
            </Link>
            <Link to="/surveys#json" className="button lg">
              <FileJson size={17} aria-hidden="true" />
              Import JSON
            </Link>
          </div>
        )}
      </section>

      <div className="stat-grid" aria-label="Key numbers">
        <Stat icon={ClipboardList} tone="brand" label="Surveys" value={rows?.length} sub={rows ? `${open} open now` : ""} to="/surveys" />
        <Stat icon={Inbox} tone="info" label="Responses" value={overview ? totals.started : undefined} sub={overview ? `${totals.week} in the last 7 days` : ""} />
        <Stat icon={CheckCircle2} tone="ok" label="Completed" value={overview ? totals.complete : undefined} sub={overview ? (rate === null ? "No responses yet" : `${rate}% completion rate`) : ""} />
        <Stat icon={BarChart3} tone="violet" label="Today" value={overview ? totals.today : undefined} sub={overview ? "responses started" : ""} />
      </div>

      <div className="home-grid">
        <section className="card home-recent" aria-labelledby="recent-h">
          <div className="card-head">
            <h2 id="recent-h">Recent surveys</h2>
            <span className="spacer" />
            <Link to="/surveys" className="see-all">
              View all <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
          {rows === null ? (
            <div className="stack">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} h={58} r={12} />
              ))}
            </div>
          ) : rows.length ? (
            <ul className="recent-list">
              {rows.slice(0, 6).map((r) => {
                const s = overview?.summaries[r.id];
                const done = s?.counts.complete ?? 0;
                const pct = s?.started ? Math.round((done / s.started) * 100) : 0;
                return (
                  <li key={r.id}>
                    <Link to={`/surveys/${encodeURIComponent(r.id)}`} className="recent-item">
                      <span className={`recent-dot dot-${r.status}`} aria-hidden="true">
                        <ClipboardList size={18} strokeWidth={1.8} />
                      </span>
                      <span className="recent-main">
                        <span className="recent-title">{r.title}</span>
                        <span className="recent-sub">
                          <span className={`pill pill-${r.status}`}>{r.status}</span>
                          {r.publishedVersion ? `v${r.publishedVersion}` : "not published"} · updated {ago(r.updatedAt)}
                        </span>
                      </span>
                      <span className="recent-stat">
                        {r.publishedVersion ? (
                          <>
                            <strong>{s ? s.started : "–"}</strong>
                            <span>responses</span>
                            <span className="mini-bar" aria-hidden="true">
                              <span style={{ width: `${pct}%` }} />
                            </span>
                          </>
                        ) : (
                          <span className="muted small">Draft</span>
                        )}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="home-empty">
              <span className="empty-icon">
                <Sparkles size={22} />
              </span>
              <strong>No surveys yet</strong>
              <p className="muted">Start from a title or paste survey JSON. Coding agents can create and design surveys over MCP too.</p>
              {canEdit && (
                <Link to="/surveys#new" className="button primary">
                  <Plus size={16} aria-hidden="true" /> Create a survey
                </Link>
              )}
            </div>
          )}
        </section>

        <div className="home-side">
          <section className="card" aria-labelledby="activity-h">
            <div className="card-head">
              <h2 id="activity-h">Responses, last 14 days</h2>
            </div>
            {overview ? <Activity days={overview.days} /> : <Skeleton h={120} r={10} />}
          </section>

          <section className="card" aria-labelledby="quick-h">
            <h2 id="quick-h">Quick actions</h2>
            <div className="quick-actions">
              {canEdit && <Action to="/surveys#new" icon={Plus} title="Create a survey" text="Start from a title" />}
              <Action to="/email" icon={Mail} title="Email invitations" text="Accounts, contacts, campaigns" />
              <Action to="/media" icon={Image} title="Media library" text="Logos, pictures, backgrounds" />
              {user?.role === "admin" ? (
                <>
                  <Action to="/admin/tokens" icon={Bot} title="Connect an agent" text="MCP keys for Claude Code, Codex" />
                  <Action to="/admin/general" icon={Settings} title="Workspace settings" text="Brand, database, email" />
                </>
              ) : (
                <Action to="/account" icon={Settings} title="Your account" text="Name and password" />
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function Stat({ icon: Icon, tone, label, value, sub, to }: { icon: LucideIcon; tone: string; label: string; value: number | undefined; sub: string; to?: string }) {
  const body = (
    <>
      <span className="stat-icon" aria-hidden="true">
        <Icon size={18} />
      </span>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value === undefined ? <Skeleton w={56} h={28} /> : value.toLocaleString()}</span>
      <span className="stat-sub">{sub}</span>
    </>
  );
  return to ? (
    <Link to={to} className={`stat stat-${tone}`}>
      {body}
    </Link>
  ) : (
    <div className={`stat stat-${tone}`}>{body}</div>
  );
}

function Action({ to, icon: Icon, title, text }: { to: string; icon: LucideIcon; title: string; text: string }) {
  return (
    <Link to={to} className="action">
      <span className="action-icon" aria-hidden="true">
        <Icon size={18} />
      </span>
      <span>
        <strong>{title}</strong>
        <span>{text}</span>
      </span>
    </Link>
  );
}

/** A small bar chart: responses started per day. */
function Activity({ days }: { days: { day: string; n: number }[] }) {
  const max = Math.max(1, ...days.map((d) => d.n));
  const total = days.reduce((a, d) => a + d.n, 0);
  const label = (k: string) => new Date(`${k}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return (
    <figure className="activity" aria-label={`${total} responses in the last ${days.length} days`}>
      <div className="activity-bars">
        {days.map((d, i) => (
          <span key={d.day} className={`activity-bar${i === days.length - 1 ? " today" : ""}`} title={`${label(d.day)}: ${d.n}`}>
            <span style={{ height: `${Math.max(d.n ? 8 : 3, (d.n / max) * 100)}%` }} />
          </span>
        ))}
      </div>
      <figcaption className="activity-axis">
        <span>{days[0] ? label(days[0].day) : ""}</span>
        <strong>{total.toLocaleString()} total</strong>
        <span>Today</span>
      </figcaption>
    </figure>
  );
}
