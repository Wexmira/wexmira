import { useState, type FormEvent } from "react";
import { api, errorText, type User } from "../api";
import { useAuth } from "../auth";
import { Brand } from "../components/Brand";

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
  );
}
