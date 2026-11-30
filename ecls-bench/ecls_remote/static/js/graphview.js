// A graph tab: one big plot against time, any channels on it, each unit on its own y axis.
// Above it a chip per line: colour, name, live value, which axis, a hide button (the eye:
// hides the line until pressed again, not saved) and × to take it off the graph.
// Lines are added from the channel panel (+, or drag onto the graph) at any time; it shares
// the dashboard's time window, pause and zoom.

import { DRAG_TYPE } from "./channels.js";
import { distinctColors } from "./layoutmodel.js";
import { Plot } from "./plot.js";
import { fmt } from "./tiles.js";

const EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a10 10 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class GraphView {
  // hooks: { store(), view, colorOf(ch, ws), palette(), onRemove(ref), onDrop(ref), onColor(ref, anchor), onOpenChannels() }
  constructor(container, hooks) {
    this.hooks = hooks;
    this.hiddenByTab = new Map();          // tab id -> Set of hidden refs (temporary, per page)
    this.root = el("div", "graph-tab");
    this.chips = el("div", "graph-chips");
    this.box = el("div", "graph-box");
    this.empty = el("div", "graph-empty");
    const card = el("div", "graph-empty-card");
    card.append(el("h3", "", "Nothing on this graph yet"),
      el("p", "", "Pick channels from the Channels list: press + next to one, or drag it here. " +
        "Any units can share a graph; each gets its own axis."));
    const open = el("button", "btn", "Choose channels");
    open.type = "button";
    open.addEventListener("click", () => this.hooks.onOpenChannels());
    card.append(open);
    this.empty.append(card);
    this.root.append(this.chips, this.box, this.empty);
    for (const target of [this.box, this.empty]) {
      target.addEventListener("dragover", (e) => {
        if (![...e.dataTransfer.types].includes(DRAG_TYPE)) return;
        e.preventDefault();
        target.classList.add("drop-ok");
      });
      target.addEventListener("dragleave", () => target.classList.remove("drop-ok"));
      target.addEventListener("drop", (e) => {
        e.preventDefault();
        target.classList.remove("drop-ok");
        const ref = e.dataTransfer.getData(DRAG_TYPE);
        if (ref) this.hooks.onDrop(ref);
      });
    }
    container.append(this.root);
    this.plot = null;
    this.sig = "";
  }

  hidden() {
    if (!this.hiddenByTab.has(this.ws.id)) this.hiddenByTab.set(this.ws.id, new Set());
    return this.hiddenByTab.get(this.ws.id);
  }

  // Show tab `ws` ({ id, lines, colors }) with channels from `catalog`.
  show(ws, catalog) {
    this.ws = ws;
    this.catalog = catalog;
    const lines = ws.lines.map((r) => catalog.channels.get(r)).filter(Boolean);
    const colors = distinctColors(lines, (c) => this.hooks.colorOf(c), this.hooks.palette(), ws.colors || {});
    // Hidden lines aren't drawn at all: the plot is built from the visible ones, so a hidden
    // line's axis goes and the others share the space.
    const hidden = this.hidden();
    const shown = lines.filter((c) => !hidden.has(c.ref));
    const shownColors = shown.map((c) => colors[lines.indexOf(c)]);
    const sig = JSON.stringify([ws.id, shown.map((c) => [c.ref, c.label, c.unit]), shownColors, this.hooks.view.axis]);
    if (sig !== this.sig) {
      this.sig = sig;
      this.plot?.destroy();
      this.plot = null;
      this.box.replaceChildren();
      if (shown.length) {
        const group = { key: `graph:${ws.id}`, sid: shown[0].sid, measured: shown[0], extra: shown.slice(1),
                        target: null, title: ws.name, multiAxis: true, noLegend: true };
        this.plot = new Plot(this.box, group, shownColors, this.hooks.store(), this.hooks.view);
      } else if (lines.length) {
        const note = document.createElement("div");
        note.className = "graph-all-hidden";
        note.textContent = "Every line is hidden. Press an eye above to show one again.";
        this.box.append(note);
      }
    }
    this.empty.hidden = lines.length > 0;
    this.box.hidden = !lines.length;
    this.chips.hidden = !this.ws.lines.length;
    this.renderChips(lines, colors);
  }

  renderChips(lines, colors) {
    const hidden = this.hidden();
    // Axes belong to the visible lines (a hidden line's axis is gone).
    const units = [...new Set(lines.filter((c) => !hidden.has(c.ref)).map((c) => c.unit || ""))];
    const frag = document.createDocumentFragment();
    // Lines whose channel isn't known now (device not connected): listed, greyed out.
    for (const ref of this.ws.lines) {
      const i = lines.findIndex((c) => c.ref === ref);
      const c = lines[i];
      const chip = el("span", `graph-chip${!c ? " missing" : ""}${hidden.has(ref) ? " off" : ""}`);
      const sw = el("i");
      if (c) {
        sw.style.background = colors[i];
        sw.title = "Change colour";
        sw.setAttribute("role", "button");
        sw.addEventListener("click", (e) => { e.stopPropagation(); this.hooks.onColor(ref, sw); });
      }
      chip.append(sw, el("span", "gc-name", c ? c.label : ref));
      if (c) {
        const v = el("b", "gc-val");
        v.dataset.ref = ref;
        chip.append(v);
        const ai = units.indexOf(c.unit || "");
        if (hidden.has(ref)) chip.append(el("span", "gc-axis", `${c.unit || "no unit"} · hidden`));
        else if (units.length > 1) chip.append(el("span", "gc-axis", `${c.unit || "no unit"} · ${ai === 0 ? "left" : "right"}`));
        else if (c.unit) chip.append(el("span", "gc-axis", c.unit));
        const eye = el("button", "gc-eye");
        eye.type = "button";
        eye.innerHTML = hidden.has(ref) ? EYE_OFF : EYE;
        eye.title = hidden.has(ref) ? "Show this line again" : "Hide this line for now";
        eye.setAttribute("aria-label", `${hidden.has(ref) ? "Show" : "Hide"} ${c.label}`);
        eye.setAttribute("aria-pressed", String(hidden.has(ref)));
        eye.addEventListener("click", () => this.toggle(ref));
        chip.append(eye);
      } else {
        chip.append(el("span", "gc-axis", "not connected"));
      }
      const x = el("button", "gc-x", "×");
      x.type = "button";
      x.title = "Take off this graph";
      x.setAttribute("aria-label", `Remove ${c ? c.label : ref} from the graph`);
      x.addEventListener("click", () => this.hooks.onRemove(ref));
      chip.append(x);
      frag.append(chip);
    }
    this.chips.replaceChildren(frag);
    this.update();
  }

  toggle(ref) {
    const hidden = this.hidden();
    if (hidden.has(ref)) hidden.delete(ref); else hidden.add(ref);
    this.show(this.ws, this.catalog);             // rebuilt from the visible lines
  }

  // Live values in the chips (the render loop calls this a few times a second).
  update() {
    const store = this.hooks.store();
    for (const v of this.chips.querySelectorAll(".gc-val")) {
      const c = this.catalog.channels.get(v.dataset.ref);
      const last = c && store.latest(c.sid, c.id);
      v.textContent = last ? fmt(last.v) : "–";
    }
  }

  draw() { this.plot?.draw(); }

  // Rebuild from scratch (theme change, replay on/off: the store changed).
  reset() {
    this.plot?.destroy();
    this.plot = null;
    this.sig = "";
    this.box.replaceChildren();
  }
}
