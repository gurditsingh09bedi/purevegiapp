import { useEffect, useRef, useState } from "react";
import { api, auth } from "../api.js";
import { dayAndTime, money, STATUS_LABEL, TYPE_LABEL } from "../format.js";
import { liquidBand } from "../liquid.js";
import { Link, navigate, useApp, useLoad } from "../state.jsx";

export default function Account() {
  const { user, setUser, logout } = useApp();
  return user ? <MyOrders user={user} logout={logout} /> : <SignIn onUser={setUser} />;
}

function SignIn({ onUser }) {
  const [mode, setMode] = useState("login");
  const [f, setF] = useState({ name: "", email: "", phone: "", password: "", marketing_opt_in: false });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));

  const [sent, setSent] = useState(false);

  // The liquid card: a green band flows across to swap "Log in" and "Create account".
  const cardRef = useRef(null);
  const svgRef = useRef(null);
  const band = useRef(null);
  const modeRef = useRef(mode);
  const [moving, setMoving] = useState(false);
  modeRef.current = mode;
  const showsCard = mode !== "forgot";
  const restFor = (m) => {
    const narrow = (cardRef.current?.clientWidth || 0) < 760;
    return narrow ? (m === "login" ? [0, 0] : [1, 1]) : (m === "login" ? [0, 0.46] : [0.54, 1]);
  };
  useEffect(() => {
    if (!showsCard || !cardRef.current || !svgRef.current) return undefined;
    const b = liquidBand(cardRef.current, svgRef.current, () => restFor(modeRef.current));
    band.current = b;
    const ro = new ResizeObserver(() => b.sync());
    ro.observe(cardRef.current);
    return () => { ro.disconnect(); b.stop(); band.current = null; };
  }, [showsCard]); // eslint-disable-line react-hooks/exhaustive-deps

  async function flip() {
    if (moving) return;
    const to = mode === "login" ? "register" : "login";
    setMoving(true);
    setError("");
    if (band.current) await band.current.swap(restFor(to), () => { modeRef.current = to; setMode(to); });
    else setMode(to);
    setMoving(false);
    cardRef.current?.querySelector("input")?.focus({ preventScroll: true });
  }

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (mode === "forgot") {
        await api("/auth/forgot", { method: "POST", body: { email: f.email } });
        setSent(true);
        return;
      }
      const t = mode === "login"
        ? await api("/auth/login", { method: "POST", body: { email: f.email, password: f.password } })
        : await api("/auth/register", { method: "POST", body: { ...f, phone: f.phone || null } });
      auth.set(t.access_token);
      onUser(await api("/auth/me"));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (mode === "forgot") {
    return (
      <form className="page narrow" onSubmit={submit}>
        <h1>Forgot your password?</h1>
        <section className="panel">
          {sent ? (
            <p role="status">If <b>{f.email}</b> has a Pure Vegi account, we've emailed a link to choose a new password.
              It works once, for 30 minutes. Check your spam folder too.</p>
          ) : (
            <>
              <p className="muted">Type the email you signed up with and we'll send you a link.</p>
              <label className="field"><span className="field-label">Email</span><input type="email" value={f.email} onChange={set("email")} required autoComplete="email" /></label>
              {error && <p className="error" role="alert">{error}</p>}
              <button className="btn primary wide big" disabled={busy}>{busy ? "Please wait…" : "Email me a link"}</button>
            </>
          )}
          <p className="center small"><button type="button" className="linklike" onClick={() => { setMode("login"); setSent(false); setError(""); }}>Back to log in</button></p>
        </section>
      </form>
    );
  }

  return (
    <div className="page auth-page">
    <div className={`auth-card ${mode}`} ref={cardRef}>
      <svg className="auth-liquid" ref={svgRef} aria-hidden="true" />
      <div className={`auth-side ${moving ? "off" : ""}`}>
        <span className="auth-logo"><i />Pure Vegi</span>
        <h2>{mode === "login" ? "Welcome back" : "Hello, friend"}</h2>
        <p className="auth-tag">{mode === "login" ? "Thinking vegi? Think Pure Vegi." : "Vegan, vegetarian, egg-free, meat-free"}</p>
        <p>{mode === "login" ? "Log in for faster checkout, your saved details and your order history."
          : "Make an account in a minute: reorder in one tap and see every order in one place."}</p>
        <button type="button" onClick={flip} disabled={moving}>{mode === "login" ? "Create an account" : "Log in"}</button>
      </div>
    <form className={`auth-form ${moving ? "off" : ""}`} onSubmit={submit}>
      <h1>{mode === "login" ? "Log in" : "Create your account"}</h1>
      <p className="muted">Save your details, see past orders and reorder in one tap. You can also order as a guest.</p>
      <section className="panel">
        {mode === "register" && (
          <>
            <label className="field"><span className="field-label">Name</span><input value={f.name} onChange={set("name")} required autoComplete="name" /></label>
            <label className="field"><span className="field-label">Mobile</span><input type="tel" value={f.phone} onChange={set("phone")} autoComplete="tel" placeholder="07700 900123" />
              <span className="field-hint">One account per mobile number</span></label>
          </>
        )}
        <label className="field"><span className="field-label">Email</span><input type="email" value={f.email} onChange={set("email")} required autoComplete="email" /></label>
        <label className="field"><span className="field-label">Password</span>
          <input type="password" value={f.password} onChange={set("password")} required minLength={mode === "register" ? 8 : undefined}
            autoComplete={mode === "login" ? "current-password" : "new-password"} />
          {mode === "register" && <span className="field-hint">At least 8 characters. Easy ones like "password123" aren't allowed.</span>}
          {mode === "login" && <button type="button" className="linklike small forgot-link" onClick={() => { setMode("forgot"); setError(""); }}>Forgot password?</button>}</label>
        {mode === "register" && (
          <label className="check"><input type="checkbox" checked={f.marketing_opt_in} onChange={set("marketing_opt_in")} /> Send me Pure Vegi offers (you can stop any time)</label>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn primary wide big" disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Log in" : "Create account"}</button>
        {mode === "register" && <p className="muted small center">By creating an account you agree to our <Link to="/terms">terms</Link>. Read our <Link to="/privacy">privacy policy</Link>.</p>}
        <p className="center small">
          {mode === "login" ? "New here? " : "Already have an account? "}
          <button type="button" className="linklike" onClick={flip} disabled={moving}>
            {mode === "login" ? "Create an account" : "Log in"}
          </button>
        </p>
      </section>
    </form>
    </div>
    </div>
  );
}

function MyOrders({ user, logout }) {
  const orders = useLoad(() => api("/me/orders"));
  const bookings = useLoad(() => api("/me/bookings"));
  const upcoming = (bookings.data || []).filter((b) => ["pending", "confirmed", "declined"].includes(b.status) && new Date(b.booking_at) > new Date());
  const BOOKING_LABEL = { pending: "Waiting for confirmation", confirmed: "Confirmed", declined: "Not accepted" };
  return (
    <div className="page narrow">
      <h1>Hi {user.name.split(" ")[0]}</h1>
      <p className="muted">{user.loyalty_points} loyalty points · <button className="linklike" onClick={logout}>Log out</button></p>
      <ChangePassword />
      <DeleteAccount logout={logout} />
      {upcoming.length > 0 && (
        <>
          <h2>Your table bookings</h2>
          <ul className="order-list">
            {upcoming.map((b) => (
              <li key={b.id}>
                <Link to={`/booking/${b.id}`} className="booking-line">
                  <span><b>#{b.id}</b> · {b.status === "confirmed" ? `Table ${b.table_number}` : "Table"} for {b.guests} · {dayAndTime(b.booking_at)}</span>
                  {b.staff_message && <span className="muted">Pure Vegi: “{b.staff_message}”</span>}
                  <span className={`pill b-${b.status}`}>{BOOKING_LABEL[b.status]}</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      <h2>Your orders</h2>
      {orders.error && <p className="error">{orders.error.message}</p>}
      {orders.data?.length === 0 && <p className="muted">No orders yet. <Link to="/">Browse the menu</Link></p>}
      <ul className="order-list">
        {(orders.data || []).map((o) => (
          <li key={o.id}>
            <Link to={`/order/${o.id}`}>
              <span><b>#{o.id}</b> · {TYPE_LABEL[o.type]} · {dayAndTime(o.created_at)}</span>
              <span className="muted">{o.items.map((i) => `${i.quantity}× ${i.name}`).join(", ")}</span>
              <span className="order-meta"><span className="pill">{STATUS_LABEL[o.status]}</span> {money(o.total_pence)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChangePassword() {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ current_password: "", new_password: "" });
  const [msg, setMsg] = useState(null);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  async function save(e) {
    e.preventDefault();
    try {
      const t = await api("/auth/password", { method: "POST", body: f });
      auth.set(t.access_token);
      setMsg({ ok: true, text: "Password changed. You've been logged out on your other devices." });
      setF({ current_password: "", new_password: "" });
    } catch (err) {
      setMsg({ ok: false, text: err.message });
    }
  }
  if (!open) return <p className="small"><button className="linklike" onClick={() => setOpen(true)}>Change my password</button></p>;
  return (
    <form className="panel" onSubmit={save}>
      <h2>Change my password</h2>
      <label className="field"><span className="field-label">Current password</span>
        <input type="password" required autoComplete="current-password" value={f.current_password} onChange={set("current_password")} /></label>
      <label className="field"><span className="field-label">New password</span>
        <input type="password" required minLength={8} autoComplete="new-password" value={f.new_password} onChange={set("new_password")} /></label>
      {msg && <p className={msg.ok ? "ok-text" : "error"} role="status">{msg.text}</p>}
      <button className="btn primary">Save new password</button>{" "}
      <button type="button" className="btn ghost" onClick={() => { setOpen(false); setMsg(null); }}>Close</button>
    </form>
  );
}

// The link from the "reset your password" email: /reset?t=...
export function ResetPassword() {
  const token = new URLSearchParams(window.location.search).get("t") || "";
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [state, setState] = useState({});
  async function save(e) {
    e.preventDefault();
    if (pw !== again) return setState({ error: "the two passwords don't match" });
    setState({ busy: true });
    try {
      await api("/auth/reset", { method: "POST", body: { token, password: pw } });
      setState({ done: true });
    } catch (err) {
      setState({ error: err.message });
    }
  }
  return (
    <form className="page narrow" onSubmit={save}>
      <h1>Choose a new password</h1>
      <section className="panel">
        {state.done ? (
          <>
            <p role="status">Done! Your password is changed and you've been logged out everywhere else.</p>
            <button type="button" className="btn primary wide big" onClick={() => navigate("/account")}>Log in</button>
          </>
        ) : (
          <>
            <label className="field"><span className="field-label">New password</span>
              <input type="password" required minLength={8} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
            <label className="field"><span className="field-label">New password again</span>
              <input type="password" required minLength={8} autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
            {state.error && <p className="error" role="alert">{state.error}</p>}
            <button className="btn primary wide big" disabled={state.busy || !token}>{state.busy ? "Please wait…" : "Save new password"}</button>
            {!token && <p className="error">This link is incomplete. Please use the button in the email again.</p>}
          </>
        )}
      </section>
    </form>
  );
}

// UK GDPR right to erasure: the customer deletes their own account.
function DeleteAccount({ logout }) {
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState("");
  const [error, setError] = useState("");
  async function remove(e) {
    e.preventDefault();
    if (!window.confirm("Delete your Pure Vegi account? This can't be undone.")) return;
    try {
      await api("/auth/delete-account", { method: "POST", body: { password: pw } });
      logout();
      navigate("/");
    } catch (err) {
      setError(err.message);
    }
  }
  if (!open) return <p className="small"><button className="linklike muted" onClick={() => setOpen(true)}>Delete my account</button></p>;
  return (
    <form className="panel" onSubmit={remove}>
      <h2>Delete my account</h2>
      <p className="muted small">Your name, email, phone and addresses are removed for good. We keep your past orders without your details,
        because the law needs us to keep sales records. See our <Link to="/privacy">privacy policy</Link>.</p>
      <label className="field"><span className="field-label">Your password</span>
        <input type="password" required autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn danger">Delete my account</button>{" "}
      <button type="button" className="btn ghost" onClick={() => { setOpen(false); setError(""); }}>Keep my account</button>
    </form>
  );
}
