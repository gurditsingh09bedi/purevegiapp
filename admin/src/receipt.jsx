// Receipts: print (80 mm till printer or any printer) or email. Shared by the Till and Orders pages.
import { useEffect, useState } from "react";
import { api } from "./api.js";
import { money } from "./format.js";
import { attempt } from "./ui.jsx";

let restaurantCache = null;
function useRestaurant() {
  const [r, setR] = useState(restaurantCache);
  useEffect(() => {
    if (!restaurantCache) api("/restaurant").then((x) => { restaurantCache = x; setR(x); }).catch(() => {});
  }, []);
  return r;
}

const PAY = { card: "Card", cash: "Cash", online: "Card (online)" };

export function ReceiptPaper({ order, restaurant }) {
  const r = restaurant || {};
  const l = r.legal || {};
  const when = new Date(order.paid_at || order.created_at);
  return (
    <div className="receipt-paper">
      <div className="rc-head">
        <b>{r.name || "Pure Vegi"}</b>
        {l.legal_name && l.legal_name !== r.name && <span>{l.legal_name}</span>}
        <span>{r.address}</span>
        <span>{r.phone}</span>
        {l.vat_number && <span>VAT no. {l.vat_number}</span>}
      </div>
      <div className="rc-meta">
        <span>Order #{order.id}{order.table_number ? ` · Table ${order.table_number}` : ""}</span>
        <span>{when.toLocaleDateString("en-GB")} {when.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</span>
      </div>
      <table className="rc-items">
        <tbody>
          {order.items.map((it, i) => (
            <tr key={i}>
              <td>
                {it.quantity} × {it.name}
                {it.options?.length > 0 && <small>{it.options.map((o) => o.name).join(", ")}</small>}
                {it.notes && <small>Note: {it.notes}</small>}
              </td>
              <td className="num">{money(it.unit_price_pence * it.quantity)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="rc-sums">
        <div><span>Subtotal</span><span>{money(order.subtotal_pence)}</span></div>
        {order.discount_pence > 0 && <div><span>Offer</span><span>−{money(order.discount_pence)}</span></div>}
        {order.delivery_fee_pence > 0 && <div><span>Delivery</span><span>{money(order.delivery_fee_pence)}</span></div>}
        {order.tip_pence > 0 && <div><span>Tip</span><span>{money(order.tip_pence)}</span></div>}
        <div className="rc-total"><span>TOTAL</span><span>{money(order.total_pence)}</span></div>
        <div><span>Paid by</span><span>{order.paid_at ? PAY[order.payment_method] || "Card" : "Not paid"}</span></div>
      </div>
      {l.vat_number && <p className="rc-small">Prices include VAT where it applies.</p>}
      <p className="rc-thanks">Thank you for choosing Pure Vegi!</p>
    </div>
  );
}

// A pop-up after a sale (or from Orders): print it, or email it to the customer.
export function ReceiptModal({ order, onClose, title = "Receipt" }) {
  const restaurant = useRestaurant();
  const [email, setEmail] = useState("");
  async function send(e) {
    e.preventDefault();
    const ok = await attempt(() => api(`/orders/${order.id}/receipt`, { method: "POST", body: { email: email.trim() } }), `Receipt emailed to ${email.trim()}`);
    if (ok) setEmail("");
  }
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal receipt-modal" onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        <div className="receipt-print"><ReceiptPaper order={order} restaurant={restaurant} /></div>
        <form className="row-form receipt-email" onSubmit={send}>
          <input type="email" required placeholder="Customer's email for a receipt" value={email} onChange={(e) => setEmail(e.target.value)} />
          <button className="btn">Email it</button>
        </form>
        <div className="modal-actions">
          <button className="btn ghost" onClick={onClose}>Done</button>
          <button className="btn primary" onClick={() => window.print()}>🖨 Print receipt</button>
        </div>
      </div>
    </div>
  );
}
