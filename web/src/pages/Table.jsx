// Dine-in: the QR code on each table opens /t/<token>. Guests order from their phone,
// rounds go straight to the kitchen, and the bill is paid at the end of the meal.
import { useEffect, useRef, useState } from "react";
import { api, myOrderTokens, orderHeaders, STRIPE_PK } from "../api.js";
import { confetti, receiptThanks } from "../fx.js";
import { loadStripe, PayStep } from "./Checkout.jsx";
import { money, whenOpen } from "../format.js";
import { Link, native, navigate, openNow, useApp } from "../state.jsx";
import { MenuSection } from "./Home.jsx";
import { AllergyQuestion, allergyAnswered } from "../components.jsx";

export function TableMenu({ token }) {
  const { table, setTable, count, setCartOpen, restaurant } = useApp();
  const kitchenClosed = restaurant && (typeof restaurant.open_now === "boolean" ? !restaurant.open_now : openNow(restaurant) === false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (table?.token === token) return undefined;
    let live = true; // left the page before the answer came: don't switch table mode on
    api(`/tables/qr/${encodeURIComponent(token)}`)
      .then((t) => live && setTable({ token, number: t.table_number }))
      .catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [token, table, setTable]);

  if (error) return <div className="page narrow"><h1>Table ordering</h1><p className="error">{error}</p></div>;
  if (!table) return <div className="page narrow"><p className="muted">Finding your table…</p></div>;

  return (
    <>
      <section className="table-hero">
        <img src="/logo.jpg" alt="" width="64" height="64" />
        <div>
          <p className="eyebrow">Welcome to Pure Vegi</p>
          <h1>Table {table.number}</h1>
          <p className="muted">Order from your phone. Food comes to your table and you pay at the end.</p>
        </div>
      </section>
      {kitchenClosed && (
        <div className="closed-wrap"><div className="closed-banner" role="status"><span className="closed-moon" aria-hidden="true">🌙</span>
          <div><b>The kitchen is closed right now{restaurant.next_open ? `. We open ${whenOpen(restaurant.next_open)}` : ""}.</b>
            <p>Table orders start again when we open. Have a look at the menu in the meantime.</p></div></div></div>
      )}
      <TableBill token={token} number={table.number} />
      <MenuSection heading="What would you like?" />
      <p className="center small"><button className="linklike" onClick={() => { setTable(null); navigate("/"); }}>Not at the restaurant? Order for delivery or collection</button></p>
      {count > 0 && <button className="float-cart" onClick={() => setCartOpen(true)}>View order · {count} item{count > 1 ? "s" : ""}</button>}
    </>
  );
}

