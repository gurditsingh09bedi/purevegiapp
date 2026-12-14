import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { canBeVegan, ClosedBanner, DishCard, ItemModal } from "../components.jsx";
import { money } from "../format.js";
import { BusyMeter, ReviewsStrip, TodaysSpecial } from "../extras.jsx";
import FoodFilm from "../FoodFilm.jsx";
import { reveal } from "../fx.js";
import { openNow, useApp, useLoad } from "../state.jsx";

// ["friday","saturday","sunday"] -> "Fri–Sun"
function dayRange(days = []) {
  const short = (x) => x.slice(0, 1).toUpperCase() + x.slice(1, 3);
  if (!days.length) return "";
  const idx = days.map((x) => DAYS.indexOf(x));
  const consecutive = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  return days.length > 2 && consecutive ? `${short(days[0])}–${short(days.at(-1))}` : days.map(short).join(", ");
}

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const t12 = (hhmm) => {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "am" : "pm"}`;
};

export function MenuSection({ heading = "Our menu", banner = false }) {
  const menu = useLoad(() => api("/menu"));
  const [open, setOpen] = useState(null);
  const [active, setActive] = useState(null);
  const [veganOnly, setVeganOnly] = useState(false);

  useEffect(() => {
    if (menu.data?.length && active === null) setActive(menu.data[0].id);
  }, [menu.data, active]);

  const jump = (id) => {
    setActive(id);
    document.getElementById(`cat-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  // Liquid highlight under the category buttons: it stretches from the old one to the new one, then settles.
  const navRef = useRef(null);
  const blobRef = useRef(null);
  const prevBtn = useRef(null);
  useEffect(() => {
    const nav = navRef.current, blob = blobRef.current;
    const btn = nav?.querySelector(`[data-cat="${active}"]`);
    if (!btn || !blob) return undefined;
    const to = { left: btn.offsetLeft, width: btn.offsetWidth };
    const from = prevBtn.current;
    prevBtn.current = to;
    const place = (r) => { blob.style.left = `${r.left}px`; blob.style.width = `${r.width}px`; };
    btn.scrollIntoView?.({ block: "nearest", inline: "center", behavior: "smooth" });
    if (!from || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) { place(to); return undefined; }
    const l = Math.min(from.left, to.left), r = Math.max(from.left + from.width, to.left + to.width);
    place({ left: l, width: r - l }); // stretch like a drop of liquid…
    const t = setTimeout(() => place(to), 190); // …then pull in to the new one
    return () => clearTimeout(t);
  }, [active, menu.data]);

  // Cards float up as they scroll into view.
  const sectionRef = useRef(null);
  useEffect(() => (menu.data && sectionRef.current ? reveal(sectionRef.current) : undefined), [menu.data, veganOnly]);

  // The film's "See the pizzas" style buttons ask for a category by name.
  useEffect(() => {
    const on = (e) => {
      const want = (e.detail || "").toLowerCase();
      const cat = want && menu.data?.find((c) => c.name.toLowerCase().includes(want));
      if (cat) setTimeout(() => jump(cat.id), 450);
    };
    window.addEventListener("pv:menu", on);
    return () => window.removeEventListener("pv:menu", on);
  }, [menu.data]);

  return (
    <section id="menu" className="menu-section" ref={sectionRef}>
      {banner && (
        <div className="menu-banner">
          <picture>
            <source media="(max-width: 760px)" srcSet="/media/photo-spread-sm.webp" />
            <img src="/media/photo-spread.webp" alt="A Pure Vegi spread: wraps, pizza, burger, noodles, rice and fries" loading="lazy" decoding="async" />
          </picture>
          <div>
            <h2>Vegan, vegetarian, egg-free, meat-free</h2>
            <p>Pizza, burgers, wraps, noodles, stir fry and sides. Vegan options on every page.</p>
          </div>
        </div>
      )}
      {banner && <TodaysSpecial menu={menu.data} onOpen={setOpen} />}
      <div className="menu-head">
        <h2>{heading}</h2>
        <label className="switch">
          <input type="checkbox" checked={veganOnly} onChange={(e) => setVeganOnly(e.target.checked)} />
          <span>Vegan only</span>
        </label>
      </div>
      {menu.error && <p className="error">{menu.error.message}</p>}
      {menu.loading && !menu.data && <div className="skeleton-grid">{Array.from({ length: 6 }, (_, i) => <div key={i} className="skeleton" />)}</div>}
      {menu.data && (
        <>
          <nav className="cat-tabs" aria-label="Menu categories" ref={navRef}>
            <span className="cat-blob" ref={blobRef} aria-hidden="true" />
            {menu.data.map((c) => (
              <button key={c.id} data-cat={c.id} className={active === c.id ? "on" : ""} aria-current={active === c.id ? "true" : undefined}
                onClick={() => jump(c.id)}>{c.name}</button>
            ))}
          </nav>
          {menu.data.map((c) => {
            const items = c.items.filter((i) => !veganOnly || i.is_vegan || canBeVegan(i));
            if (!items.length) return null;
            return (
              <div key={c.id} id={`cat-${c.id}`} className="cat-block">
                <h3 className="cat-title">{c.name}</h3>
                <div className="dish-grid">
                  {items.map((i) => <DishCard key={i.id} item={i} onOpen={setOpen} />)}
                </div>
              </div>
            );
          })}
          {menu.data.length === 0 && <p className="muted">The menu is being updated. Please check back soon.</p>}
        </>
      )}
      {open && <ItemModal item={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

export default function Home() {
  const { restaurant, count, setCartOpen } = useApp();
  const open = openNow(restaurant);
  const d = restaurant?.delivery;
  const todayName = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "long" }).format(new Date()).toLowerCase();
  const today = restaurant?.opening_hours?.[todayName];
  const todayText = !today ? "" : today.closed ? "Closed today" : `Today ${t12(today.opens.slice(0, 5))}–${t12(today.closes.slice(0, 5))}`;

  return (
    <>
      <FoodFilm />
      {restaurant?.online_orders_paused && <p className="notice paused-banner">We're very busy right now and have paused online orders for a few minutes. Please try again shortly.</p>}

      <div className="closed-wrap"><ClosedBanner /><BusyMeter /></div>
      <section className="facts" aria-label="Opening and delivery">
        <div className="fact"><b>{open === null ? "Opening hours" : open ? "Open now" : "Closed now"}</b><span>{todayText}</span></div>
        {d?.enabled && <div className="fact"><b>Delivery {d.hours ? `today ${t12(d.hours[0].slice(0, 5))}–${t12(d.hours[1].slice(0, 5))}` : dayRange(d.days)}</b><span>{d.summary ? `${d.summary} · ` : ""}within about {d.minutes || 45} min</span></div>}
        {d && <div className="fact"><b>Free delivery within {d.free_radius_miles} miles</b><span>{money(d.fee_beyond_free_pence)} beyond that</span></div>}
        <div className="fact"><b>Collection</b><span>Ready when you arrive</span></div>
      </section>

      <MenuSection banner />

      <ReviewsStrip />

      <section className="visit">
        <div>
          <div className="visit-photo"><img src="/media/shopfront-night.webp" alt="The Pure Vegi shopfront on Soho Road at night" loading="lazy" decoding="async" /></div>
          <h2>Visit us</h2>
          <p>{restaurant?.address || "324 Soho Rd, Handsworth, Birmingham B21 9NA"}</p>
          <p><a href="tel:01215547949">{restaurant?.phone || "0121 554 7949"}</a></p>
          <p><a className="btn ghost" target="_blank" rel="noreferrer" href="https://www.google.com/maps/search/?api=1&query=Pure+Vegi+324+Soho+Rd+Birmingham+B21+9NA">Get directions</a></p>
        </div>
        <div>
          <h3>Opening hours</h3>
          <table className="hours">
            <tbody>
              {restaurant && DAYS.map((day) => {
                const h = restaurant.opening_hours[day];
                return (
                  <tr key={day}>
                    <td className="cap">{day}</td>
                    <td>{h.closed ? "Closed" : `${t12(h.opens.slice(0, 5))} – ${t12(h.closes.slice(0, 5))}`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {count > 0 && (
        <button className="float-cart" onClick={() => setCartOpen(true)}>View basket · {count} item{count > 1 ? "s" : ""}</button>
      )}
    </>
  );
}
