import { useState } from "react";
import { api, setToken } from "../api.js";

export default function Login({ onLogin }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const t = await api("/auth/login", { method: "POST", body: { email, password } });
      setToken(t.access_token);
      onLogin(await api("/auth/me"));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <section className="login-brand" aria-hidden="true">
        <div className="login-glow" />
        <img src="/icon-512.png" alt="" width="120" height="120" />
        <h2>Pure Vegi</h2>
        <p>Handsworth, Birmingham</p>
        <ul>
          <li><span>🔥</span> Live kitchen screen with sound</li>
          <li><span>💷</span> Till for card and cash</li>
          <li><span>🛵</span> Deliveries with live tracking</li>
          <li><span>📋</span> Menu, offers, tables and staff</li>
        </ul>
      </section>
      <form className="login-card" onSubmit={submit}>
        <img className="login-logo" src="/icon-192.png" alt="" width="56" height="56" />
        <h1>Welcome back</h1>
        <p className="muted">Log in to the Pure Vegi staff app</p>
        <label className="field">
          <span className="field-label">Email</span>
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="you@purevegi.co.uk" />
        </label>
        <label className="field">
          <span className="field-label">Password</span>
          <span className="pw-wrap">
            <input type={show ? "text" : "password"} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            <button type="button" className="pw-eye" onClick={() => setShow((x) => !x)} aria-label={show ? "Hide password" : "Show password"}>{show ? "Hide" : "Show"}</button>
          </span>
        </label>
        {error && <p className="error login-error" role="alert">{error}</p>}
        <button className="btn primary wide big" disabled={busy}>{busy ? "Logging in…" : "Log in"}</button>
        <p className="muted small login-help">Forgot your password? Ask the owner or manager to set a new one in Staff.</p>
      </form>
    </div>
  );
}
