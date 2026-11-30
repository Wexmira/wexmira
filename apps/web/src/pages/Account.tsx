import { useState, type FormEvent } from "react";
import { api, errorText, type User } from "../api";
import { useAuth } from "../auth";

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
