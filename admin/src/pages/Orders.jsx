import { Fragment, useEffect, useState } from "react";
import { api } from "../api.js";
import { clock, dayAndTime, money, STATUS_LABEL, TYPE_LABEL } from "../format.js";
import { ReceiptModal } from "../receipt.jsx";
import { Loading, PageHead, useLoad } from "../ui.jsx";

const FILTERS = ["", "pending_payment", "placed", "accepted", "preparing", "ready", "out_for_delivery", "delivered", "collected", "served", "rejected", "cancelled"];

export default function Orders() {
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [unlocked, setUnlocked] = useState(false); // amounts show only while the takings are unlocked
  const hidden = <span className="muted" title="Unlock with your password above">£ ••••</span>;
  const state = useLoad(() => api("/admin/orders", { query: { status: status || undefined, limit: 200 } }), [status]);

  return (
    <>
      <PageHead title="Orders" sub="Newest first. Tap an order for its items and timeline.">
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
          {FILTERS.map((f) => <option key={f} value={f}>{f ? STATUS_LABEL[f] : "All orders"}</option>)}
        </select>
        <button className="btn ghost" onClick={state.reload}>Refresh</button>
      </PageHead>
      <Takings onUnlock={setUnlocked} />
      <Loading state={state}>
        {(orders) =>
          orders.length === 0 ? <p className="muted">No orders yet.</p> : (
            <table className="table card">
              <thead><tr><th>#</th><th>Placed</th><th>Type</th><th>Customer</th><th>When</th><th>Status</th><th>Paid</th><th className="num">Total{unlocked ? "" : " 🔒"}</th></tr></thead>
              <tbody>
                {orders.map((o) => (
                  <Fragment key={o.id}>
                    <tr className="click" onClick={() => setOpen(open === o.id ? null : o.id)}>
                      <td>{o.id}</td>
                      <td>{dayAndTime(o.created_at)}</td>
                      <td>{o.channel === "till" ? (o.service === "delivery" ? "📞 Phone delivery" : o.service === "collection" ? "📞 Phone collection" : `Till · ${o.service === "eat_in" ? "eat in" : "takeaway"}`) : TYPE_LABEL[o.type]}</td>
                      <td>{o.customer_name || (o.table_number ? `Table ${o.table_number}` : "Guest")}</td>
                      <td>{o.slot_start ? `${clock(o.slot_start)}–${clock(o.slot_end)}` : clock(o.arrive_by || o.ready_at)}</td>
                      <td><span className={`badge s-${o.status}`}>{STATUS_LABEL[o.status]}</span></td>
                      <td>{o.paid_at ? (o.payment_method || "online") : "—"}</td>
                      <td className="num">{unlocked ? money(o.total_pence) : hidden}</td>
                    </tr>
                    {open === o.id && (
                      <tr className="detail">
                        <td colSpan="8">
                          <div className="grid2">
                            <div>
                              <h3>Items</h3>
                              <ul>{o.items.map((it, i) => <li key={i}>{it.quantity}× {it.name}{unlocked ? ` — ${money(it.unit_price_pence * it.quantity)}` : ""}</li>)}</ul>
                              {unlocked && (
                                <p className="muted">
                                  Subtotal {money(o.subtotal_pence)} · Delivery {money(o.delivery_fee_pence)} · Discount −{money(o.discount_pence)} · Tip {money(o.tip_pence)}
                                </p>
                              )}
                              {o.notes && <p className={o.notes.startsWith("ALLERGY:") ? "allergy-alert" : "muted"}>Order note: {o.notes}</p>}
                              {o.address && <p>Deliver to: {o.address.line1}, {o.address.postcode}{o.address.notes ? ` (${o.address.notes})` : ""}</p>}
                              {o.paid_at && unlocked && <button className="btn ghost small" onClick={() => setReceipt(o)}>🧾 Receipt (print or email)</button>}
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
      {receipt && <ReceiptModal order={receipt} onClose={() => setReceipt(null)} />}
    </>
  );
}

// Takings and the end-of-day report stay hidden. Showing them needs the owner's or manager's own password, every
// time; they hide again by themselves after 3 minutes (or when you leave the page).
const SHOW_FOR = 180;
const todayLocal = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());

function Takings({ onUnlock }) {
  const [rep, setRep] = useState(null);
  useEffect(() => { onUnlock(!!rep); }, [rep, onUnlock]);
  const [asking, setAsking] = useState(false);
  const [pw, setPw] = useState("");
  const [day, setDay] = useState(todayLocal());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(0);
  const [counted, setCounted] = useState("");

  useEffect(() => {
    if (!rep) return undefined;
    setLeft(SHOW_FOR);
    const t = setInterval(() => setLeft((l) => {
      if (l <= 1) { setRep(null); return 0; }
      return l - 1;
    }), 1000);
    const hide = () => document.visibilityState === "hidden" && setRep(null);
    document.addEventListener("visibilitychange", hide);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", hide); };
  }, [rep]);

  async function show(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      setRep(await api("/admin/reports/day", { method: "POST", body: { day, password: pw } }));
      setAsking(false);
      setCounted("");
    } catch (err) {
      setError(err.status === 403 ? "That password isn't right." : err.message);
    } finally {
      setPw("");
      setBusy(false);
    }
  }

  if (rep) {
    const m = rep.methods;
    const cashIn = counted === "" ? null : Math.round(parseFloat(counted) * 100);
    const diff = cashIn === null || Number.isNaN(cashIn) ? null : cashIn - m.cash.total_pence;
    const dayText = new Date(`${rep.day}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    return (
      <section className="takings-wrap day-report" aria-label="End of day report">
        <div className="cards takings">
          {[["card", "💳 Card (till)"], ["cash", "💷 Cash (till)"], ["online", "🌐 Online"]].map(([k, label]) => (
            <div key={k} className="card stat"><span className="muted">{label}</span><b>{money(m[k].total_pence)}</b>
              <span className="muted small">{m[k].orders} sale{m[k].orders === 1 ? "" : "s"}{m[k].tips_pence ? ` · tips ${money(m[k].tips_pence)}` : ""}</span></div>
          ))}
        </div>
        <div className="card report-print">
          <div className="card-head">
            <h2>End of day · {dayText}</h2>
            <span className="b-actions">
              <button className="btn ghost small" onClick={() => window.print()}>🖨 Print</button>
              <button className="btn ghost small" onClick={() => setRep(null)}>Hide</button>
            </span>
          </div>
          <div className="grid2">
            <div>
              <table className="table rep-table"><tbody>
                <tr><td>Orders</td><td className="num"><b>{rep.orders}</b></td></tr>
                <tr><td>Food and drink</td><td className="num">{money(rep.subtotal_pence)}</td></tr>
                <tr><td>Offers given</td><td className="num">−{money(rep.discount_pence)}</td></tr>
                <tr><td>Delivery fees</td><td className="num">{money(rep.delivery_fee_pence)}</td></tr>
                <tr><td>Tips (for staff)</td><td className="num">{money(rep.tips_pence)}</td></tr>
                <tr className="rep-total"><td>Total taken</td><td className="num">{money(rep.total_pence)}</td></tr>
                <tr><td>Average order</td><td className="num">{money(rep.average_pence)}</td></tr>
                <tr><td>Refunded / cancelled</td><td className="num">{rep.refunded.orders} · {money(rep.refunded.total_pence)}</td></tr>
                {rep.first_sale && <tr><td>First / last sale</td><td className="num">{rep.first_sale} – {rep.last_sale}</td></tr>}
              </tbody></table>
              <div className="cash-count">
                <h3>Count the cash drawer</h3>
                <p className="muted small">Cash sales today: <b>{money(m.cash.total_pence)}</b> (not counting the float you started with).</p>
                <label className="field"><span className="field-label">Cash counted (minus the float), £</span>
                  <input inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="e.g. 245.50" /></label>
                {diff !== null && (
                  <p className={`cash-diff ${diff === 0 ? "ok" : diff > 0 ? "over" : "short"}`}>
                    {diff === 0 ? "✅ Cash matches exactly" : diff > 0 ? `Over by ${money(diff)}` : `Short by ${money(-diff)}`}
                  </p>
                )}
              </div>
            </div>
            <div>
              <h3>By type</h3>
              <table className="table rep-table"><tbody>
                {rep.channels.length === 0 && <tr><td className="muted">No sales</td></tr>}
                {rep.channels.map((ch) => <tr key={ch.name}><td>{ch.name}</td><td className="num">{ch.orders} · {money(ch.total_pence)}</td></tr>)}
              </tbody></table>
              <h3>Best sellers</h3>
              <ol className="rep-top">{rep.top_dishes.map((d) => <li key={d.name}>{d.name} <b>× {d.quantity}</b></li>)}</ol>
            </div>
          </div>
          <p className="muted small">Made by {rep.made_by} · hides itself in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</p>
        </div>
      </section>
    );
  }

  return (
    <section className="card takings-locked">
      <span className="lock" aria-hidden="true">🔒</span>
      <div className="takings-text">
        <b>Takings and end-of-day report are hidden</b>
        <span className="muted small">Card, cash, online and tips totals need your password.</span>
      </div>
      {asking ? (
        <form className="takings-form" onSubmit={show}>
          <input type="date" value={day} max={todayLocal()} onChange={(e) => setDay(e.target.value)} aria-label="Which day" />
          <input type="password" autoFocus required autoComplete="current-password" placeholder="Your password" value={pw}
            onChange={(e) => setPw(e.target.value)} aria-label="Your password" />
          <button className="btn primary" disabled={busy}>{busy ? "Checking…" : "Show"}</button>
          <button type="button" className="btn ghost" onClick={() => { setAsking(false); setError(""); setPw(""); }}>Cancel</button>
          {error && <span className="error small">{error}</span>}
        </form>
      ) : <button className="btn ghost" onClick={() => setAsking(true)}>Show takings and end of day</button>}
    </section>
  );
}
