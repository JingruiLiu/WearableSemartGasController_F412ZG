// Layout: the tabs above the plots and what's on them, saved per device (layouts/ on this PC,
// and in the device's setup file when downloaded). The model is in layoutmodel.js.
//
// Two kinds of tab:
//  - Dashboard tabs ("Main", "Control"…): a grid of widgets (GridStack). Each widget shows one
//    or more channels as a plot, a value tile or a gauge, or is a control.
//  - Graph tabs: one big plot against time with any channels, each unit on its own axis.
//
// Rules:
//  - Dashboard tabs only change in "Edit layout": nothing moves by accident mid-experiment.
//    Editing: drag and resize widgets, × to remove, ⚙ for settings, click empty space to open
//    the channel panel (the next widget goes where you clicked), drag a channel onto empty space
//    (new widget) or onto a plot (another line, same unit). Double-click a widget, any time,
//    to change its style (plot -> tile -> gauge).
//  - Graph tabs can be added and filled at any time: they're for looking, not arranging.
//  - The device's default screen is its setup file's "screen", else an automatic one. Only
//    changes someone makes are saved; until then the automatic screen follows new channels.
//  - On a narrow screen GridStack stacks everything in one column; those positions are never
//    saved, and editing is off there.

import { DRAG_TYPE, controlIcon, dragState } from "./channels.js";
import { GraphView } from "./graphview.js";
import {
  COLS, MIN, ROW_PX, SIZES, STYLES, STYLE_NAMES, addLine, canAddLine, freshId, newWidget, nextStyle, niceRange,
  normalize, refsOn, removeLine, setRole, suggestSpot, topics,
} from "./layoutmodel.js";
import { fmt } from "./tiles.js";

const GridStack = window.GridStack;     // vendor/gridstack/gridstack-all.js (classic script)
const SAVE_DELAY_MS = 400;
const UNDO_MAX = 50;
const GRAPH_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 17l5-6 4 3 5-8 4 5"/></svg>';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const clone = (x) => JSON.parse(JSON.stringify(x));
// Every widget keeps the size it is given (no sizing to content): the screen stays lined up,
// and changing a widget's style never shoves its neighbours. Its content adapts to the box.

// Put `next` in place of widget `x` (keeping where it sits on the grid). A plain
// Object.assign would keep fields `next` no longer has (e.g. a target that became a line),
// which made Line/Target add the line again on every click.
function replaceEntry(x, next) {
  for (const k of Object.keys(x)) if (!["x", "y", "w", "h"].includes(k) && !(k in next)) delete x[k];
  Object.assign(x, next);
}

