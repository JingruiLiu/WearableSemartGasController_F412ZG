// Layout (M4): every control, tile, plot and gauge is a widget on a grid (GridStack) that
// can be moved, resized, removed, copied and added back, on one or more workspaces (tabs,
// like Synex's "ws1"). Saved per device on the PC running ECLS-Remote (layouts/, layouts.py).
//
// Rules:
//  - Outside "Edit layout" the grid is frozen: nothing moves by accident mid-experiment.
//  - Without a saved layout an automatic one is built that fits the window: controls left,
//    plots in the middle (sized to the window height), gauges under them, value tiles right;
//    tuning and diagnostics on a second workspace, "Control".
//  - A widget that appears later (a new channel) is placed automatically on its home
//    workspace, unless it was removed on purpose (then it waits in "Add widget").
//  - Only changes made in edit mode are saved; the automatic layout itself never is, so it
//    keeps adapting until you start arranging.
//  - On a narrow screen GridStack stacks everything in one column. Those one-column positions
//    are never written back (they would wreck the real layout), and editing is off there.
//
// Items come from dashboard.js: { wid, kind, title, home: "main" | "diag", byDefault, views }
// where views = { tile|gauge|plot|control: { make(container, { colors }) -> instance, fit, h,
// colors: [default line colours] } }. A placed copy of an item is an "instance": its key is
// the wid, or wid#2, wid#3 for further copies. Its layout entry may say which view to use
// ("as") and its colours ("colors").

const GridStack = window.GridStack;     // vendor/gridstack/gridstack-all.js (classic script)
const COLS = 12;
const ROW_PX = 10;          // fine rows: content-sized widgets waste at most a few pixels
const SAVE_DELAY_MS = 400;
const UNDO_MAX = 50;
const AUTO_NAMES = { main: "Main", diag: "Control" };
const VIEW_NAMES = { tile: "Value tile", gauge: "Gauge", plot: "Plot", control: "Control" };

const base = (iid) => iid.split("#")[0];

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const clone = (x) => JSON.parse(JSON.stringify(x));

// The automatic layout, sized to `rows` grid rows of visible height.
function autoLayout(items, rows) {
  const spaces = [];
  for (const home of ["main", "diag"]) {
    const list = [...items.values()].filter((it) => it.home === home && it.byDefault !== false);
    if (!list.length) continue;
    const pos = {};
    const controls = list.filter((it) => it.kind === "control");
    const tiles = list.filter((it) => it.kind === "tile");
    const plots = list.filter((it) => it.kind === "plot");
    const gauges = list.filter((it) => it.kind === "gauge");
    // Columns: controls | plots + gauges | tiles. Without controls, tiles take the left column.
    const left = controls.length ? controls : tiles;
    const right = controls.length ? tiles : [];
    const cx = left.length ? 2 : 0, cw = COLS - cx - (right.length ? 2 : 0);
    let y = 0;
    for (const it of left) { pos[it.wid] = { x: 0, y, w: 2, h: it.views[it.kind].h }; y += it.views[it.kind].h; }
    y = 0;
    for (const it of right) { pos[it.wid] = { x: COLS - 2, y, w: 2, h: it.views[it.kind].h }; y += it.views[it.kind].h; }
    // Plots share the height left over by the gauge row, so all of it fits without scrolling.
    const gaugeH = gauges.length ? 20 : 0;
    const twoUp = plots.length > 3;
    const plotRows = twoUp ? Math.ceil(plots.length / 2) : plots.length;
    const ph = plotRows ? Math.max(14, Math.floor((rows - gaugeH - 1) / plotRows)) : 0;
    const pw = twoUp ? Math.floor(cw / 2) : cw;
    plots.forEach((it, i) => {
      const col = twoUp ? i % 2 : 0, row = twoUp ? Math.floor(i / 2) : i;
      pos[it.wid] = { x: cx + col * pw, y: row * ph, w: twoUp && col === 1 ? cw - pw : pw, h: ph };
    });
    const gw = Math.max(2, Math.min(3, Math.floor(cw / Math.max(1, gauges.length))));
    gauges.forEach((it, i) => {
      const perRow = Math.max(1, Math.floor(cw / gw));
      pos[it.wid] = { x: cx + (i % perRow) * gw, y: plotRows * ph + Math.floor(i / perRow) * gaugeH, w: gw, h: gaugeH };
    });
    spaces.push({ id: home, name: AUTO_NAMES[home], items: pos });
  }
  return { v: 1, active: spaces[0]?.id || "main", workspaces: spaces.length ? spaces : [{ id: "main", name: "Main", items: {} }], removed: [] };
}

