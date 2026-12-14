// Little moments of delight, all plain DOM + Web Animations (no libraries):
//  - flyToCart: the dish flies in an arc into the basket, which bounces; phones give a tiny buzz
//  - tilt: menu cards lean towards the pointer in 3D with a soft glare
//  - reveal: elements float up as they scroll into view
//  - confetti: a burst in brand colours (order placed, booking confirmed)
//  - pageTransition: smooth cross-fade between pages where the browser supports it
// Everything is skipped for people who ask their device for reduced motion.

export const calm = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// Haptics. In the Pure Vegi app the phone's own haptic engine is used (iPhone + Android);
// on the website, Android Chrome vibrates briefly. kind: a number (ms) or "success".
export function buzz(kind = 12) {
  if (window.ReactNativeWebView) {
    try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: "haptic", kind: kind === "success" ? "success" : kind >= 15 ? "medium" : "light" })); } catch { /* ignore */ }
    return;
  }
  // Phones only allow vibration after the person has tapped the page.
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
  try { navigator.vibrate?.(kind === "success" ? [20, 40, 20] : kind); } catch { /* not supported (iPhone Safari) */ }
}

export function flyToCart(fromEl) {
  const cart = document.querySelector(".cart-btn");
  if (!cart) return;
  const bounce = () => {
    cart.classList.remove("cart-bump");
    void cart.offsetWidth; // restart the animation
    cart.classList.add("cart-bump");
  };
  buzz();
  if (calm() || !fromEl) { bounce(); return; }
  const a = fromEl.getBoundingClientRect();
  const b = cart.getBoundingClientRect();
  const ghost = fromEl.cloneNode(true);
  const size = Math.min(140, a.width);
  Object.assign(ghost.style, {
    position: "fixed", left: `${a.left + a.width / 2 - size / 2}px`, top: `${a.top + a.height / 2 - size / 2}px`,
    width: `${size}px`, height: `${size}px`, margin: 0, borderRadius: "50%", objectFit: "cover", overflow: "hidden",
    zIndex: 9999, pointerEvents: "none", boxShadow: "0 18px 40px rgba(0,0,0,.35)",
  });
  document.body.appendChild(ghost);
  const dx = b.left + b.width / 2 - (a.left + a.width / 2);
  const dy = b.top + b.height / 2 - (a.top + a.height / 2);
  const anim = ghost.animate([
    { transform: "translate(0,0) scale(1) rotate(0deg)", opacity: 1 },
    { transform: `translate(${dx * 0.5}px, ${dy * 0.5 - 140}px) scale(.7) rotate(-120deg)`, opacity: 1, offset: 0.5 },
    { transform: `translate(${dx}px, ${dy}px) scale(.12) rotate(-300deg)`, opacity: 0.6 },
  ], { duration: 780, easing: "cubic-bezier(.45,.05,.55,.95)" });
  // A liquid trail: little green drops follow the dish along the same arc, a moment behind it.
  const drops = Array.from({ length: 6 }, (_, i) => {
    const d = document.createElement("span");
    const r = 14 - i * 1.6;
    Object.assign(d.style, {
      position: "fixed", left: `${a.left + a.width / 2 - r / 2}px`, top: `${a.top + a.height / 2 - r / 2}px`, width: `${r}px`, height: `${r}px`,
      borderRadius: "50%", background: "radial-gradient(circle at 35% 30%, #bfe7cf, #3f9a6b 55%, #0b5a48)", zIndex: 9998, pointerEvents: "none", opacity: 0,
    });
    document.body.appendChild(d);
    d.animate([
      { transform: "translate(0,0) scale(1)", opacity: 0.9 },
      { transform: `translate(${dx * 0.5}px, ${dy * 0.5 - 140}px) scale(.9)`, opacity: 0.8, offset: 0.5 },
      { transform: `translate(${dx}px, ${dy}px) scale(.3)`, opacity: 0 },
    ], { duration: 780, delay: 40 + i * 45, easing: "cubic-bezier(.45,.05,.55,.95)", fill: "both" }).onfinish = () => d.remove();
    return d;
  });
  anim.onfinish = () => { ghost.remove(); bounce(); splash(cart); };
  void drops;
}

