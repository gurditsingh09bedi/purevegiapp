import { useState } from "react";
import { api, setToken } from "../api.js";
import { attempt, Field, Loading, PageHead, useLoad } from "../ui.jsx";

const ROLES = [
  ["kitchen", "Kitchen", "Kitchen screen: accept, cook, ready"],
  ["waiter", "Waiter", "Kitchen screen and serving tables"],
  ["driver", "Driver", "Driver app only"],
  ["manager", "Manager", "Everything except the owner's account"],
];

export default function Staff({ user }) {
  const state = useLoad(() => api("/admin/staff"));
  const [f, setF] = useState({ name: "", email: "", phone: "", password: "", role: "kitchen" });
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function add(e) {
    e.preventDefault();
    const ok = await attempt(() => api("/admin/staff", { method: "POST", body: { ...f, phone: f.phone || null } }), `${f.name} can now log in`);
    if (ok) { setF({ name: "", email: "", phone: "", password: "", role: "kitchen" }); state.reload(); }
  }

  async function newPassword(u) {
    const pw = window.prompt(`New password for ${u.name} (at least 8 characters, not an easy one). They'll be logged out everywhere.`);
    if (!pw) return;
    await attempt(() => api(`/admin/staff/${u.id}/password`, { method: "POST", body: { password: pw } }),
      `${u.name} has a new password - tell them in person`);
  }

  async function setActive(u, active) {
    const ok = await attempt(() => api(`/admin/staff/${u.id}/active`, { method: "POST", query: { active } }),
      active ? `${u.name} switched on` : `${u.name} can no longer log in`);
    if (ok) state.reload();
  }

  return (
    <>
      <PageHead title="Staff" sub="Each person gets their own login; switch it off when they leave." />
      <form className="card" onSubmit={add}>
        <h2>Add a staff login</h2>
        <div className="grid3">
          <Field label="Name"><input required value={f.name} onChange={set("name")} /></Field>
          <Field label="Email"><input required type="email" value={f.email} onChange={set("email")} /></Field>
          <Field label="Phone"><input value={f.phone} onChange={set("phone")} /></Field>
          <Field label="Password" hint="At least 8 characters"><input required minLength="8" type="password" autoComplete="new-password" value={f.password} onChange={set("password")} /></Field>
          <Field label="Role">
            <select value={f.role} onChange={set("role")}>
              {ROLES.filter(([r]) => r !== "manager" || user.role === "owner").map(([r, l]) => <option key={r} value={r}>{l}</option>)}
            </select>
          </Field>
        </div>
        <p className="muted">{ROLES.find(([r]) => r === f.role)?.[2]}</p>
        <button className="btn primary">Add staff</button>
      </form>
      <Loading state={state}>
        {(list) => (
          <table className="table card">
            <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Login</th></tr></thead>
            <tbody>
              {list.map((u) => (
                <tr key={u.id} className={u.is_active ? "" : "faded"}>
                  <td><b>{u.name}</b></td>
                  <td>{u.email}</td>
                  <td className="cap">{u.role}</td>
                  <td>
                    {u.role === "owner" || (u.role === "manager" && user.role !== "owner") ? <span className="muted cap">{u.role}</span> : (
                      <span className="b-actions">
                        <button className={`btn small ${u.is_active ? "ghost" : ""}`} onClick={() => setActive(u, !u.is_active)}>
                          {u.is_active ? "Active · switch off" : "Off · switch on"}
                        </button>
                        <button className="btn ghost small" onClick={() => newPassword(u)}>New password</button>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Loading>
      <MyPassword user={user} />
      <Customers />
    </>
  );
}

// Your own password (the owner's too). Changing it logs out every other device.
function MyPassword({ user }) {
  const [f, setF] = useState({ current_password: "", new_password: "", again: "" });
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  async function save(e) {
    e.preventDefault();
    if (f.new_password !== f.again) { await attempt(async () => { throw new Error("the two new passwords don't match"); }); return; }
    const t = await attempt(() => api("/auth/password", { method: "POST", body: { current_password: f.current_password, new_password: f.new_password } }),
      "Password changed. Other devices are logged out");
    if (t && t.access_token) { setToken(t.access_token); setF({ current_password: "", new_password: "", again: "" }); }
  }
  return (
    <form className="card" onSubmit={save}>
      <h2>My password</h2>
      <p className="muted">Logged in as {user.email}. Use a long password nobody else knows.</p>
      <div className="grid3">
        <Field label="Current password"><input required type="password" autoComplete="current-password" value={f.current_password} onChange={set("current_password")} /></Field>
        <Field label="New password" hint="At least 8 characters"><input required minLength="8" type="password" autoComplete="new-password" value={f.new_password} onChange={set("new_password")} /></Field>
        <Field label="New password again"><input required minLength="8" type="password" autoComplete="new-password" value={f.again} onChange={set("again")} /></Field>
      </div>
      <button className="btn primary">Change my password</button>
    </form>
  );
}

// Find a customer account; block someone abusing offers or placing fake orders.
function Customers() {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState(null);
  async function search(e) {
    e?.preventDefault();
    const r = await attempt(() => api("/admin/customers", { query: { q } }));
    if (r && r !== true) setRows(r);
  }
  async function setActive(u, active) {
    if (!active && !window.confirm(`Block ${u.name}? They're logged out, can't log in, and their phone number can't order online.`)) return;
    const ok = await attempt(() => api(`/admin/customers/${u.id}/active`, { method: "POST", query: { active } }),
      active ? `${u.name} can order again` : `${u.name} is blocked`);
    if (ok) search();
  }
  return (
    <section className="card">
      <h2>Customer accounts</h2>
      <p className="muted">One account per email and per phone number. Search by name, email or phone.</p>
      <form className="row-form" onSubmit={search}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Raj, raj@gmail.com or 07700 900123" />
        <button className="btn primary">Search</button>
      </form>
      {rows && (rows.length === 0 ? <p className="muted">No customer found.</p> : (
        <table className="table">
          <thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Orders</th><th /></tr></thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id} className={u.is_active ? "" : "faded"}>
                <td><b>{u.name}</b></td><td>{u.email}</td><td>{u.phone || "-"}</td><td>{u.orders}</td>
                <td>
                  <button className={`btn small ${u.is_active ? "ghost danger-text" : ""}`} onClick={() => setActive(u, !u.is_active)}>
                    {u.is_active ? "Block" : "Blocked · unblock"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </section>
  );
}
