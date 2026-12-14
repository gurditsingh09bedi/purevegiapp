// The "liquid" band: a deep-green panel with a soft wavy edge that flows across a card,
// with glossy spheres floating inside. Plain SVG + requestAnimationFrame, no libraries.
// Used by the log in / create account card. Skipped (instant) for reduced motion.
import { calm } from "./fx.js";

const BALLS = [[0.12, 0.98, 0.12, 0], [0.34, 0.18, 0.055, 1.7], [0.08, 0.4, 0.04, 3.1], [0.42, 0.62, 0.032, 4.2]];
const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

/**
 * card: the element the band fills; svg: an empty <svg> covering it; restOf(): [L, R] for the current state
 * (0..1 of the card's width). Returns { swap(newRest, mid), sync(), stop() }.
 */
export function liquidBand(card, svg, restOf) {
  const id = `lq${Math.random().toString(36).slice(2, 8)}`;
  svg.innerHTML = `<defs>
    <radialGradient id="${id}b" cx="35%" cy="30%" r="70%"><stop offset="0" stop-color="#d8f3e3"/><stop offset=".35" stop-color="#5fb487"/><stop offset=".8" stop-color="#0b5a45"/><stop offset="1" stop-color="#033a2f"/></radialGradient>
    <linearGradient id="${id}f" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#035443"/><stop offset="1" stop-color="#012c23"/></linearGradient>
    <clipPath id="${id}c"><path/></clipPath></defs>
    <path class="lq-blob" fill="url(#${id}f)"/><g clip-path="url(#${id}c)">${BALLS.map(() => `<circle fill="url(#${id}b)"/>`).join("")}</g>`;
  const blob = svg.querySelector(".lq-blob");
  const clip = svg.querySelector("clipPath path");
  const circles = [...svg.querySelectorAll("circle")];
  let [L, R] = restOf();
  let vL = 0, vR = 0, busy = false, raf = 0, facing = 1;
  const t0 = performance.now();

  function draw(now) {
    const w = card.clientWidth, h = card.clientHeight, t = (now - t0) / 1000;
    let d = "";
    if (R - L > 0.002) {
      const base = Math.min(w * 0.05, 46);
      const ar = R >= 0.999 ? 0 : base + vR * w * 0.18;
      const al = L <= 0.001 ? 0 : base + vL * w * 0.18;
      const lx = L <= 0.001 ? -60 : L * w, rx = R >= 0.999 ? w + 60 : R * w;
      d = `M${lx < 0 ? -60 : lx + al * 0.35},0 L${rx > w ? w + 60 : rx + ar * 0.35},0 `;
      d += rx > w ? `L${w + 60},${h} ` : `C${rx + ar},${h * 0.33} ${rx - ar * 0.8},${h * 0.66} ${rx + ar * 0.55},${h} `;
      d += lx < 0 ? `L-60,${h} Z` : `L${lx + al * 0.55},${h} C${lx - al * 0.8},${h * 0.66} ${lx + al},${h * 0.33} ${lx + al * 0.35},0 Z`;
    }
    blob.setAttribute("d", d);
    clip.setAttribute("d", d);
    const cx = ((L + R) / 2) * w, span = Math.max((R - L) * w, 1);
    circles.forEach((c, i) => {
      const [bx, by, r, ph] = BALLS[i];
      c.setAttribute("cx", cx + (bx - 0.25) * span * 1.6 * facing + Math.sin(t * 0.7 + ph) * 10);
      c.setAttribute("cy", by * h + Math.cos(t * 0.9 + ph) * 12);
      c.setAttribute("r", r * Math.min(w, 900));
    });
    raf = requestAnimationFrame(draw);
  }
  raf = requestAnimationFrame(draw);

  const tween = (from, to, ms, set) => new Promise((done) => {
    const s = performance.now();
    let last = from;
    const step = (n) => {
      const k = Math.min(1, (n - s) / ms), v = from + (to - from) * ease(k);
      set(v, Math.abs(v - last) * 10);
      last = v;
      if (k < 1) requestAnimationFrame(step); else { set(to, 0); done(); }
    };
    requestAnimationFrame(step);
  });

  return {
    /** Flow to newRest = [L, R]. mid() runs while the band covers the card (swap the content then). */
    async swap(newRest, mid) {
      if (busy) return;
      busy = true;
      const [nl, nr] = newRest;
      if (calm()) { mid(); [L, R] = newRest; busy = false; return; }
      if (nl > L || (nl === L && nr > R)) { // flowing to the right: pour across, then drain from the left
        await tween(R, 1, 560, (v, s) => { R = v; vR = s; });
        L = Math.min(L, 1); mid(); facing = -1;
        await tween(L, nl, 620, (v, s) => { L = v; vL = s; });
        R = nr;
      } else { // flowing to the left
        await tween(L, 0, 560, (v, s) => { L = v; vL = s; });
        mid(); facing = 1;
        await tween(R, nr, 620, (v, s) => { R = v; vR = s; });
        L = nl;
      }
      vL = vR = 0;
      busy = false;
    },
    /** Jump to the resting place (e.g. after the window is resized). */
    sync() { if (!busy) [L, R] = restOf(); },
    stop() { cancelAnimationFrame(raf); },
  };
}
