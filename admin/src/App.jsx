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
  { id: "kitchen", label: "Kitchen", icon: "flame", group: "Service", roles: ["owner", "manager", "kitchen", "waiter"], el: Kitchen },
  { id: "till", label: "Till", icon: "till", group: "Service", roles: ["owner", "manager", "kitchen", "waiter"], el: Till },
  { id: "bookings", label: "Bookings", icon: "calendar", group: "Service", roles: ["owner", "manager", "waiter", "kitchen"], el: Bookings, needs: "bookings_enabled" },
  { id: "driver", label: "Deliveries", icon: "scooter", group: "Service", roles: ["driver", "owner", "manager"], el: Driver },
  { id: "tables", label: "Tables", icon: "table", group: "Service", roles: ADMIN, el: Tables },
  { id: "orders", label: "Orders", icon: "receipt", group: "Manage", roles: ADMIN, el: Orders },
  { id: "menu", label: "Menu", icon: "book", group: "Manage", roles: ADMIN, el: Menu },
  { id: "offers", label: "Offers", icon: "tag", group: "Manage", roles: ADMIN, el: Offers },
  { id: "staff", label: "Staff", icon: "users", group: "Manage", roles: ADMIN, el: Staff },
  { id: "settings", label: "Settings", icon: "gear", group: "Manage", roles: ADMIN, el: Settings },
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
  const [rail, setRail] = useState(false); // sidebar folded to icons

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
  if (dev) allowed.push({ id: "security", label: "Security", icon: "shield", group: "Developer", el: Security });
  const page = allowed.find((p) => p.id === hash) || allowed[0];
  const Page = page.el;

  const groups = [...new Set(allowed.map((p) => p.group || "Developer"))];
  const folded = rail || page.id === "kitchen"; // the kitchen screen gets the whole width
  const roleWord = { owner: "Owner", manager: "Manager", kitchen: "Kitchen", waiter: "Front of house", driver: "Driver", customer: "Developer" }[user.role] || user.role;

  return (
    <div className={`shell ${folded ? "folded" : ""} ${page.id === "kitchen" ? "shell-kitchen" : ""}`}>
      <aside className="side" aria-label="Main menu">
        <a className="brand" href={`#/${allowed[0].id}`}>
          <img src="/icon-192.png" alt="" width="40" height="40" />
          <span className="brand-text"><b>Pure Vegi</b><small>Staff</small></span>
        </a>
        <nav className="side-nav">
          {groups.map((g) => (
            <div key={g} className="side-group">
              {allowed.length > 4 && <p className="side-label">{g}</p>}
              {allowed.filter((p) => (p.group || "Developer") === g).map((p) => (
                <a key={p.id} href={`#/${p.id}`} className={p.id === page.id ? "active" : ""} title={p.label} aria-current={p.id === page.id ? "page" : undefined}>
                  <Icon name={p.icon || "shield"} /><span>{p.label}</span>
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="side-foot">
          <div className="me" title={`${user.name} · ${roleWord}`}>
            <span className="avatar" aria-hidden="true">{(user.name || "?")[0].toUpperCase()}</span>
            <span className="me-text"><b>{user.name}</b><small>{roleWord}</small></span>
          </div>
          <button className="side-btn" onClick={logout} title="Log out"><Icon name="logout" /><span>Log out</span></button>
          {page.id !== "kitchen" && (
            <button className="side-btn fold" onClick={() => setRail((x) => !x)} title={rail ? "Show labels" : "Fold the menu"}>
              <Icon name={rail ? "expand" : "collapse"} /><span>{rail ? "Show labels" : "Fold menu"}</span>
            </button>
          )}
        </div>
      </aside>
      <main className="content">
        <Page user={user} />
      </main>
      <ToastHost />
    </div>
  );
}

// Small line icons (24px grid), drawn inline so they stay sharp and need no internet.
const ICONS = {
  flame: "M12 3c1 3 4 4.5 4 9a4 4 0 0 1-8 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 0-8Z",
  till: "M4 9h16v10H4zM7 9V5h10v4M8 13h2M12 13h2M16 13h0M8 16h8",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  scooter: "M5 17a2 2 0 1 0 0 .01M18 17a2 2 0 1 0 0 .01M7 17h8l2-6h-4M13 7h3l2 4M3 13h6",
  table: "M3 9h18M5 9l-1 10M19 9l1 10M8 9v6h8V9M12 5v4",
  receipt: "M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6M9 16h4",
  book: "M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 19V5M8 7h7M8 11h5",
  tag: "M3 12V4h8l10 10-8 8zM7.5 8.5h.01",
  users: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3 20c0-3 3-5 6-5s6 2 6 5M16 5a3 3 0 0 1 0 6M18 15c2 .5 3 2 3 5",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19 12l2-1-1-3-2 .3-1.4-1.4.3-2-3-1-1 2h-2l-1-2-3 1 .3 2L6 7.3 4 7l-1 3 2 1v2l-2 1 1 3 2-.3 1.4 1.4-.3 2 3 1 1-2h2l1 2 3-1-.3-2 1.4-1.4 2 .3 1-3-2-1z",
  shield: "M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6zM9 12l2 2 4-4",
  logout: "M9 4H5v16h4M16 8l4 4-4 4M20 12H10",
  collapse: "M15 6l-6 6 6 6",
  expand: "M9 6l6 6-6 6",
};

export function Icon({ name }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name] || ICONS.shield} />
    </svg>
  );
}
