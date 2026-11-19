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
      commands: [],                    // confirmed control changes: [{ t, sid, id, kind, report, label }]
      replay: null,                    // a Replay while replaying: its cursor is "now"
      badge: "",                       // shown on every plot (e.g. "Paused")
      pickTime: null,                  // note mode: (t_ms, x, y) => ..., set by recording.js
      // Wheel over a plot: move back/forward in time. Live, that pauses the view on the past;
      // the data keeps arriving (and recording) underneath.
      scrollBy(ms) {
        if (this.replay) { this.replay.play(false); this.replay.seek(this.replay.cursor + ms); return; }
        if (this.zoom) this.zoom = null;
        if (!this.paused) self.setPaused(true);
        const oldest = self.oldestSample();
        this.pausedAt = Math.min(Date.now(), Math.max(oldest + this.windowMs, this.pausedAt + ms));
        self.dirty = true;
      },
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
    e.pause.textContent = this.view.paused ? "▶ Back to live" : "Pause";
    e.pause.classList.toggle("active", this.view.paused);
    e.resetZoom.hidden = !this.view.zoom;
  }

  oldestSample() {
    let oldest = Date.now();
    for (const s of this.store.series.values()) if (s.t.length && s.t[0] < oldest) oldest = s.t[0];
    return oldest;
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
    // A device config (uploaded or built-in) describes a device exactly like its own descriptor would.
    const descriptors = new Map(sessions.map((s) => [s.sid, s.config || (s.desc_state === "ok" && s.descriptor)])
      .filter(([, d]) => d));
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

  // Every widget this screen can show, in a sensible default order. Each can be shown in
  // more than one way (the ⚙ in edit mode): a channel as a value tile, a gauge (if it has a
  // range) or a plot. Colours default to the channel's slot; the layout may override them.
  items(groups, controls) {
    const items = new Map();
    const add = (it) => items.set(it.wid, it);
    const several = new Set(controls.map((c) => c.sid)).size > 1;
    const color = (ch) => this.color(`${ch.sid}|${ch.id}`);
    const pick = (o, i, def) => (o && o.colors && o.colors[i]) || def;
    const hasRange = (ch) => Number.isFinite(ch.min) && Number.isFinite(ch.max) && ch.max > ch.min;

    for (const c of controls) {
      const key = `${c.sid}|${c.id}`;
      add({ wid: `ctl:${key}`, kind: "control", title: `Control: ${c.label}`, home: c.role === "tuning" ? "diag" : "main",
            sig: ControlPanel.signature(c) + several,
            views: { control: { fit: true, h: c.kind === "SP" ? 11 : 8, make: (box) => this.panel.make(key, box) } } });
    }

    // How one channel can be shown. `group` = the plot it belongs to (or a plot of its own).
    const views = (ch, target, group, home) => {
      const v = {
        tile: { fit: true, h: 9, colors: [color(ch)],
                make: (box, o) => new Tile(box, { key: `${ch.sid}|${ch.id}`, ch, target }, pick(o, 0, color(ch)), this.store, { compact: home === "diag" }) },
        plot: { fit: false, h: 24, colors: [group.measured, ...group.extra].map(color),
                make: (box, o) => new Plot(box, group, [group.measured, ...group.extra].map((x, i) => pick(o, i, color(x))), this.store, this.view) },
      };
      if (hasRange(ch)) {
        v.gauge = { fit: false, h: 20, colors: [color(ch)],
                    make: (box, o) => new Gauge(box, ch, pick(o, 0, color(ch)), this.store, target) };
      }
      return v;
    };
    const lineNames = (g) => [g.measured, ...g.extra].map((x) => x.label);
    // What the automatic layout shows (the rest waits in "Add widget"):
    //  - Main: every plot. Control: only plots of several lines (the PID terms); a lone
    //    diagnostic value is a compact tile there, not a plot of its own.
    //  - A value already drawn in a plot shown by default gets no tile as well, and one shown
    //    as a gauge gets no tile either.
    const plotByDefault = (g, home) => g.plot && (home === "main" || g.extra.length > 0);

    for (const [list, home] of [[groups.main, "main"], [groups.diag, "diag"]]) {
      for (const g of list) {
        if (!g.tile) continue;
        for (const [ch, target] of [[g.measured, g.target], ...g.extra.map((x) => [x, null])]) {
          const key = `${ch.sid}|${ch.id}`;
          const own = g.plot ? g : { key, sid: ch.sid, measured: ch, target, extra: [] };
          add({ wid: `tile:${key}`, kind: "tile", title: `Value: ${ch.label}`, home, lineNames: lineNames(own),
                byDefault: !(g.gauge && ch === g.measured) && !plotByDefault(g, home),
                sig: JSON.stringify([ch.label, ch.unit, ch.min, ch.max, target && target.id, color(ch)]),
                views: views(ch, target, own, home) });
        }
      }
    }
    for (const [list, home] of [[groups.main, "main"], [groups.diag, "diag"]]) {
      for (const g of list) {
        if (!g.plot) continue;
        const lines = [g.measured, ...g.extra];
        const v = views(g.measured, g.target, g, home);
        add({ wid: `plot:${g.key}`, kind: "plot", title: `Plot: ${g.title || g.measured.label}`, home, lineNames: lineNames(g),
              byDefault: plotByDefault(g, home),
              sig: JSON.stringify([g.title, lines.map((c) => [c.id, c.label, c.unit, color(c)]), g.target && g.target.id]),
              views: { plot: { ...v.plot, h: home === "diag" ? 16 : 24 }, tile: v.tile, ...(v.gauge ? { gauge: v.gauge } : {}) } });
      }
    }
    for (const g of groups.main.filter((x) => x.gauge)) {
      const own = { key: g.key, sid: g.sid, measured: g.measured, target: g.target, extra: [] };
      const v = views(g.measured, g.target, own, "main");
      add({ wid: `gauge:${g.key}`, kind: "gauge", title: `Gauge: ${g.measured.label}`, home: "main", lineNames: lineNames(own),
            sig: JSON.stringify([g.measured.label, g.measured.unit, g.measured.min, g.measured.max, color(g.measured)]),
            views: { gauge: v.gauge, tile: v.tile, plot: v.plot } });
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
    // What the plots say about themselves: paused, looking at the past, or zoomed.
    v.badge = v.replay ? "" : v.zoom ? "Zoomed (double-click to zoom out)"
      : v.paused ? `Paused at ${new Date(v.pausedAt).toLocaleTimeString([], { hour12: false })}: live data still arriving`
      : "";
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
// descriptor is known by name + checksum (new firmware with other channels = a new layout),
// one with a device config by the config's name + checksum; anything else by its link.
function layoutKey(sessions, descriptors) {
  const parts = [];
  for (const s of sessions) {
    if (!Object.keys(s.channels).length && !(s.controls || []).length) continue;
    const d = descriptors.get(s.sid);
    parts.push(s.config ? `config:${s.config.name}:${s.config.crc}` : d ? `desc:${d.name}:${d.crc}`
      : s.profile ? `profile:${s.profile}` : `link:${s.sid}`);
  }
  return parts.sort().join(" + ") || null;
}
