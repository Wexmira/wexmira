/**
 * One group of instance settings as a form. Values set by an environment
 * variable are read-only; secrets are write-only (shown masked, replaced or
 * cleared, never read back). Only changed fields are sent.
 */
import { useEffect, useState, type FormEvent } from "react";
import { api, errorText } from "../../api";
import { useAuth } from "../../auth";
import { fmtDate } from "../../util";

export interface SettingView {
  key: string;
  group: string;
  label: string;
  type: "string" | "text" | "number" | "boolean" | "select" | "list" | "color" | "url" | "email";
  help?: string;
  options?: string[];
  min?: number;
  max?: number;
  secret: boolean;
  value: unknown;
  default: unknown;
  source: "default" | "database" | "env";
  env: string;
  isSet?: boolean;
  updatedAt?: string | null;
  updatedBy?: string | null;
}

const show = (v: unknown) => (Array.isArray(v) ? v.join(", ") : v === undefined || v === null ? "" : String(v));

export function SettingsForm({ group, only, title }: { group: string; only?: string[]; title?: string }) {
  const { refresh } = useAuth();
  const [settings, setSettings] = useState<SettingView[]>([]);
  const [secretsConfigured, setSecretsConfigured] = useState(true);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    // Privacy officers (not admins) read and change only the privacy group, through /api/privacy/settings.
    const r = await api<{ settings: SettingView[]; secretsConfigured: boolean }>("GET", group === "privacy" ? "/api/privacy/settings" : `/api/admin/settings?group=${group}`);
    setSettings(only ? r.settings.filter((s) => only.includes(s.key)) : r.settings);
    setSecretsConfigured(r.secretsConfigured);
    setDraft({});
  };
  useEffect(() => {
    load().catch((e) => setError(errorText(e)));
  }, [group]);

  const save = async (patch: Record<string, unknown>, done: string) => {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await api("PATCH", group === "privacy" ? "/api/privacy/settings" : "/api/admin/settings", patch);
      await load();
      await refresh(); // name, brand colour, date format apply at once
      setNotice(done);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!Object.keys(draft).length) return setNotice("Nothing changed.");
    void save(draft, "Saved.");
  };

  const value = (s: SettingView) => (s.key in draft ? draft[s.key] : s.secret ? "" : s.value);
  const set = (s: SettingView, v: unknown) => setDraft({ ...draft, [s.key]: v });

  return (
    <form className="card settings-form" onSubmit={submit} aria-label={title ?? `${group} settings`}>
      {title && <h2>{title}</h2>}
      {settings.map((s) => {
        const locked = s.source === "env";
        const id = `set-${s.key}`;
        return (
          <div key={s.key} className={`setting ${s.key in draft ? "changed" : ""}`}>
            <div className="setting-label">
              <label htmlFor={id}>{s.label}</label>
              {locked && (
                <span className="pill pill-env" title="Change it in the environment (.env) and restart">
                  set by {s.env}
                </span>
              )}
              {s.source === "database" && !s.secret && (
                <button type="button" className="linkish small" onClick={() => void save({ [s.key]: null }, `${s.label}: back to the default.`)} title={`Default: ${show(s.default) || "(empty)"}`}>
                  reset to default
                </button>
              )}
            </div>
            <div className="setting-input">
              {s.type === "boolean" ? (
                <label className="check">
                  <input id={id} type="checkbox" disabled={locked} checked={!!value(s)} onChange={(e) => set(s, e.target.checked)} /> {value(s) ? "On" : "Off"}
                </label>
              ) : s.type === "select" ? (
                <select id={id} disabled={locked} value={show(value(s))} onChange={(e) => set(s, e.target.value)}>
                  {s.options!.map((o) => (
                    <option key={o} value={o}>
                      {o || "(none)"}
                    </option>
                  ))}
                </select>
              ) : s.secret ? (
                <span className="row">
                  <input
                    id={id}
                    type="password"
                    autoComplete="new-password"
                    disabled={locked || !secretsConfigured}
                    placeholder={s.isSet ? "•••••••• (set; type to replace)" : "not set"}
                    value={show(value(s))}
                    onChange={(e) => set(s, e.target.value)}
                  />
                  {s.isSet && !locked && (
                    <button type="button" className="ghost small" onClick={() => confirm(`Clear ${s.label}?`) && void save({ [s.key]: "" }, `${s.label} cleared.`)}>
                      Clear
                    </button>
                  )}
                </span>
              ) : s.type === "color" ? (
                <span className="row">
                  <input type="color" aria-label={`${s.label} picker`} disabled={locked} value={show(value(s)) || "#000000"} onChange={(e) => set(s, e.target.value)} />
                  <input id={id} disabled={locked} value={show(value(s))} placeholder="#4c4fd9" onChange={(e) => set(s, e.target.value)} size={9} />
                </span>
              ) : s.type === "number" ? (
                <input id={id} type="number" disabled={locked} min={s.min} max={s.max} value={show(value(s))} onChange={(e) => set(s, e.target.value === "" ? null : Number(e.target.value))} />
              ) : (
                <input
                  id={id}
                  type={s.type === "email" ? "email" : s.type === "url" ? "url" : "text"}
                  disabled={locked}
                  value={show(value(s))}
                  onChange={(e) => set(s, s.type === "list" ? e.target.value : e.target.value)}
                  className={s.type === "list" || s.type === "url" ? "wide" : ""}
                />
              )}
              {s.help && <span className="muted small">{s.help}</span>}
              {s.secret && !secretsConfigured && <span className="warn small">Set WEXMIRA_SECRET on the server to store secrets.</span>}
              {s.updatedAt && (
                <span className="muted tiny">
                  changed {fmtDate(s.updatedAt)} by {s.updatedBy}
                </span>
              )}
            </div>
          </div>
        );
      })}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="success" role="status">
          {notice}
        </p>
      )}
      <div className="row">
        <button className="primary" disabled={busy || !Object.keys(draft).length}>
          Save
        </button>
        {Object.keys(draft).length > 0 && (
          <button type="button" className="ghost" onClick={() => setDraft({})}>
            Discard changes
          </button>
        )}
      </div>
    </form>
  );
}
