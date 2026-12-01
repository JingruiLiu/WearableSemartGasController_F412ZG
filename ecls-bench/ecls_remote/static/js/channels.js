// Channel panel: every channel (and control) of the devices on screen, in the sections their
// config gives them ("Sweep flow", "CO2", "Flow PID"…), with a search box, live values and a
// mark on what's already on the current tab. It opens and closes with the "Channels" button
// (or by itself when you click empty space while editing the layout).
//
// Adding: on a dashboard tab while editing, drag a row onto empty space (new widget) or onto a
// plot (another line), or press +. On a graph tab, always: + or drag onto the graph.

import { topics } from "./layoutmodel.js";
import { fmt } from "./tiles.js";

const OPEN_KEY = "ecls-remote.channels";
export const DRAG_TYPE = "application/x-ecls-ref";
// The channel being dragged: a drop target can only read the data on drop, but wants to show
// "fits" / "doesn't fit" while it is dragged over.
export const dragState = { ref: null };

// Can it be drawn over time? Numbers can; a mode ("idle"/"run") or a switch can't.
export const graphable = (c) => !!c && c.kind !== "MODE" && c.kind !== "SW";
const STALE_MS = 3000;

// Controls aren't drawn, so they get no colour: an icon says what kind of control it is.
const ICONS = {
  SP: '<path d="M4 12h16"/><circle cx="14" cy="12" r="3" fill="currentColor"/>',                 // setpoint: a slider
  ACTION: '<rect x="4" y="7" width="16" height="10" rx="3"/><path d="M10 10l4 2-4 2z" fill="currentColor"/>', // a button
  SW: '<rect x="3" y="8" width="18" height="8" rx="4"/><circle cx="16" cy="12" r="2.5" fill="currentColor"/>',  // a switch
  MODE: '<path d="M5 7h14M5 12h14M5 17h14"/><circle cx="5" cy="12" r="1.6" fill="currentColor"/>',            // a list
};
export function controlIcon(kind) {
  const s = document.createElement("span");
  s.className = "ch-icon";
  s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${ICONS[kind] || ICONS.ACTION}</svg>`;
  return s;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class ChannelPanel {
  // els: { panel, list, search, filters, close, toggle, hint }; hooks: { onAdd(ref), colorOf(ch) }
  constructor(els, store, hooks) {
    this.els = els;
    this.store = store;
    this.hooks = hooks;
    this.catalog = null;
    this.ctx = { canAdd: false, onScreen: new Set(), hint: "" };
    this.filter = "all";
    this.openSections = new Map();          // "device|name" -> open, once the user toggled it
    let open = false;
    try { open = localStorage.getItem(OPEN_KEY) === "1"; } catch { /* closed */ }
    this.setOpen(open);
    els.toggle.addEventListener("click", () => this.setOpen(!this.isOpen));
    els.close.addEventListener("click", () => this.setOpen(false));
    els.search.addEventListener("input", () => this.render());
    els.filters.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-f]");
      if (!b) return;
      this.filter = b.dataset.f;
      for (const x of els.filters.querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b));
      this.render();
    });
    els.list.addEventListener("click", (e) => {
      const b = e.target.closest("[data-add]");
      if (b) this.hooks.onAdd(b.dataset.add);
    });
    els.list.addEventListener("dragstart", (e) => {
      const row = e.target.closest(".ch-row");
      if (!row || row.getAttribute("draggable") !== "true") return;
      e.dataTransfer.setData(DRAG_TYPE, row.dataset.ref);
      e.dataTransfer.setData("text/plain", row.dataset.ref);
      e.dataTransfer.effectAllowed = "copy";
      dragState.ref = row.dataset.ref;
      document.body.classList.add("dragging-channel");
    });
    els.list.addEventListener("dragend", () => {
      dragState.ref = null;
      document.body.classList.remove("dragging-channel");
      for (const x of document.querySelectorAll(".drop-ok, .drop-bad")) x.classList.remove("drop-ok", "drop-bad");
    });
  }

  get isOpen() { return !this.els.panel.hidden; }

  setOpen(open) {
    this.els.panel.hidden = !open;
    this.els.toggle.classList.toggle("active", open);
    this.els.toggle.setAttribute("aria-expanded", String(open));
    try { localStorage.setItem(OPEN_KEY, open ? "1" : "0"); } catch { /* not remembered */ }
    if (open) this.render();
    window.dispatchEvent(new Event("resize"));            // the plots next to it change width
  }

  // "Show me the list": open it if closed, and either way make it obvious where it is
  // (a short highlight) and put the cursor in the search box.
  reveal() {
    if (!this.isOpen) this.setOpen(true);
    const p = this.els.panel;
    p.classList.remove("pulse");
    void p.offsetWidth;                                   // restart the highlight
    p.classList.add("pulse");
    clearTimeout(this.pulseTimer);
    this.pulseTimer = setTimeout(() => p.classList.remove("pulse"), 1200);
    this.els.search.focus();
  }

  setStore(store) { this.store = store; }

  setCatalog(catalog) {
    this.catalog = catalog;
    this.render();
  }

  // What the current tab allows: can channels be added now, which are on it, and a one-line hint.
  setContext(ctx) {
    const same = this.ctx.canAdd === ctx.canAdd && this.ctx.hint === ctx.hint && !!this.ctx.graphOnly === !!ctx.graphOnly &&
      this.ctx.onScreen.size === ctx.onScreen.size && [...ctx.onScreen].every((r) => this.ctx.onScreen.has(r));
    this.ctx = ctx;
    if (!same) this.render();
  }

  render() {
    if (!this.isOpen) return;
    const list = this.els.list;
    this.els.hint.textContent = this.ctx.hint;
    if (!this.catalog || (!this.catalog.channels.size && !this.catalog.controls.size)) {
      list.replaceChildren(el("p", "ch-empty", "No channels yet. They appear as soon as a device sends data."));
      return;
    }
    const q = this.els.search.value.trim().toLowerCase();
    const several = this.catalog.devices.length > 1;
    const frag = document.createDocumentFragment();
    let shown = 0, lastDevice = -1;
    for (const t of topics(this.catalog)) {
      // A graph tab shows numbers over time: controls and on/off or mode states can't go on it.
      if (this.ctx.graphOnly && t.controls) continue;
      const items = t.refs.filter((ref) => {
        if (this.ctx.graphOnly && !graphable(this.catalog.channels.get(ref))) return false;
        const c = t.controls ? this.catalog.controls.get(ref) : this.catalog.channels.get(ref);
        const hay = `${c.label} ${c.unit || ""} ${t.name} ${c.id} ${c.kind === "SP" ? "target setpoint" : ""}`.toLowerCase();
        if (q && !hay.includes(q)) return false;
        const on = this.ctx.onScreen.has(ref);
        return this.filter === "all" || (this.filter === "on" ? on : !on);
      });
      if (!items.length) continue;
      shown += items.length;
      if (several && t.device !== lastDevice) {
        frag.append(el("div", "ch-device", this.catalog.devices[t.device].name));
        lastDevice = t.device;
      }
      const key = `${t.device}|${t.name}`;
      const sec = el("details", "ch-topic");
      sec.open = q || this.filter !== "all" ? true : this.openSections.get(key) ?? !t.closed;
      sec.addEventListener("toggle", () => { if (!q && this.filter === "all") this.openSections.set(key, sec.open); });
      const sum = el("summary");
      sum.append(el("span", "car", "▸"), t.name, el("span", "count", String(items.length)));
      sec.append(sum);
      for (const ref of items) sec.append(t.controls ? this.controlRow(ref) : this.channelRow(ref));
      frag.append(sec);
    }
    if (!shown) frag.append(el("p", "ch-empty", q ? `Nothing matches “${q}”. Try a unit (LPM, mmHg) or a section name.` : "Nothing in this filter."));
    list.replaceChildren(frag);
    this.updateValues();
  }

  row(ref, label, sub) {
    const on = this.ctx.onScreen.has(ref);
    const row = el("div", `ch-row${on ? " on" : ""}${this.ctx.canAdd ? " can-add" : ""}`);
    row.dataset.ref = ref;
    row.setAttribute("draggable", String(this.ctx.canAdd));
    row.title = `${label}${on ? " (on this tab)" : ""}`;
    const name = el("span", "ch-name", label);
    if (sub) name.append(el("small", "", sub));
    const add = el("button", "ch-add", "+");
    add.type = "button";
    add.dataset.add = ref;
    add.setAttribute("aria-label", `Add ${label}`);
    add.title = "Add to this tab";
    return { row, name, add };
  }

  channelRow(ref) {
    const c = this.catalog.channels.get(ref);
    const { row, name, add } = this.row(ref, c.label, c.kind === "SP" ? "target" : c.hint === "hidden" ? "reply" : "");
    const sw = el("span", `ch-sw${c.kind === "SP" ? " target" : ""}`);
    if (c.kind !== "SP") sw.style.background = this.hooks.colorOf(c);
    const val = el("span", "ch-val");
    val.dataset.val = ref;
    row.append(sw, name, val, add);
    return row;
  }

  controlRow(ref) {
    const c = this.catalog.controls.get(ref);
    const { row, name, add } = this.row(ref, c.label, c.kind === "ACTION" ? "button" : c.kind === "SP" ? "setpoint" : "");
    row.append(controlIcon(c.kind), name, el("span", "ch-val"), add);
    return row;
  }

  // Live values, a few times a second (the dashboard's render loop calls this).
  updateValues() {
    if (!this.isOpen || !this.catalog) return;
    for (const v of this.els.list.querySelectorAll("[data-val]")) {
      const c = this.catalog.channels.get(v.dataset.val);
      if (!c) continue;
      const last = this.store.latest(c.sid, c.id);
      const stale = !last || Date.now() - last.t > STALE_MS;
      const text = last ? `${fmt(last.v)}${c.unit ? " " + c.unit : ""}` : "–";
      if (v.textContent !== text) v.textContent = text;
      v.classList.toggle("stale", stale);
    }
  }
}