export class Workspace {
  constructor(els, send) {
    this.els = els;
    this.send = send;
    this.items = new Map();       // wid -> item spec
    this.nodes = new Map();       // instance key -> { el, body, inst, sig } (built once, moved between tabs)
    this.key = null;
    this.layout = null;           // current layout (saved or automatic)
    this.saved = false;           // did it come from a file (or an edit)?
    this.editing = false;
    this.saveTimer = null;
    this.undoStack = [];
    this.redoStack = [];
    this.holder = el("div");      // widgets not on the active workspace wait here, unattached
    this.replay = null;           // { layout } while replaying: that layout, read-only, never saved
    this.grid = GridStack.init({
      column: COLS, cellHeight: ROW_PX, margin: 4, float: false, staticGrid: true, animate: false,
      columnOpts: { breakpointForWindow: true, breakpoints: [{ w: 760, c: 1 }] },
      resizable: { handles: "se, e, s" },
    }, els.grid);
    // "change" also fires when the program rearranges the grid (a redraw, content resizing a
    // widget, a reset): only keep positions then. A save happens only after something a person
    // did: the end of a drag or a resize (remove/add/workspace edits save themselves).
    this.grid.on("change", () => this.syncPositions());
    this.grid.on("dragstart resizestart", () => this.pushUndo());
    this.grid.on("dragstop resizestop", () => this.userMoved());
    this.wasNarrow = this.narrow();
    window.addEventListener("resize", () => {             // crossed the phone breakpoint: redraw
      if (this.narrow() === this.wasNarrow) return;
      this.wasNarrow = this.narrow();
      if (this.narrow() && this.editing) this.setEditing(false);
      if (this.layout) this.render();
      this.els.edit.hidden = this.narrow() || !!this.replay;
    });
    els.edit.hidden = this.narrow();
    els.edit.addEventListener("click", () => this.setEditing(!this.editing));
    els.reset.addEventListener("click", () => this.reset());
    els.undo.addEventListener("click", () => this.undo());
    els.redo.addEventListener("click", () => this.redo());
    els.add.addEventListener("change", () => { if (els.add.value) this.addBack(els.add.value); els.add.value = ""; });
    document.addEventListener("keydown", (e) => {
      if (!this.editing || !(e.ctrlKey || e.metaKey) || e.target.closest?.("input, textarea, select")) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) { e.preventDefault(); this.undo(); }
      else if ((k === "z" && e.shiftKey) || k === "y") { e.preventDefault(); this.redo(); }
    });
    document.addEventListener("click", (e) => {            // close the settings panel on outside click
      if (this.settingsPop && !this.settingsPop.contains(e.target) && !e.target.closest(".w-settings")) this.closeSettings();
    });
  }

  narrow() {
    return this.grid.getColumn() !== COLS;
  }

  rows() {
    return Math.max(40, Math.floor((this.els.grid.parentElement.clientHeight - 8) / ROW_PX));
  }

  // ------------------------------------------------------------- inputs
  setItems(items, key) {
    this.items = items;
    for (const iid of [...this.nodes.keys()]) {   // widgets whose channel is gone, or changed
      if (this.layout && this.sigOf(iid) !== this.nodes.get(iid).sig) this.destroyNode(iid);
    }
    if (this.replay) {
      // The layout captured in the recording (or the automatic one if it had none).
      this.key = key;
      this.layout = this.replay.layout ? clone(this.replay.layout) : autoLayout(items, this.rows());
      this.saved = false;
      this.placeNewItems();
    } else if (key !== this.key) {
      this.key = key;
      this.layout = autoLayout(items, this.rows());
      this.saved = false;
      this.undoStack = [];
      this.redoStack = [];
      if (key) this.send({ type: "layout_get", key });
    } else if (!this.saved) {
      this.layout = { ...autoLayout(items, this.rows()), active: this.activeId() };   // automatic: follow the items
    } else {
      this.placeNewItems();
    }
    this.render();
  }

  // Replay on (with the recording's layout, may be null) or off. Off: the next setItems()
  // fetches the live layout again.
  setReplay(on, layout = null) {
    if (this.editing) this.setEditing(false);
    this.replay = on ? { layout } : null;
    this.key = null;
    this.els.edit.hidden = on || this.narrow();
  }

  // From the server: the saved layout for a key (null = none saved yet).
  receive(msg) {
    if (this.replay || msg.key !== this.key) return;
    if (msg.layout && msg.layout.v === 1) {
      this.layout = msg.layout;
      this.saved = true;
      this.placeNewItems();
    }
    this.render();
  }

  // ------------------------------------------------------------- layout bookkeeping
  activeId() {
    const ids = this.layout.workspaces.map((w) => w.id);
    return ids.includes(this.layout.active) ? this.layout.active : ids[0];
  }

  active() {
    return this.layout.workspaces.find((w) => w.id === this.activeId());
  }

  entry(iid) {
    for (const w of this.layout.workspaces) if (w.items[iid]) return w.items[iid];
    return null;
  }

  placed() {                  // item wids with at least one copy on some workspace
    const s = new Set();
    for (const w of this.layout.workspaces) for (const iid of Object.keys(w.items)) s.add(base(iid));
    return s;
  }

  // New widgets go to their home workspace (or the first one), at the first free spot.
  placeNewItems() {
    const placed = this.placed(), removed = new Set(this.layout.removed || []);
    for (const it of this.items.values()) {
      if (placed.has(it.wid) || removed.has(it.wid) || it.byDefault === false) continue;
      const ws = this.layout.workspaces.find((w) => w.id === it.home) || this.layout.workspaces[0];
      ws.items[it.wid] = { auto: true, w: 2, h: it.views[it.kind].h };
    }
  }

  // Which view an instance uses, and what makes it different (rebuild when that changes).
  viewOf(iid) {
    const it = this.items.get(base(iid)), e = this.entry(iid) || {};
    return it && (it.views[e.as] ? e.as : it.kind);
  }

  sigOf(iid) {
    const it = this.items.get(base(iid));
    if (!it) return null;
    const e = this.entry(iid) || {};
    return JSON.stringify([it.sig, this.viewOf(iid), e.colors || null]);
  }

  // ------------------------------------------------------------- drawing
  node(iid) {
    let n = this.nodes.get(iid);
    if (n) return n;
    const it = this.items.get(base(iid));
    const view = it.views[this.viewOf(iid)];
    const outer = el("div", `grid-stack-item${view.fit ? " fit" : ""}`);
    outer.dataset.wid = iid;
    const content = el("div", "grid-stack-item-content");
    const body = el("div", "wbody");
    const remove = el("button", "w-remove", "×");
    remove.type = "button";
    remove.title = `Remove this widget (add it back with "Add widget")`;
    remove.setAttribute("aria-label", `Remove ${it.title}`);
    remove.addEventListener("click", () => this.removeItem(iid));
    const gear = el("button", "w-settings", "⚙");
    gear.type = "button";
    gear.title = "Settings: how it is shown, colour";
    gear.setAttribute("aria-label", `Settings for ${it.title}`);
    gear.addEventListener("click", (e) => { e.stopPropagation(); this.openSettings(iid, gear); });
    content.append(body, gear, remove);
    outer.append(content);
    n = { el: outer, body, inst: null, sig: this.sigOf(iid), fit: !!view.fit, observer: null };
    if (view.fit) {
      // Content can grow after the first measurement: measure again when it changes size.
      n.observer = new ResizeObserver(() => {
        if (n.el.gridstackNode && n.el.parentElement === this.els.grid) this.grid.resizeToContent(n.el);
      });
      n.observer.observe(body);
    }
    this.nodes.set(iid, n);
    return n;
  }

  destroyNode(iid) {
    const n = this.nodes.get(iid);
    if (!n) return;
    if (n.el.gridstackNode) this.grid.removeWidget(n.el, false, false);
    n.observer?.disconnect();
    n.inst?.destroy?.();
    n.el.remove();
    this.nodes.delete(iid);
  }

  render() {
    const ws = this.active();
    this.renderTabs();
    // No batchUpdate() here: inside a batch, widgets that size themselves to their content get
    // packed in reverse order. Added one by one, top to bottom, each lands where it should.
    for (const item of this.grid.getGridItems()) {          // take everything off the grid...
      this.grid.removeWidget(item, false, false);
      this.holder.appendChild(item);
    }
    // ...and put this workspace's on, top first. Saved heights of content-sized widgets are only
    // estimates (content can be a row taller), so each widget goes at its saved row OR just below
    // what is really above it, whichever is lower. Otherwise it would overlap the one above, and
    // GridStack resolves that by pushing the one above down: the column order would scramble.
    const order = Object.entries(ws.items).sort(([, a], [, b]) => (a.auto ? 1e9 : a.y) - (b.auto ? 1e9 : b.y) || (a.x ?? 0) - (b.x ?? 0));
    const bottom = new Array(COLS).fill(0);                  // first free row, per grid column
    for (const [iid, p] of order) {
      const it = this.items.get(base(iid));
      if (!it) continue;                                     // saved, but not on this device now
      if (this.nodes.has(iid) && this.nodes.get(iid).sig !== this.sigOf(iid)) this.destroyNode(iid);
      const n = this.node(iid);
      this.els.grid.appendChild(n.el);
      // Content first, then hand it to the grid, so it is measured at its real size.
      if (!n.inst) n.inst = it.views[this.viewOf(iid)].make(n.body, { colors: (this.entry(iid) || {}).colors });
      let opts;
      if (p.auto) {
        opts = { w: p.w, h: p.h, autoPosition: true };
      } else {
        const x = Math.min(p.x, COLS - 1), w = Math.min(p.w, COLS - x);
        const below = Math.max(...bottom.slice(x, x + w));
        opts = { x, y: Math.max(p.y, below), w, h: p.h };
      }
      // A plot needs room for its axes and title: at least 3 of 12 columns and ~120 px.
      const isPlot = this.viewOf(iid) === "plot";
      this.grid.makeWidget(n.el, { ...opts, sizeToContent: n.fit, minW: isPlot ? 3 : 1, minH: n.fit ? 1 : 12 });
      const g = n.el.gridstackNode;
      if (g) for (let c = g.x; c < g.x + g.w && c < COLS; c++) bottom[c] = Math.max(bottom[c], g.y + g.h);
    }
    for (const n of this.nodes.values()) if (n.el.parentElement === this.els.grid && n.fit) this.grid.resizeToContent(n.el);
    // Widgets on no workspace at all any more (removed, or a copy undone): free them.
    const anywhere = new Set(this.layout.workspaces.flatMap((w) => Object.keys(w.items)));
    for (const iid of [...this.nodes.keys()]) if (!anywhere.has(iid)) this.destroyNode(iid);
    this.syncPositions();                                    // "auto" spots are now real ones
    this.grid.setStatic(!this.editing);
    this.els.empty.hidden = this.items.size > 0;
    this.renderAddMenu();
    this.syncUndo();
  }

  // Instances on the active workspace (the render loop draws only these).
  visible() {
    const out = [];
    for (const n of this.nodes.values()) if (n.inst && n.el.parentElement === this.els.grid) out.push(n.inst);
    return out;
  }

  rebuildContents() {                     // e.g. after a theme change: canvas colours are fixed at creation
    for (const n of this.nodes.values()) {
      n.inst?.destroy?.();
      n.body.replaceChildren();
      n.inst = null;
    }
    this.render();
  }

  // ------------------------------------------------------------- tabs
  renderTabs() {
    const tabs = this.els.tabs;
    tabs.replaceChildren();
    tabs.hidden = this.layout.workspaces.length === 1 && !this.editing;
    for (const w of this.layout.workspaces) {
      const t = el("button", "ws-tab", w.name);
      t.type = "button";
      t.setAttribute("role", "tab");
      t.setAttribute("aria-selected", String(w.id === this.activeId()));
      t.addEventListener("click", () => { this.layout.active = w.id; this.render(); if (this.saved && !this.replay) this.scheduleSave(); });
      t.addEventListener("dblclick", () => this.editing && this.rename(w));
      tabs.append(t);
      if (this.editing && this.layout.workspaces.length > 1) {
        const x = el("button", "ws-del", "×");
        x.type = "button";
        x.title = `Delete workspace "${w.name}" (its widgets go to "Add widget")`;
        x.setAttribute("aria-label", x.title);
        x.addEventListener("click", () => this.deleteWorkspace(w));
        tabs.append(x);
      }
    }
    if (this.editing) {
      const add = el("button", "ws-tab ws-new", "+ Workspace");
      add.type = "button";
      add.addEventListener("click", () => this.newWorkspace());
      tabs.append(add);
    }
  }

  // Everything can be added: what isn't on screen yet, and another copy of what is.
  renderAddMenu() {
    const sel = this.els.add;
    const placed = this.placed();
    const list = [...this.items.values()];
    const missing = list.filter((it) => !placed.has(it.wid)), shown = list.filter((it) => placed.has(it.wid));
    sel.replaceChildren(new Option("Add widget…", ""));
    const group = (label, items, suffix) => {
      if (!items.length) return;
      const g = document.createElement("optgroup");
      g.label = label;
      for (const it of items) g.append(new Option(`${it.title}${suffix}`, it.wid));
      sel.append(g);
    };
    group("Not on screen", missing, "");
    group("Another copy", shown, " (copy)");
  }

  // ------------------------------------------------------------- widget settings (⚙)
  openSettings(iid, anchor) {
    this.closeSettings();
    const it = this.items.get(base(iid));
    const e = this.entry(iid) || {};
    const pop = el("div", "popover w-pop");
    pop.append(el("h3", "", it.title));
    const views = Object.keys(it.views);
    if (views.length > 1) {
      pop.append(el("div", "w-pop-label", "Show as"));
      const seg = el("div", "segments");
      for (const v of views) {
        const b = el("button", this.viewOf(iid) === v ? "on" : "", VIEW_NAMES[v] || v);
        b.type = "button";
        b.addEventListener("click", () => this.edit(() => { this.entry(iid).as = v === it.kind ? undefined : v; }));
        seg.append(b);
      }
      pop.append(seg);
    }
    const defaults = it.views[this.viewOf(iid)].colors || [];
    defaults.forEach((def, i) => {
      pop.append(el("div", "w-pop-label", defaults.length > 1 ? `Colour: ${it.lineNames?.[i] || `line ${i + 1}`}` : "Colour"));
      const row = el("div", "swatches");
      const current = (e.colors || [])[i] || def;
      for (const c of [...new Set([def, ...this.palette()])]) {
        const b = el("button", `sw${c === current ? " on" : ""}`);
        b.type = "button";
        b.style.background = c;
        b.title = c === def ? "Default colour" : c;
        b.setAttribute("aria-label", b.title);
        b.addEventListener("click", () => this.setColor(iid, i, c === def ? null : c, defaults.length));
        row.append(b);
      }
      const pick = el("input");
      pick.type = "color";
      pick.value = /^#[0-9a-f]{6}$/i.test(current) ? current : "#888888";
      pick.title = "Any colour";
      pick.addEventListener("change", () => this.setColor(iid, i, pick.value, defaults.length));
      row.append(pick);
      pop.append(row);
    });
    if (views.length <= 1 && !defaults.length) pop.append(el("p", "hint", "Nothing to set for this widget."));
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.top = `${Math.max(8, Math.min(window.innerHeight - pop.offsetHeight - 8, r.bottom + 4))}px`;
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.right - pop.offsetWidth))}px`;
    this.settingsPop = pop;
  }

  closeSettings() {
    this.settingsPop?.remove();
    this.settingsPop = null;
  }

  palette() {
    const cs = getComputedStyle(document.documentElement);
    return [1, 2, 3, 4, 5, 6, 7, 8].map((i) => cs.getPropertyValue(`--series-${i}`).trim()).concat(cs.getPropertyValue("--series-neutral").trim());
  }

  setColor(iid, i, color, n) {
    this.edit(() => {
      const e = this.entry(iid);
      const colors = (e.colors || new Array(n).fill(null)).slice(0, n);
      while (colors.length < n) colors.push(null);
      colors[i] = color;
      e.colors = colors.some(Boolean) ? colors : undefined;
    });
  }

  // ------------------------------------------------------------- editing
  setEditing(on) {
    if (on && (this.narrow() || this.replay)) return;   // needs the full-width grid; not in replay
    this.editing = on;
    document.body.classList.toggle("editing-layout", on);
    this.els.edit.textContent = on ? "Done" : "Edit layout";
    this.els.edit.classList.toggle("active", on);
    for (const b of [this.els.add, this.els.reset, this.els.undo, this.els.redo]) b.hidden = !on;
    this.grid.setStatic(!on);
    if (!on) this.closeSettings();
    this.renderTabs();
    this.syncUndo();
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

  edit(fn) {                             // every user change goes through here: undoable, then saved
    this.pushUndo();
    this.layout = clone(this.layout);
    fn(this.layout);
    this.saved = true;
    this.closeSettings();
    this.render();
    this.scheduleSave();
  }

  removeItem(iid) {
    this.edit((l) => {
      for (const w of l.workspaces) delete w.items[iid];
      if (!this.placed().has(base(iid))) l.removed = [...new Set([...(l.removed || []), base(iid)])];
    });
  }

  addBack(wid) {
    const it = this.items.get(wid);
    this.edit((l) => {
      l.removed = (l.removed || []).filter((x) => x !== wid);
      let iid = wid, n = 1;
      while (l.workspaces.some((w) => w.items[iid])) iid = `${wid}#${++n}`;    // a copy gets its own key
      l.workspaces.find((w) => w.id === this.activeId()).items[iid] = { auto: true, w: it.kind === "plot" ? 6 : 2, h: it.views[it.kind].h };
    });
  }

  newWorkspace() {
    const name = prompt("Name of the new workspace:", `Workspace ${this.layout.workspaces.length + 1}`);
    if (!name) return;
    this.edit((l) => {
      const id = `ws${Date.now().toString(36)}`;
      l.workspaces.push({ id, name: name.slice(0, 40), items: {} });
      l.active = id;
    });
  }

  rename(w) {
    const name = prompt("Rename workspace:", w.name);
    if (name) this.edit((l) => { l.workspaces.find((x) => x.id === w.id).name = name.slice(0, 40); });
  }

  deleteWorkspace(w) {
    if (!confirm(`Delete workspace "${w.name}"? Its widgets can be added back elsewhere.`)) return;
    this.edit((l) => {
      const gone = l.workspaces.find((x) => x.id === w.id);
      l.workspaces = l.workspaces.filter((x) => x.id !== w.id);
      const still = new Set();
      for (const x of l.workspaces) for (const iid of Object.keys(x.items)) still.add(base(iid));
      l.removed = [...new Set([...(l.removed || []), ...Object.keys(gone.items).map(base).filter((b) => !still.has(b))])];
    });
  }

  reset() {
    if (!confirm("Go back to the automatic layout for this device? (Undo brings your arrangement back.)")) return;
    clearTimeout(this.saveTimer);        // a save still waiting must not bring it back
    this.pushUndo();
    this.layout = autoLayout(this.items, this.rows());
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
    if (this.narrow()) return;          // one-column positions are not the real layout
    const ws = this.active();
    for (const node of this.grid.engine.nodes) {
      const iid = node.el?.dataset.wid;
      if (!iid || !ws.items[iid]) continue;
      const { auto, ...keep } = ws.items[iid];                // keep "as" and "colors"
      ws.items[iid] = { ...keep, x: node.x, y: node.y, w: node.w, h: node.h };
    }
  }

  scheduleSave() {
    if (this.replay) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      if (this.key && this.saved) this.send({ type: "layout_save", key: this.key, layout: this.layout });
    }, SAVE_DELAY_MS);
  }
}
