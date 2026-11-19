// Value tile: the latest value of one channel, its target, and a bar showing where the value
// sits in its range. One tile per channel; the workspace places them (M4).
//
// The bar needs a real range (min/max), which only a descriptor can give (M2): without one
// the tile shows no bar rather than a misleading auto-scaled one.

const STALE_MS = 3000;

export function fmt(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  if (Math.abs(v) >= 10000 || Number.isInteger(v)) return v.toFixed(0);
  return String(Number(v.toPrecision(5)));
}

export class Tile {
  // entry: { key, ch, target }; compact: smaller number (diagnostics)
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
    const m = entry.ch;
    this.hasRange = Number.isFinite(m.min) && Number.isFinite(m.max) && m.max > m.min;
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

    const lo = m.min, hi = m.max;
    if (this.hasRange && last) {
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
