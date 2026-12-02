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
  // Second step of sign-in: an authenticator code (or first-time setup when admins must use 2FA).
  const [step, setStep] = useState<{ ticket: string; setup: boolean; secret?: string; uri?: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<{ codes: string[]; user: User } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (step) {
        const r = await api<{ user: User; recoveryCodes?: string[] }>("POST", "/api/auth/2fa", { ticket: step.ticket, code });
        if (r.recoveryCodes) {
          setCodes({ codes: r.recoveryCodes, user: r.user });
          return;
        }
        setUser(r.user);
        await refresh();
        return;
      }
      const r = await api<{ user?: User; twoFactor?: "required" | "setup"; ticket?: string; secret?: string; uri?: string }>("POST", setupNeeded ? "/api/auth/setup" : "/api/auth/login", setupNeeded ? { email, name, password } : { email, password });
      if (r.twoFactor && r.ticket) {
        setStep({ ticket: r.ticket, setup: r.twoFactor === "setup", ...(r.secret ? { secret: r.secret } : {}), ...(r.uri ? { uri: r.uri } : {}) });
        return;
      }
      setUser(r.user!);
      await refresh();
    } catch (err) {
      setError(errorText(err));
      if (err instanceof Error && /expired/.test(err.message)) setStep(null);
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
        <h1>{setupNeeded ? "Create the admin account" : step ? "Two-factor sign-in" : "Sign in"}</h1>
        {codes ? (
          <>
            <p>Two-factor sign-in is on. Save these one-time recovery codes; each works once if you lose your phone.</p>
            <pre className="recovery-codes">{codes.codes.join("\n")}</pre>
            <button
              type="button"
              className="primary"
              onClick={() => {
                setUser(codes.user);
                void refresh();
              }}
            >
              I have saved them, continue
            </button>
          </>
        ) : step ? (
          <>
            {step.setup ? (
              <>
                <p className="muted">Admins on this instance must use two-factor sign-in. Add this key to your authenticator app, then type the code it shows.</p>
                <p>
                  <code className="totp-secret">{step.secret?.replace(/(.{4})/g, "$1 ").trim()}</code>
                </p>
                {step.uri && (
                  <p className="small muted">
                    Or open on your phone: <a href={step.uri}>otpauth link</a>
                  </p>
                )}
              </>
            ) : (
              <p className="muted">Type the 6-digit code from your authenticator app, or a recovery code.</p>
            )}
            <label>
              Code
              <input inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} autoFocus aria-label="Authenticator code" />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="primary" disabled={busy}>
              Verify
            </button>
            <button type="button" className="ghost" onClick={() => (setStep(null), setCode(""))}>
              Back
            </button>
          </>
        ) : (
          <>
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
          </>
        )}
      </form>
      </div>
    </div>
  );
}
