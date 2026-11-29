// Security & health monitor: the developer's hidden tool (only logins listed in PV_DEVELOPER_EMAILS see it;
// for everyone else the server answers "not found"). Every 30 seconds it:
//  1. asks the server to check its own settings, staff logins, attacks, health and today's orders, and
//  2. attacks the API itself from this browser, without logging in, to prove the locks really hold.
// Anything red makes the tab title flash and plays a short alarm.
import { useCallback, useEffect, useRef, useState } from "react";
import { API_URL, api } from "../api.js";
import { PageHead } from "../ui.jsx";
import { customerSite } from "./Tables.jsx";

const EVERY = 30; // seconds
const ICON = { ok: "✓", warn: "!", fail: "✕", run: "…" };
const WORD = { login_failed: "Wrong password", login_disabled: "Switched-off login tried", blocked: "Blocked (too fast)" };
const FORGED = "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiIxIiwia2luZCI6ImFjY2VzcyIsImV4cCI6NDEwMjQ0NDgwMH0.";

const base = () => new URL(API_URL || window.location.origin, window.location.origin).toString().replace(/\/$/, "");
const res = (name, status, detail, fix = "") => ({ group: "Live attack tests (from this browser)", name, status, detail, fix });

async function probe(path, init = {}) {
  const t0 = performance.now();
  const r = await fetch(base() + path, { cache: "no-store", ...init });
  return { r, ms: Math.round(performance.now() - t0) };
}

// A websocket the outside world should NOT be able to listen to: passes if it closes without sending anything.
function socketLocked(path) {
  return new Promise((resolve) => {
    let got = false;
    let ws;
    const done = (ok) => { try { ws.close(); } catch { /* already closed */ } resolve(ok); };
    try {
      ws = new WebSocket(base().replace(/^http/, "ws") + path);
    } catch {
      resolve(true);
      return;
    }
    ws.onmessage = () => { got = true; done(false); };
    ws.onclose = () => done(!got);
    ws.onerror = () => {};
    setTimeout(() => done(ws.readyState !== WebSocket.OPEN && !got), 4000);
  });
}

const locked = (code) => code === 401 || code === 403;

async function browserTests() {
  const out = [];
  const run = async (name, fn, fix) => {
    try {
      out.push(await fn());
    } catch (e) {
      out.push(res(name, "fail", `Could not test: ${e.message || e}`, fix));
    }
  };
  await run("Server answering", async () => {
    const { r, ms } = await probe("/health");
    return res("Server answering", r.ok ? (ms < 1500 ? "ok" : "warn") : "fail", r.ok ? `Answered in ${ms} ms` : `Answered ${r.status}`,
      "The server is down or slow: run  bash .devcontainer/start.sh");
  }, "The server is down: run  bash .devcontainer/start.sh");
  await run("Staff pages locked", async () => {
    const { r } = await probe("/admin/settings");
    return res("Staff pages locked", locked(r.status), locked(r.status) ? "Refused without a login" : `Opened without a login (${r.status})`,
      "Tell Claude straight away");
  });
  await run("Fake login refused", async () => {
    const { r } = await probe("/admin/settings", { headers: { Authorization: `Bearer ${FORGED}` } });
    return res("Fake login refused", locked(r.status), locked(r.status) ? "A forged pass was refused" : "A forged pass worked!",
      "Tell Claude straight away");
  });
  await run("Till locked", async () => {
    const { r } = await probe("/till/tables");
    return res("Till locked", locked(r.status), locked(r.status) ? "Refused without a login" : `Opened without a login (${r.status})`,
      "Tell Claude straight away");
  });
  await run("Table bills private", async () => {
    const { r } = await probe("/tables/sessions/1/bill");
    return res("Table bills private", r.status !== 200, r.status !== 200 ? "Can't read a bill by its number" : "Any bill can be read!",
      "Tell Claude straight away");
  });
  await run("Orders private", async () => {
    const { r } = await probe("/orders/1", { headers: { "X-Guest-Phone": "07700900000" } });
    return res("Orders private", r.status !== 200, r.status !== 200 ? "A phone number doesn't open an order" : "An order opened by phone number!",
      "Tell Claude straight away");
  });
  await run("Customer list private", async () => {
    const { r } = await probe("/admin/staff");
    return res("Customer list private", locked(r.status), locked(r.status) ? "Staff and customer details refused" : "Details visible!",
      "Tell Claude straight away");
  });
  await run("Driver location private", async () => {
    const ok = await socketLocked("/ws/orders/1");
    return res("Driver location private", ok, ok ? "Can't follow a driver without the order's link" : "Anyone can follow the driver!",
      "Tell Claude straight away");
  });
  await run("Kitchen feed private", async () => {
    const ok = await socketLocked("/ws/kitchen?token=nope");
    return res("Kitchen feed private", ok, ok ? "Live orders need a staff login" : "Anyone can watch live orders!", "Tell Claude straight away");
  });
  await run("Protective headers", async () => {
    const { r } = await probe("/menu");
    const nosniff = r.headers.get("X-Content-Type-Options") === "nosniff";
    const frame = r.headers.get("X-Frame-Options") === "DENY";
    const ok = nosniff && frame;
    return res("Protective headers", ok, ok ? "No hiding the site in other pages, no file-type tricks" : "Some protective headers are missing",
      "Restart the server with the latest code");
  });
  await run("Customer website up", async () => {
    const t0 = performance.now();
    await fetch(customerSite(), { mode: "no-cors", cache: "no-store" });
    return res("Customer website up", "ok", `Answered in ${Math.round(performance.now() - t0)} ms`);
  }, "The customer website is down: run  bash .devcontainer/start.sh");
  await run("This connection", async () => {
    const https = base().startsWith("https://");
    return res("This connection", https ? "ok" : "warn", https ? "Encrypted (HTTPS)" : "Not encrypted (http)", "Use the https address");
  });
  return out.map((x) => {
    const status = x.status === true ? "ok" : x.status === false ? "fail" : x.status;
    return { ...x, status, fix: status === "ok" ? "" : x.fix };
  });
}

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25].forEach((at) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.15, ctx.currentTime + at);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + at + 0.2);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + at);
      o.stop(ctx.currentTime + at + 0.2);
    });
  } catch { /* no sound */ }
}

