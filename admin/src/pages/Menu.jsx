import { useState } from "react";
import { api, photoUrl, uploadPhoto } from "../api.js";
import { ALLERGENS, money, toPence, toPounds } from "../format.js";
import { attempt, Field, Loading, PageHead, Toggle, useLoad } from "../ui.jsx";

const blankItem = (category_id) => ({
  category_id, name: "", description: "", price_pence: 0, image_url: "", model_3d_url: "",
  is_vegan: false, spice_level: 0, allergens: [], is_available: true, sort_order: 0, option_groups: [],
});

export default function Menu() {
  const state = useLoad(() => api("/admin/menu"));
  const conf = useLoad(() => api("/admin/settings"));
  const [specialFor, setSpecialFor] = useState(null);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());
  const sp = conf.data && conf.data.special_day === today ? conf.data.special_item_id : null;
  const spItem = sp && (state.data || []).flatMap((c) => c.items).find((i) => i.id === sp);

  async function clearSpecial() {
    const ok = await attempt(() => api("/admin/settings", { method: "PATCH", body: { special_item_id: null, special_day: null, special_note: "" } }), "Today's special removed");
    if (ok) conf.reload();
  }
  const [editing, setEditing] = useState(null);
  const [newCat, setNewCat] = useState("");

  async function addCategory(e) {
    e.preventDefault();
    const ok = await attempt(() => api("/admin/categories", { method: "POST", body: { name: newCat.trim(), sort_order: (state.data || []).length } }), "Category added");
    if (ok) { setNewCat(""); state.reload(); }
  }

  async function toggleSoldOut(item) {
    const ok = await attempt(
      () => api(`/admin/items/${item.id}/availability`, { method: "POST", query: { available: !item.is_available } }),
      item.is_available ? `${item.name} marked sold out everywhere` : `${item.name} back on sale`,
    );
    if (ok) state.reload();
  }

  async function toggleCategory(c) {
    const ok = await attempt(() => api(`/admin/categories/${c.id}`, { method: "PUT", body: { name: c.name, sort_order: c.sort_order, is_active: !c.is_active } }));
    if (ok) state.reload();
  }

  return (
    <>
      <PageHead title="Menu" sub="Prices in pounds. Sold out hides a dish from ordering on every channel at once.">
        <form className="inline" onSubmit={addCategory}>
          <input placeholder="New category, e.g. Burgers" value={newCat} onChange={(e) => setNewCat(e.target.value)} aria-label="New category name" />
          <button className="btn" disabled={!newCat.trim()}>Add category</button>
        </form>
      </PageHead>
      {conf.data && <AllergenCheck conf={conf.data} onDone={conf.reload} />}

      <section className="card special-admin">
        {spItem ? (
          <div className="card-head">
            <div><h2>★ Today's special: {spItem.name}</h2>{conf.data.special_note && <p className="muted">“{conf.data.special_note}”</p>}
              <p className="muted small">Shown at the top of the menu on the website and app until midnight.</p></div>
            <div className="page-actions">
              <button className="btn ghost small" onClick={() => setSpecialFor(spItem)}>Change note</button>
              <button className="btn ghost small" onClick={clearSpecial}>Remove</button>
            </div>
          </div>
        ) : (
          <p className="muted">★ No special today. Tap <b>“★ Special”</b> next to any dish to feature it at the top of the menu for today.</p>
        )}
      </section>

      <Loading state={state}>
        {(cats) =>
          cats.length === 0 ? (
            <p className="muted">No categories yet. Add one above, then add dishes to it.</p>
          ) : (
            cats.map((c) => (
              <section key={c.id} className={`card ${c.is_active ? "" : "faded"}`}>
                <div className="card-head">
                  <h2>{c.name}{!c.is_active && <span className="badge off">Hidden</span>}</h2>
                  <div className="page-actions">
                    <button className="btn ghost small" onClick={() => toggleCategory(c)}>{c.is_active ? "Hide category" : "Show category"}</button>
                    <button className="btn small" onClick={() => setEditing(blankItem(c.id))}>Add dish</button>
                  </div>
                </div>
                {c.items.length === 0 ? (
                  <p className="muted">No dishes yet.</p>
                ) : (
                  <table className="table">
                    <thead><tr><th>Dish</th><th>Price</th><th>Tags</th><th>Allergens</th><th>Status</th><th /></tr></thead>
                    <tbody>
                      {c.items.map((it) => (
                        <tr key={it.id} className={it.is_available ? "" : "faded"}>
                          <td>
                            <div className="dish-cell">
                              {it.image_url ? <img className="dish-thumb" src={photoUrl(it.image_url)} alt="" loading="lazy" />
                                : <button className="dish-thumb empty" onClick={() => setEditing(it)} title="Add a photo">📷</button>}
                              <div><b>{it.name}</b><div className="muted clamp">{it.description}</div></div>
                            </div>
                          </td>
                          <td>{money(it.price_pence)}</td>
                          <td>{it.is_vegan && <span className="badge vegan">Vegan</span>}{it.spice_level > 0 && <span className="badge">{"Spice " + it.spice_level}</span>}</td>
                          <td className="small">{it.allergens.join(", ") || "None listed"}</td>
                          <td>
                            <button className={`btn small ${it.is_available ? "ghost" : "danger"}`} onClick={() => toggleSoldOut(it)}>
                              {it.is_available ? "On sale · mark sold out" : "Sold out · put back"}
                            </button>
                          </td>
                          <td className="nowrap">
                            <button className="btn ghost small" onClick={() => setEditing(it)}>Edit</button>{" "}
                            <button className={`btn small ${sp === it.id ? "primary" : "ghost"}`} disabled={!it.is_available} onClick={() => setSpecialFor(it)} title="Feature as today's special">★ Special</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            ))
          )
        }
      </Loading>

      {specialFor && <SpecialEditor item={specialFor} note={sp === specialFor.id ? conf.data.special_note : ""} day={today}
        onClose={() => setSpecialFor(null)} onSaved={() => { setSpecialFor(null); conf.reload(); }} />}
      {editing && <ItemEditor item={editing} cats={state.data || []} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); state.reload(); }} />}
    </>
  );
}

function ItemEditor({ item, cats, onClose, onSaved }) {
  const [f, setF] = useState({ ...item, image_url: item.image_url || "", model_3d_url: item.model_3d_url || "" });
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const toggleAllergen = (a) => setF((x) => ({ ...x, allergens: x.allergens.includes(a) ? x.allergens.filter((y) => y !== a) : [...x.allergens, a] }));

  async function save(e) {
    e.preventDefault();
    const body = {
      category_id: Number(f.category_id), name: f.name.trim(), description: f.description, price_pence: f.price_pence,
      image_url: f.image_url || null, model_3d_url: f.model_3d_url || null, is_vegan: f.is_vegan,
      spice_level: Number(f.spice_level), allergens: f.allergens, is_available: f.is_available,
      sort_order: Number(f.sort_order) || 0,
      option_groups: f.option_groups, // kept as they are; option editing comes next
    };
    const ok = await attempt(
      () => (f.id ? api(`/admin/items/${f.id}`, { method: "PUT", body }) : api("/admin/items", { method: "POST", body })),
      f.id ? "Dish updated" : "Dish added",
    );
    if (ok) onSaved();
  }

  return (
    <div className="modal-back" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <h2>{f.id ? `Edit ${item.name}` : "New dish"}</h2>
        <div className="grid2">
          <Field label="Name"><input required value={f.name} onChange={(e) => set("name")(e.target.value)} /></Field>
          <Field label="Price (£)"><input required type="number" step="0.01" min="0" defaultValue={f.id ? toPounds(f.price_pence) : ""} onChange={(e) => set("price_pence")(toPence(e.target.value))} /></Field>
          <Field label="Category">
            <select value={f.category_id} onChange={(e) => set("category_id")(e.target.value)}>
              {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="Spice level">
            <select value={f.spice_level} onChange={(e) => set("spice_level")(e.target.value)}>
              <option value="0">None</option><option value="1">Mild</option><option value="2">Medium</option><option value="3">Hot</option>
            </select>
          </Field>
        </div>
        <Field label="Description"><textarea rows="2" value={f.description} onChange={(e) => set("description")(e.target.value)} /></Field>
        <div className="grid2">
        </div>
        <PhotoPicker value={f.image_url} name={f.name} onChange={set("image_url")} />
        <Field label="3D model link (.glb)" hint="Optional, for the 3D dish viewer"><input type="url" value={f.model_3d_url} onChange={(e) => set("model_3d_url")(e.target.value)} /></Field>
        <Toggle checked={f.is_vegan} onChange={set("is_vegan")} label="Vegan" />
        <Toggle checked={f.is_available} onChange={set("is_available")} label="On sale" />
        <fieldset className="allergens">
          <legend>Allergens (UK 14)</legend>
          {ALLERGENS.map((a) => (
            <label key={a} className="chip-check">
              <input type="checkbox" checked={f.allergens.includes(a)} onChange={() => toggleAllergen(a)} /> {a}
            </label>
          ))}
        </fieldset>
        {f.option_groups.length > 0 && (
          <p className="muted">Options: {f.option_groups.map((g) => `${g.name} (${g.options.length})`).join(", ")}</p>
        )}
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary">{f.id ? "Save dish" : "Add dish"}</button>
        </div>
      </form>
    </div>
  );
}

function SpecialEditor({ item, note: initial, day, onClose, onSaved }) {
  const [note, setNote] = useState(initial || "");
  async function save(e) {
    e.preventDefault();
    const ok = await attempt(() => api("/admin/settings", { method: "PATCH", body: { special_item_id: item.id, special_day: day, special_note: note.trim() } }),
      `${item.name} is today's special`);
    if (ok) onSaved();
  }
  return (
    <div className="modal-back" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <h2>★ Today's special: {item.name}</h2>
        <Field label="A line for customers (optional)" hint="e.g. Fresh paneer, made this morning. Only today.">
          <input value={note} maxLength="160" onChange={(e) => setNote(e.target.value)} autoFocus />
        </Field>
        <p className="muted small">It shows at the top of the menu until midnight, then disappears by itself.</p>
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary">Feature it today</button>
        </div>
      </form>
    </div>
  );
}

// Shrinks a phone photo (often 4-8 MB) to a sharp 1200 px JPEG of about 150-300 KB before uploading,
// so the menu loads fast on customers' phones.
function shrink(file, max = 1200) {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const g = canvas.getContext("2d");
      g.fillStyle = "#fff";
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((b) => resolve(b ? new File([b], "dish.jpg", { type: "image/jpeg" }) : file), "image/jpeg", 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    img.src = url;
  });
}

function PhotoPicker({ value, name, onChange }) {
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [showLink, setShowLink] = useState(false);

  async function pick(file) {
    if (!file) return;
    if (!/^image\//.test(file.type)) { attempt(async () => { throw new Error("Please choose a photo (JPEG, PNG or WebP)"); }); return; }
    setBusy(true);
    const small = await shrink(file);
    const url = await attempt(() => uploadPhoto(small), "Photo uploaded - press Save to keep it");
    setBusy(false);
    if (url && url !== true) onChange(url);
  }

  return (
    <div className="field photo-field">
      <span className="field-label">Photo</span>
      <label className={`photo-drop ${drag ? "drag" : ""} ${value ? "has" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files[0]); }}>
        {value ? <img src={photoUrl(value)} alt={name || "Dish photo"} /> : <span className="photo-empty">📷<b>Add a photo</b><small>Tap to choose, take one, or drop it here</small></span>}
        {busy && <span className="photo-busy">Uploading…</span>}
        <input type="file" accept="image/jpeg,image/png,image/webp,image/*" onChange={(e) => { pick(e.target.files[0]); e.target.value = ""; }} disabled={busy} />
      </label>
      <div className="photo-actions">
        {value && <button type="button" className="btn ghost small danger-text" onClick={() => onChange("")}>Remove photo</button>}
        <button type="button" className="btn ghost small" onClick={() => setShowLink((x) => !x)}>{showLink ? "Hide link" : "Use a link instead"}</button>
      </div>
      {showLink && <input type="url" placeholder="https://..." value={value?.startsWith("/photos/") ? "" : value} onChange={(e) => onChange(e.target.value)} />}
    </div>
  );
}

// The restaurant is legally responsible for allergen information (Food Information Regulations 2014).
// The owner checks every dish, then confirms here; the date shows on the website's allergen page.
function AllergenCheck({ conf, onDone }) {
  const when = conf.allergens_checked_on ? new Date(conf.allergens_checked_on) : null;
  const days = when ? Math.floor((Date.now() - when.getTime()) / 86400000) : null;
  const stale = !when || days > 90;
  async function confirm() {
    const ok = window.confirm("Have you checked the allergens of EVERY dish and extra against the current recipes and ingredient labels?\n\n"
      + "Pure Vegi is legally responsible for this information. Only confirm if every dish is right.");
    if (!ok) return;
    if (await attempt(() => api("/admin/allergens/confirm", { method: "POST" }), "Thank you: allergens confirmed")) onDone();
  }
  return (
    <section className={`card allergen-check ${stale ? "stale" : ""}`}>
      <span aria-hidden="true">{stale ? "⚠️" : "✅"}</span>
      <div>
        <b>{when ? `Allergens last checked by ${conf.allergens_checked_by || "staff"} on ${when.toLocaleDateString("en-GB")}` : "Allergens not confirmed yet"}</b>
        <p className="muted small">Check every dish (Edit → Allergens) after any recipe or supplier change. The restaurant is legally responsible
          for this information. {stale && when ? "It's over 3 months since the last check." : ""}</p>
      </div>
      <button className="btn primary" onClick={confirm}>All allergens checked</button>
    </section>
  );
}
