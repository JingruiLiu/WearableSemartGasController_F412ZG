// The dashboard: turns whatever the devices report (channels, controls, groups) into widgets
// for the workspace (workspace.js places them), and drives them all from one render loop.
// Nothing to configure: a new channel appears on its own.
//
// One render loop draws every visible plot, so they all share the same time window and scroll
// in step. It redraws at most RENDER_FPS times a second, and only what is on the active
// workspace.

import { ControlPanel } from "./controlpanel.js";
import { Gauge } from "./gauge.js";
import { groupChannels } from "./groups.js";
import { Plot } from "./plot.js";
import { Tile } from "./tiles.js";
import { Workspace } from "./workspace.js";

const RENDER_FPS = 20;
const SLOTS = 8;            // categorical colours --series-1..8, given out in order, never reused

export class Dashboard {
  constructor(els, store, panel, send) {
    this.els = els;
    this.store = store;
    this.panel = panel;
    this.colorSlot = new Map();      // channel key "sid|id" -> slot number (stable for the whole session)
    this.signature = "";
    this.startedAt = new Map();      // sid -> ms of first connect
    this.workspace = new Workspace(els.layout, send);

    const self = this;
    this.view = {
      windowMs: 30_000, axis: "since", paused: false, pausedAt: 0, zoom: null, x0: 0, x1: 0,
      notes: [],                       // [[t_ms, text]]: drawn as markers on the plots
      replay: null,                    // a Replay while replaying: its cursor is "now"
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
    window.addEventListener("themechange", () => this.workspace.rebuildContents());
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
    e.axis.addEventListener("change", () => { this.view.axis = e.axis.value; this.workspace.rebuildContents(); });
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

  // Swap what the widgets read from (live store <-> a recording), and rebuild them.
  setStore(store) {
    this.store = store;
    this.signature = "";
    this.startedAt.clear();
    this.dirty = true;
  }

  // --------------------------------------------------------------- channels
  setSessions(sessions, controls) {
    const channels = [];
    for (const s of sessions) {
      if (s.started_at) this.startedAt.set(s.sid, s.started_at);
      for (const [id, ch] of Object.entries(s.channels)) channels.push({ sid: s.sid, id, ...ch });
    }
    const descriptors = new Map(sessions.filter((s) => s.descriptor && s.desc_state === "ok")
      .map((s) => [s.sid, s.descriptor]));
    const key = layoutKey(sessions, descriptors);
    const sig = JSON.stringify([key, channels.map((c) => [c.sid, c.id, c.label, c.unit, c.min, c.max, c.hint, c.role]),
      controls.map((c) => [c.sid, c.id, ControlPanel.signature(c)]), new Set(controls.map((c) => c.sid)).size]);
    if (sig === this.signature) return;
    this.signature = sig;

    const groups = groupChannels(channels, descriptors);
    for (const g of groups.main) {
      for (const ch of [g.measured, ...g.extra]) {
        const k = `${ch.sid}|${ch.id}`;
        if (!this.colorSlot.has(k) && this.colorSlot.size < SLOTS) this.colorSlot.set(k, this.colorSlot.size + 1);
      }
    }
    this.workspace.setItems(this.items(groups, controls), key);
    this.dirty = true;
  }

  // Channels past the 8th, and diagnostics, are drawn in neutral ink rather than a cycled hue.
  color(key) {
    const slot = this.colorSlot.get(key);
    return getComputedStyle(document.documentElement).getPropertyValue(slot ? `--series-${slot}` : "--series-neutral").trim();
  }

  // Every widget this screen can show, in a sensible default order.
  items(groups, controls) {
    const items = new Map();
    const add = (it) => items.set(it.wid, it);
    const several = new Set(controls.map((c) => c.sid)).size > 1;

    for (const c of controls) {
      const key = `${c.sid}|${c.id}`;
      add({ wid: `ctl:${key}`, kind: "control", title: `Control: ${c.label}`, home: c.role === "tuning" ? "diag" : "main",
            w: 2, h: c.kind === "SP" ? 13 : 9, fit: true, sig: ControlPanel.signature(c) + several,
            make: (box) => this.panel.make(key, box) });
    }
    for (const [list, home] of [[groups.main, "main"], [groups.diag, "diag"]]) {
      for (const g of list) {
        if (!g.tile) continue;
        for (const [ch, target] of [[g.measured, g.target], ...g.extra.map((x) => [x, null])]) {
          const key = `${ch.sid}|${ch.id}`;
          add({ wid: `tile:${key}`, kind: "tile", title: `Value: ${ch.label}`, home, w: 2, h: 9, fit: true,
                sig: JSON.stringify([ch.label, ch.unit, ch.min, ch.max, target && target.id, this.color(key)]),
                make: (box) => new Tile(box, { key, ch, target }, this.color(key), this.store, { compact: home === "diag" }) });
        }
      }
    }
    for (const [list, home] of [[groups.main, "main"], [groups.diag, "diag"]]) {
      for (const g of list) {
        if (!g.plot) continue;
        const lines = [g.measured, ...g.extra];
        add({ wid: `plot:${g.key}`, kind: "plot", title: `Plot: ${g.title || g.measured.label}`, home,
              w: 10, h: home === "diag" ? 16 : 24, fit: false,
              sig: JSON.stringify([g.title, lines.map((c) => [c.id, c.label, c.unit]), g.target && g.target.id]),
              make: (box) => new Plot(box, g, lines.map((ch) => this.color(`${ch.sid}|${ch.id}`)), this.store, this.view) });
      }
    }
    for (const g of groups.main.filter((x) => x.gauge)) {
      add({ wid: `gauge:${g.key}`, kind: "gauge", title: `Gauge: ${g.measured.label}`, home: "main", w: 2, h: 21, fit: true,
            sig: JSON.stringify([g.measured.label, g.measured.unit, g.measured.min, g.measured.max]),
            make: (box) => new Gauge(box, g.measured, this.color(g.key), this.store) });
    }
    return items;
  }

  // ------------------------------------------------------------ render loop
  frame(now) {
    requestAnimationFrame((t) => this.frame(t));
    if (now - this.lastFrame < 1000 / RENDER_FPS) return;
    this.lastFrame = now;

    const v = this.view;
    if (v.replay) v.replay.tick(now);              // moves the replay cursor while playing
    const live = !v.paused && !v.replay;
    if (v.zoom) { [v.x0, v.x1] = v.zoom; }
    else {
      v.x1 = v.replay ? v.replay.cursor : live ? Date.now() : v.pausedAt;
      v.x0 = v.x1 - v.windowMs;
    }
    const visible = this.workspace.visible();
    const changed = this.store.version !== this.lastVersion;
    if (live || changed || this.dirty || v.replay?.playing) {
      for (const w of visible) w.draw?.();
      this.lastVersion = this.store.version;
      this.dirty = false;
    }
    if (now - this.lastTiles > 200) {
      this.lastTiles = now;
      for (const w of visible) w.update?.();
    }
  }
}

// Which saved layout applies: per device, by how it describes itself. A device with a
// descriptor is known by name + checksum (new firmware with other channels = a new layout);
// one with a profile by the profile; anything else by its link.
function layoutKey(sessions, descriptors) {
  const parts = [];
  for (const s of sessions) {
    if (!Object.keys(s.channels).length && !(s.controls || []).length) continue;
    const d = descriptors.get(s.sid);
    parts.push(d ? `desc:${d.name}:${d.crc}` : s.profile ? `profile:${s.profile}` : `link:${s.sid}`);
  }
  return parts.sort().join(" + ") || null;
}