// A green ring and a few drops burst out of the basket when the dish lands.
function splash(el) {
  const b = el.getBoundingClientRect();
  const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
  const ring = document.createElement("span");
  Object.assign(ring.style, {
    position: "fixed", left: `${cx - 30}px`, top: `${cy - 30}px`, width: "60px", height: "60px", borderRadius: "50%",
    border: "3px solid #3f9a6b", zIndex: 9999, pointerEvents: "none",
  });
  document.body.appendChild(ring);
  ring.animate([{ transform: "scale(.3)", opacity: 0.9 }, { transform: "scale(2.2)", opacity: 0 }],
    { duration: 600, easing: "cubic-bezier(.2,.8,.2,1)" }).onfinish = () => ring.remove();
  for (let i = 0; i < 7; i++) {
    const ang = (Math.PI * 2 * i) / 7 + Math.random() * 0.4, dist = 34 + Math.random() * 22, r = 5 + Math.random() * 4;
    const d = document.createElement("span");
    Object.assign(d.style, {
      position: "fixed", left: `${cx - r / 2}px`, top: `${cy - r / 2}px`, width: `${r}px`, height: `${r}px`, borderRadius: "50%",
      background: i % 3 ? "#3f9a6b" : "#f2a65a", zIndex: 9999, pointerEvents: "none",
    });
    document.body.appendChild(d);
    d.animate([
      { transform: "translate(0,0) scale(1)", opacity: 1 },
      { transform: `translate(${Math.cos(ang) * dist}px, ${Math.sin(ang) * dist + 14}px) scale(.4)`, opacity: 0 },
    ], { duration: 520 + Math.random() * 200, easing: "cubic-bezier(.2,.8,.3,1)" }).onfinish = () => d.remove();
  }
}

// 3D tilt towards the pointer (mouse / pen only, so scrolling on phones is untouched).
export function tiltProps() {
  if (calm()) return {};
  return {
    onPointerMove(e) {
      if (e.pointerType === "touch") return;
      const el = e.currentTarget;
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width - 0.5;
      const y = (e.clientY - r.top) / r.height - 0.5;
      el.style.transform = `perspective(900px) rotateX(${(-y * 8).toFixed(2)}deg) rotateY(${(x * 10).toFixed(2)}deg) translateY(-4px)`;
      el.style.setProperty("--gx", `${(x + 0.5) * 100}%`);
      el.style.setProperty("--gy", `${(y + 0.5) * 100}%`);
    },
    onPointerLeave(e) { e.currentTarget.style.transform = ""; },
  };
}

// Float elements up as they enter the screen. Returns a cleanup function.
export function reveal(root = document, selector = ".reveal") {
  const els = [...root.querySelectorAll(selector)];
  if (calm() || !("IntersectionObserver" in window)) { els.forEach((e) => e.classList.add("in")); return () => {}; }
  const io = new IntersectionObserver((entries) => {
    entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); } });
  }, { rootMargin: "0px 0px -8% 0px" });
  els.forEach((e, i) => { e.style.setProperty("--d", `${(i % 6) * 60}ms`); io.observe(e); });
  return () => io.disconnect();
}

const COLOURS = ["#f2a65a", "#023e32", "#0b5a48", "#f6f1e4", "#e85d3a", "#8bc34a"];
export function confetti({ count = 140, y = 0.35 } = {}) {
  if (calm()) return;
  const c = document.createElement("canvas");
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  Object.assign(c.style, { position: "fixed", inset: 0, width: "100vw", height: "100vh", pointerEvents: "none", zIndex: 9998 });
  c.width = innerWidth * dpr; c.height = innerHeight * dpr;
  document.body.appendChild(c);
  const ctx = c.getContext("2d");
  ctx.scale(dpr, dpr);
  const parts = Array.from({ length: count }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * 120, y: innerHeight * y,
    vx: (Math.random() - 0.5) * 14, vy: -Math.random() * 13 - 5, g: 0.32 + Math.random() * 0.1,
    w: 6 + Math.random() * 7, h: 8 + Math.random() * 10, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4,
    col: COLOURS[(Math.random() * COLOURS.length) | 0], round: Math.random() < 0.3,
  }));
  const start = performance.now();
  const step = (t) => {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    const life = (t - start) / 2600;
    parts.forEach((p) => {
      p.vy += p.g; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.globalAlpha = Math.max(0, 1 - life * life);
      ctx.fillStyle = p.col;
      if (p.round) { ctx.beginPath(); ctx.arc(0, 0, p.w / 2, 0, 7); ctx.fill(); } else ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.cos(t / 120 + p.r));
      ctx.restore();
    });
    if (life < 1) requestAnimationFrame(step); else c.remove();
  };
  requestAnimationFrame(step);
  buzz("success");
}

