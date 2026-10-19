// The auto-generated dashboard: tiles on the left, plots in the middle, built from whatever
// channels the devices report. Nothing to configure: a new channel appears on its own.
//
// One render loop drives every plot, so they all share the same time window and scroll in
// step. It redraws at most RENDER_FPS times a second, and only plots that are visible.

import { groupChannels } from "./groups.js";
import { Plot } from "./plot.js";
import { Tiles } from "./tiles.js";

const RENDER_FPS = 20;
const SLOTS = 8;            // categorical colours --series-1..8, given out in order, never reused

export class Dashboard {
  constructor(els, store) {
    this.els = els;
    this.store = store;
    this.plots = new Map();          // group key -> Plot
    this.colorSlot = new Map();      // group key -> slot number (stable for the whole session)
    this.signature = "";
    this.startedAt = new Map();      // sid -> ms of first connect
    this.tiles = new Tiles(els.tiles, store);
    this.diagTiles = new Tiles(els.diagTiles, store);
    this.groups = { main: [], diag: [] };

    const self = this;
    this.view = {
      windowMs: 30_000, axis: "since", paused: false, pausedAt: 0, zoom: null, x0: 0, x1: 0,
      t0: (sid) => self.startedAt.get(sid),
      zoomTo(a, b) { this.zoom = [Math.min(a, b), Math.max(a, b)]; self.setPaused(true); },
      resetZoom() { this.zoom = null; self.dirty = true; self.syncToolbar(); },
      redraw() { self.dirty = true; },
    };
    this.dirty = true;
    this.lastVersion = -1;
    this.lastFrame = 0;
    this.lastTiles = 0;
    this.bindToolbar();
    window.addEventListener("themechange", () => this.rebuildPlots());
    els.diagSection.addEventListener("toggle", () => { this.dirty = true; });
    requestAnimationFrame((t) => this.frame(t));
  }

  // ---------------------------------------------------------------- toolbar
  bindToolbar() {
    const e = this.els;
    e.window.addEventListener("change", () => {
      this.view.windowMs = Number(e.window.value) * 1000;
      this.view.zoom = null;
      this.dirty = true;
      this.syncToolbar();
    });
    e.axis.addEventListener("change", () => { this.view.axis = e.axis.value; this.rebuildPlots(); });
    e.pause.addEventListener("click", () => this.setPaused(!this.view.paused));
    e.resetZoom.addEventListener("click", () => this.view.resetZoom());
  }

  setPaused(p) {
    if (p && !this.view.paused) this.view.pausedAt = Date.now();
    if (!p) this.view.zoom = null;
    this.view.paused = p;
    this.dirty = true;
    this.syncToolbar();
  }

  syncToolbar() {
    const e = this.els;
    e.pause.textContent = this.view.paused ? "Resume" : "Pause";
    e.pause.classList.toggle("active", this.view.paused);
    e.resetZoom.hidden = !this.view.zoom;
  }

  // --------------------------------------------------------------- channels
  setSessions(sessions) {
    const channels = [];
    for (const s of sessions) {
      if (s.started_at) this.startedAt.set(s.sid, s.started_at);
      for (const [id, ch] of Object.entries(s.channels)) channels.push({ sid: s.sid, id, ...ch });
    }
    const sig = JSON.stringify(channels.map((c) => [c.sid, c.id, c.label, c.unit, c.min, c.max]));
    if (sig === this.signature) return;
    this.signature = sig;
    this.groups = groupChannels(channels);
    for (const g of this.groups.main) {
      if (!this.colorSlot.has(g.key) && this.colorSlot.size < SLOTS) this.colorSlot.set(g.key, this.colorSlot.size + 1);
    }
    this.els.empty.hidden = channels.length > 0;
    this.els.diagSection.hidden = this.groups.diag.length === 0;
    this.els.diagCount.textContent = this.groups.diag.length ? `(${this.groups.diag.length})` : "";
    this.rebuild();
  }

  // Groups past the 8th, and diagnostics, are drawn in neutral ink rather than a cycled hue.
  color(key) {
    const slot = this.colorSlot.get(key);
    return getComputedStyle(document.documentElement).getPropertyValue(slot ? `--series-${slot}` : "--series-neutral").trim();
  }

  colors(groups) {
    return new Map(groups.map((g) => [g.key, this.color(g.key)]));
  }

  rebuild() {
    const { main, diag } = this.groups;
    this.tiles.build(main, this.colors(main));
    this.diagTiles.build(diag, this.colors(diag), { compact: true });

    // Keep plots whose group didn't change (no flicker); replace the rest.
    const want = new Map();
    for (const [list, container] of [[main, this.els.plots], [diag, this.els.diagPlots]]) {
      for (const g of list) want.set(g.key, { g, container });
    }
    const same = (a, b) => a.measured.id === b.measured.id && a.measured.label === b.measured.label &&
      (a.target && a.target.id) === (b.target && b.target.id);
    for (const [key, p] of this.plots) {
      const w = want.get(key);
      if (!w || !same(w.g, p.group) || p.el.parentElement !== w.container) { p.destroy(); this.plots.delete(key); }
    }
    for (const [key, { g, container }] of want) {
      let p = this.plots.get(key);
      if (!p) { p = new Plot(container, g, this.color(key), this.store, this.view); this.plots.set(key, p); }
      container.appendChild(p.el);      // re-append in group order
    }
    this.els.plots.classList.toggle("many", main.length > 3);
    this.dirty = true;
  }

  rebuildPlots() {
    for (const p of this.plots.values()) p.destroy();
    this.plots.clear();
    this.rebuild();                    // canvas colours are read once, at creation
  }

  // ------------------------------------------------------------ render loop
  frame(now) {
    requestAnimationFrame((t) => this.frame(t));
    if (now - this.lastFrame < 1000 / RENDER_FPS) return;
    this.lastFrame = now;

    const v = this.view;
    const live = !v.paused;
    if (v.zoom) { [v.x0, v.x1] = v.zoom; }
    else {
      v.x1 = live ? Date.now() : v.pausedAt;
      v.x0 = v.x1 - v.windowMs;
    }
    const changed = this.store.version !== this.lastVersion;
    if (live || changed || this.dirty) {
      const diagOpen = this.els.diagSection.open;
      for (const p of this.plots.values()) {
        if (p.el.parentElement === this.els.diagPlots && !diagOpen) continue;
        p.draw();
      }
      this.lastVersion = this.store.version;
      this.dirty = false;
    }
    if (now - this.lastTiles > 200) {
      this.lastTiles = now;
      this.tiles.update();
      this.diagTiles.update();
    }
  }
}
