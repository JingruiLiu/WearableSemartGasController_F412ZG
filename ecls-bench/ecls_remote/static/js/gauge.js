// Dial gauge (M6), like Synex's: a 240° scale from the channel's min to max, a needle,
// and the value written out underneath, so reading it never depends on the needle alone.
//
// Only for channels whose descriptor says hint "gauge" AND gives a real min/max: a dial
// without a true range would be misleading, so those channels get a plot instead.

import { fmt } from "./tiles.js";

const NS = "http://www.w3.org/2000/svg";
const START = 150, SWEEP = 240;      // degrees, clockwise from 3 o'clock: 7 o'clock round to 5 o'clock
const CX = 100, CY = 96, R = 78;
const STALE_MS = 3000;

function svg(tag, attrs, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}

function point(angle, r) {
  const a = (angle * Math.PI) / 180;
  return [CX + r * Math.cos(a), CY + r * Math.sin(a)];
}

function arc(from, to, r) {
  const [x0, y0] = point(from, r), [x1, y1] = point(to, r);
  return `M ${x0} ${y0} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1} ${y1}`;
}

// Round tick spacing (1, 2, 2.5 or 5 x 10^n) giving about 5 intervals.
function tickStep(span) {
  const raw = span / 5, mag = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw * 0.99);
}

export class Gauge {
  constructor(container, ch, color, store) {
    this.ch = ch;
    this.store = store;
    this.lo = ch.min;
    this.hi = ch.max;
    this.el = document.createElement("div");
    this.el.className = "gauge";
    const s = svg("svg", { viewBox: "0 0 200 168", role: "img", "aria-label": `${ch.label} gauge` }, this.el);

    svg("path", { d: arc(START, START + SWEEP, R), class: "g-track" }, s);
    this.valueArc = svg("path", { d: "", class: "g-value", stroke: color }, s);

    const step = tickStep(this.hi - this.lo);
    for (let v = Math.ceil(this.lo / step) * step; v <= this.hi + step * 1e-6; v += step) {
      const a = this.angle(v);
      const [x0, y0] = point(a, R - 9), [x1, y1] = point(a, R - 17);
      svg("line", { x1: x0, y1: y0, x2: x1, y2: y1, class: "g-tick" }, s);
      const [tx, ty] = point(a, R - 28);
      svg("text", { x: tx, y: ty + 3.5, class: "g-label" }, s).textContent = fmt(Number(v.toPrecision(6)));
    }

    this.needle = svg("g", { class: "g-needle" }, s);
    svg("path", { d: `M ${CX - 4} ${CY} L ${CX} ${CY - (R - 38)} L ${CX + 4} ${CY} Z` }, this.needle);
    svg("circle", { cx: CX, cy: CY, r: 6, class: "g-hub" }, s);
    // Below the scale's end labels (they sit around CY + 25), so they never collide.
    this.valueText = svg("text", { x: CX, y: CY + 52, class: "g-reading" }, s);
    this.rangeText = svg("text", { x: CX, y: CY + 67, class: "g-range" }, s);

    const name = document.createElement("div");
    name.className = "g-name";
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.background = color;
    name.append(sw, document.createTextNode(ch.label));
    this.el.appendChild(name);
    container.appendChild(this.el);
    this.update();
  }

  angle(v) {
    const f = Math.min(1, Math.max(0, (v - this.lo) / (this.hi - this.lo)));
    return START + SWEEP * f;
  }

  update() {
    const last = this.store.latest(this.ch.sid, this.ch.id);
    const unit = this.ch.unit ? ` ${this.ch.unit}` : "";
    this.el.classList.toggle("stale", !last || Date.now() - last.t > STALE_MS);
    if (!last) {
      this.valueText.textContent = "–";
      return;
    }
    const v = last.v, a = this.angle(v);
    this.valueArc.setAttribute("d", a > START + 0.5 ? arc(START, a, R) : "");
    // The needle is drawn pointing up (270°); rotate it to the value's angle.
    this.needle.style.transform = `rotate(${a - 270}deg)`;
    this.valueText.textContent = `${fmt(v)}${unit}`;
    const over = v > this.hi, under = v < this.lo;
    this.rangeText.textContent = over ? "▲ above scale" : under ? "▼ below scale" : "";
    this.el.classList.toggle("out", over || under);
  }

  destroy() {
    this.el.remove();
  }
}
