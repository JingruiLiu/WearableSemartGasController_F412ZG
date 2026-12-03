// Value tile: the latest value of one channel and its target. One tile per channel; the
// workspace places them (M4). (No bar under the number: it didn't add anything.)
//
// recentScale() is shared with the gauge: its Automatic scale (a range around the last minute
// of values, steady unless the values leave it).

import { autoScale } from "./layoutmodel.js";
import { lowerBound } from "./store.js";

const STALE_MS = 3000;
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

    if (this.g.target) {
      const lt = this.store.latest(this.g.target.sid, this.g.target.id);
      this.targetNum.textContent = `${fmt(lt && lt.v)}${this.g.target.unit ? " " + this.g.target.unit : ""}`;
    }

  }

  destroy() {
    this.el.remove();
  }
}
