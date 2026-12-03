// Value tile: the latest value of one channel and its target. One tile per channel; the
// workspace places them (M4). (No bar under the number: it didn't add anything.)
//
// recentScale() is shared with the gauge: its Automatic scale (a range around the last minute
// of values, steady unless the values leave it).

import { autoScale } from "./layoutmodel.js";
import { lowerBound } from "./store.js";

const STALE_MS = 3000;
const UNIT_K = 0.42;                // the unit is this fraction of the number's size...
const UNIT_MIN = 11;                // ...but never smaller than this (px)
const NUM_MIN = 12, NUM_MAX = 220;  // the number's size range (px)
const LINE_K = 1.15;                // line height of the number

let measureCtx = null;              // one canvas for measuring text, shared by all tiles
function textWidth(text, font) {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}
const AUTO_WINDOW_MS = 60_000;      // automatic scales follow the last minute of values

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
      '<div class="tile-stale" hidden>no new data</div>';
    tile.querySelector(".swatch").style.background = color;
    tile.querySelector(".tile-label").textContent = entry.ch.label;
    tile.querySelector(".unit").textContent = entry.ch.unit || "";
    // Whether there is a target is known now, from the channel: show its line from the start
    // (empty until values arrive) so the tile never changes size later. A tile that grows
    // shoves its neighbours around in the layout.
    tile.querySelector(".tile-target").hidden = !entry.target;
    container.appendChild(tile);
    this.el = tile;
    this.value = tile.querySelector(".tile-value .num");
    this.target = tile.querySelector(".tile-target");
    this.targetNum = tile.querySelector(".tile-target .num");
    this.staleNote = tile.querySelector(".tile-stale");
    this.unit = tile.querySelector(".tile-value .unit");
    this.head = tile.querySelector(".tile-head");
    this.fitFor = "";
    // The number (and its unit) fill the tile: fitted to its width and height whenever the
    // tile is resized or the number gets longer/shorter (not on every new value).
    this.resizer = new ResizeObserver(() => this.fit(true));
    this.resizer.observe(tile);
    this.update();
  }

  fit(force = false) {
    const text = this.value.textContent;
    const shape = text.replace(/\d/g, "0");            // tabular figures: only the length matters
    if (!force && shape === this.fitFor) return;
    const box = this.el;
    if (!box.isConnected || !box.clientWidth) return;
    this.fitFor = shape;
    const cs = getComputedStyle(box);
    const w = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
    let h = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - this.head.offsetHeight;
    for (const x of [this.target, this.staleNote]) h -= x.offsetHeight;     // 0 when hidden
    const family = getComputedStyle(this.value).fontFamily;
    const unit = this.unit.textContent;
    // Widths at 100px; text width grows in proportion to the font size.
    const numW = textWidth(shape, `600 100px ${family}`);
    const unitW = unit ? textWidth(" " + unit, `400 ${100 * UNIT_K}px ${family}`) : 0;
    let size = Math.min((w * 100) / (numW + unitW), (h - 4) / LINE_K);
    size = Math.max(NUM_MIN, Math.min(NUM_MAX, Math.floor(size)));
    this.value.style.fontSize = `${size}px`;
    this.unit.style.fontSize = `${Math.max(UNIT_MIN, Math.round(size * UNIT_K))}px`;
  }

  update() {
    const m = this.g.ch;
    const last = this.store.latest(m.sid, m.id);
    // No new value for a while: dashes, not a stale number that looks current.
    const stale = !last || Date.now() - last.t > STALE_MS;
    this.value.textContent = stale ? "– –" : fmt(last.v);
    this.el.classList.toggle("stale", stale);
    if (this.staleNote.hidden !== !(stale && last)) { this.staleNote.hidden = !(stale && last); this.fitFor = ""; }

    if (this.g.target) {
      const lt = this.store.latest(this.g.target.sid, this.g.target.id);
      this.targetNum.textContent = `${fmt(lt && lt.v)}${this.g.target.unit ? " " + this.g.target.unit : ""}`;
    }
    this.fit();

  }

  destroy() {
    this.resizer.disconnect();
    this.el.remove();
  }
}
