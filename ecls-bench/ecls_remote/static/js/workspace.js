// Layout (M4): every control, tile, plot and gauge is a widget on a grid (GridStack) that
// can be moved, resized, removed and added back, on one or more workspaces (tabs, like
// Synex's "ws1"). Saved per device on the PC running ECLS-Remote (layouts/, see layouts.py).
//
// Rules:
//  - Outside "Edit layout" the grid is frozen: nothing moves by accident mid-experiment.
//  - Without a saved layout, an automatic one is built: controls and tiles on the left,
//    plots on the right, gauges under them; diagnostics and tuning on a second workspace.
//  - A widget that appears later (a new channel) is placed automatically on its home
//    workspace, unless it was removed on purpose (then it waits in "Add widget").
//  - Only changes made in edit mode are saved; the automatic layout itself never is, so it
//    keeps adapting until you start arranging.
//  - On a narrow screen GridStack stacks everything in one column. Those one-column positions
//    are never written back (they would wreck the real layout), and editing is off there.
//
// An item (from dashboard.js): { wid, title, home: "main" | "diag", w, h, fit: bool (height
// follows content), sig (rebuild when it changes), make(container) -> { update?, draw?, destroy } }

const GridStack = window.GridStack;     // vendor/gridstack/gridstack-all.js (classic script)
const COLS = 12;
const ROW_PX = 10;         // fine rows: content-sized widgets waste at most a few pixels
const SAVE_DELAY_MS = 400;
const AUTO_NAMES = { main: "Main", diag: "Diagnostics" };

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// The automatic layout: positions per workspace from the items' sizes.
function autoLayout(items) {
  const spaces = [];
  for (const home of ["main", "diag"]) {
    const list = [...items.values()].filter((it) => it.home === home);
    if (!list.length) continue;
    const pos = {};
    let left = 0, right = 0;               // next free row in each column
    const plots = list.filter((it) => it.kind === "plot");
    const twoUp = plots.length > 3;
    let col = 0;
    for (const it of list) {
      if (it.kind === "control" || it.kind === "tile") {
        pos[it.wid] = { x: 0, y: left, w: 2, h: it.h };
        left += it.h;
      }
    }
    for (const it of plots) {
      const w = twoUp ? 5 : 10;
      pos[it.wid] = { x: 2 + (twoUp ? col * 5 : 0), y: right, w, h: it.h };
      if (!twoUp || col === 1) { right += it.h; col = 0; } else { col = 1; }
    }
    if (col === 1) right += plots[plots.length - 1].h;
    let gx = 2;
    for (const it of list.filter((x) => x.kind === "gauge")) {
      if (gx + 2 > COLS) { gx = 2; right += it.h; }
      pos[it.wid] = { x: gx, y: right, w: 2, h: it.h };
      gx += 2;
    }
    spaces.push({ id: home, name: AUTO_NAMES[home], items: pos });
  }
  return { v: 1, active: spaces[0]?.id || "main", workspaces: spaces.length ? spaces : [{ id: "main", name: "Main", items: {} }], removed: [] };
}

export class Workspace {
  constructor(els, send) {
    this.els = els;
    this.send = send;
    this.items = new Map();       // wid -> item spec
    this.nodes = new Map();       // wid -> { el, body, inst, sig } (built once, moved between tabs)
    this.key = null;
    this.layout = null;           // current layout (saved or automatic)
    this.saved = false;           // did it come from a file (or an edit)?
    this.waiting = false;         // asked the server for this key's layout, no answer yet
    this.editing = false;
    this.saveTimer = null;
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
    this.grid.on("dragstop resizestop", () => this.userMoved());
    this.wasNarrow = this.narrow();
    window.addEventListener("resize", () => {             // crossed the phone breakpoint: redraw
      if (this.narrow() === this.wasNarrow) return;
      this.wasNarrow = this.narrow();
      if (this.narrow() && this.editing) this.setEditing(false);
      if (this.layout) this.render();
      this.els.edit.hidden = this.narrow();
    });
    this.els.edit.hidden = this.narrow();
    els.edit.addEventListener("click", () => this.setEditing(!this.editing));
    els.reset.addEventListener("click", () => this.reset());
    els.add.addEventListener("change", () => { if (els.add.value) this.addBack(els.add.value); els.add.value = ""; });
  }

