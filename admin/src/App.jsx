import { useEffect, useState } from "react";
import { api, getToken, setToken } from "./api.js";
import { ToastHost } from "./ui.jsx";
import Login from "./pages/Login.jsx";
import Kitchen from "./pages/Kitchen.jsx";
import Orders from "./pages/Orders.jsx";
import Menu from "./pages/Menu.jsx";
import Settings from "./pages/Settings.jsx";
import Offers from "./pages/Offers.jsx";
import Tables from "./pages/Tables.jsx";
import Staff from "./pages/Staff.jsx";
import Driver from "./pages/Driver.jsx";
import Bookings from "./pages/Bookings.jsx";
import Till from "./pages/Till.jsx";
import Security from "./pages/Security.jsx";

const ADMIN = ["owner", "manager"];
const PAGES = [
  { id: "kitchen", label: "Kitchen", roles: ["owner", "manager", "kitchen", "waiter"], el: Kitchen },
  { id: "till", label: "Till", roles: ["owner", "manager", "kitchen", "waiter"], el: Till },
  { id: "bookings", label: "Bookings", roles: ["owner", "manager", "waiter", "kitchen"], el: Bookings, needs: "bookings_enabled" },
  { id: "driver", label: "Deliveries", roles: ["driver", "owner", "manager"], el: Driver },
  { id: "orders", label: "Orders", roles: ADMIN, el: Orders },
  { id: "menu", label: "Menu", roles: ADMIN, el: Menu },
  { id: "offers", label: "Offers", roles: ADMIN, el: Offers },
  { id: "tables", label: "Tables", roles: ADMIN, el: Tables },
  { id: "staff", label: "Staff", roles: ADMIN, el: Staff },
  { id: "settings", label: "Settings", roles: ADMIN, el: Settings },
];

function useHash() {
  const [hash, setHash] = useState(() => window.location.hash.slice(2));
  useEffect(() => {
    const on = () => setHash(window.location.hash.slice(2));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash;
}

export default function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(Boolean(getToken()));
  const hash = useHash();
  const [info, setInfo] = useState(null); // restaurant switches, e.g. table booking off
  const [dev, setDev] = useState(null); // the developer's hidden Security monitor (null = still asking)

  useEffect(() => { if (user) api("/restaurant").then(setInfo).catch(() => {}); }, [user]);
  useEffect(() => {
    setDev(null);
    if (user) api("/dev/check").then(() => setDev(true), () => setDev(false));
  }, [user]);

  useEffect(() => {
    if (!getToken()) return;
    api("/auth/me")
      .then(setUser)
      .catch(() => setToken(null))
      .finally(() => setChecking(false));
  }, []);

  const logout = () => { setToken(null); setUser(null); };
  if (checking || (user && user.role === "customer" && dev === null)) return <div className="center muted"><span className="spinner" />Loading…</div>;
  if (!user) return <Login onLogin={setUser} />;

  if (user.role === "customer" && !dev) {
    return (
      <div className="center">
        <img src="/icon-192.png" alt="" width="72" height="72" className="center-logo" />
        <h2>This screen is for Pure Vegi staff</h2>
        <p className="muted">Customers can order on the Pure Vegi website.</p>
        <button className="btn" onClick={logout}>Log out</button>
      </div>
    );
  }

  const allowed = PAGES.filter((p) => p.roles.includes(user.role) && (!p.needs || info?.[p.needs]));
  if (dev) allowed.push({ id: "security", label: "Security", el: Security });
  const page = allowed.find((p) => p.id === hash) || allowed[0];
  const Page = page.el;

  return (
    <div className={`shell ${page.id === "kitchen" ? "shell-kitchen" : ""}`}>
      <header className="topbar">
        <a className="brand" href={`#/${allowed[0].id}`}>
          <span className="brand-mark" aria-hidden="true">PV</span>
          <span>Pure Vegi</span>
        </a>
        <nav className="nav">
          {allowed.map((p) => (
            <a key={p.id} href={`#/${p.id}`} className={p.id === page.id ? "active" : ""}>
              {p.label}
            </a>
          ))}
        </nav>
        <div className="who">
          <span className="muted">{user.name} · {user.role === "customer" ? "developer" : user.role}</span>
          <button className="btn ghost small" onClick={logout}>
            Log out
          </button>
        </div>
      </header>
      <main className="content">
        <Page user={user} />
      </main>
      <ToastHost />
    </div>
  );
}
