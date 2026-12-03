// The dashboard: turns whatever the devices report (channels, controls, groups) into widgets
// for the workspace (workspace.js places them), and drives them all from one render loop.
// Nothing to configure: a new channel appears on its own.
//
// One render loop draws every visible plot, so they all share the same time window and scroll
// in step. It redraws at most RENDER_FPS times a second, and only what is on the active
// workspace.

import { ChannelPanel } from "./channels.js";
import { ControlPanel } from "./controlpanel.js";
import { Gauge } from "./gauge.js";
import { groupChannels } from "./groups.js";
import { autoLayout, buildCatalog, distinctColors, normalize, widgetScale } from "./layoutmodel.js";
import { Plot } from "./plot.js";
import { Tile } from "./tiles.js";
import { Workspace } from "./workspace.js";

const RENDER_FPS = 20;
const SLOTS = 8;            // categorical colours --series-1..8
// Zoom limits. The device sends a value every ~0.5-1 s: zoomed in past ~5 s a plot would show
// one or two points or none, so it stops there.
const MIN_SPAN_MS = 5000, MAX_SPAN_MS = 6 * 3600_000;
const clock = (t) => new Date(t).toLocaleTimeString([], { hour12: false });

export class Dashboard {
  constructor(els, store, panel, send) {
    this.els = els;
    this.store = store;
    this.panel = panel;
    this.colorIndex = new Map();     // channel key "sid|id" -> its place among the device's channels
    this.signature = "";
    this.startedAt = new Map();      // sid -> ms of first connect
    this.catalog = null;
    this.channels = new ChannelPanel(els.channels, store, {
      onAdd: (ref) => this.workspace.addChannel(ref),
      colorOf: (ch) => this.colorOf(ch),
    });

    const self = this;
    this.view = {
      windowMs: 30_000, axis: "clock", paused: false, pausedAt: 0, zoom: null, x0: 0, x1: 0,
      minSpanMs: MIN_SPAN_MS,          // zoomed in this far, drag-to-zoom switches off (plot.js)
      notes: [],                       // [[t_ms, text]]: drawn as markers on the plots
      commands: [],                    // confirmed control changes: [{ t, sid, id, kind, report, label }]
      replay: null,                    // a Replay while replaying: its cursor is "now"
      badge: "",                       // per-plot badge: unused (one banner above the tabs says it)
      pickTime: null,                  // note mode: (t_ms, x, y) => ..., set by recording.js
      // Dragging a selected plot (or a sideways swipe): move back/forward in time. Live, that
      // pauses the view on the past; the data keeps arriving (and recording) underneath.
      scrollBy(ms) {
        if (this.zoom) {                                   // zoomed: move the zoomed span, keep its size
          const [a, b] = this.zoom, end = this.replay ? this.replay.end : Date.now();
          const shift = Math.min(ms, end - b);
          this.zoom = [a + shift, b + shift];
          self.dirty = true;
          return;
        }
        if (this.replay) { this.replay.play(false); this.replay.seek(this.replay.cursor + ms); return; }
        if (!this.paused) self.setPaused(true);
        const oldest = self.oldestSample();
        this.pausedAt = Math.min(Date.now(), Math.max(oldest + this.windowMs, this.pausedAt + ms));
        self.dirty = true;
      },
      t0: (sid) => self.startedAt.get(sid),
      oldest: () => self.oldestSample(),           // the start of what can be scrolled back to
      zoomTo(a, b) {
        let lo = Math.min(a, b), hi = Math.max(a, b);
        if (hi - lo < MIN_SPAN_MS) { const c = (lo + hi) / 2; lo = c - MIN_SPAN_MS / 2; hi = c + MIN_SPAN_MS / 2; }
        const end = this.replay ? this.replay.end : Date.now();
        if (hi > end) { lo -= hi - end; hi = end; }
        this.zoom = [lo, hi];
        if (!this.replay) self.setPaused(true);
        self.syncToolbar();
      },
      // Zoom in (factor < 1) or out (> 1), around time `at` (default: the middle). It always
      // changes the Window size (the menu shows it). Live, the view stays live; scrolled back
      // (paused), it zooms around the pointer and stays where you are; "Back to live" then
      // returns to the Window you had before scrolling back (setPaused).
      zoomBy(factor, at) {
        if (!this.zoom && !this.paused && !this.replay) {
          this.windowMs = Math.min(MAX_SPAN_MS, Math.max(MIN_SPAN_MS, this.windowMs * factor));
          self.syncWindowSelect();
          self.dirty = true;
          return;
        }
        if (this.paused && !this.replay) {
          const b = this.zoom ? this.zoom[1] : this.pausedAt, a = this.zoom ? this.zoom[0] : b - this.windowMs;
          const span = Math.min(MAX_SPAN_MS, Math.max(MIN_SPAN_MS, (b - a) * factor));
          const c = at ?? (a + b) / 2;
          let end = c - ((c - a) / (b - a)) * span + span;
          end = Math.min(Date.now(), Math.max(self.oldestSample() + span, end));
          this.zoom = null;
          this.windowMs = span;
          this.pausedAt = end;
          self.syncWindowSelect();
          self.syncToolbar();
          self.dirty = true;
          return;
        }
        const now = this.replay ? this.replay.cursor : this.paused ? this.pausedAt : Date.now();
        const [a, b] = this.zoom || [now - this.windowMs, now];
        const c = at ?? (a + b) / 2, span = Math.min(MAX_SPAN_MS, Math.max(MIN_SPAN_MS, (b - a) * factor));
        let na = c - ((c - a) / (b - a)) * span, nb = na + span;
        const end = this.replay ? this.replay.end : Date.now();
        if (nb > end) { na -= nb - end; nb = end; }
        this.zoomTo(na, nb);
      },
      resetZoom() { this.zoom = null; self.dirty = true; self.syncToolbar(); },
      redraw() { self.dirty = true; },
    };
    this.workspace = new Workspace(els.layout, send, {
      make: (entry, box) => this.makeWidget(entry, box),
      sig: (entry) => this.widgetSig(entry),
      title: (entry) => this.titleOf(entry),
      colorOf: (ch, ws) => this.colorOf(ch, ws),
    }, { channels: this.channels, toast: els.toast, confirm: els.confirm, store: () => this.store, view: this.view });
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
      if (this.view.paused) this.view.liveWindowMs = this.view.windowMs;   // chosen, not zoomed: keep it
      this.syncWindowSelect();
      this.view.zoom = null;
      this.dirty = true;
      this.syncToolbar();
    });
    e.pause.addEventListener("click", () => this.setPaused(!this.view.paused));
    e.zoomIn.addEventListener("click", () => this.view.zoomBy(1 / 1.5));
    e.zoomOut.addEventListener("click", () => this.view.zoomBy(1.5));
    e.bannerZoom.addEventListener("click", () => this.view.resetZoom());
    e.bannerLive.addEventListener("click", () => this.setPaused(false));
  }

  setWindow(seconds) {
    this.view.windowMs = seconds * 1000;
    this.syncWindowSelect();
    this.view.zoom = null;
    this.dirty = true;
    this.syncToolbar();
  }

  // The Window menu shows the window in use: one of its choices, or (after zooming with the
  // wheel) an extra entry with the exact span.
  syncWindowSelect() {
    const sel = this.els.window, s = Math.round(this.view.windowMs / 1000);
    let custom = sel.querySelector("option[data-custom]");
    if ([...sel.options].some((o) => !o.dataset.custom && Number(o.value) === s)) {
      custom?.remove();
      sel.value = String(s);
      return;
    }
    if (!custom) { custom = document.createElement("option"); custom.dataset.custom = "1"; sel.append(custom); }
    custom.value = String(s);
    custom.textContent = s < 120 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
    sel.value = String(s);
  }

  setPaused(p) {
    const v = this.view;
    if (p && !v.paused) {
      v.pausedAt = Date.now();
      v.liveWindowMs = v.windowMs;                 // what "Back to live" goes back to
    }
    if (!p) {
      v.zoom = null;
      if (v.paused && v.liveWindowMs) {            // zoomed while scrolled back: undo that
        v.windowMs = v.liveWindowMs;
        this.syncWindowSelect();
      }
      v.liveWindowMs = null;
    }
    v.paused = p;
    this.dirty = true;
    this.syncToolbar();
  }

  syncToolbar() {
    const e = this.els;
    e.pause.textContent = this.view.paused ? "▶ Back to live" : "Pause";
    e.pause.classList.toggle("active", this.view.paused);
    this.syncBanner();
  }

  // One banner above the tabs (not a badge on every plot): paused or zoomed, and the way back.
  syncBanner() {
    const v = this.view, e = this.els;
    let text = "";
    if (v.zoom) text = `Zoomed in: ${clock(v.zoom[0])} – ${clock(v.zoom[1])}. On a selected plot: scroll to zoom, drag to move in time.`;
    else if (v.paused && !v.replay) text = `Paused at ${clock(v.pausedAt)}. Live data is still arriving (and recording). Drag a selected plot, or its scrollbar, to move in time.`;
    if (e.banner.dataset.text === text) return;
    e.banner.dataset.text = text;
    e.banner.hidden = !text;
    e.bannerText.textContent = text;
    e.bannerZoom.hidden = !v.zoom;
    e.bannerLive.hidden = !!v.replay;
  }

  oldestSample() {
    let oldest = Date.now();
    for (const s of this.store.series.values()) if (s.t.length && s.t[0] < oldest) oldest = s.t[0];
    return oldest;
  }

  // Swap what the widgets read from (live store <-> a recording), and rebuild them.
  setStore(store) {
    this.store = store;
    this.channels.setStore(store);
    this.signature = "";
    this.startedAt.clear();
    this.dirty = true;
  }

  // --------------------------------------------------------------- channels
  setSessions(sessions, controls) {
    for (const s of sessions) if (s.started_at) this.startedAt.set(s.sid, s.started_at);
    // A device config (uploaded or built-in) describes a device exactly like its own descriptor would.
    const descriptors = new Map(sessions.map((s) => [s.sid, s.config || (s.desc_state === "ok" && s.descriptor)])
      .filter(([, d]) => d));
    // One device at a time: the connected one, else the last one that sent something (its data
    // stays on screen after unplugging until it is forgotten). The server refuses a second one.
    // (A link that was never connected doesn't count, even if a setup file is remembered for it.)
    const used = sessions.filter((s) => (s.connected || s.started_at) &&
      (Object.keys(s.channels).length || (s.controls || []).length));
    const current = used.find((s) => s.connected) || used[0];
    sessions = current ? [current] : [];
    const devices = sessions
      .map((s) => ({ sid: s.sid, part: keyPart(s, descriptors.get(s.sid)), name: deviceLabel(s), screen: s.config && s.config.screen }))
      .sort((a, b) => (a.part < b.part ? -1 : a.part > b.part ? 1 : 0));
    const key = devices.map((d) => d.part).join(" + ") || null;
    // Channels in their setup file's / descriptor's order (so the panel's sections follow it), then
    // the rest in the order they arrived.
    const channels = [];
    for (const s of sessions) {
      const d = descriptors.get(s.sid);              // a setup file, or the device's own descriptor
      const order = d ? Object.keys(d.items) : [];
      const rank = (id) => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
      const ids = Object.keys(s.channels).map((id, i) => [id, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]);
      for (const [id] of ids) channels.push({ sid: s.sid, id, ...s.channels[id] });
    }
    const sig = JSON.stringify([key, devices.map((d) => [d.sid, d.name, !!d.screen]),
      channels.map((c) => [c.sid, c.id, c.label, c.unit, c.min, c.max, c.hint, c.role, c.kind, c.topic]),
      controls.map((c) => [c.sid, c.id, ControlPanel.signature(c)]), devices.length > 1 && devices[0].screen]);
    if (sig === this.signature) return;
    this.signature = sig;

    const catalog = buildCatalog(devices, channels, controls);
    this.catalog = catalog;
    // Colours: each measured channel its own, in the device's order, cycling through the 8.
    let n = 0;
    for (const c of catalog.channels.values()) {
      const k = `${c.sid}|${c.id}`;
      if (c.kind !== "SP" && !this.colorIndex.has(k)) this.colorIndex.set(k, n);
      if (c.kind !== "SP") n++;
    }
    const groups = groupChannels(channels, descriptors);
    // The default screen: the setup file's "screen" (one device), else the automatic one.
    const defaults = () => (devices.length === 1 && normalize(devices[0].screen)) ||
      autoLayout(groups, controls, catalog, this.workspace.rows());
    this.workspace.setCatalog(catalog, key, defaults);
    this.dirty = true;
  }

  // A channel's usual colour, the same on every tab: one of the 8 categorical colours, by its
  // place among the device's channels. Lines drawn together never share one (distinctColors),
  // and a widget or graph tab can set its own (click its colour square).
  colorOf(ch, ws) {
    if (ws && ws.colors && ws.colors[ch.ref]) return ws.colors[ch.ref];
    const i = this.colorIndex.get(`${ch.sid}|${ch.id}`) ?? 0;
    return getComputedStyle(document.documentElement).getPropertyValue(`--series-${(i % SLOTS) + 1}`).trim();
  }

  palette() {
    const cs = getComputedStyle(document.documentElement);
    return Array.from({ length: SLOTS }, (_, i) => cs.getPropertyValue(`--series-${i + 1}`).trim());
  }

  titleOf(entry) {
    if (entry.title) return entry.title;
    const cat = this.catalog;
    if (entry.show === "control") return cat?.controls.get(entry.control)?.label || entry.control;
    return cat?.channels.get(entry.lines[0])?.label || entry.lines[0];
  }

  // What makes a widget different: rebuild it when this changes.
  widgetSig(entry) {
    const cat = this.catalog;
    if (entry.show === "control") {
      const c = cat?.controls.get(entry.control);
      return JSON.stringify(["control", entry.control, c ? ControlPanel.signature(c) : null, cat?.devices.length]);
    }
    const info = (r) => { const c = cat?.channels.get(r); return c ? [c.sid, c.label, c.unit, c.min, c.max, this.colorOf(c)] : null; };
    return JSON.stringify([entry.show, entry.title, entry.lines.map(info), entry.target ? info(entry.target) : null,
      entry.lines, entry.target, entry.colors, entry.range]);
  }

  // A widget for one layout entry, put into `box`.
  makeWidget(entry, box) {
    const cat = this.catalog;
    if (entry.show === "control") {
      const c = cat.controls.get(entry.control);
      return (c && this.panel.make(`${c.sid}|${c.id}`, box)) || new Placeholder(box, entry.control, "this control isn't available now");
    }
    const lines = entry.lines.map((r) => cat.channels.get(r)).filter(Boolean);
    const target = (entry.target && cat.channels.get(entry.target)) || null;
    if (!lines.length) return new Placeholder(box, entry.title || entry.lines.join(", "), "waiting for this channel (device not connected)");
    const colors = distinctColors(lines, (c) => this.colorOf(c), this.palette(), entry.colors || {});
    const color = (c) => colors[lines.indexOf(c)];
    // A widget can set its own title and scale (⚙) without touching the device's setup.
    // Scale: automatic unless the widget asks for the device's range or a fixed one.
    const first = { ...lines[0], ...(entry.title ? { label: entry.title } : {}) };
    const scale = widgetScale(entry, lines[0]);
    if (entry.show === "plot") {
      const group = { key: lines.map((c) => c.ref).join("+"), sid: lines[0].sid, measured: lines[0], extra: lines.slice(1),
                      target, title: entry.title, yRange: scale.mode === "auto" ? null : [scale.lo, scale.hi] };
      return new Plot(box, group, colors, this.store, this.view);
    }
    if (entry.show === "gauge") return new Gauge(box, first, color(lines[0]), this.store, target, scale);
    return new Tile(box, { key: lines[0].ref, ch: first, target, scale }, color(lines[0]), this.store,
                    { compact: lines[0].role === "diag" || lines[0].role === "tuning" });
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
    v.badge = "";
    this.syncBanner();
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
      this.channels.updateValues();
    }
  }
}

// Which saved screen applies: per device, by how it describes itself. A device config by its
// name (so editing the file keeps the screen; it must match config.layout_key on the server),
// a self-describing device by name + checksum (new firmware with other channels = a new
// screen), anything else by its link.
function keyPart(s, d) {
  return s.config ? `config:${s.config.name}` : d ? `desc:${d.name}:${d.crc}`
    : s.profile ? `profile:${s.profile}` : `link:${s.sid}`;
}

// The name the channel panel uses for a device, when there are several.
function deviceLabel(s) {
  const d = s.desc_state === "ok" && s.descriptor;
  const name = s.config ? s.config.name : d ? `${d.name} ${d.fw}`.trim() : s.label;
  return `${name} (${s.sid === "tcp" ? "Wi-Fi" : s.sid.replace(/^serial:/, "")})`;
}

// Stand-in for a widget whose channel or control isn't there now (device not connected).
class Placeholder {
  constructor(box, title, why) {
    this.el = document.createElement("div");
    this.el.className = "placeholder";
    this.el.innerHTML = "<b></b><span></span>";
    this.el.querySelector("b").textContent = title;
    this.el.querySelector("span").textContent = why;
    box.appendChild(this.el);
  }

  destroy() { this.el.remove(); }
}
