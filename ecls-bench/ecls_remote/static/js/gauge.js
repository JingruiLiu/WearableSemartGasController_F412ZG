// Dial gauge (M6), like Synex's: a 240° scale from the channel's min to max, a needle,
// and the value written out underneath, so reading it never depends on the needle alone.
//
// Scale (⚙ Range): Automatic (default: round numbers around the last minute of values, redrawn
// only when the values leave it), Device (the setup file's / descriptor's min..max) or Fixed.
// A channel with a target shows it as a mark on the scale and as text under the value.
// The dial keeps its shape inside whatever box the layout gives it (any width and height).

import { fmt, recentScale } from "./tiles.js";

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
  // scale: { mode: "auto" } or { lo, hi }
  constructor(container, ch, color, store, target = null, scale = null) {
    this.ch = ch;
    this.target = target;
    this.store = store;
    this.auto = !scale || scale.mode === "auto";
    [this.lo, this.hi] = this.auto ? recentScale(store, ch, null) || [0, 100] : [scale.lo, scale.hi];
    this.autoAt = Date.now();
    this.el = document.createElement("div");
    this.el.className = "gauge";
    const name = document.createElement("div");
    name.className = "g-head";
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.background = color;
    const label = document.createElement("span");
    label.className = "g-title";
    label.textContent = ch.label;
    name.append(sw, label);
    this.el.appendChild(name);
    const s = svg("svg", { viewBox: "0 0 200 180", role: "img", "aria-label": `${ch.label} gauge`,
                           preserveAspectRatio: "xMidYMid meet" }, this.el);

    svg("path", { d: arc(START, START + SWEEP, R), class: "g-track" }, s);
    this.valueArc = svg("path", { d: "", class: "g-value", stroke: color }, s);

    this.ticks = svg("g", {}, s);
    this.drawScale();

    // Target: a short bar across the scale, in the target-line colour.
    this.targetMark = svg("line", { class: "g-target", x1: 0, y1: 0, x2: 0, y2: 0, visibility: "hidden" }, s);
    this.needle = svg("g", { class: "g-needle" }, s);
    svg("path", { d: `M ${CX - 4} ${CY} L ${CX} ${CY - (R - 38)} L ${CX + 4} ${CY} Z` }, this.needle);
    svg("circle", { cx: CX, cy: CY, r: 6, class: "g-hub" }, s);
    // Below the scale's end labels (they sit around CY + 25), so they never collide: the reading,
    // its target right under it, then (only when the value is off the scale) the warning.
    this.valueText = svg("text", { x: CX, y: CY + 50, class: "g-reading" }, s);
    this.targetText = svg("text", { x: CX, y: CY + 64, class: "g-target-text" }, s);
    this.rangeText = svg("text", { x: CX, y: CY + (target ? 77 : 64), class: "g-range" }, s);   // no target: its place

    container.appendChild(this.el);
    this.update();
  }

  drawScale() {
    this.ticks.replaceChildren();
    const step = tickStep(this.hi - this.lo);
    for (let v = Math.ceil(this.lo / step) * step; v <= this.hi + step * 1e-6; v += step) {
      const a = this.angle(v);
      const [x0, y0] = point(a, R - 9), [x1, y1] = point(a, R - 17);
      svg("line", { x1: x0, y1: y0, x2: x1, y2: y1, class: "g-tick" }, this.ticks);
      const [tx, ty] = point(a, R - 28);
      svg("text", { x: tx, y: ty + 3.5, class: "g-label" }, this.ticks).textContent = fmt(Number(v.toPrecision(6)));
    }
  }

  angle(v) {
    const f = Math.min(1, Math.max(0, (v - this.lo) / (this.hi - this.lo)));
    return START + SWEEP * f;
  }

  update() {
    if (this.auto && Date.now() - this.autoAt >= 1000) {     // automatic scale: once a second
      this.autoAt = Date.now();
      const r = recentScale(this.store, this.ch, [this.lo, this.hi]);
      if (r && (r[0] !== this.lo || r[1] !== this.hi)) { [this.lo, this.hi] = r; this.drawScale(); }
    }
    const last = this.store.latest(this.ch.sid, this.ch.id);
    const unit = this.ch.unit ? ` ${this.ch.unit}` : "";
    this.el.classList.toggle("stale", !last || Date.now() - last.t > STALE_MS);
    if (this.target) {
      const lt = this.store.latest(this.target.sid, this.target.id);
      if (lt && Number.isFinite(lt.v)) {
        const a = this.angle(lt.v), [x0, y0] = point(a, R + 7), [x1, y1] = point(a, R - 7);
        Object.entries({ x1: x0, y1: y0, x2: x1, y2: y1 }).forEach(([k, v]) => this.targetMark.setAttribute(k, v));
        this.targetMark.setAttribute("visibility", "visible");
        this.targetText.textContent = `target ${fmt(lt.v)}${unit}`;
      }
    }
    const stale = !last || Date.now() - last.t > STALE_MS;
    if (stale) {
      this.valueText.textContent = "– –";
      this.rangeText.textContent = last ? "no new data" : "";
      this.el.classList.remove("out");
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
