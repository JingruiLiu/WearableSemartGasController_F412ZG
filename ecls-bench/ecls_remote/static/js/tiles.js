// Value tiles (the left column): the latest value of each measured channel, its target,
// and a bar showing where the value sits in its range.
//
// The bar needs a real range (min/max), which only a descriptor can give (M2): without one
// the tile shows no bar rather than a misleading auto-scaled one.

const STALE_MS = 3000;

export function fmt(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  if (Math.abs(v) >= 10000 || Number.isInteger(v)) return v.toFixed(0);
  return String(Number(v.toPrecision(5)));
}

export class Tiles {
  constructor(el, store) {
    this.el = el;
    this.store = store;
    this.tiles = [];
  }

  // entries: [{ key, ch, target }], one per tile; colors: key -> CSS color.
  build(entries, colors, { compact = false } = {}) {
    this.el.replaceChildren();
    this.tiles = entries.map((g) => {
      const tile = document.createElement("div");
      tile.className = `tile${compact ? " compact" : ""}`;
      tile.innerHTML =
        '<div class="tile-head"><span class="swatch"></span><span class="tile-label"></span></div>' +
        '<div class="tile-value"><span class="num">–</span> <span class="unit"></span></div>' +
        '<div class="tile-target" hidden>target <span class="num"></span></div>' +
        '<div class="tile-bar" hidden><div class="fill"></div><div class="mark"></div></div>';
      tile.querySelector(".swatch").style.background = colors.get(g.key);
      tile.querySelector(".tile-label").textContent = g.ch.label;
      tile.querySelector(".unit").textContent = g.ch.unit || "";
      this.el.appendChild(tile);
      return {
        g, tile,
        value: tile.querySelector(".tile-value .num"),
        target: tile.querySelector(".tile-target"),
        targetNum: tile.querySelector(".tile-target .num"),
        bar: tile.querySelector(".tile-bar"),
      };
    });
  }

  update() {
    const now = Date.now();
    for (const t of this.tiles) {
      const m = t.g.ch;
      const last = this.store.latest(m.sid, m.id);
      t.value.textContent = fmt(last && last.v);
      t.tile.classList.toggle("stale", !last || now - last.t > STALE_MS);

      let tv = null;
      if (t.g.target) {
        const lt = this.store.latest(t.g.target.sid, t.g.target.id);
        tv = lt && lt.v;
        t.target.hidden = false;
        t.targetNum.textContent = `${fmt(tv)}${t.g.target.unit ? " " + t.g.target.unit : ""}`;
      }

      const lo = m.min, hi = m.max;
      if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo && last) {
        const pos = (x) => `${Math.min(100, Math.max(0, ((x - lo) / (hi - lo)) * 100))}%`;
        t.bar.hidden = false;
        t.bar.querySelector(".fill").style.width = pos(last.v);
        const mark = t.bar.querySelector(".mark");
        mark.hidden = tv === null;
        if (tv !== null) mark.style.left = pos(tv);
      }
    }
  }
}
