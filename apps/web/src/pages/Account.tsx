import { useState, type FormEvent } from "react";
import { api, errorText, type User } from "../api";
import { useAuth } from "../auth";

/** Two-factor sign-in with an authenticator app (TOTP) and one-time recovery codes. */
function TwoFactor() {
  const { user, refresh } = useAuth();
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    }
  };
  return (
    <section className="card stack" aria-label="Two-factor sign-in">
      <h2>Two-factor sign-in</h2>
      {msg && <p className={msg.ok ? "success" : "error"}>{msg.text}</p>}
      {codes ? (
        <>
          <p>Two-factor sign-in is on. Keep these one-time recovery codes somewhere safe; each works once if you lose your phone:</p>
          <pre className="recovery-codes">{codes.join("\n")}</pre>
          <button onClick={() => setCodes(null)}>I have saved them</button>
        </>
      ) : user?.totpEnabled ? (
        <>
          <p className="ok-line">On: sign-in asks for a code from your authenticator app.</p>
          <button
            className="danger"
            onClick={() =>
              void run(async () => {
                const pw = prompt("Your current password, to turn two-factor sign-in off");
                if (!pw) return;
                await api("DELETE", `/api/me/2fa?password=${encodeURIComponent(pw)}`);
                await refresh();
                setMsg({ ok: true, text: "Two-factor sign-in is off." });
              })
            }
          >
            Turn off
          </button>
        </>
      ) : setup ? (
        <>
          <p>Add this key to an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Aegis...), then type the 6-digit code it shows.</p>
          <p>
            Key: <code className="totp-secret">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
          </p>
          <p className="small muted">
            Or open on your phone: <a href={setup.uri}>otpauth link</a>
          </p>
          <label>
            Code
            <input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} aria-label="Authenticator code" />
          </label>
          <button
            className="primary"
            onClick={() =>
              void run(async () => {
                const r = await api<{ recoveryCodes: string[] }>("POST", "/api/me/2fa/confirm", { code });
                setCodes(r.recoveryCodes);
                setSetup(null);
                setCode("");
                await refresh();
              })
            }
          >
            Turn on
          </button>
        </>
      ) : (
        <>
          <p className="muted">Protect your account with a code from your phone at every sign-in.</p>
          <button onClick={() => void run(async () => setSetup(await api<{ secret: string; uri: string }>("POST", "/api/me/2fa", {})))}>Set up two-factor sign-in</button>
        </>
      )}
    </section>
  );
}

export function Account() {
  const { user, setUser } = useAuth();
  const [name, setName] = useState(user?.name ?? "");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const save = async (e: FormEvent, body: Record<string, unknown>, done: string) => {
    e.preventDefault();
    try {
      const r = await api<{ user: User }>("PATCH", "/api/me", body);
      setUser(r.user);
      setMsg({ ok: true, text: done });
      setCurrent("");
      setNext("");
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    }
  };

  return (
    <div className="narrow">
      <h1>Your account</h1>
      <p className="muted">
        {user?.email} · role <b>{user?.role}</b>
      </p>
      {msg && <p className={msg.ok ? "success" : "error"}>{msg.text}</p>}
      <form className="card stack" onSubmit={(e) => save(e, { name }, "Name saved.")}>
        <h2>Name</h2>
        <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" />
        <button className="primary">Save name</button>
      </form>
      <TwoFactor />
      <form className="card stack" onSubmit={(e) => save(e, { password: next, currentPassword: current }, "Password changed. Other sessions were signed out.")}>
        <h2>Password</h2>
        <label>
          Current password
          <input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <label>
          New password (8+ characters)
          <input type="password" autoComplete="new-password" required minLength={8} value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        <button className="primary">Change password</button>
      </form>
    </div>
  );
}
