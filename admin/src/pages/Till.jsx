// Front-counter till: build the order, take the money on the card machine or in cash,
// then complete the sale. It goes straight to the kitchen screen, already paid.
// Tables that are ready to pay (from their phone: "Pay at the till") are listed too.
import { useEffect, useMemo, useState } from "react";
import { api, kitchenSocket, lookupPostcode, photoUrl } from "../api.js";
import { money } from "../format.js";
import { ReceiptModal } from "../receipt.jsx";
import { attempt, toast, useLoad } from "../ui.jsx";


export default function Till() {
  const menu = useLoad(() => api("/menu"));
  const [cat, setCat] = useState(null);
  const [lines, setLines] = useState([]); // {key, item, options, quantity}
  const [service, setService] = useState("takeaway");
  const [name, setName] = useState("");
  const [drop, setDrop] = useState(null); // phone orders: {phone, line1, line2, postcode, notes, lat, lng, fee, miles}
  const [panel, setPanel] = useState(null); // "customer" | "code" | "tables": pop-ups so the till fits one screen
  const [note, setNote] = useState("");
  const [allergy, setAllergy] = useState(null); // "Any food allergy?" null = not asked yet
  const [allergyDetails, setAllergyDetails] = useState("");
  const allergyOk = allergy === false || (allergy === true && allergyDetails.trim().length > 1);
  const [picking, setPicking] = useState(null); // item being customised
  const [paying, setPaying] = useState(null); // "card" | "cash"
  const tables = useLoad(() => api("/till/tables"));
  const waiting = useLoad(() => api("/till/waiting"));
  const approvals = useLoad(() => api("/till/approvals"));
  const tableList = useLoad(() => api("/till/table-list"));
  const [tableId, setTableId] = useState(""); // eat in at this table: the order joins the table's bill
  const [noteFor, setNoteFor] = useState(null);
  const [receipt, setReceipt] = useState(null); // the sale just completed: print or email a receipt // basket line whose note is being written
  const [code, setCode] = useState("");
  const [codeOrder, setCodeOrder] = useState(null); // a table order found by its pay code
  const [codePaying, setCodePaying] = useState(null); // "card" | "cash"

  useEffect(() => {
    const t = setInterval(() => { tables.reload(); waiting.reload(); approvals.reload(); }, 10000);
    const stop = kitchenSocket(() => { tables.reload(); waiting.reload(); approvals.reload(); });
    return () => { clearInterval(t); stop(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const cats = menu.data || [];
  const current = cats.find((c) => c.id === cat) || cats[0];
  const food = lines.reduce((s, l) => s + l.unit * l.quantity, 0);
  const isDelivery = service === "delivery";
  const deliveryReady = !isDelivery || (drop && drop.fee !== undefined && name.trim() && drop.phone?.trim() && drop.line1?.trim());
  const total = food + (isDelivery && drop?.fee ? drop.fee : 0);

  function add(item, options = [], notes = "") {
    const optionIds = options.map((o) => o.id).sort((a, b) => a - b);
    const key = lineKey(item.id, optionIds, notes);
    const unit = item.price_pence + options.reduce((s, o) => s + o.price_pence, 0);
    setLines((ls) => {
      const found = ls.find((l) => l.key === key);
      if (found) return ls.map((l) => (l.key === key ? { ...l, quantity: l.quantity + 1 } : l));
      return [...ls, { key, item, options, optionIds, unit, quantity: 1, notes }];
    });
  }
  // Change one basket line's kitchen note (e.g. "no onion"); same dish + same note lines are merged.
  function setLineNote(key, notes) {
    setLines((ls) => {
      const line = ls.find((l) => l.key === key);
      if (!line) return ls;
      const nk = lineKey(line.item.id, line.optionIds, notes.trim());
      const rest = ls.filter((l) => l.key !== key);
      const twin = rest.find((l) => l.key === nk);
      if (twin) return rest.map((l) => (l.key === nk ? { ...l, quantity: l.quantity + line.quantity } : l));
      return ls.map((l) => (l.key === key ? { ...l, key: nk, notes: notes.trim() } : l));
    });
    setNoteFor(null);
  }
  const setQty = (key, q) => setLines((ls) => (q <= 0 ? ls.filter((l) => l.key !== key) : ls.map((l) => (l.key === key ? { ...l, quantity: q } : l))));

  function tap(item) {
    if (!item.is_available) return;
    if (item.option_groups.length) setPicking(item);
    else add(item);
  }

  async function approve(o, yes) {
    const ok = await attempt(() => api(`/till/orders/${o.id}/${yes ? "approve" : "decline"}`, { method: "POST" }),
      yes ? `Table ${o.table_number}: order #${o.id} sent to the kitchen (pay at the end)` : `Order #${o.id} declined`);
    if (ok) { approvals.reload(); tables.reload(); }
  }

  async function complete(method, cashGiven) {
    const sale = await attempt(() => api("/till/orders", {
      method: "POST",
      body: {
        items: lines.map((l) => ({ menu_item_id: l.item.id, quantity: l.quantity, option_ids: l.optionIds, notes: l.notes || "" })),
        service, payment_method: method === "tab" ? null : method, customer_name: name.trim(), notes: note.trim(),
        allergy, allergy_details: allergy ? allergyDetails.trim() : "",
        ...(atTable ? { table_id: Number(tableId), pay_later: method === "tab" } : {}),
        cash_given_pence: method === "cash" ? cashGiven : null,
        ...(service === "collection" ? { customer_phone: drop.phone.trim() } : {}),
        ...(isDelivery ? {
          customer_phone: drop.phone.trim(),
          address: { line1: drop.line1.trim(), line2: (drop.line2 || "").trim(), postcode: drop.postcode, lat: drop.lat, lng: drop.lng, notes: (drop.notes || "").trim() },
        } : {}),
      },
    }));
    if (!sale) return;
    if (method === "tab") {
      toast(`Added to table ${sale.table_number}'s bill and sent to the kitchen`);
      tables.reload();
    } else {
      toast(`Sale #${sale.id} complete (${method}) and sent to the kitchen`);
      setReceipt(sale);
    }
    setTableId("");
    setLines([]); setName(""); setNote(""); setPaying(null); setDrop(null); setAllergy(null); setAllergyDetails("");
  }

  // A guest shows their 4-digit code (a QR scanner types it in and presses Enter).
  async function findCode(e) {
    e?.preventDefault();
    const c = code.replace(/\D/g, "").slice(-4);
    if (c.length !== 4) return;
    const o = await attempt(() => api(`/till/pay-code/${c}`));
    if (o) setCodeOrder(o);
    setCode("");
  }

  async function codePaid(method) {
    const o = await attempt(() => api(`/till/pay-code/${codeOrder.pay_code}/paid`, { method: "POST", body: { payment_method: method } }),
      `Table ${codeOrder.table_number} paid by ${method}: order sent to the kitchen`);
    if (o) { setCodeOrder(null); setCodePaying(null); setPanel(null); waiting.reload(); tables.reload(); if (o !== true) setReceipt(o); }
  }

  async function tablePaid(t, method) {
    const ok = await attempt(() => api(`/tables/sessions/${t.table_session_id}/paid`, { method: "POST", body: { payment_method: method } }),
      method === "closed" ? `Table ${t.table_number} is free again` : `Table ${t.table_number} paid by ${method}`);
    if (ok) tables.reload();
  }

  const phoneOrder = service === "delivery" || service === "collection";
  const isCollection = service === "collection";
  const customerReady = !phoneOrder || (name.trim() && drop?.phone?.trim() && (isCollection || deliveryReady));
  const why = !lines.length ? "Tap dishes to add them"
    : !customerReady ? (isDelivery && drop?.line1 && drop?.fee === undefined ? "Check the delivery postcode (Customer details)" : "Add the customer's details")
    : !allergyOk ? (allergy ? "Write which food allergy" : "Ask the customer: any food allergy?")
    : "";
  const atTable = service === "eat_in" && !!tableId;
  const approvalCount = (approvals.data || []).length;
  const waitingCount = (waiting.data || []).length;
  const tablesCount = (tables.data || []).length;
  const asked = (tables.data || []).some((t) => t.pay_at_till);

  return (
    <div className="till till-one">
      <section className="till-menu">
        <nav className="till-cats" aria-label="Menu categories">
          {cats.map((c) => (
            <button key={c.id} className={current?.id === c.id ? "on" : ""} onClick={() => setCat(c.id)}>{c.name}</button>
          ))}
        </nav>
        {menu.loading && !menu.data && <p className="muted">Loading menu…</p>}
        <div className="till-grid">
          {(current?.items || []).map((i) => (
            <button key={i.id} className={`till-item ${i.is_available ? "" : "sold"} ${i.image_url ? "has-photo" : ""}`} onClick={() => tap(i)} disabled={!i.is_available}>
              {i.image_url && <img src={photoUrl(i.image_url)} alt="" loading="lazy" />}
              <b>{i.name}</b>
              <span>{i.is_available ? money(i.price_pence) : "Sold out"}{i.option_groups.length ? " +" : ""}</span>
            </button>
          ))}
        </div>
      </section>

      <aside className="till-side card">
        <div className="till-actions three">
          <button className={`btn ghost ${approvalCount ? "ring pulse" : ""}`} onClick={() => setPanel("approve")}>✋ Approve{approvalCount > 0 && <span className="t-badge hot">{approvalCount}</span>}</button>
          <button className="btn ghost" onClick={() => setPanel("code")}>🔢 Pay code{waitingCount > 0 && <span className="t-badge">{waitingCount}</span>}</button>
          <button className={`btn ghost ${asked ? "ring" : ""}`} onClick={() => setPanel("tables")}>🍽 Tables{tablesCount > 0 && <span className={`t-badge ${asked ? "hot" : ""}`}>{tablesCount}</span>}</button>
        </div>
        <div className="seg seg4" role="radiogroup" aria-label="Order type">
          {[["takeaway", "Takeaway"], ["eat_in", "Eat in"], ["collection", "📞 Collect"], ["delivery", "📞 Delivery"]].map(([k, label]) => (
            <button key={k} role="radio" aria-checked={service === k} className={service === k ? "on" : ""}
              onClick={() => { setService(k); if ((k === "delivery" || k === "collection") && !(drop?.phone)) setPanel("customer"); }}>{label}</button>
          ))}
        </div>
        {service === "eat_in" && (
          <label className="table-pick">
            <span>Table</span>
            <select value={tableId} onChange={(e) => setTableId(e.target.value)} aria-label="Which table">
              <option value="">No table (pay now)</option>
              {(tableList.data || []).map((t) => <option key={t.id} value={t.id}>Table {t.number}</option>)}
            </select>
          </label>
        )}
        {phoneOrder && (
          <button className={`cust-summary ${customerReady ? "ok" : ""}`} onClick={() => setPanel("customer")}>
            {name.trim() && drop?.phone ? (
              <>
                <b>{name} · {drop.phone}</b>
                {isDelivery && <span>{drop.line1 ? `${drop.line1}, ${drop.postcode || ""}` : "No address yet"}{drop.fee !== undefined ? ` · ${drop.miles} mi · ${drop.fee ? money(drop.fee) : "free delivery"}` : " · postcode not checked"}</span>}
                <small>Change</small>
              </>
            ) : <b>➕ Customer details ({isDelivery ? "find by postcode" : "name and phone"})</b>}
          </button>
        )}
        <div className="till-lines-wrap">
          {lines.length === 0 ? <p className="muted">Tap dishes to add them.</p> : (
            <ul className="till-lines">
              {lines.map((l) => (
                <li key={l.key} className={noteFor === l.key ? "writing" : ""}>
                  <div>
                    <b>{l.item.name}</b>
                    {l.options.length > 0 && <div className="muted small">{l.options.map((o) => o.name).join(", ")}</div>}
                    {l.notes && noteFor !== l.key && <div className="line-note">📝 {l.notes}</div>}
                    {noteFor !== l.key && (
                      <button className="link-btn" onClick={() => setNoteFor(l.key)}>{l.notes ? "Change note" : "+ Note for kitchen"}</button>
                    )}
                    {noteFor === l.key && <NoteEditor value={l.notes} onSave={(v) => setLineNote(l.key, v)} onCancel={() => setNoteFor(null)} />}
                  </div>
                  <div className="qty">
                    <button onClick={() => setQty(l.key, l.quantity - 1)} aria-label="One less">−</button>
                    <span>{l.quantity}</span>
                    <button onClick={() => setQty(l.key, l.quantity + 1)} aria-label="One more">+</button>
                  </div>
                  <span className="num">{money(l.unit * l.quantity)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="till-foot">
          <div className="till-inputs">
            {!phoneOrder && <input placeholder="Name (optional)" value={name} onChange={(e) => setName(e.target.value)} aria-label="Customer name" />}
            <input placeholder="Note for the whole order" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note for the whole order" />
            <div className={`till-allergy ${allergyOk ? "" : "ask"}`} role="radiogroup" aria-label="Any food allergy?">
              <span>Any food allergy?</span>
              <button type="button" role="radio" aria-checked={allergy === false} className={allergy === false ? "on" : ""} onClick={() => setAllergy(false)}>No</button>
              <button type="button" role="radio" aria-checked={allergy === true} className={allergy === true ? "on yes" : ""} onClick={() => setAllergy(true)}>Yes</button>
            </div>
            {allergy === true && <input className="allergy-open" autoFocus placeholder="Which allergy? e.g. peanuts, milk" value={allergyDetails} onChange={(e) => setAllergyDetails(e.target.value)} aria-label="Which food allergy" maxLength="300" />}
          </div>
          {isDelivery && drop?.fee !== undefined && <div className="till-sub"><span>Delivery ({drop.miles} miles)</span><span>{drop.fee ? money(drop.fee) : "Free"}</span></div>}
          <div className="till-total"><span>Total</span><b>{money(total)}</b></div>
          {atTable && (
            <button className="btn primary big tab-btn" disabled={!lines.length || !allergyOk} onClick={() => complete("tab", null)}>🍽 Add to table {tableList.data?.find((t) => String(t.id) === String(tableId))?.number} bill · pay at the end</button>
          )}
          <div className="till-pay">
            <button className="btn primary big" disabled={!!why} onClick={() => setPaying("card")}>💳 Card{phoneOrder ? " (phone)" : ""}</button>
            {phoneOrder ? (
              <button className="btn primary big" disabled={!!why} onClick={() => complete("cash", null)}>💷 Cash on {isDelivery ? "delivery" : "collection"}</button>
            ) : <button className="btn primary big" disabled={!!why} onClick={() => setPaying("cash")}>💷 Cash</button>}
          </div>
          {why && lines.length > 0 && <p className="till-why">{why}</p>}
          {lines.length > 0 && <button className="btn ghost small" onClick={() => setLines([])}>Clear order</button>}
        </div>
      </aside>

      {panel === "customer" && (
        <div className="modal-back" onClick={() => setPanel(null)}>
          <div className="modal cust-modal" onClick={(e) => e.stopPropagation()}>
            <h2>{isDelivery ? "📞 Delivery: customer details" : "📞 Collection: customer details"}</h2>
            {isDelivery ? <PhoneDelivery drop={drop} setDrop={setDrop} name={name} setName={setName} /> : (
              <div className="pd-fields">
                <input placeholder="Customer name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
                <input placeholder="Phone number" type="tel" value={drop?.phone || ""} onChange={(e) => setDrop({ ...(drop || {}), phone: e.target.value })} />
              </div>
            )}
            {isDelivery && <input className="cust-name" placeholder="Customer name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Customer name" />}
            <div className="modal-actions">
              <button className="btn primary" onClick={() => setPanel(null)}>{customerReady ? "Done" : "Close"}</button>
            </div>
          </div>
        </div>
      )}

      {panel === "approve" && (
        <div className="modal-back" onClick={() => setPanel(null)}>
          <div className="modal approve-modal" onClick={(e) => e.stopPropagation()}>
            <h2>✋ Table orders to approve</h2>
            <p className="muted small">These guests chose to pay at the end of their meal. Check each order is real, then send it to the kitchen.
              It's added to the table's bill.</p>
            {approvalCount === 0 ? <p className="muted">Nothing waiting.</p> : approvals.data.map((o) => (
              <div key={o.id} className="approve-row">
                <div>
                  <b>Table {o.table_number}</b> · #{o.id}{o.customer_name ? ` · ${o.customer_name}` : ""} · {money(o.total_pence)}
                  <ul>{o.items.map((it, i) => <li key={i}>{it.quantity}× {it.name}{it.options.length ? ` (${it.options.map((x) => x.name).join(", ")})` : ""}{it.notes ? ` · “${it.notes}”` : ""}</li>)}</ul>
                  {o.notes && <p className={o.notes.startsWith("ALLERGY:") ? "allergy-alert" : "muted small"}>Note: {o.notes}</p>}
                </div>
                <div className="b-actions">
                  <button className="btn primary" onClick={() => approve(o, true)}>✅ Approve · to kitchen</button>
                  <button className="btn ghost small danger-text" onClick={() => approve(o, false)}>Decline</button>
                </div>
              </div>
            ))}
            <div className="modal-actions"><button className="btn ghost" onClick={() => setPanel(null)}>Close</button></div>
          </div>
        </div>
      )}

      {panel === "code" && !codeOrder && (
        <div className="modal-back" onClick={() => setPanel(null)}>
          <div className="modal till-code" onClick={(e) => e.stopPropagation()}>
            <h2>🔢 Table pay code</h2>
            <form className="row-form" onSubmit={findCode}>
              <input autoFocus inputMode="numeric" placeholder="4-digit code or scan QR" value={code}
                onChange={(e) => setCode(e.target.value)} aria-label="Pay code" />
              <button className="btn primary" disabled={code.replace(/\D/g, "").length < 4}>Find</button>
            </form>
            <Keypad onKey={(k) => setCode((c) => (k === "C" ? "" : k === "⌫" ? c.slice(0, -1) : (c + k).slice(0, 4)))} done={() => findCode()} />
            {waitingCount > 0 && (
              <>
                <p className="muted small">Waiting to pay at the till:</p>
                <ul className="till-waiting">
                  {waiting.data.map((o) => (
                    <li key={o.id}>
                      <button className="chip" onClick={() => setCodeOrder(o)}>
                        <b>{o.pay_code}</b> · Table {o.table_number} · {money(o.total_pence)}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <div className="modal-actions"><button className="btn ghost" onClick={() => setPanel(null)}>Close</button></div>
          </div>
        </div>
      )}

      {panel === "tables" && (
        <div className="modal-back" onClick={() => setPanel(null)}>
          <div className="modal till-tables" onClick={(e) => e.stopPropagation()}>
            <h2>🍽 Tables to pay</h2>
            {!tables.data?.length ? <p className="muted">No open tables.</p> : tables.data.map((t) => (
              <div key={t.table_session_id} className={`till-table ${t.pay_at_till ? "asked" : ""}`}>
                <div>
                  <b>Table {t.table_number}</b> · {money(t.due_pence)}
                  {t.pay_at_till && <div className="asked-tag">🔔 Wants to pay at the till</div>}
                  {t.waiting_approval > 0 && <div className="asked-tag">✋ {t.waiting_approval} order{t.waiting_approval > 1 ? "s" : ""} to approve</div>}
                  {t.due_pence === 0 && <div className="muted small">All paid · eating</div>}
                </div>
                <div className="b-actions">
                  <button className="btn ghost small" onClick={() => {
                    const found = (tableList.data || []).find((x) => x.number === t.table_number);
                    setService("eat_in"); if (found) setTableId(String(found.id)); setPanel(null);
                  }}>➕ Add items</button>
                  {t.due_pence > 0 ? (
                    <>
                      <button className="btn ghost small" onClick={() => tablePaid(t, "card")}>Card paid</button>
                      <button className="btn ghost small" onClick={() => tablePaid(t, "cash")}>Cash paid</button>
                    </>
                  ) : <button className="btn ghost small" onClick={() => tablePaid(t, "closed")}>Guests left · free table</button>}
                </div>
              </div>
            ))}
            <div className="modal-actions"><button className="btn ghost" onClick={() => setPanel(null)}>Close</button></div>
          </div>
        </div>
      )}

      {codeOrder && !codePaying && (
        <div className="modal-back" onClick={() => setCodeOrder(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Table {codeOrder.table_number} · code {codeOrder.pay_code}</h2>
            <ul className="till-lines">
              {codeOrder.items.map((it, i) => (
                <li key={i}><div><b>{it.quantity}× {it.name}</b>{it.options.length > 0 && <div className="muted small">{it.options.map((x) => x.name).join(", ")}</div>}</div><span /><span className="num">{money(it.unit_price_pence * it.quantity)}</span></li>
              ))}
            </ul>
            <div className="till-total"><span>To pay</span><b>{money(codeOrder.total_pence)}</b></div>
            <div className="till-pay">
              <button className="btn primary big" onClick={() => setCodePaying("card")}>💳 Card</button>
              <button className="btn primary big" onClick={() => setCodePaying("cash")}>💷 Cash</button>
            </div>
          </div>
        </div>
      )}
      {codeOrder && codePaying && <PayModal method={codePaying} total={codeOrder.total_pence} onClose={() => setCodePaying(null)} onDone={() => codePaid(codePaying)} />}
      {picking && <OptionPicker item={picking} onClose={() => setPicking(null)} onAdd={(opts, notes) => { add(picking, opts, notes); setPicking(null); }} />}
      {receipt && <ReceiptModal order={receipt} title={`Sale #${receipt.id} complete · receipt?`} onClose={() => setReceipt(null)} />}
      {paying && <PayModal method={paying} total={total} onClose={() => setPaying(null)} onDone={(cash) => complete(paying, cash)} />}
    </div>
  );
}

const lineKey = (id, optionIds, notes) => `${id}|${optionIds.join(",")}|${(notes || "").toLowerCase()}`;

// One-tap notes the counter uses most; tapping again takes it off.
const QUICK_NOTES = ["No onion", "No sauce", "Extra spicy", "Less spicy", "No chilli", "Well done", "Extra crispy", "Cut in half", "Allergy - please check"];

function NoteChips({ value, onChange }) {
  const parts = value.split(",").map((x) => x.trim()).filter(Boolean);
  const has = (q) => parts.some((p) => p.toLowerCase() === q.toLowerCase());
  const flip = (q) => onChange((has(q) ? parts.filter((p) => p.toLowerCase() !== q.toLowerCase()) : [...parts, q]).join(", "));
  return (
    <div className="till-opts">
      {QUICK_NOTES.map((q) => <button key={q} type="button" className={`chip ${has(q) ? "on" : ""}`} onClick={() => flip(q)}>{q}</button>)}
    </div>
  );
}

function NoteEditor({ value, onSave, onCancel }) {
  const [v, setV] = useState(value || "");
  return (
    <form className="note-editor" onSubmit={(e) => { e.preventDefault(); onSave(v); }}>
      <NoteChips value={v} onChange={setV} />
      <input autoFocus maxLength="300" placeholder="e.g. no onion, allergy: nuts" value={v} onChange={(e) => setV(e.target.value)} />
      <div className="note-actions">
        <button type="button" className="btn ghost small" onClick={onCancel}>Cancel</button>
        {value && <button type="button" className="btn ghost small" onClick={() => onSave("")}>Remove note</button>}
        <button className="btn primary small">Save note</button>
      </div>
    </form>
  );
}

function OptionPicker({ item, onClose, onAdd }) {
  const [chosen, setChosen] = useState(() => {
    const init = {};
    item.option_groups.forEach((g) => {
      const first = g.options.find((o) => o.is_available);
      init[g.id] = g.min_choices >= 1 && g.max_choices === 1 && first ? [first.id] : [];
    });
    return init;
  });
  const all = useMemo(() => item.option_groups.flatMap((g) => g.options), [item]);
  const names = new Set(Object.values(chosen).flat().map((id) => all.find((o) => o.id === id)?.name));
  const visible = item.option_groups.filter((g) => !g.shown_if || names.has(g.shown_if));
  const problems = visible.filter((g) => (chosen[g.id] || []).length < g.min_choices);

  function toggle(g, o) {
    setChosen((c) => {
      const cur = c[g.id] || [];
      if (g.max_choices === 1) return { ...c, [g.id]: cur.includes(o.id) && g.min_choices === 0 ? [] : [o.id] };
      if (cur.includes(o.id)) return { ...c, [g.id]: cur.filter((x) => x !== o.id) };
      if (cur.length >= g.max_choices) return c;
      return { ...c, [g.id]: [...cur, o.id] };
    });
  }

  const [note, setNote] = useState("");
  const picked = visible.flatMap((g) => (chosen[g.id] || []).map((id) => g.options.find((o) => o.id === id))).filter(Boolean);
  const price = item.price_pence + picked.reduce((s, o) => s + o.price_pence, 0);

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal till-picker" onClick={(e) => e.stopPropagation()}>
        <h2>{item.name}</h2>
        {visible.map((g) => (
          <fieldset key={g.id} className="till-group">
            <legend>{g.name} <span className="muted small">{g.min_choices ? `choose ${g.min_choices === g.max_choices ? g.min_choices : `${g.min_choices}–${g.max_choices}`}` : `optional, up to ${g.max_choices}`}</span></legend>
            <div className="till-opts">
              {g.options.map((o) => {
                const on = (chosen[g.id] || []).includes(o.id);
                return (
                  <button key={o.id} type="button" className={`chip ${on ? "on" : ""}`} disabled={!o.is_available} onClick={() => toggle(g, o)}>
                    {o.name}{o.price_pence ? ` +${money(o.price_pence)}` : ""}
                  </button>
                );
              })}
            </div>
          </fieldset>
        ))}
        <fieldset className="till-group">
          <legend>Note for the kitchen <span className="muted small">optional</span></legend>
          <NoteChips value={note} onChange={setNote} />
          <input className="note-input" maxLength="300" placeholder="e.g. no onion, well done, allergy: nuts" value={note} onChange={(e) => setNote(e.target.value)} />
        </fieldset>
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={problems.length > 0} onClick={() => onAdd(picked, note.trim())}>
            Add · {money(price)}
          </button>
        </div>
      </div>
    </div>
  );
}

// Touch keypad for the till screen. Cash is typed like a card machine: 5, 9, 0 -> £5.90.
export function Keypad({ onKey, done }) {
  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "C", "0", "⌫"];
  return (
    <div className="keypad" role="group" aria-label="Keypad">
      {keys.map((k) => (
        <button key={k} type="button" className={`key ${k === "C" || k === "⌫" ? "key-fn" : ""}`}
          onClick={() => onKey(k)} aria-label={k === "⌫" ? "Delete" : k === "C" ? "Clear" : k}>{k}</button>
      ))}
      {done && <button type="button" className="key key-done" onClick={done}>Enter</button>}
    </div>
  );
}

// Cash suggestions: the exact amount, then the next round amounts a customer is likely to hand over.
function cashSuggestions(total) {
  const out = new Set([total]);
  for (const step of [100, 500, 1000, 2000, 5000]) {
    const up = Math.ceil(total / step) * step;
    if (up > total) out.add(up);
  }
  return [...out].sort((a, b) => a - b).slice(0, 5);
}

function PayModal({ method, total, onClose, onDone }) {
  const [givenPence, setGivenPence] = useState(null); // null = nothing entered yet
  const [busy, setBusy] = useState(false);
  const change = (givenPence ?? 0) - total;
  const go = async (cash) => { setBusy(true); await onDone(cash); setBusy(false); };
  const key = (k) => setGivenPence((g) => {
    const cur = g ?? 0;
    if (k === "C") return null;
    if (k === "⌫") return cur >= 10 ? Math.floor(cur / 10) : null;
    const next = cur * 10 + Number(k);
    return next > 99999 ? cur : next; // up to £999.99
  });

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal till-paymodal" onClick={(e) => e.stopPropagation()}>
        {method === "card" ? (
          <>
            <h2>💳 Card payment</h2>
            <p className="till-amount">{money(total)}</p>
            <p>Enter <b>{money(total)}</b> on the card machine and take the payment. When the machine says it's approved, complete the sale.</p>
            <div className="modal-actions">
              <button className="btn ghost" onClick={onClose}>Cancel</button>
              <button className="btn primary big" disabled={busy} onClick={() => go(null)}>✓ Payment approved · complete sale</button>
            </div>
          </>
        ) : (
          <>
            <h2>💷 Cash payment · to pay {money(total)}</h2>
            <div className="cash-quick">
              {cashSuggestions(total).map((n) => (
                <button key={n} type="button" className={`cash-btn ${givenPence === n ? "on" : ""}`} onClick={() => setGivenPence(n)}>
                  {money(n)}{n === total && <small>exact</small>}
                </button>
              ))}
            </div>
            <div className="cash-entry">
              <div>
                <span className="field-label">Cash given</span>
                <p className="cash-given">{givenPence === null ? <span className="muted">£0.00</span> : money(givenPence)}</p>
                {givenPence !== null && (
                  <p className={`till-change ${change < 0 ? "short" : ""}`}>{change < 0 ? `${money(-change)} still to pay` : `Change: ${money(change)}`}</p>
                )}
              </div>
              <Keypad onKey={key} />
            </div>
            <div className="modal-actions">
              <button className="btn ghost" onClick={onClose}>Cancel</button>
              <button className="btn primary big" disabled={busy || givenPence === null || change < 0} onClick={() => go(givenPence)}>✓ Cash taken · complete sale</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Phone delivery: type the caller's postcode (and house number) to bring up everyone who ordered from there
// before; tap one to fill in their details. New callers: type the address and check the postcode.
function PhoneDelivery({ drop, setDrop, name, setName }) {
  const d = drop || {};
  const [pc, setPc] = useState("");
  const [house, setHouse] = useState("");
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setDrop({ ...d, [k]: e.target.value, ...(k === "postcode" ? { fee: undefined, problem: null } : {}) });

  async function find(e) {
    e?.preventDefault();
    if (pc.trim().length < 3) return;
    setBusy(true);
    const r = await attempt(() => api("/till/customers", { query: { postcode: pc, house } }));
    setBusy(false);
    if (r && r !== true) setRows(r);
    if (r && r !== true && r.length === 0) {
      const next = { ...d, postcode: pc.toUpperCase(), line1: d.line1 || (house ? `${house} ` : ""), fee: undefined };
      setDrop(next);
      check(next); // works out the fee straight away, or says it's outside the delivery area
    }
  }

  async function check(next) {
    const x = next || d;
    const where = await attempt(() => lookupPostcode(x.postcode || ""));
    if (!where || where === true) return;
    try {
      const q = await api("/delivery/quote", { method: "POST", body: { lat: where.lat, lng: where.lng } });
      setDrop({ ...x, ...where, fee: q.fee_pence, miles: q.distance_miles, problem: null });
    } catch (err) {
      setDrop({ ...x, ...where, fee: undefined, problem: `Can't deliver there: ${err.message}` });
    }
  }

  function pick(c) {
    setName(c.name);
    const a = c.address || {};
    const next = { phone: c.phone, line1: a.line1 || "", line2: a.line2 || "", postcode: a.postcode || "", notes: a.notes || "" };
    setRows(null);
    if (a.lat && a.lng) {
      setDrop(next);
      api("/delivery/quote", { method: "POST", body: { lat: a.lat, lng: a.lng } })
        .then((q) => setDrop({ ...next, lat: a.lat, lng: a.lng, fee: q.fee_pence, miles: q.distance_miles }))
        .catch((err) => { setDrop({ ...next, lat: a.lat, lng: a.lng }); attempt(async () => { throw err; }); });
    } else check(next);
  }

  return (
    <div className="phone-drop">
      <form className="pd-find" onSubmit={find}>
        <input placeholder="Postcode, e.g. B21 9NA" value={pc} onChange={(e) => setPc(e.target.value)} aria-label="Caller's postcode" autoFocus />
        <input placeholder="House no." value={house} onChange={(e) => setHouse(e.target.value)} aria-label="House number" className="pd-house" />
        <button className="btn" disabled={busy || pc.trim().length < 3}>{busy ? "…" : "Find"}</button>
      </form>
      {rows && rows.length > 0 && (
        <ul className="pd-results">
          {rows.map((c, i) => (
            <li key={i}>
              <button type="button" className={c.blocked ? "blocked" : ""} onClick={() => pick(c)}>
                <b>{c.name}</b> · {c.phone}{c.blocked ? " · ⚠️ blocked" : ""}
                <span>{c.address?.line1}{c.address?.line2 ? `, ${c.address.line2}` : ""}, {c.address?.postcode}</span>
                <small>{c.orders} order{c.orders === 1 ? "" : "s"}, last {new Date(c.last_order).toLocaleDateString("en-GB")}{c.usual?.length ? ` · usually ${c.usual.join(", ")}` : ""}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
      {rows && rows.length === 0 && <p className="muted small">No one has ordered from there yet. Type the new customer's details below.</p>}
      <div className="pd-fields">
        <input placeholder="Phone number" type="tel" value={d.phone || ""} onChange={set("phone")} aria-label="Customer phone" />
        <input placeholder="House number and street" value={d.line1 || ""} onChange={set("line1")} aria-label="Address line 1" />
        <input placeholder="Flat, area (optional)" value={d.line2 || ""} onChange={set("line2")} aria-label="Address line 2" />
        <div className="pd-row">
          <input placeholder="Postcode" value={d.postcode || ""} onChange={set("postcode")} aria-label="Postcode" />
          <button type="button" className="btn ghost small" onClick={() => check()} disabled={!(d.postcode || "").trim()}>Check postcode</button>
        </div>
        <input placeholder="Notes for the driver (optional)" value={d.notes || ""} onChange={set("notes")} aria-label="Driver notes" />
        {d.problem && <p className="error small">{d.problem}</p>}
        {!d.problem && d.fee === undefined && (d.postcode || "").trim() && <p className="muted small">Tap "Check postcode" to work out the delivery fee.</p>}
        {d.fee !== undefined && <p className="ok-line small">✅ We deliver there: {d.miles} miles, {d.fee ? `fee ${money(d.fee)}` : "free delivery"}</p>}
      </div>
    </div>
  );
}