  // ------------------------------------------------------------- inputs
  setItems(items, key) {
    this.items = items;
    for (const [wid, n] of this.nodes) {          // widgets whose channel is gone, or changed
      const it = items.get(wid);
      if (!it || it.sig !== n.sig) this.destroyNode(wid);
    }
    if (this.replay) {
      // The layout captured in the recording (or the automatic one if it had none).
      this.key = key;
      this.layout = this.replay.layout ? JSON.parse(JSON.stringify(this.replay.layout)) : autoLayout(items);
      this.saved = false;
      this.placeNewItems();
    } else if (key !== this.key) {
      this.key = key;
      this.layout = autoLayout(items);
      this.saved = false;
      this.waiting = !!key;
      if (key) this.send({ type: "layout_get", key });
    } else if (!this.saved) {
      this.layout = { ...autoLayout(items), active: this.activeId() };   // automatic: follow the items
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
    this.waiting = false;
    if (msg.layout && msg.layout.v === 1) {
      this.layout = msg.layout;
      this.saved = true;
      this.placeNewItems();
    }
    this.render();
  }

  narrow() {
    return this.grid.getColumn() !== COLS;
  }

  // ------------------------------------------------------------- layout bookkeeping
  activeId() {
    const ids = this.layout.workspaces.map((w) => w.id);
    return ids.includes(this.layout.active) ? this.layout.active : ids[0];
  }

  active() {
    return this.layout.workspaces.find((w) => w.id === this.activeId());
  }

  placed() {
    const s = new Set();
    for (const w of this.layout.workspaces) for (const wid of Object.keys(w.items)) s.add(wid);
    return s;
  }

  // New widgets go to their home workspace (or the first one), at the first free spot.
  placeNewItems() {
    const placed = this.placed(), removed = new Set(this.layout.removed || []);
    for (const it of this.items.values()) {
      if (placed.has(it.wid) || removed.has(it.wid)) continue;
      const ws = this.layout.workspaces.find((w) => w.id === it.home) || this.layout.workspaces[0];
      ws.items[it.wid] = { auto: true, w: it.w, h: it.h };
    }
  }

  // ------------------------------------------------------------- drawing
  node(wid) {
    let n = this.nodes.get(wid);
    if (n) return n;
    const it = this.items.get(wid);
    const outer = el("div", `grid-stack-item${it.fit ? " fit" : ""}`);
    outer.dataset.wid = wid;
    const content = el("div", "grid-stack-item-content");
    const body = el("div", "wbody");
    const remove = el("button", "w-remove", "×");
    remove.type = "button";
    remove.title = `Remove "${it.title}" from this workspace (add it back with "Add widget")`;
    remove.setAttribute("aria-label", remove.title);
    remove.addEventListener("click", () => this.removeItem(wid));
    content.append(body, remove);
    outer.append(content);
    n = { el: outer, body, inst: null, sig: it.sig, observer: null };
    if (it.fit) {
      // Content can grow after the first measurement (a tile's range bar appears with the first
      // value, a control shows a status line): measure again whenever it changes size.
      n.observer = new ResizeObserver(() => {
        if (n.el.gridstackNode && n.el.parentElement === this.els.grid) this.grid.resizeToContent(n.el);
      });
      n.observer.observe(body);
    }
    this.nodes.set(wid, n);
    return n;
  }

  destroyNode(wid) {
    const n = this.nodes.get(wid);
    if (!n) return;
    if (n.el.gridstackNode) this.grid.removeWidget(n.el, false, false);
    n.observer?.disconnect();
    n.inst?.destroy?.();
    n.el.remove();
    this.nodes.delete(wid);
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
    for (const [wid, p] of order) {
      const it = this.items.get(wid);
      if (!it) continue;                                     // saved, but not on this device now
      const n = this.node(wid);
      this.els.grid.appendChild(n.el);
      // Content first, then hand it to the grid, so it is measured at its real size.
      if (!n.inst) n.inst = it.make(n.body);
      let opts;
      if (p.auto) {
        opts = { w: p.w, h: p.h, autoPosition: true };
      } else {
        const x = Math.min(p.x, COLS - 1), w = Math.min(p.w, COLS - x);
        const below = Math.max(...bottom.slice(x, x + w));
        opts = { x, y: Math.max(p.y, below), w, h: p.h };
      }
      this.grid.makeWidget(n.el, { ...opts, sizeToContent: it.fit, minW: 1, minH: it.fit ? 1 : 12 });
      const g = n.el.gridstackNode;
      if (g) for (let c = g.x; c < g.x + g.w && c < COLS; c++) bottom[c] = Math.max(bottom[c], g.y + g.h);
    }
    for (const n of this.nodes.values()) if (n.el.parentElement === this.els.grid && this.items.get(n.el.dataset.wid)?.fit) {
      this.grid.resizeToContent(n.el);
    }
    this.syncPositions();                                    // "auto" spots are now real ones
    this.grid.setStatic(!this.editing);
    this.els.empty.hidden = this.items.size > 0;
    this.renderAddMenu();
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
    const one = this.layout.workspaces.length === 1 && !this.editing;
    tabs.hidden = one;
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

  renderAddMenu() {
    const sel = this.els.add;
    const placed = this.placed();
    const available = [...this.items.values()].filter((it) => !placed.has(it.wid));
    sel.replaceChildren(new Option(available.length ? `Add widget (${available.length})…` : "Nothing to add", ""));
    for (const it of available) sel.append(new Option(it.title, it.wid));
    sel.disabled = !available.length;
  }

  // ------------------------------------------------------------- editing
  setEditing(on) {
    if (on && (this.narrow() || this.replay)) return;   // needs the full-width grid; not in replay
    this.editing = on;
    document.body.classList.toggle("editing-layout", on);
    this.els.edit.textContent = on ? "Done" : "Edit layout";
    this.els.edit.classList.toggle("active", on);
    this.els.add.hidden = this.els.reset.hidden = !on;
    this.grid.setStatic(!on);
    this.renderTabs();
  }

  edit(fn) {                             // every user change goes through here: apply, then save
    this.layout = JSON.parse(JSON.stringify(this.layout));
    fn(this.layout);
    this.saved = true;
    this.render();
    this.scheduleSave();
  }

  removeItem(wid) {
    this.edit((l) => {
      for (const w of l.workspaces) delete w.items[wid];
      l.removed = [...new Set([...(l.removed || []), wid])];
    });
  }

  addBack(wid) {
    const it = this.items.get(wid);
    this.edit((l) => {
      l.removed = (l.removed || []).filter((x) => x !== wid);
      l.workspaces.find((w) => w.id === this.activeId()).items[wid] = { auto: true, w: it.w, h: it.h };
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
      l.removed = [...new Set([...(l.removed || []), ...Object.keys(gone.items)])];
      l.workspaces = l.workspaces.filter((x) => x.id !== w.id);
    });
  }

  reset() {
    if (!confirm("Go back to the automatic layout for this device? Your arrangement is discarded.")) return;
    clearTimeout(this.saveTimer);        // a save still waiting must not bring it back
    this.layout = autoLayout(this.items);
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
      const wid = node.el?.dataset.wid;
      if (wid && ws.items[wid]) ws.items[wid] = { x: node.x, y: node.y, w: node.w, h: node.h };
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