export default function Security() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);
  const [filter, setFilter] = useState("all");
  const [history, setHistory] = useState([]);
  const fails = useRef(new Set());
  const title = useRef(document.title);

  const check = useCallback(async () => {
    setBusy(true);
    const [server, live] = await Promise.all([
      api("/dev/monitor").then((d) => ({ d }), (e) => ({ e })),
      browserTests(),
    ]);
    const checks = [...live, ...(server.d?.checks || [])];
    if (server.e) {
      setError(server.e.message);
      checks.push({ group: "Server checks", name: "Server checks", status: "fail", detail: server.e.message, fix: "Is the server running? Are you logged in as the owner?" });
    } else setError(null);
    const summary = { ok: 0, warn: 0, fail: 0 };
    checks.forEach((c) => { summary[c.status] = (summary[c.status] || 0) + 1; });
    const nowFails = new Set(checks.filter((c) => c.status === "fail").map((c) => c.name));
    if ([...nowFails].some((n) => !fails.current.has(n))) beep();
    fails.current = nowFails;
    setData({ checks, summary, events: server.d?.events || [], at: new Date() });
    setHistory((h) => [...h.slice(-39), { at: new Date(), ...summary }]);
    setBusy(false);
    setLeft(EVERY);
  }, []);

  useEffect(() => { check(); }, [check]);
  useEffect(() => {
    if (paused) return undefined;
    const t = setInterval(() => setLeft((l) => (l <= 1 ? 0 : l - 1)), 1000);
    return () => clearInterval(t);
  }, [paused]);
  useEffect(() => { if (left === 0 && data && !busy && !paused) check(); }, [left]); // eslint-disable-line react-hooks/exhaustive-deps

  // Flash the tab title while something is red.
  useEffect(() => {
    const original = title.current;
    if (!data?.summary.fail) { document.title = original; return undefined; }
    let on = false;
    const t = setInterval(() => { on = !on; document.title = on ? `⚠ ${data.summary.fail} problem${data.summary.fail > 1 ? "s" : ""}` : original; }, 1000);
    return () => { clearInterval(t); document.title = original; };
  }, [data?.summary.fail]);

  const s = data?.summary || { ok: 0, warn: 0, fail: 0 };
  const total = s.ok + s.warn + s.fail;
  const score = total ? Math.round(((s.ok + s.warn * 0.5) / total) * 100) : 0;
  const mood = !data ? "run" : s.fail ? "fail" : s.warn ? "warn" : "ok";
  const headline = !data ? "Checking everything…" : s.fail ? `${s.fail} problem${s.fail > 1 ? "s" : ""} need you now`
    : s.warn ? `Safe · ${s.warn} thing${s.warn > 1 ? "s" : ""} to improve` : "All safe";
  const groups = [];
  (data?.checks || []).filter((c) => filter === "all" || c.status !== "ok").forEach((c) => {
    let g = groups.find((x) => x.name === c.group);
    if (!g) groups.push((g = { name: c.group, items: [] }));
    g.items.push(c);
  });
  groups.forEach((g) => g.items.sort((a, b) => ({ fail: 0, warn: 1, ok: 2 }[a.status] - { fail: 0, warn: 1, ok: 2 }[b.status])));
  const ring = 2 * Math.PI * 26;

  return (
    <>
      <PageHead title="Security monitor" sub={`Checks ${total || "every"} points every ${EVERY} seconds: locks, logins, attacks, server health and orders. Keep this tab open.`}>
        <button className="btn ghost" onClick={() => setPaused((p) => !p)}>{paused ? "▶ Resume" : "⏸ Pause"}</button>
        <button className="btn primary" onClick={check} disabled={busy}>{busy ? "Checking…" : "Check now"}</button>
      </PageHead>

      <section className={`mon-hero mood-${mood}`} aria-live="polite">
        <div className="mon-shield" aria-hidden="true">{mood === "fail" ? "⚠" : mood === "run" ? "…" : "🛡"}</div>
        <div className="mon-head">
          <h2>{headline}</h2>
          <p>{data ? <>Last check {data.at.toLocaleTimeString()} · <b>{s.ok}</b> passed · <b>{s.warn}</b> to improve · <b>{s.fail}</b> problems</> : "Running the first check…"}</p>
          <div className="mon-history" title="Last 20 minutes of checks">
            {history.map((h, i) => <i key={i} className={h.fail ? "fail" : h.warn ? "warn" : "ok"} title={`${h.at.toLocaleTimeString()}: ${h.fail} problems, ${h.warn} to improve`} />)}
          </div>
        </div>
        <div className="mon-score">
          <svg viewBox="0 0 60 60" width="84" height="84" aria-hidden="true">
            <circle cx="30" cy="30" r="26" className="track" />
            <circle cx="30" cy="30" r="26" className="bar" strokeDasharray={ring} strokeDashoffset={ring * (1 - (paused ? 1 : left / EVERY))} />
          </svg>
          <div className="mon-score-text"><b>{score}</b><span>{paused ? "paused" : busy ? "…" : `${left}s`}</span></div>
        </div>
      </section>

      <div className="mon-filter">
        <button className={`btn small ${filter === "all" ? "primary" : "ghost"}`} onClick={() => setFilter("all")}>All {total}</button>
        <button className={`btn small ${filter === "issues" ? "primary" : "ghost"}`} onClick={() => setFilter("issues")}>Only issues {s.warn + s.fail}</button>
        {error && <span className="error small">Server checks failed: {error}</span>}
      </div>

      <div className="mon-grid">
        {groups.map((g) => {
          const bad = g.items.filter((c) => c.status === "fail").length;
          const warn = g.items.filter((c) => c.status === "warn").length;
          return (
            <section key={g.name} className="card mon-group">
              <div className="card-head">
                <h3>{g.name}</h3>
                <span className={`mon-pill ${bad ? "fail" : warn ? "warn" : "ok"}`}>{bad ? `${bad} problem${bad > 1 ? "s" : ""}` : warn ? `${warn} to improve` : "All good"}</span>
              </div>
              <ul className="mon-list">
                {g.items.map((c) => (
                  <li key={c.name} className={`mon-item ${c.status}`}>
                    <span className="mon-dot" aria-label={c.status}>{ICON[c.status]}</span>
                    <div>
                      <b>{c.name}</b>
                      <p className="muted small">{c.detail}</p>
                      {c.fix && <p className="mon-fix small">→ {c.fix}</p>}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>

      <section className="card">
        <div className="card-head"><h3>Security events (last hour)</h3><span className="muted small">wrong passwords and blocked floods, newest first</span></div>
        {data?.events?.length ? (
          <table className="table mon-events">
            <thead><tr><th>Time</th><th>What</th><th>Who / from</th></tr></thead>
            <tbody>
              {data.events.map((e, i) => (
                <tr key={i}><td>{new Date(e.at).toLocaleTimeString()}</td><td>{WORD[e.kind] || e.kind}</td><td className="muted">{e.who}</td></tr>
              ))}
            </tbody>
          </table>
        ) : <p className="muted">Nothing suspicious in the last hour.</p>}
      </section>
    </>
  );
}
