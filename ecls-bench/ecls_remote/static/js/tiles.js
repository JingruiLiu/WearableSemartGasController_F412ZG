// Value tile: the latest value of one channel, its target, and a bar showing where the value
// sits in its range. One tile per channel; the workspace places them (M4).
//
// The bar's scale (⚙ Range): Automatic (default: a range around the last minute of values,
// steady unless the values leave it), Device (the setup file's / descriptor's min..max) or Fixed.

import { autoScale } from "./layoutmodel.js";
import { lowerBound } from "./store.js";

const STALE_MS = 3000;
const AUTO_WINDOW_MS = 60_000;      // automatic scales follow the last minute of values
const AUTO_EVERY_MS = 1000;         // ... checked once a second

// Recent values of a channel, for an automatic scale. Returns [lo, hi] or the current one.
export function recentScale(store, ch, current) {
  const s = store.get(ch.sid, ch.id);
  if (!s || !s.t.length) return current;
  const end = s.t[s.t.length - 1];
  return autoScale(s.v.slice(lowerBound(s.t, end - AUTO_WINDOW_MS)), current);
}

export function fmt(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  if (Math.abs(v) >= 10000 || Number.isInteger(v)) return v.toFixed(0);
  return String(Number(v.toPrecision(5)));
}

export class Tile {
  // entry: { key, ch, target, scale }; scale: { mode: "auto" } or { lo, hi }; compact: smaller number
  constructor(container, entry, color, store, { compact = false } = {}) {
    this.g = entry;
    this.store = store;
    const tile = document.createElement("div");
    tile.className = `tile${compact ? " compact" : ""}`;
    tile.innerHTML =
      '<div class="tile-head"><span class="swatch"></span><span class="tile-label"></span></div>' +
      '<div class="tile-value"><span class="num">–</span> <span class="unit"></span></div>' +
      '<div class="tile-target" hidden>target <span class="num"></span></div>' +
      '<div class="tile-bar" hidden><div class="fill"></div><div class="mark"></div></div>' +
      '<div class="tile-stale" hidden>no new data</div>';
    tile.querySelector(".swatch").style.background = color;
    tile.querySelector(".tile-bar .fill").style.background = color;     // the bar in the line's colour
    tile.querySelector(".tile-label").textContent = entry.ch.label;
    tile.querySelector(".unit").textContent = entry.ch.unit || "";
    // Whether there is a target line and a range bar is known now, from the channel: show them
    // from the start (empty until values arrive) so the tile never changes size later. A tile
    // that grows shoves its neighbours around in the layout.
    this.scale = entry.scale || { mode: "auto" };
    this.auto = this.scale.mode === "auto";
    this.range = this.auto ? null : [this.scale.lo, this.scale.hi];
    this.autoAt = 0;
    this.hasRange = true;                     // always a bar: automatic needs no range from the device
    tile.querySelector(".tile-target").hidden = !entry.target;
    tile.querySelector(".tile-bar").hidden = !this.hasRange;
    container.appendChild(tile);
    this.el = tile;
    this.value = tile.querySelector(".tile-value .num");
    this.target = tile.querySelector(".tile-target");
    this.targetNum = tile.querySelector(".tile-target .num");
    this.bar = tile.querySelector(".tile-bar");
    this.staleNote = tile.querySelector(".tile-stale");
    this.update();
  }

  update() {
    const m = this.g.ch;
    const last = this.store.latest(m.sid, m.id);
    // No new value for a while: dashes, not a stale number that looks current.
    const stale = !last || Date.now() - last.t > STALE_MS;
    this.value.textContent = stale ? "– –" : fmt(last.v);
    this.el.classList.toggle("stale", stale);
    this.staleNote.hidden = !(stale && last);

    let tv = null;
    if (this.g.target) {
      const lt = this.store.latest(this.g.target.sid, this.g.target.id);
      tv = lt && lt.v;
      this.targetNum.textContent = `${fmt(tv)}${this.g.target.unit ? " " + this.g.target.unit : ""}`;
    }

    if (this.auto && Date.now() - this.autoAt >= AUTO_EVERY_MS) {
      this.autoAt = Date.now();
      this.range = recentScale(this.store, m, this.range);
    }
    if (this.range && last) {
      const [lo, hi] = this.range;
      const pos = (x) => `${Math.min(100, Math.max(0, ((x - lo) / (hi - lo)) * 100))}%`;
      this.bar.querySelector(".fill").style.width = pos(last.v);
      const mark = this.bar.querySelector(".mark");
      mark.hidden = tv === null;
      if (tv !== null) mark.style.left = pos(tv);
    }
  }

  destroy() {
    this.el.remove();
  }
}
