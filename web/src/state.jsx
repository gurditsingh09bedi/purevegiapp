// App-wide state: route, cart, restaurant info, logged-in customer.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { api, auth, store } from "./api.js";
import { pageTransition } from "./fx.js";

// --- Routing (plain paths, so table QR links like /t/<token> work) --------------------
const TABLE_HOURS = 3;

export function navigate(to) {
  pageTransition(() => {
    if (to !== window.location.pathname + window.location.search) window.history.pushState({}, "", to);
    window.dispatchEvent(new Event("pv:navigate"));
    window.scrollTo({ top: 0 });
  });
}

export function usePath() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    // flushSync: the new page must be on screen before the page transition takes its "after" snapshot
    const on = () => flushSync(() => setPath(window.location.pathname));
    window.addEventListener("popstate", on);
    window.addEventListener("pv:navigate", on);
    return () => {
      window.removeEventListener("popstate", on);
      window.removeEventListener("pv:navigate", on);
    };
  }, []);
  return path;
}

export function Link({ to, className, children, ...rest }) {
  return (
    <a
      href={to}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navigate(to);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}

// --- Inside the Pure Vegi phone app -----------------------------------------------
// The app (app/ folder) opens this website and sets window.PV_NATIVE = { pushToken, platform }
// before the page loads, then fires "pv:native" if the token arrives later.
export const native = () => (typeof window !== "undefined" && window.PV_NATIVE) || null;

// --- Cart --------------------------------------------------------------------------
// A line = one dish with one set of options. key keeps identical choices together.
const lineKey = (itemId, optionIds, notes) => `${itemId}|${[...optionIds].sort().join(",")}|${notes || ""}`;

const Ctx = createContext(null);

export function AppProvider({ children }) {
  const [cart, setCart] = useState(() => store.get("pv_cart", []));
  const [cartOpen, setCartOpen] = useState(false);
  const [restaurant, setRestaurant] = useState(null);
  const [user, setUser] = useState(null);
  // Table mode ({token, number, at}) after scanning a table's QR code. It ends by itself after 3 hours, so a
  // phone (or a staff member testing a QR code) isn't stuck on "Ordering to table 2" the next time.
  const [table, setTableRaw] = useState(() => {
    const t = store.get("pv_table", null);
    return t && t.at && Date.now() - t.at < TABLE_HOURS * 3600e3 ? t : null;
  });
  const setTable = useCallback((t) => setTableRaw(t ? { ...t, at: Date.now() } : null), []);

  useEffect(() => store.set("pv_cart", cart), [cart]);
  useEffect(() => store.set("pv_table", table), [table]);

  // Table mode follows the table, live: every 15 seconds (and as soon as the phone is unlocked) the website
  // asks for the table's bill. Once staff close the table ("Guests left" / paid and free), or the table is
  // removed, this phone leaves table mode by itself and says thanks.
  const [tableEnded, setTableEnded] = useState(null); // table number that just closed
  useEffect(() => {
    if (!table) return undefined;
    let live = true;
    const t = encodeURIComponent(table.token);
    const check = () => api(`/tables/qr/${t}/bill`, { quiet: true }).then(
      (bill) => {
        if (!live) return;
        if (table.session && bill.table_session_id !== table.session) end(); // closed, and new guests sat down
        else if (!table.session) setTableRaw((x) => (x ? { ...x, session: bill.table_session_id } : x));
      },
      (e) => {
        if (!live || e.status !== 404) return; // offline: try again later
        if (table.session || /valid/i.test(e.message || "")) end();
      },
    );
    const end = () => {
      if (window.location.pathname.startsWith("/t/")) navigate("/"); // first: the QR page would switch table mode back on
      setTableEnded(table.number);
      setTableRaw(null);
    };
    check();
    const i = setInterval(check, 15000);
    const wake = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", wake);
    return () => { live = false; clearInterval(i); document.removeEventListener("visibilitychange", wake); };
  }, [table?.token, table?.session]); // eslint-disable-line react-hooks/exhaustive-deps

  // In the app, register this phone for push notifications once the customer is logged in.
  useEffect(() => {
    if (!user) return undefined;
    const register = () => {
      const n = native();
      if (n?.pushToken) api("/auth/devices", { method: "POST", body: { push_token: n.pushToken, platform: n.platform || "android" }, quiet: true }).catch(() => {});
    };
    register();
    window.addEventListener("pv:native", register);
    return () => window.removeEventListener("pv:native", register);
  }, [user]);

  // A basket saved on this device can hold dishes that have since changed (menu updated, sold out,
  // option removed). Drop those quietly on load, so checkout never fails with "not available".
  useEffect(() => {
    api("/menu", { quiet: true }).then((menu) => {
      const items = new Map(menu.flatMap((c) => c.items).filter((i) => i.is_available).map((i) => [i.id, i]));
      setCart((c) => c.filter((l) => {
        const it = items.get(l.itemId);
        if (!it) return false;
        const opts = new Set(it.option_groups.flatMap((g) => g.options.filter((o) => o.is_available).map((o) => o.id)));
        return l.optionIds.every((id) => opts.has(id));
      }));
    }).catch(() => {});
  }, []);

  useEffect(() => {
    api("/restaurant").then(setRestaurant).catch(() => {});
    if (auth.token()) api("/auth/me").then(setUser).catch(() => auth.set(null));
  }, []);

  const add = useCallback((item, options, quantity, notes) => {
    const optionIds = options.map((o) => o.id);
    const key = lineKey(item.id, optionIds, notes);
    const unit = item.price_pence + options.reduce((s, o) => s + o.price_pence, 0);
    setCart((c) => {
      const found = c.find((l) => l.key === key);
      if (found) return c.map((l) => (l.key === key ? { ...l, quantity: Math.min(l.quantity + quantity, 50) } : l));
      return [...c, { key, itemId: item.id, name: item.name, optionIds, optionNames: options.map((o) => o.name), unit, quantity, notes }];
    });
  }, []);

  const setQty = useCallback((key, quantity) => {
    setCart((c) => (quantity <= 0 ? c.filter((l) => l.key !== key) : c.map((l) => (l.key === key ? { ...l, quantity } : l))));
  }, []);

  const value = useMemo(() => {
    const count = cart.reduce((s, l) => s + l.quantity, 0);
    const subtotal = cart.reduce((s, l) => s + l.unit * l.quantity, 0);
    return {
      cart, count, subtotal, add, setQty, clear: () => setCart([]),
      cartOpen, setCartOpen,
      restaurant, user, setUser,
      table, setTable, tableEnded, setTableEnded,
      logout: () => { auth.set(null); setUser(null); },
    };
  }, [cart, add, setQty, cartOpen, restaurant, user, table, tableEnded]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useApp = () => useContext(Ctx);

// --- Small helpers -----------------------------------------------------------------
export function useLoad(loader, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    loader()
      .then((data) => live && setState({ data, error: null, loading: false }))
      .catch((error) => live && setState({ data: null, error, loading: false }));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}

// Is the restaurant open right now (UK time)?
export function openNow(restaurant, at = new Date()) {
  if (!restaurant) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(at);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const day = get("weekday").toLowerCase();
  const hm = `${get("hour")}:${get("minute")}`;
  const h = restaurant.opening_hours?.[day];
  if (!h || h.closed) return false;
  return h.opens.slice(0, 5) <= hm && hm < h.closes.slice(0, 5);
}
