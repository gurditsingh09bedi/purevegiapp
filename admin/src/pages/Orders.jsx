import { Fragment, useEffect, useState } from "react";
import { api } from "../api.js";
import { clock, dayAndTime, money, STATUS_LABEL, TYPE_LABEL } from "../format.js";
import { Loading, PageHead, useLoad } from "../ui.jsx";

const FILTERS = ["", "pending_payment", "placed", "accepted", "preparing", "ready", "out_for_delivery", "delivered", "collected", "served", "rejected", "cancelled"];

export default function Orders() {
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState(null);
  const state = useLoad(() => api("/admin/orders", { query: { status: status || undefined, limit: 200 } }), [status]);

  return (
    <>
      <PageHead title="Orders" sub="Newest first. Tap an order for its items and timeline.">
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
          {FILTERS.map((f) => <option key={f} value={f}>{f ? STATUS_LABEL[f] : "All orders"}</option>)}
        </select>
        <button className="btn ghost" onClick={state.reload}>Refresh</button>
      </PageHead>
      <Takings />
      <Loading state={state}>
        {(orders) =>
          orders.length === 0 ? <p className="muted">No orders yet.</p> : (
            <table className="table card">
              <thead><tr><th>#</th><th>Placed</th><th>Type</th><th>Customer</th><th>When</th><th>Status</th><th>Paid</th><th className="num">Total</th></tr></thead>
              <tbody>
                {orders.map((o) => (
                  <Fragment key={o.id}>
                    <tr className="click" onClick={() => setOpen(open === o.id ? null : o.id)}>
                      <td>{o.id}</td>
                      <td>{dayAndTime(o.created_at)}</td>
                      <td>{o.channel === "till" ? `Till · ${o.service === "eat_in" ? "eat in" : "takeaway"}` : TYPE_LABEL[o.type]}</td>
                      <td>{o.customer_name || (o.table_number ? `Table ${o.table_number}` : "Guest")}</td>
                      <td>{o.slot_start ? `${clock(o.slot_start)}–${clock(o.slot_end)}` : clock(o.arrive_by || o.ready_at)}</td>
                      <td><span className={`badge s-${o.status}`}>{STATUS_LABEL[o.status]}</span></td>
                      <td>{o.paid_at ? (o.payment_method || "online") : "—"}</td>
                      <td className="num">{money(o.total_pence)}</td>
                    </tr>
                    {open === o.id && (
                      <tr className="detail">
                        <td colSpan="8">
                          <div className="grid2">
                            <div>
                              <h3>Items</h3>
                              <ul>{o.items.map((it, i) => <li key={i}>{it.quantity}× {it.name} — {money(it.unit_price_pence * it.quantity)}</li>)}</ul>
                              <p className="muted">
                                Subtotal {money(o.subtotal_pence)} · Delivery {money(o.delivery_fee_pence)} · Discount −{money(o.discount_pence)} · Tip {money(o.tip_pence)}
                              </p>
                              {o.address && <p>Deliver to: {o.address.line1}, {o.address.postcode}{o.address.notes ? ` (${o.address.notes})` : ""}</p>}
                            </div>
                            <div>
                              <h3>Timeline</h3>
                              <ol>{o.events.map((ev, i) => <li key={i}>{clock(ev.at)} · {STATUS_LABEL[ev.status]}{ev.note ? ` (${ev.note})` : ""}</li>)}</ol>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          )
        }
      </Loading>
    </>
  );
}

// Today's takings stay hidden. Showing them needs the owner's or manager's own password, every time, and they
// hide again by themselves after 60 seconds (or when you leave the page).
const SHOW_FOR = 60;

function Takings() {
  const [rows, setRows] = useState(null);
  const [asking, setAsking] = useState(false);
  const [pw, setPw] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(0);

  useEffect(() => {
    if (!rows) return undefined;
    setLeft(SHOW_FOR);
    const t = setInterval(() => setLeft((l) => {
      if (l <= 1) { setRows(null); return 0; }
      return l - 1;
    }), 1000);
    const hide = () => document.visibilityState === "hidden" && setRows(null);
    document.addEventListener("visibilitychange", hide);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", hide); };
  }, [rows]);

  async function show(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const end = new Date(start.getTime() + 86400000);
    try {
      const r = await api("/admin/reports/payments", { method: "POST", body: { start: start.toISOString(), end: end.toISOString(), password: pw } });
      setRows(r);
      setAsking(false);
    } catch (err) {
      setError(err.status === 403 ? "That password isn't right." : err.message);
    } finally {
      setPw("");
      setBusy(false);
    }
  }

  if (rows) {
    const by = Object.fromEntries(rows.map((r) => [r.method, r]));
    return (
      <section className="takings-wrap" aria-label="Today's takings">
        <div className="cards takings">
          {[["card", "💳 Card (till)"], ["cash", "💷 Cash (till)"], ["online", "🌐 Online"]].map(([k, label]) => (
            <div key={k} className="card stat"><span className="muted">{label}</span><b>{money(by[k]?.total_pence || 0)}</b><span className="muted small">{by[k]?.orders || 0} sales today</span></div>
          ))}
        </div>
        <p className="muted small takings-hide">Hiding again in {left}s · <button className="link-btn" onClick={() => setRows(null)}>Hide now</button></p>
      </section>
    );
  }

  return (
    <section className="card takings-locked">
      <span className="lock" aria-hidden="true">🔒</span>
      <div className="takings-text">
        <b>Today's takings are hidden</b>
        <span className="muted small">Card, cash and online totals need your password.</span>
      </div>
      {asking ? (
        <form className="takings-form" onSubmit={show}>
          <input type="password" autoFocus required autoComplete="current-password" placeholder="Your password" value={pw}
            onChange={(e) => setPw(e.target.value)} aria-label="Your password" />
          <button className="btn primary" disabled={busy}>{busy ? "Checking…" : "Show"}</button>
          <button type="button" className="btn ghost" onClick={() => { setAsking(false); setError(""); setPw(""); }}>Cancel</button>
          {error && <span className="error small">{error}</span>}
        </form>
      ) : <button className="btn ghost" onClick={() => setAsking(true)}>Show takings</button>}
    </section>
  );
}
