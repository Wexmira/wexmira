import { useState, type FormEvent } from "react";
import { api, errorText, type User } from "../api";
import { useAuth } from "../auth";
import { Check } from "lucide-react";
import { Brand } from "../components/Brand";
import { ThemeToggle } from "../components/ui";

/** Sign-in, or (on a new install with no users) creating the first admin. */
export function Login() {
  const { setupNeeded, notice, setUser, refresh } = useAuth();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await api<{ user: User }>("POST", setupNeeded ? "/api/auth/setup" : "/api/auth/login", setupNeeded ? { email, name, password } : { email, password });
      setUser(r.user);
      await refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <section className="login-art" aria-hidden="true">
        <div className="brand">
          <Brand size={32} />
        </div>
        <div className="login-copy">
          <p className="eyebrow">Open-source survey builder</p>
          <h2>Surveys people enjoy answering.</h2>
          <p>Design questionnaires, route with logic and quotas, collect by link or email, and read the results, here or through your coding agent over MCP.</p>
          <ul className="login-points">
            {["Open source and free", "Works with Claude Code, Codex and Antigravity", "CSV, Excel and SPSS exports"].map((t) => (
              <li key={t}>
                <span className="login-check">
                  <Check size={13} strokeWidth={3} />
                </span>
                {t}
              </li>
            ))}
          </ul>
        </div>
        <div className="login-mock">
          <div className="mock-card mock-nps">
            <span className="mock-label">Net Promoter Score</span>
            <strong>+54</strong>
            <span className="mock-bars">
              {[22, 30, 26, 44, 38, 58, 64, 72, 66, 84].map((h, i) => (
                <span key={i} style={{ height: `${h}%` }} />
              ))}
            </span>
          </div>
          <div className="mock-card mock-q">
            <span className="mock-label">Question 3 of 7</span>
            <span className="mock-title">How easy was checkout?</span>
            <span className="mock-scale">
              {[1, 2, 3, 4, 5].map((n) => (
                <span key={n} className={n === 4 ? "on" : ""}>
                  {n}
                </span>
              ))}
            </span>
          </div>
        </div>
      </section>
      <div className="login-side">
        <ThemeToggle />
      <form className="card login-card" onSubmit={submit}>
        <div className="brand big">
          <Brand size={36} />
        </div>
        <h1>{setupNeeded ? "Create the admin account" : "Sign in"}</h1>
        {notice && !error && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}
        {!setupNeeded && <p className="muted" style={{ marginTop: -8 }}>Welcome back. Sign in to your workspace.</p>}
        {setupNeeded && <p className="muted">This is a new Wexmira install. The first account becomes the admin; add more people later under Users.</p>}
        <label>
          Email
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        </label>
        {setupNeeded && (
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label>
          Password
          <input type="password" autoComplete={setupNeeded ? "new-password" : "current-password"} required minLength={setupNeeded ? 8 : undefined} value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>
          {setupNeeded ? "Create admin and sign in" : "Sign in"}
        </button>
      </form>
      </div>
    </div>
  );
}