// Cross-fade pages (Chrome, Edge, Safari 18+). Elsewhere the page just changes, as before.
export function pageTransition(update) {
  if (calm() || !document.startViewTransition) { update(); return; }
  document.startViewTransition(update);
}

// Order placed: deep-green liquid rises up the screen with a wavy surface, a tick draws itself with
// "Thank you!", then the liquid drains away. Resolves when it has gone (confetti can follow).
export function liquidThanks(title = "Thank you!", sub = "Your order is with our kitchen") {
  return new Promise((done) => {
    if (calm()) { done(); return; }
    const NS = "http://www.w3.org/2000/svg";
    const box = document.createElement("div");
    Object.assign(box.style, { position: "fixed", inset: 0, zIndex: 9997, pointerEvents: "none" });
    const svg = document.createElementNS(NS, "svg");
    Object.assign(svg.style, { position: "absolute", inset: 0, width: "100%", height: "100%" });
    const back = document.createElementNS(NS, "path");
    back.setAttribute("fill", "#3f9a6b");
    back.setAttribute("opacity", ".55");
    const front = document.createElementNS(NS, "path");
    front.setAttribute("fill", "#023e32");
    svg.append(back, front);
    const msg = document.createElement("div");
    msg.innerHTML = `<svg viewBox="0 0 52 52" width="84" height="84" aria-hidden="true"><circle cx="26" cy="26" r="24" fill="none" stroke="#f6f1e4" stroke-width="3" opacity=".35"/><path d="M15 27 l8 8 l15 -17" fill="none" stroke="#f6f1e4" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" pathLength="1" style="stroke-dasharray:1;stroke-dashoffset:1;transition:stroke-dashoffset .6s cubic-bezier(.6,0,.2,1) .15s"/></svg>`
      + `<div style="font:800 clamp(34px,7vw,60px)/1.05 Rubik,system-ui,sans-serif;margin-top:14px">${title}</div>`
      + `<div style="font:600 18px/1.4 'Nunito Sans',system-ui,sans-serif;opacity:.85;margin-top:8px">${sub}</div>`;
    Object.assign(msg.style, { position: "absolute", inset: 0, display: "grid", placeContent: "center", justifyItems: "center", textAlign: "center",
      color: "#f6f1e4", opacity: 0, transform: "translateY(16px) scale(.96)", transition: "opacity .35s, transform .5s cubic-bezier(.2,.8,.2,1)", padding: "0 20px" });
    box.append(svg, msg);
    document.body.appendChild(box);
    buzz("success");

    const RISE = 750, HOLD = 1300, DRAIN = 750, t0 = performance.now();
    const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
    const wave = (level, w, h, t, amp, phase) => {
      const y = h * (1 - level) - (level > 0.98 ? 40 : 0);
      let d = `M0,${h} L0,${y}`;
      for (let x = 0; x <= w + 20; x += 20) d += ` L${x},${y + Math.sin(x / 70 + t * 5 + phase) * amp}`;
      return `${d} L${w},${h} Z`;
    };
    let shown = false;
    const step = (now) => {
      const e = now - t0, w = innerWidth, h = innerHeight;
      let level;
      if (e < RISE) level = ease(e / RISE) * 1.08;
      else if (e < RISE + HOLD) level = 1.08;
      else level = 1.08 * (1 - ease(Math.min(1, (e - RISE - HOLD) / DRAIN)));
      const amp = 10 + 14 * Math.abs(Math.sin(e / 300));
      back.setAttribute("d", wave(Math.min(1.1, level + 0.04), w, h, e / 1000, amp, 1.4));
      front.setAttribute("d", wave(level, w, h, e / 1000, amp * 0.8, 0));
      if (!shown && e > RISE * 0.8) {
        shown = true;
        msg.style.opacity = 1; msg.style.transform = "none";
        msg.querySelector("path").style.strokeDashoffset = 0;
      }
      if (e > RISE + HOLD - 250) { msg.style.opacity = 0; msg.style.transform = "translateY(-12px)"; }
      if (e < RISE + HOLD + DRAIN) requestAnimationFrame(step);
      else { box.remove(); done(); }
    };
    requestAnimationFrame(step);
  });
}