export class Workspace {
  // els: { grid, gridWrap, graph, tabs, edit, reset, undo, redo, empty }
  // factory: { make(entry, body), sig(entry), title(entry), colorOf(ch, ws) }
  // hooks: { channels: ChannelPanel, toast(text), store(), view }
  constructor(els, send, factory, hooks) {
    this.els = els;
    this.send = send;
    this.factory = factory;
    this.hooks = hooks;
    this.catalog = null;
    this.defaults = null;         // () => the device's default layout
    this.startup = null;          // the device's startup screen (screens/ on the PC), if it has one
    this.nodes = new Map();       // widget id -> { el, body, inst, sig, fit, observer } (built once, moved between tabs)
    this.key = null;
    this.layout = null;
    this.saved = false;           // did it come from a file (or an edit)?
    this.editing = false;
    this.saveTimer = null;
    this.undoStack = [];
    this.redoStack = [];
    this.holder = el("div");      // widgets not on the active tab wait here, unattached
    this.replay = null;           // { layout, original } while replaying: editable for this viewing
                                  // only (Edit layout works), never saved; leaving replay forgets it
    this.pendingSpot = null;      // { x, y, w, h }: where the next added widget goes (clicked empty space)
    this.grid = GridStack.init({
      // float: a widget stays exactly where it is dropped (on the grid's columns and rows), so empty
      // space can be left on purpose; widgets only move aside when something lands on them.
      column: COLS, cellHeight: ROW_PX, margin: 4, float: true, staticGrid: true, animate: false,
      columnOpts: { breakpointForWindow: true, breakpoints: [{ w: 760, c: 1 }] },
      resizable: { handles: "n, ne, e, se, s, sw, w, nw" },       // resize from any side or corner
    }, els.grid);
    // "change" also fires when the program rearranges the grid: only keep positions then.
    // A save happens only after something a person did.
    this.grid.on("change", () => this.syncPositions());
    this.grid.on("dragstart resizestart", () => this.pushUndo());
    this.grid.on("dragstop resizestop", () => this.userMoved());
    this.graphView = new GraphView(els.graph, {
      store: hooks.store, view: hooks.view, colorOf: factory.colorOf,
      onRemove: (ref) => this.graphEdit((ws) => { ws.lines = ws.lines.filter((r) => r !== ref); }),
      onDrop: (ref) => this.addChannel(ref),
      onColor: (ref, anchor) => this.openColors(null, anchor, [ref]),
      onOpenChannels: () => this.hooks.channels.reveal(),
      palette: () => this.palette().slice(0, 8),
    });
    this.spot = el("button", "new-spot");
    this.spot.type = "button";
    this.spot.innerHTML = "<b>+</b> Add a widget here";
    this.spot.addEventListener("click", (e) => { e.stopPropagation(); this.openAddPopup(); });
    this.wasNarrow = this.narrow();
    window.addEventListener("resize", () => {             // crossed the phone breakpoint: redraw
      if (this.narrow() === this.wasNarrow) return;
      this.wasNarrow = this.narrow();
      if (this.narrow() && this.editing) this.setEditing(false);
      if (this.layout) this.render();
      this.els.edit.hidden = this.narrow();
    });
    els.edit.hidden = this.narrow();
    els.edit.addEventListener("click", () => this.setEditing(!this.editing));
    els.reset.addEventListener("click", () => this.reset());
    // Screen files: the whole arrangement (every tab) as one JSON file.
    const menu = (open) => { els.screenPop.hidden = !open; els.screenBtn.setAttribute("aria-expanded", String(open)); };
    els.screenBtn.addEventListener("click", (e) => { e.stopPropagation(); menu(els.screenPop.hidden); });
    document.addEventListener("click", (e) => { if (!els.screenMenu.contains(e.target)) menu(false); });
    els.screenLoad.addEventListener("click", () => { menu(false); els.screenFile.value = ""; els.screenFile.click(); });
    els.screenFile.addEventListener("change", () => { const f = els.screenFile.files[0]; if (f) this.loadScreen(f); });
    els.screenDownload.addEventListener("click", () => { menu(false); this.downloadScreen(); });
    els.screenStartup.addEventListener("click", () => { menu(false); this.makeStartup(); });
    els.undo.addEventListener("click", () => this.undo());
    els.redo.addEventListener("click", () => this.redo());
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { this.closeSettings(); this.closeAddPopup(); this.clearSpot(); }
      if (!this.editing || !(e.ctrlKey || e.metaKey) || e.target.closest?.("input, textarea, select")) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) { e.preventDefault(); this.undo(); }
      else if ((k === "z" && e.shiftKey) || k === "y") { e.preventDefault(); this.redo(); }
    });
    document.addEventListener("click", (e) => {            // close the popups on outside click
      if (!e.target.isConnected) return;     // the panel was just redrawn under the click: not "outside"
      if (this.settingsPop && !this.settingsPop.contains(e.target) && !e.target.closest(".w-settings, .swatch, .graph-chip i, dialog")) this.closeSettings();
      if (this.addPop && !this.addPop.contains(e.target) && !e.target.closest(".new-spot")) this.closeAddPopup();
    });
    // Editing: a click on empty space suggests a space there (lined up with the grid); a click
    // on that space opens a small list to pick what goes in it.
    // Editing: hovering over empty space shows where a widget would go (snapped to the grid);
    // a click there opens the "Add here" list.
    els.grid.addEventListener("mousemove", (e) => {
      if (!this.editing || this.addPop || e.buttons) return;
      if (e.target.closest(".grid-stack-item")) {          // over a widget: no suggested space
        if (this.pendingSpot) { this.pendingSpot = null; this.spot.remove(); }
        return;
      }
      if (e.target.closest(".new-spot")) return;
      const c = this.cellAt(e), s = this.pendingSpot;
      if (!s || c.y < s.y || c.y >= s.y + s.h || c.x < s.x || c.x >= s.x + s.w) this.suggestAt(c);
    });
    els.grid.addEventListener("mouseleave", (e) => {
      if (this.editing && !this.addPop && !(e.relatedTarget && this.spot.contains(e.relatedTarget))) this.clearSpot();
    });
    els.grid.addEventListener("click", (e) => {
      if (!this.editing || e.target.closest(".grid-stack-item, .new-spot")) return;
      this.closeAddPopup();
      this.suggestAt(this.cellAt(e));
      this.openAddPopup();
    });
    // A colour square on a widget (plot title, tile, gauge): change that widget's colours.
    els.grid.addEventListener("click", (e) => {
      const sw = e.target.closest(".swatch");
      const item = sw && e.target.closest(".grid-stack-item");
      if (!item) return;
      e.stopPropagation();
      this.openColors(item.dataset.wid, sw);
    });
    els.grid.addEventListener("dragover", (e) => this.dragOver(e));
    els.grid.addEventListener("dragleave", (e) => { if (!els.grid.contains(e.relatedTarget)) this.clearDropMarks(); });
    els.grid.addEventListener("drop", (e) => this.drop(e));
  }

  narrow() { return this.grid.getColumn() !== COLS; }

  rows() { return Math.max(10, Math.floor((this.els.gridWrap.clientHeight - 8) / ROW_PX)); }

  // ------------------------------------------------------------- inputs
  // catalog: what the device(s) can show; key: which saved layout applies; defaults(): its default.
  setCatalog(catalog, key, defaults) {
    this.catalog = catalog;
    this.defaults = defaults;
    for (const iid of [...this.nodes.keys()]) {   // widgets whose channels changed
      const e = this.layout && this.entry(iid);
      if (!e || this.factory.sig(e) !== this.nodes.get(iid).sig) this.destroyNode(iid);
    }
    if (this.replay) {
      this.key = key;
      this.layout = normalize(this.replay.layout) || defaults();
      this.saved = false;
    } else if (key !== this.key) {
      this.key = key;
      this.startup = null;                     // comes with the saved layout (layout_get)
      this.layout = defaults();
      this.saved = false;
      this.undoStack = [];
      this.redoStack = [];
      if (key) this.send({ type: "layout_get", key });
    } else if (!this.saved) {
      const active = this.layout && this.layout.active;            // automatic: follow the channels
      this.layout = this.base();
      if (this.layout.workspaces.some((w) => w.id === active)) this.layout.active = active;
    }
    this.hooks.channels.setCatalog(catalog);
    this.render();
  }

  setReplay(on, layout = null) {
    if (this.editing) this.setEditing(false);
    this.replay = on ? { layout, original: layout } : null;
    this.key = null;
    this.undoStack = [];
    this.redoStack = [];
    this.els.edit.hidden = this.narrow();
  }

  // Nothing arranged on this PC yet: the device's startup screen, else its default.
  base() { return normalize(this.startup) || this.defaults(); }

  // From the server: the saved layout for a key (null = none: use the startup screen / default).
  receive(msg) {
    if (this.replay || msg.key !== this.key || !this.defaults) return;
    if ("startup" in msg) this.startup = msg.startup;     // (another tab's save doesn't carry it)
    const l = normalize(msg.layout);
    if (l) { this.layout = l; this.saved = true; }
    else { this.layout = this.base(); this.saved = false; }
    this.render();
  }

  receiveStartup(msg) {
    if (msg.key !== this.key) return;
    this.startup = msg.startup;
    if (!this.saved && !this.replay) { this.layout = this.base(); this.render(); }
  }

  // ------------------------------------------------------------- screen files
  async loadScreen(file) {
    let data;
    try { data = JSON.parse(await file.text()); } catch { alert(`${file.name} is not a screen file (not JSON).`); return; }
    // A screen file ({layout}), a setup file with a screen ({screen}), or a bare layout.
    const l = normalize(data && (data.layout || data.screen || data));
    if (!l) { alert(`${file.name} has no screen layout in it.`); return; }
    clearTimeout(this.saveTimer);
    this.pushUndo();
    this.layout = l;
    this.saved = true;
    this.closeSettings();
    this.render();
    this.scheduleSave();
    this.hooks.toast?.(`Loaded ${file.name}${data.name ? ` (${data.name})` : ""}. Undo goes back.`);
  }

  screenDevice() {                       // 'desc:ECLS wearable:1A2B' -> ['desc', 'ECLS wearable']
    const k = this.key || "";
    if (k.includes(" + ")) return null;
    const i = k.indexOf(":"), kind = k.slice(0, i);
    let name = k.slice(i + 1);
    if (kind === "desc") name = name.slice(0, name.lastIndexOf(":"));
    return ["desc", "config", "profile"].includes(kind) && name ? [kind, name] : null;
  }

  downloadScreen() {
    const dev = this.screenDevice();
    const name = this.active()?.name || "screen";
    const { active, ...layout } = clone(this.layout);
    const data = { device: dev ? dev[1] : "", match: dev ? dev[0] : "desc", name, layout };
    const blob = new Blob([JSON.stringify(data, null, 1) + "\n"], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(dev ? dev[1] : "screen").replace(/[^\w-]+/g, "-")}-screen.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async makeStartup() {
    if (!this.screenDevice()) { alert("A startup screen is for one device: connect just that device first."); return; }
    const ok = await this.hooks.confirm("Make this the startup screen?",
      "This PC will open this device's page like this whenever nothing has been arranged for it, and Reset layout will come back here.", "Make startup screen");
    if (ok) this.send({ type: "screen_save", key: this.key, name: this.layout.workspaces[0]?.name || "", layout: this.layout });
  }

  // ------------------------------------------------------------- bookkeeping
  activeId() {
    const ids = this.layout.workspaces.map((w) => w.id);
    return ids.includes(this.layout.active) ? this.layout.active : ids[0];
  }

  active() { return this.layout.workspaces.find((w) => w.id === this.activeId()); }

  entry(iid, layout = this.layout) {
    for (const w of layout.workspaces) if (w.items && w.items[iid]) return w.items[iid];
    return null;
  }

  // ------------------------------------------------------------- drawing
  node(iid) {
    let n = this.nodes.get(iid);
    if (n) return n;
    const entry = this.entry(iid);
    const outer = el("div", "grid-stack-item");
    outer.dataset.wid = iid;
    const content = el("div", "grid-stack-item-content");
    const body = el("div", "wbody");
    const title = this.factory.title(entry);
    const remove = el("button", "w-remove", "×");
    remove.type = "button";
    remove.title = "Remove this widget (its channels stay in the Channels panel)";
    remove.setAttribute("aria-label", `Remove ${title}`);
    remove.addEventListener("click", () => this.removeItem(iid));
    const gear = el("button", "w-settings", "⚙");
    gear.type = "button";
    gear.title = "Settings: style, lines, colours, title";
    gear.setAttribute("aria-label", `Settings for ${title}`);
    gear.addEventListener("click", (e) => { e.stopPropagation(); this.openSettings(iid); });
    content.append(body, gear, remove);
    outer.append(content);
    // Double-click, any time: next style (plot -> tile -> gauge). Not on the widget's own
    // inputs and buttons (a control's number box, say).
    outer.addEventListener("dblclick", (e) => {
      if (e.target.closest("input, select, textarea, button, a")) return;
      window.getSelection?.()?.removeAllRanges();
      this.cycle(iid);
    });
    n = { el: outer, body, inst: null, sig: this.factory.sig(entry) };
    this.nodes.set(iid, n);
    return n;
  }

  destroyNode(iid) {
    const n = this.nodes.get(iid);
    if (!n) return;
    if (n.el.gridstackNode) this.grid.removeWidget(n.el, false, false);
    n.inst?.destroy?.();
    n.el.remove();
    this.nodes.delete(iid);
  }

  render() {
    if (!this.layout || !this.catalog) return;
    const ws = this.active();
    // Re-rendering the same tab (a style change, a setting) keeps where the page was scrolled:
    // taking every widget off the grid below collapses it, which would jump back to the top.
    const sameTab = this.renderedTab === ws.id;
    const scroll = sameTab ? [this.els.gridWrap.scrollTop, window.scrollY] : null;
    this.renderedTab = ws.id;
    this.renderTabs();
    const graph = ws.kind === "graph";
    this.els.gridWrap.hidden = graph;
    this.els.graph.hidden = !graph;
    for (const item of this.grid.getGridItems()) {          // take everything off the grid...
      this.grid.removeWidget(item, false, false);
      this.holder.appendChild(item);
    }
    if (graph) {
      this.graphView.show(ws, this.catalog);
    } else {
      // ...and put this tab's on, top first, each at its saved row or just below what is really
      // above it (else GridStack pushes the one above down and scrambles the column).
      const order = Object.entries(ws.items).sort(([, a], [, b]) => (a.y ?? 1e9) - (b.y ?? 1e9) || (a.x ?? 0) - (b.x ?? 0));
      const bottom = new Array(COLS).fill(0);
      for (const [iid, p] of order) {
        if (this.nodes.has(iid) && this.nodes.get(iid).sig !== this.factory.sig(p)) this.destroyNode(iid);
        const n = this.node(iid);
        this.els.grid.appendChild(n.el);
        if (!n.inst) n.inst = this.factory.make(p, n.body);
        const [dw, dh] = SIZES[p.show] || SIZES.plot;
        const w0 = p.w || dw, h0 = p.h || dh;
        let opts;
        if (p.x === undefined || p.y === undefined) {
          opts = { w: w0, h: h0, autoPosition: true };
        } else {
          const x = Math.min(p.x, COLS - 1), w = Math.min(w0, COLS - x);
          const below = Math.max(...bottom.slice(x, x + w));
          opts = { x, y: Math.max(p.y, below), w, h: h0 };
        }
        const [minW, minH] = MIN[p.show] || MIN.plot;            // a plot needs room for its axes
        this.grid.makeWidget(n.el, { ...opts, minW, minH });
        const g = n.el.gridstackNode;
        if (g) for (let c = g.x; c < g.x + g.w && c < COLS; c++) bottom[c] = Math.max(bottom[c], g.y + g.h);
      }
      this.syncPositions();                                  // automatic spots are now real ones
    }
    const anywhere = new Set(this.layout.workspaces.flatMap((w) => Object.keys(w.items || {})));
    for (const iid of [...this.nodes.keys()]) if (!anywhere.has(iid)) this.destroyNode(iid);
    this.grid.setStatic(!this.editing);
    this.els.empty.hidden = this.catalog.channels.size > 0 || this.catalog.controls.size > 0;
    this.syncUndo();
    this.syncChannels();
    this.showSpot();
    if (scroll) {
      this.els.gridWrap.scrollTop = scroll[0];
      if (window.scrollY !== scroll[1]) window.scrollTo(window.scrollX, scroll[1]);
    }
  }

  // What the render loop draws: the widgets on the active tab, or the graph.
  visible() {
    if (this.layout && this.active().kind === "graph") return [this.graphView];
    const out = [];
    for (const n of this.nodes.values()) if (n.inst && n.el.parentElement === this.els.grid) out.push(n.inst);
    return out;
  }

  rebuildContents() {                     // theme change, replay on/off: rebuild what draws
    for (const n of this.nodes.values()) {
      n.inst?.destroy?.();
      n.body.replaceChildren();
      n.inst = null;
    }
    this.graphView.reset();
    this.render();
  }

  // The channel panel follows the tab: what can be added now, and what's on it already.
  syncChannels() {
    const ws = this.active();
    const graph = ws.kind === "graph";
    this.hooks.channels.setContext({
      graphOnly: graph,
      canAdd: graph || this.editing,
      onScreen: refsOn(ws),
      hint: this.replay && !this.editing ? "Showing a recording: Edit layout changes this view only (not saved)." :
        graph ? "Press + or drag a channel onto the graph. Any unit: each gets its own axis." :
        this.editing ? "Drag onto empty space for a new widget, or onto a plot to add a line (same unit). + adds a widget." :
        "Live values. To add widgets or graph tabs, press Edit layout.",
    });
  }

  // ------------------------------------------------------------- tabs
  renderTabs() {
    const tabs = this.els.tabs;
    tabs.replaceChildren();
    tabs.hidden = false;
    const all = this.layout.workspaces;
    for (const w of all) {
      const graph = w.kind === "graph";
      if (this.renaming === w.id) {                      // renaming in place: a text box in the tab
        const inp = el("input", "ws-rename");
        inp.value = w.name;
        inp.maxLength = 40;
        inp.setAttribute("aria-label", "Tab name");
        let done = false;
        const finish = (save) => {
          if (done) return;
          done = true;
          this.renaming = null;
          const name = inp.value.trim();
          if (save && name && name !== w.name) this.edit((l) => { l.workspaces.find((x) => x.id === w.id).name = name; });
          else this.renderTabs();
        };
        inp.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); finish(true); }
          else if (e.key === "Escape") { e.stopPropagation(); finish(false); }
        });
        inp.addEventListener("blur", () => finish(true));
        tabs.append(inp);
        requestAnimationFrame(() => { inp.focus(); inp.select(); });
        continue;
      }
      const t = el("button", `ws-tab${graph ? " graph" : ""}`);
      t.type = "button";
      t.setAttribute("role", "tab");
      t.setAttribute("aria-selected", String(w.id === this.activeId()));
      if (graph) t.innerHTML = GRAPH_ICON;
      t.append(w.name);
      t.title = graph ? "Graph tab (double-click to rename)" : this.editing ? "Double-click to rename" : "";
      t.addEventListener("click", () => {
        this.layout.active = w.id;
        this.closeSettings();
        this.clearSpot();
        this.render();
        if (this.saved && !this.replay) this.scheduleSave();
      });
      t.addEventListener("dblclick", () => { if (this.editing) this.rename(w); });
      tabs.append(t);
      const deletable = all.length > 1 && this.editing;
      if (deletable) {
        const x = el("button", "ws-del", "×");
        x.type = "button";
        x.title = graph ? `Close graph "${w.name}"` : `Delete tab "${w.name}" and its widgets`;
        x.setAttribute("aria-label", x.title);
        x.addEventListener("click", () => this.deleteWorkspace(w));
        tabs.append(x);
      }
    }
    if (this.editing) {                       // adding tabs is a layout change: only while editing
      const g = el("button", "ws-tab ws-new", "+ Graph");
      g.type = "button";
      g.title = "A new graph tab: any channels on one plot, each unit on its own axis";
      g.addEventListener("click", () => this.newGraph());
      tabs.append(g);
    }
    if (this.editing) {
      const add = el("button", "ws-tab ws-new", "+ Tab");
      add.type = "button";
      add.title = "A new dashboard tab for widgets";
      add.addEventListener("click", () => this.newWorkspace());
      tabs.append(add);
    }
  }

  // ------------------------------------------------------------- adding channels
  cellAt(e) {
    const r = this.els.grid.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(COLS - 1, Math.floor((e.clientX - r.left) / (r.width / COLS)))),
      y: Math.max(0, Math.floor((e.clientY - r.top) / ROW_PX)),
    };
  }

  // A suggested space at a clicked cell, in one of the standard sizes, where it's free.
  suggestAt(cell) {
    this.pendingSpot = suggestSpot(cell, (x, y, w, h) => this.grid.isAreaEmpty(x, y, w, h));
    this.showSpot();
  }

  showSpot() {
    const s = this.pendingSpot;
    if (!s || !this.editing || this.active().kind === "graph") { this.spot.remove(); return; }
    const r = this.els.grid.getBoundingClientRect(), colW = r.width / COLS;
    Object.assign(this.spot.style, { left: `${s.x * colW + 4}px`, top: `${s.y * ROW_PX + 4}px`,
      width: `${s.w * colW - 8}px`, height: `${s.h * ROW_PX - 8}px` });
    if (this.spot.parentElement !== this.els.grid) this.els.grid.append(this.spot);
  }

  clearSpot() { this.pendingSpot = null; this.spot.remove(); this.closeAddPopup(); }

  // The small list that opens on the suggested space: search, then click what goes there.
  openAddPopup() {
    this.closeAddPopup();
    if (!this.catalog) return;
    const pop = el("div", "popover add-pop");
    pop.append(el("h3", "", "Add here"));
    const q = el("input", "add-search");
    q.type = "search";
    q.placeholder = "Search name, unit, section";
    q.setAttribute("aria-label", "Search channels");
    const list = el("div", "add-list");
    pop.append(q, list);
    const onTab = refsOn(this.active());
    const fill = () => {
      const needle = q.value.trim().toLowerCase();
      list.replaceChildren();
      for (const t of topics(this.catalog)) {
        const refs = t.refs.filter((ref) => {
          const c = t.controls ? this.catalog.controls.get(ref) : this.catalog.channels.get(ref);
          return !needle || `${c.label} ${c.unit || ""} ${t.name}`.toLowerCase().includes(needle);
        });
        if (!refs.length) continue;
        list.append(el("div", "add-topic", t.name));
        for (const ref of refs) {
          const c = t.controls ? this.catalog.controls.get(ref) : this.catalog.channels.get(ref);
          const b = el("button", `add-row${onTab.has(ref) ? " on" : ""}`);
          b.type = "button";
          const sw = t.controls ? controlIcon(c.kind) : el("span", `ch-sw${c.kind === "SP" ? " target" : ""}`);
          if (!t.controls && c.kind !== "SP") sw.style.background = this.factory.colorOf(c);
          const last = !t.controls && this.hooks.store().latest(c.sid, c.id);
          b.append(sw, el("span", "add-name", c.label), el("span", "add-val", last ? `${fmt(last.v)} ${c.unit || ""}` : ""));
          b.addEventListener("click", () => { this.closeAddPopup(); this.addChannel(ref); });
          list.append(b);
        }
      }
      if (!list.children.length) list.append(el("p", "hint", "Nothing matches."));
    };
    q.addEventListener("input", fill);
    q.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { const first = list.querySelector(".add-row"); if (first) first.click(); }
    });
    fill();
    document.body.append(pop);
    const r = this.spot.getBoundingClientRect();
    const left = Math.min(window.innerWidth - pop.offsetWidth - 8, Math.max(8, r.left + r.width / 2 - pop.offsetWidth / 2));
    const top = r.top + 40 + pop.offsetHeight < window.innerHeight ? r.top + 40 : Math.max(8, r.bottom - pop.offsetHeight);
    Object.assign(pop.style, { left: `${left}px`, top: `${top}px` });
    this.addPop = pop;
    q.focus();
  }

  closeAddPopup() { this.addPop?.remove(); this.addPop = null; }

  // + in the channel panel, the add popup, or a drop: onto a graph tab, or a new widget on a
  // dashboard tab (in the suggested space if there is one).
  addChannel(ref) {
    if (!this.catalog) return;
    const ws = this.active();
    const ch = this.catalog.channels.get(ref), ctl = this.catalog.controls.get(ref);
    if (ws.kind === "graph") {
      if (!ch || ch.kind === "MODE" || ch.kind === "SW") return this.hooks.toast("Only values that change over time can go on a graph.");
      if (ws.lines.includes(ref)) return this.hooks.toast(`${ch.label} is already on this graph.`);
      this.graphEdit((w) => { w.lines.push(ref); });
      return;
    }
    if (!this.editing) return this.hooks.toast("Press Edit layout first, then add widgets.");
    const entry = newWidget(ref, this.catalog);
    if (this.pendingSpot) Object.assign(entry, this.pendingSpot);
    const iid = freshId(this.layout, entry.show[0]);
    this.clearSpot();
    this.edit((l) => { l.workspaces.find((w) => w.id === this.activeId()).items[iid] = entry; });
    this.flash(iid);
  }

  dropOnWidget(iid, ref) {
    const e = this.entry(iid);
    const ok = canAddLine(e, ref, this.catalog);
    if (!ok.ok) return this.hooks.toast(ok.reason);
    const c = this.catalog.channels.get(ref);
    this.edit((l) => { Object.assign(this.entry(iid, l), addLine(this.entry(iid, l), ref, this.catalog)); });
    this.flash(iid);
    this.hooks.toast(`Added ${c.label} to ${this.factory.title(this.entry(iid))}${this.entry(iid).target === ref ? " as its target (dashed)" : ""}.`);
  }

  dragOver(e) {
    if (!this.editing || ![...e.dataTransfer.types].includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    const item = e.target.closest(".grid-stack-item");
    this.clearDropMarks();
    if (item && item.dataset.wid) {
      const ok = dragState.ref && canAddLine(this.entry(item.dataset.wid), dragState.ref, this.catalog).ok;
      item.classList.add(ok ? "drop-ok" : "drop-bad");
      this.spot.remove();
    } else {
      const c = this.cellAt(e), s = this.pendingSpot;
      if (!s || s.y !== c.y || c.x < s.x || c.x >= s.x + s.w) this.suggestAt(c);
    }
  }

  drop(e) {
    if (!this.editing) return;
    const ref = e.dataTransfer.getData(DRAG_TYPE);
    if (!ref) return;
    e.preventDefault();
    this.clearDropMarks();
    const item = e.target.closest(".grid-stack-item");
    if (item && item.dataset.wid) { this.clearSpot(); this.dropOnWidget(item.dataset.wid, ref); }
    else { if (!this.pendingSpot) this.suggestAt(this.cellAt(e)); this.addChannel(ref); }
  }

  clearDropMarks() {
    for (const x of this.els.grid.querySelectorAll(".drop-ok, .drop-bad")) x.classList.remove("drop-ok", "drop-bad");
  }

  flash(iid) {
    const n = this.nodes.get(iid);
    if (!n) return;
    n.el.classList.add("flash");
    n.el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    setTimeout(() => n.el.classList.remove("flash"), 600);
  }

  // Double-click: the next style. The widget keeps its size and place (nothing else moves);
  // its content fits itself to the box.
  cycle(iid) {
    if (!this.catalog) return;
    const e = this.entry(iid);
    if (!e || e.show === "control") return;
    // plot -> tile -> gauge -> plot. A gauge needs some height to be readable: in a short box
    // it's skipped. A channel without a range gets one from its recent values (⚙ to change).
    const order = ["plot", "tile", "gauge"];
    let next = order[(order.indexOf(e.show) + 1) % 3];
    if (next === "gauge" && (e.h || SIZES[e.show][1]) < 4) next = "plot";
    if (next === e.show) return;
    this.edit((l) => {
      const x = this.entry(iid, l);
      x.show = next;
    });
  }

  // A range for a channel that has none (a gauge needs a scale): round numbers around the
  // values of the last two minutes.
  recentRange(entry) {
    const c = this.catalog.channels.get(entry.lines[0]);
    const s = c && this.hooks.store().get(c.sid, c.id);
    const since = Date.now() - 120_000;
    return niceRange(s ? s.v.filter((_, i) => s.t[i] >= since) : []);
  }

  // ------------------------------------------------------------- widget settings (⚙)
  // keepAt: { top, left } = reopen where it was (after a change made in it), so it doesn't jump.
  openSettings(iid, keepAt = null) {
    this.closeSettings();
    const n = this.nodes.get(iid), e = this.entry(iid);
    if (!n || !e) return;
    const pop = el("div", "popover w-pop");
    const head = el("div", "pop-head");
    const close = el("button", "pop-close", "×");
    close.type = "button";
    close.title = "Close";
    close.setAttribute("aria-label", "Close settings");
    close.addEventListener("click", () => this.closeSettings());
    head.append(el("h3", "", this.factory.title(e)), close);
    pop.append(head);
    if (e.show === "control") {
      pop.append(el("p", "hint", "Which controls there are and their limits come from the device's setup file. Here you can move, resize or remove it."));
    } else {
      const first = this.catalog.channels.get(e.lines[0]);
      pop.append(el("div", "w-pop-label", "Show as"));
      const seg = el("div", "segments");
      for (const s of STYLES) {
        const b = el("button", e.show === s ? "on" : "", STYLE_NAMES[s]);
        b.type = "button";
        b.addEventListener("click", () => this.settingsEdit(iid, (x) => {
          x.show = s;
        }));
        seg.append(b);
      }
      pop.append(seg, el("p", "hint", "Or double-click the widget."));

      pop.append(el("div", "w-pop-label", "Title"));
      const title = el("input", "w-title");
      title.value = e.title || "";
      title.placeholder = first ? first.label : "";
      title.addEventListener("change", () => this.settingsEdit(iid, (x) => { if (title.value.trim()) x.title = title.value.trim().slice(0, 60); else delete x.title; }));
      pop.append(title);

      const refs = [...e.lines, ...(e.target ? [e.target] : [])];
      pop.append(el("div", "w-pop-label", e.show === "plot" ? "Lines" : "Shows"));
      const list = el("div", "w-lines");
      for (const ref of refs) {
        const c = this.catalog.channels.get(ref);
        const row = el("div", "w-line");
        const sw = el("span", `sw${ref === e.target ? " target" : ""}`);
        if (c && ref !== e.target) sw.style.background = (e.colors && e.colors[ref]) || this.factory.colorOf(c);
        row.append(sw, el("span", "w-line-name", c ? `${c.label}${c.unit ? ` (${c.unit})` : ""}` : `${ref} (not connected)`));
        if (e.show === "plot") {
          // Solid line or dashed target: two buttons, the current one highlighted.
          const role = el("div", "segments w-role");
          role.setAttribute("aria-label", `How ${c ? c.label : ref} is drawn`);
          for (const [value, label] of [["line", "Line"], ["target", "Target"]]) {
            const b = el("button", (ref === e.target) === (value === "target") ? "on" : "", label);
            b.type = "button";
            b.title = value === "target" ? "Drawn dashed, as the value the line should follow" : "Drawn as a solid line";
            if (value === "target" && e.lines.length === 1 && e.lines[0] === ref) { b.disabled = true; b.title = "A plot needs one solid line"; }
            b.addEventListener("click", () => this.settingsEdit(iid, (x) => replaceEntry(x, setRole(x, ref, value))));
            role.append(b);
          }
          row.append(role);
          const rm = el("button", "w-line-rm", "×");
          rm.type = "button";
          rm.title = "Take this line off the plot";
          rm.setAttribute("aria-label", `Remove ${c ? c.label : ref}`);
          rm.addEventListener("click", () => {
            const after = removeLine(this.entry(iid), ref);
            if (!after) return this.removeItem(iid);
            this.settingsEdit(iid, (x) => replaceEntry(x, after));
          });
          row.append(rm);
        }
        list.append(row);
      }
      pop.append(list);
      if (e.show === "plot") {
        // Add a line: the channels with this plot's unit that aren't on it yet.
        const unit = first ? first.unit || "" : "";
        const fits = [...this.catalog.channels.values()].filter((c) => (c.unit || "") === unit && !refs.includes(c.ref));
        const add = el("select", "w-add-line");
        add.setAttribute("aria-label", "Add a line");
        add.append(new Option(fits.length ? `+ Add a line (${unit || "no unit"})…` : `No other ${unit || "unitless"} channels`, ""));
        for (const c of fits) add.append(new Option(`${c.label}${c.kind === "SP" ? " (target)" : ""}`, c.ref));
        add.disabled = !fits.length;
        add.addEventListener("change", () => {
          if (add.value) this.settingsEdit(iid, (x) => replaceEntry(x, addLine(x, add.value, this.catalog)));
        });
        pop.append(add, el("p", "hint", "Other units can share a plot on a graph tab (Edit layout > + Graph)."));
      }

      // Range: a plot's y axis and a gauge's scale (a value tile has none). Automatic (default)
      // follows the values; Manual = min and max typed in, starting from the device's range when
      // it gives one (else from the recent values).
      if (e.show !== "tile") {
        const [lo0, hi0] = [first?.min, first?.max];
        const hasDevice = Number.isFinite(lo0) && Number.isFinite(hi0) && hi0 > lo0;
        // (An older layout's "device" range counts as Manual with the device's range.)
        const manualOf = (x) => Array.isArray(x.range) ? x.range : x.range === "device" && hasDevice ? [lo0, hi0] : null;
        const manual = manualOf(e);
        pop.append(el("div", "w-pop-label", e.show === "plot" ? "Y axis" : "Range"));
        const rseg = el("div", "segments");
        for (const [value, label] of [["auto", "Automatic"], ["manual", "Manual"]]) {
          const b = el("button", (value === "manual") === !!manual ? "on" : "", label);
          b.type = "button";
          b.title = value === "auto" ? "Follows the values (the last minute)"
            : hasDevice ? `Type min and max (starts at the device's range, ${fmt(lo0)} to ${fmt(hi0)}${first.unit ? " " + first.unit : ""})`
            : "Type min and max";
          b.addEventListener("click", () => this.settingsEdit(iid, (x) => {
            if (value === "auto") delete x.range;
            else if (!manualOf(x)) x.range = hasDevice ? [lo0, hi0] : this.recentRange(x);
          }));
          rseg.append(b);
        }
        pop.append(rseg);
        if (manual) {
          const row = el("div", "w-range");
          const mk = (i, label) => {
            const inp = el("input");
            inp.type = "number";
            inp.step = "any";
            inp.value = String(manual[i]);
            inp.setAttribute("aria-label", label);
            inp.addEventListener("change", () => {
              const cur = manualOf(this.entry(iid)), v = Number(inp.value), other = cur[1 - i];
              if (!Number.isFinite(v) || (i === 0 ? v >= other : v <= other)) { inp.value = String(cur[i]); return; }
              this.settingsEdit(iid, (x) => { const r = manualOf(x); x.range = i === 0 ? [v, r[1]] : [r[0], v]; });
            });
            return [el("span", "", label), inp];
          };
          row.append(...mk(0, "min"), ...mk(1, "max"));
          if (first && first.unit) row.append(el("span", "hint", first.unit));
          pop.append(row);
        }
      }

      const lines = e.show === "plot" ? e.lines : [e.lines[0]];
      for (const ref of lines) {
        const c = this.catalog.channels.get(ref);
        if (!c) continue;
        pop.append(el("div", "w-pop-label", lines.length > 1 ? `Colour: ${c.label}` : "Colour"));
        const row = el("div", "swatches");
        const def = this.factory.colorOf(c), current = (e.colors && e.colors[ref]) || def;
        for (const col of [...new Set([def, ...this.palette()])]) {
          const b = el("button", `sw${col === current ? " on" : ""}`);
          b.type = "button";
          b.style.background = col;
          b.title = col === def ? "Default colour" : col;
          b.setAttribute("aria-label", b.title);
          b.addEventListener("click", () => this.setColor(iid, ref, col === def ? null : col));
          row.append(b);
        }
        const pick = el("input");
        pick.type = "color";
        pick.value = /^#[0-9a-f]{6}$/i.test(current) ? current : "#888888";
        pick.title = "Any colour";
        pick.addEventListener("change", () => this.setColor(iid, ref, pick.value));
        row.append(pick);
        pop.append(row);
      }
    }
    const rm = el("button", "btn danger w-pop-remove", "Remove widget");
    rm.type = "button";
    rm.addEventListener("click", async () => {
      const title = this.factory.title(e);
      this.closeSettings();
      if (await this.hooks.confirm(`Remove "${title}"?`, "It leaves this tab. Its channels stay in the Channels list, so you can add it again.", "Remove")) this.removeItem(iid);
    });
    pop.append(rm);
    document.body.append(pop);
    // Next to the widget's top-right corner (the ⚙ may be hidden by now: use the widget's box).
    let top, left;
    if (keepAt) ({ top, left } = keepAt);
    else {
      const r = n.el.getBoundingClientRect();
      top = r.top + 24;
      left = r.right - pop.offsetWidth - 4;
    }
    pop.style.top = `${Math.max(8, Math.min(window.innerHeight - pop.offsetHeight - 8, top))}px`;
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, left))}px`;
    this.settingsPop = pop;
    this.settingsFor = iid;
  }

  // The colour popup: from a widget's colour square (iid) or a graph chip (graphRefs). Works any
  // time, like double-click; a pick is saved like any other change.
  openColors(iid, anchor, graphRefs = null) {
    this.closeSettings();
    const ws = this.active();
    const e = iid ? this.entry(iid) : null;
    if (iid && (!e || e.show === "control")) return;
    const refs = graphRefs || (e.show === "plot" ? e.lines : [e.lines[0]]);
    const own = (iid ? e.colors : ws.colors) || {};
    const pop = el("div", "popover color-pop");
    const head = el("div", "pop-head");
    const close = el("button", "pop-close", "×");
    close.type = "button";
    close.title = "Close";
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", () => this.closeSettings());
    head.append(el("h3", "", iid ? this.factory.title(e) : ws.name), close);
    pop.append(head);
    for (const ref of refs) {
      const c = this.catalog.channels.get(ref);
      if (!c) continue;
      if (refs.length > 1) pop.append(el("div", "w-pop-label", c.label));
      const row = el("div", "swatches");
      const current = own[ref] || this.factory.colorOf(c);
      const pick = (col) => {
        this.closeSettings();
        this.edit((l) => {
          const target = iid ? this.entry(iid, l) : l.workspaces.find((w) => w.id === ws.id);
          const colors = { ...(target.colors || {}), [ref]: col };
          target.colors = colors;
        });
      };
      for (const col of this.palette()) {
        const b = el("button", `sw${col === current ? " on" : ""}`);
        b.type = "button";
        b.style.background = col;
        b.setAttribute("aria-label", `Colour ${col}`);
        b.addEventListener("click", () => pick(col));
        row.append(b);
      }
      const any = el("input");
      any.type = "color";
      any.value = /^#[0-9a-f]{6}$/i.test(current) ? current : "#888888";
      any.title = "Any colour";
      any.setAttribute("aria-label", `Any colour for ${c.label}`);
      any.addEventListener("change", () => pick(any.value));
      row.append(any);
      pop.append(row);
    }
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.top = `${Math.max(8, Math.min(window.innerHeight - pop.offsetHeight - 8, r.bottom + 6))}px`;
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.left))}px`;
    this.settingsPop = pop;
  }

  closeSettings() {
    this.settingsPop?.remove();
    this.settingsPop = null;
    this.settingsFor = null;
  }

  // A change from the settings panel: apply it, and keep the panel open on the same widget.
  settingsEdit(iid, fn) {
    const at = this.settingsPop ? { top: parseFloat(this.settingsPop.style.top), left: parseFloat(this.settingsPop.style.left) } : null;
    this.edit((l) => fn(this.entry(iid, l)));
    if (this.entry(iid)) this.openSettings(iid, at);
  }

  palette() {
    const cs = getComputedStyle(document.documentElement);
    return [1, 2, 3, 4, 5, 6, 7, 8].map((i) => cs.getPropertyValue(`--series-${i}`).trim()).concat(cs.getPropertyValue("--series-neutral").trim());
  }

  setColor(iid, ref, color) {
    this.settingsEdit(iid, (x) => {
      const colors = { ...(x.colors || {}) };
      if (color) colors[ref] = color; else delete colors[ref];
      if (Object.keys(colors).length) x.colors = colors; else delete x.colors;
    });
  }

  // ------------------------------------------------------------- editing
  setEditing(on) {
    if (on && this.narrow()) return;                    // needs the full-width grid
    this.editing = on;
    document.body.classList.toggle("editing-layout", on);
    this.els.edit.textContent = on ? "Done" : "Edit layout";
    this.els.edit.classList.toggle("active", on);
    for (const b of [this.els.reset, this.els.undo, this.els.redo, this.els.screenMenu]) b.hidden = !on;
    if (!on) this.els.screenPop.hidden = true;
    this.grid.setStatic(!on);
    if (!on) { this.closeSettings(); this.clearSpot(); }
    this.renderTabs();
    this.syncUndo();
    this.syncChannels();
    // The toolbar hint says what editing does (no message popping up at the bottom).
    const hint = document.getElementById("toolbar-hint");
    if (hint) {
      hint.dataset.normal ??= hint.textContent;
      hint.textContent = on ? "Editing: click empty space (there's room below the widgets) to add · drag a widget to move it, its edges to resize · ⚙ for settings"
        : hint.dataset.normal;
      hint.classList.toggle("editing", on);
    }
  }

  pushUndo() {
    this.undoStack.push(clone(this.layout));
    if (this.undoStack.length > UNDO_MAX) this.undoStack.shift();
    this.redoStack = [];
    this.syncUndo();
  }

  undo() { this.step(this.undoStack, this.redoStack); }
  redo() { this.step(this.redoStack, this.undoStack); }

  step(from, to) {
    if (!from.length) return;
    to.push(clone(this.layout));
    this.layout = from.pop();
    this.saved = true;
    this.closeSettings();
    this.render();
    this.scheduleSave();
  }

  syncUndo() {
    this.els.undo.disabled = !this.undoStack.length;
    this.els.redo.disabled = !this.redoStack.length;
  }

  edit(fn) {                             // every change goes through here: undoable, then saved
    this.pushUndo();
    this.layout = clone(this.layout);
    fn(this.layout);
    this.saved = true;
    this.closeSettings();
    this.render();
    this.scheduleSave();
  }

  graphEdit(fn) {                        // a graph tab's lines: allowed outside edit mode
    this.edit((l) => fn(l.workspaces.find((w) => w.id === this.activeId())));
  }

  removeItem(iid) {
    this.edit((l) => { for (const w of l.workspaces) if (w.items) delete w.items[iid]; });
  }

  newGraph() {
    const n = this.layout.workspaces.filter((w) => w.kind === "graph").length + 1;
    this.edit((l) => {
      const id = freshId(l, "graph");
      l.workspaces.push({ id, name: `Graph ${n}`, kind: "graph", lines: [] });
      l.active = id;
    });
    this.hooks.channels.setOpen(true);
  }

  newWorkspace() {
    const id = freshId(this.layout, "ws");
    this.edit((l) => {
      l.workspaces.push({ id, name: `Tab ${l.workspaces.filter((w) => w.kind !== "graph").length + 1}`, kind: "dash", items: {} });
      l.active = id;
    });
    this.rename({ id });                       // straight into naming it
  }

  rename(w) {
    this.renaming = w.id;
    this.renderTabs();
  }

  async deleteWorkspace(w) {
    const graph = w.kind === "graph";
    const ok = await this.hooks.confirm(graph ? `Close graph "${w.name}"?` : `Delete tab "${w.name}"?`,
      graph ? "Its lines go; the channels stay in the Channels list." : "Its widgets go with it. Undo (while editing) brings it back.",
      graph ? "Close" : "Delete");
    if (ok) this.edit((l) => { l.workspaces = l.workspaces.filter((x) => x.id !== w.id); });
  }

  async reset() {
    const ok = await this.hooks.confirm("Reset the layout?", this.replay
      ? "Back to the screen this recording was made with. Undo brings your changes back."
      : `Back to this device's ${this.startup ? "startup screen" : "default screen (from its setup file, or the automatic one)"}. Undo brings yours back.`, "Reset");
    if (!ok) return;
    clearTimeout(this.saveTimer);        // a save still waiting must not bring it back
    this.pushUndo();
    if (this.replay) {                   // replay: back to the screen the recording was made with
      this.layout = normalize(this.replay.original) || this.defaults();
      this.replay.layout = this.layout;
      this.render();
      return;
    }
    this.layout = this.base();
    this.saved = false;
    this.render();
    this.send({ type: "layout_save", key: this.key, layout: null });
  }

  userMoved() {
    this.syncPositions();
    if (!this.editing) return;
    this.saved = true;
    this.scheduleSave();
  }

  syncPositions() {
    if (this.narrow() || !this.layout) return;          // one-column positions are not the real layout
    const ws = this.active();
    if (ws.kind !== "dash") return;
    for (const node of this.grid.engine.nodes) {
      const iid = node.el?.dataset.wid;
      if (!iid || !ws.items[iid]) continue;
      ws.items[iid] = { ...ws.items[iid], x: node.x, y: node.y, w: node.w, h: node.h };
    }
  }

  scheduleSave() {
    if (this.replay) {                   // replay: kept for this viewing only, never saved
      this.replay.layout = this.layout;
      return;
    }
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      if (this.key && this.saved) this.send({ type: "layout_save", key: this.key, layout: this.layout });
    }, SAVE_DELAY_MS);
  }
}