export function TableCheckout() {
  const { cart, subtotal, table, clear } = useApp();
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [allergy, setAllergy] = useState(null);
  const [allergyDetails, setAllergyDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [placed, setPlaced] = useState(null); // {order, how: "online" | "till"}

  if (placed?.how === "online") return <PayStep order={placed.order} />;
  if (placed?.how === "till") return <PayAtTill order={placed.order} number={table?.number} />;
  if (placed?.how === "later") return <SentForApproval order={placed.order} table={table} />;

  if (!table) return <div className="page narrow"><p>Scan the QR code on your table to order.</p><Link to="/" className="btn">Go to the menu</Link></div>;
  if (!cart.length) return <div className="page narrow"><p className="muted">Nothing added yet.</p><Link to={`/t/${table.token}`} className="btn primary">Back to the menu</Link></div>;

  async function send(how) {
    if (!allergyAnswered(allergy, allergyDetails)) {
      setError("Please answer the food allergy question first.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const o = await api("/orders", {
        method: "POST",
        body: {
          type: "dine_in", table_token: table.token, customer_name: name.trim(), notes: notes.trim(), pay_later: how === "later",
          allergy, allergy_details: allergy ? allergyDetails.trim() : "",
          push_token: native()?.pushToken || null,
          items: cart.map((l) => ({ menu_item_id: l.itemId, quantity: l.quantity, option_ids: l.optionIds, notes: l.notes || "" })),
        },
      });
      if (o.view_token) myOrderTokens.add(o.id, o.view_token);
      clear();
      setPlaced({ order: o, how });
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <div className="page narrow">
      <p className="eyebrow">Table {table.number}</p>
      <h1>Check your order</h1>
      <section className="panel">
        <ul className="sum-lines">
          {cart.map((l) => <li key={l.key}><span>{l.quantity}× {l.name}{l.optionNames.length ? <small className="muted"> ({l.optionNames.join(", ")})</small> : null}</span><span>{money(l.unit * l.quantity)}</span></li>)}
        </ul>
        <div className="sum-row total"><span>This round</span><span>{money(subtotal)}</span></div>
        <label className="field"><span className="field-label">Your name (optional)</span><input value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="field"><span className="field-label">Note for the kitchen (optional)</span><input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="No onions, extra sauce…" /></label>
        <AllergyQuestion value={allergy} details={allergyDetails} onChange={setAllergy} onDetails={setAllergyDetails} />
        {error && <p className="error" role="alert">{error}</p>}
        <p className="pay-ask"><b>How would you like to pay?</b></p>
        <div className="bill-actions three">
          <button className="btn primary big" onClick={() => send("online")} disabled={busy}>{busy ? "One moment…" : "💳 Pay online now"}</button>
          <button className="btn ghost big" onClick={() => send("till")} disabled={busy}>🧾 Pay at the cashier now</button>
          <button className="btn ghost big" onClick={() => send("later")} disabled={busy}>🍽 Pay at the end of the meal</button>
        </div>
        <p className="muted small center">Paying now: your food goes straight to the kitchen. Paying at the end: our staff confirm your order
          first, you can keep adding more, and you pay for everything when you're done.</p>
      </section>
    </div>
  );
}

// The bill at the end of the meal: pay from the phone, or tell staff you'll pay at the till.
function TableBill({ token, number }) {
  const [bill, setBill] = useState(null);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({}); // {paying, done, till, error, stripe}
  const mount = useRef(null);
  const stripeRef = useRef(null);
  const t = encodeURIComponent(token);

  const seen = useRef(null); // order ids already on the bill, to spot ones staff add from the till
  const [added, setAdded] = useState(null);
  const load = () => api(`/tables/qr/${t}/bill`, { quiet: true }).then((b) => {
    const ids = new Set(b.orders.map((o) => o.id));
    if (seen.current) {
      const fresh = b.orders.filter((o) => !seen.current.has(o.id) && o.channel === "till");
      if (fresh.length) setAdded(fresh.flatMap((o) => o.items.map((it) => `${it.quantity}× ${it.name}`)).join(", "));
    }
    seen.current = ids;
    setBill(b);
  }).catch(() => setBill(null));
  useEffect(() => { load(); const i = setInterval(load, 10000); return () => clearInterval(i); }, [t]); // eslint-disable-line react-hooks/exhaustive-deps

  // Mount Stripe's card form after React has drawn its box (mounting earlier finds no box and Stripe shows nothing).
  useEffect(() => {
    const s = stripeRef.current;
    if (!state.stripe || !s || s.mounted || !mount.current) return;
    s.elements.create("payment").mount(mount.current);
    s.mounted = true;
  }, [state.stripe]);

  if (state.done) {
    return (
      <section className="panel table-bill done" role="status">
        <h2>Thank you! Your bill is paid.</h2>
        <p className="muted">Enjoy the rest of your evening at Pure Vegi.</p>
      </section>
    );
  }
  if (!bill || !bill.orders?.length) return null;

  async function payOnline() {
    setState({ paying: true });
    try {
      const p = await api(`/tables/qr/${t}/pay`, { method: "POST" });
      if (p.dev_mode) {
        await api(`/tables/qr/${t}/test-pay`, { method: "POST" });
        receiptThanks("Thank you!", "Your bill is paid. See you again soon").then(() => confetti());
        setState({ done: true });
        return;
      }
      if (!STRIPE_PK) throw new Error("Card payments aren't set up yet. Please pay at the till.");
      const Stripe = await loadStripe();
      const stripe = Stripe(STRIPE_PK);
      const elements = stripe.elements({ clientSecret: p.client_secret, appearance: { theme: "stripe", variables: { colorPrimary: "#023E32" } } });
      stripeRef.current = { stripe, elements };
      setState({ stripe: true }); // the card form is mounted once its box is on the page (below)
    } catch (e) {
      setState({ error: e.message });
    }
  }

  async function confirmCard() {
    setState((x) => ({ ...x, paying: true }));
    const { stripe, elements } = stripeRef.current;
    const { error } = await stripe.confirmPayment({ elements, confirmParams: { return_url: `${window.location.origin}/t/${t}` }, redirect: "if_required" });
    if (error) setState((x) => ({ ...x, paying: false, error: error.message }));
    else { receiptThanks("Thank you!", "Your bill is paid. See you again soon").then(() => confetti()); setState({ done: true }); }
  }

  async function payAtTill() {
    try {
      setBill(await api(`/tables/qr/${t}/pay-at-till`, { method: "POST" }));
      setState({ till: true });
    } catch (e) {
      setState({ error: e.message });
    }
  }

  return (
    <section className="panel table-bill">
      {added && (
        <div className="bill-added" role="status">
          🧾 <span><b>Added to your bill by our staff:</b> {added}</span>
          <button onClick={() => setAdded(null)} aria-label="OK">×</button>
        </div>
      )}
      <button className="bill-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span><b>Your bill</b> · table {number}</span>
        <span className="bill-total">{money(bill.due_pence)} <span aria-hidden="true">{open ? "▴" : "▾"}</span></span>
      </button>
      {open && (
        <ul className="sum-lines">
          {bill.orders.flatMap((o) => o.items.map((it, i) => {
            const waiting = o.bill_later && o.status === "pending_payment";
            return (
              <li key={`${o.id}-${i}`} className={waiting ? "bill-waiting" : ""}>
                <span>{it.quantity}× {it.name}{it.options.length ? <small className="muted"> ({it.options.map((x) => x.name).join(", ")})</small> : null}
                  {waiting && <small className="bill-tag">⏳ waiting for staff to confirm</small>}
                  {!waiting && o.channel === "till" && <small className="bill-tag staff">added by staff</small>}
                  {o.paid_at && <small className="bill-tag paid">paid</small>}</span>
                <span>{money(it.unit_price_pence * it.quantity)}</span>
              </li>
            );
          }))}
          {bill.deposit_pence > 0 && <li><span>Deposit paid</span><span>−{money(bill.deposit_pence)}</span></li>}
        </ul>
      )}
      {bill.waiting_approval > 0 && <p className="notice">⏳ {bill.waiting_approval} order{bill.waiting_approval > 1 ? "s are" : " is"} waiting for our staff to confirm. It goes to the kitchen as soon as they do.</p>}
      {bill.due_pence <= 0 ? null : bill.pay_at_till || state.till ? (
        <p className="notice">Please pay at the till, by card or cash. Our staff know table {number} is ready to pay.</p>
      ) : state.stripe ? (
        <>
          <div ref={mount} className="stripe-mount" />
          <button className="btn primary wide big" onClick={confirmCard} disabled={state.paying}>{state.paying ? "Paying…" : `Pay ${money(bill.due_pence)}`}</button>
        </>
      ) : (
        <div className="bill-actions">
          <button className="btn primary big" onClick={payOnline} disabled={state.paying}>{state.paying ? "One moment…" : "Pay online now"}</button>
          <button className="btn ghost big" onClick={payAtTill}>Pay at the till</button>
        </div>
      )}
      {state.error && <p className="error" role="alert">{state.error}</p>}
    </section>
  );
}

// "Pay at the cashier": a 4-digit code and its QR to show at the till. Once the cashier takes card or
// cash, the order goes to the kitchen and this page moves on to tracking it.
function PayAtTill({ order, number }) {
  const [status, setStatus] = useState(order.status);
  useEffect(() => {
    const t = setInterval(() => {
      api(`/orders/${order.id}`, { headers: orderHeaders(order.id), quiet: true }).then((o) => {
        setStatus(o.status);
        if (o.status !== "pending_payment") {
          clearInterval(t);
          try { sessionStorage.setItem("pv_celebrate", String(order.id)); } catch { /* ignore */ }
          setTimeout(() => navigate(`/order/${order.id}`), 300);
        }
      }).catch(() => {});
    }, 4000);
    return () => clearInterval(t);
  }, [order.id]);
  const code = order.pay_code;
  return (
    <div className="page narrow pay-code-page">
      <p className="eyebrow">Table {number} · Order #{order.id}</p>
      <h1>{status === "pending_payment" ? "Pay at the cashier" : "Paid, thank you!"}</h1>
      <p className="lede">Show this code at the till and pay <b>{money(order.total_pence)}</b> by card or cash.</p>
      <div className="pay-code-card">
        <img src={`https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=8&data=${encodeURIComponent(code)}`} alt={`QR code for pay code ${code}`} width="240" height="240" />
        <div className="pay-code" aria-label={`Pay code ${code.split("").join(" ")}`}>{code}</div>
      </div>
      <p className="muted">{status === "pending_payment" ? "Waiting for payment… your order goes to the kitchen as soon as it's paid." : "Your order is on its way to the kitchen."}</p>
    </div>
  );
}

// "Pay at the end": the order waits for a member of staff to confirm it, then goes to the kitchen.
function SentForApproval({ order, table }) {
  const [status, setStatus] = useState(order.status);
  useEffect(() => {
    const t = setInterval(() => {
      api(`/orders/${order.id}`, { headers: orderHeaders(order.id), quiet: true }).then((o) => setStatus(o.status)).catch(() => {});
    }, 5000);
    return () => clearInterval(t);
  }, [order.id]);
  const ok = status !== "pending_payment" && status !== "cancelled";
  return (
    <div className="page narrow pay-code-page">
      <p className="eyebrow">Table {table?.number} · Order #{order.id}</p>
      <h1>{status === "cancelled" ? "Order not accepted" : ok ? "Confirmed: it's in the kitchen! 🎉" : "Sent! Waiting for our staff"}</h1>
      <p className="lede">
        {status === "cancelled" ? "Please ask a member of staff." : ok ? "You can keep ordering. You'll pay for everything at the end of your meal."
          : "A member of staff will confirm your order in a moment, then it goes straight to the kitchen. You pay at the end."}
      </p>
      {table && <Link to={`/t/${table.token}`} className="btn primary big">Back to the menu and my bill</Link>}
      {ok && <p><Link to={`/order/${order.id}`}>Follow this order</Link></p>}
    </div>
  );
}
