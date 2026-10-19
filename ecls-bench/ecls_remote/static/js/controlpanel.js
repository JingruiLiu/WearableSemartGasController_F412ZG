// Controls (M5): setpoints, modes, switches and actions, Synex-style, in the left column.
//
// Safety, as agreed in docs/PLATFORM_PLAN.md:
//  - Nothing can be changed until the screen is armed (header button); it locks again by
//    itself after a minute without use. The server enforces this too.
//  - A control always shows the value the DEVICE reports. What you type is a draft; once
//    sent it shows "pending" until the device confirms, and a refusal leaves the device value.
//  - Big changes (> 20% of the range) ask first. The server refuses them unconfirmed.
//  - Every command and its outcome goes to the Commands tab and to logs/commands-*.csv.

import { fmt } from "./tiles.js";

const ERROR_SHOW_MS = 6000;    // a refusal stays visible this long, then the normal status returns
const CONFIRMED_SHOW_MS = 3000; // "confirmed" is good news: show it briefly, then clear it

const STATE_TEXT = {
  sent: "sending…", queued: "queued, waiting for the device…", confirmed: "confirmed",
  failed: "refused", unconfirmed: "no confirmation from the device",
};

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class ControlPanel {
  // send(msg) -> request id; confirmDialog(text) -> Promise<bool>
  constructor({ main, tuning, tuningSection }, send, confirmDialog) {
    this.mainEl = main;
    this.tuningEl = tuning;
    this.tuningSection = tuningSection;
    this.send = send;
    this.confirmDialog = confirmDialog;
    this.armed = false;
    this.widgets = new Map();     // "sid|id" -> widget
    this.signature = "";
    this.requests = new Map();    // req id -> widget (for error messages)
  }

  setArmed(armed) {
    this.armed = armed;
    for (const w of this.widgets.values()) w.setEnabled(armed);
  }

  // names: sid -> device name, for headings when more than one device has controls.
  setSessions(sessions, names = new Map()) {
    const list = [];
    for (const s of sessions) for (const c of s.controls || []) list.push({ sid: s.sid, ...c });
    const sig = JSON.stringify([list.map((c) => [c.sid, c.id, c.kind, c.label, c.min, c.max, c.step, c.options, c.params]),
                                [...names]]);
    if (sig !== this.signature) {
      this.signature = sig;
      this.build(list, names);
    }
    for (const c of list) this.widgets.get(`${c.sid}|${c.id}`)?.update(c);
  }

  build(list, names) {
    this.mainEl.replaceChildren();
    this.tuningEl.replaceChildren();
    this.widgets.clear();
    // Two devices can both have a "tEGCO2": then every control sits under its device's name,
    // so nobody changes the wrong one.
    const several = new Set(list.map((c) => c.sid)).size > 1;
    const headed = new Set();
    for (const c of list) {
      const w = new Widget(c, this);
      const target = c.role === "tuning" ? this.tuningEl : this.mainEl;
      const key = `${target === this.tuningEl ? "t" : "m"}|${c.sid}`;
      if (several && !headed.has(key)) {
        headed.add(key);
        target.appendChild(el("div", "ctl-device", names.get(c.sid) || c.sid));
      }
      target.appendChild(w.root);
      this.widgets.set(`${c.sid}|${c.id}`, w);
      w.setEnabled(this.armed);
    }
    this.mainEl.hidden = !this.mainEl.childElementCount;
    this.tuningSection.hidden = !this.tuningEl.childElementCount;
  }

  // Send a change; if the server says it's a big change, ask, then send again confirmed.
  request(widget, value, confirmed = false) {
    const req = this.send({ type: "control", sid: widget.c.sid, id: widget.c.id, value, confirmed });
    this.requests.set(req, { widget, value });
  }

  async result(msg) {
    const r = this.requests.get(msg.req);
    if (!r) return;
    this.requests.delete(msg.req);
    if (msg.ok) return;
    if (msg.confirm) {
      const c = r.widget.c;
      const u = c.unit ? ` ${c.unit}` : "";
      const unknown = msg.from === null || msg.from === undefined;
      const title = unknown ? `Set ${c.label} to ${fmt(msg.to)}${u}?` : `Change ${c.label} from ${fmt(msg.from)}${u} to ${fmt(msg.to)}${u}?`;
      const why = unknown ? "The device hasn't reported its current value, so the size of this change can't be checked."
                          : "That is a big step (more than 20% of its range).";
      if (await this.confirmDialog(title, why)) {
        this.request(r.widget, r.value, true);
      } else {
        r.widget.revert();
      }
      return;
    }
    r.widget.showError(msg.reason);
  }
}

class Widget {
  constructor(c, panel) {
    this.c = c;
    this.panel = panel;
    this.dirty = false;          // the user is editing a draft: don't overwrite it
    this.errorUntil = 0;         // showing a refusal until this time (Date.now ms)
    this.confirmedKey = null;    // which log entry's "confirmed" we are showing (or have hidden)
    this.confirmedTimer = null;
    this.root = el("div", `ctl ctl-${c.kind.toLowerCase()}`);
    const head = el("div", "ctl-head");
    head.append(el("span", "ctl-label", c.label));
    this.valueEl = el("span", "ctl-value", "–");
    head.append(this.valueEl);
    this.root.append(head);
    if (c.limits_confirmed === false) {
      this.root.append(el("div", "ctl-note", "Limits not yet confirmed with the firmware author"));
    }
    this.inputs = [];
    ({ SP: () => this.buildSetpoint(), MODE: () => this.buildChoice(), SW: () => this.buildChoice(),
       ACTION: () => this.buildAction() })[c.kind]();
    this.statusEl = el("div", "ctl-status");
    this.root.append(this.statusEl);
  }

  // ---------------------------------------------------------------- setpoint
  buildSetpoint() {
    const c = this.c;
    const row = el("div", "ctl-row");
    this.slider = el("input");
    Object.assign(this.slider, { type: "range", min: c.min ?? 0, max: c.max ?? 100, step: c.step || "any" });
    this.slider.setAttribute("aria-label", `${c.label} slider`);
    this.number = el("input", "ctl-number");
    Object.assign(this.number, { type: "number", min: c.min ?? "", max: c.max ?? "", step: c.step || "any" });
    this.number.setAttribute("aria-label", `${c.label} value`);
    this.setBtn = el("button", "btn", "Set");
    this.setBtn.type = "button";
    const hasRange = Number.isFinite(c.min) && Number.isFinite(c.max);
    const range = el("div", "ctl-range", hasRange ? `${fmt(c.min)} – ${fmt(c.max)}${c.unit ? " " + c.unit : ""}` : "");
    this.slider.addEventListener("input", () => { this.dirty = true; this.number.value = this.slider.value; });
    this.number.addEventListener("input", () => { this.dirty = true; this.slider.value = this.number.value; });
    this.number.addEventListener("keydown", (e) => { if (e.key === "Enter") this.submit(); if (e.key === "Escape") this.revert(); });
    this.setBtn.addEventListener("click", () => this.submit());
    row.append(this.number, this.setBtn);
    this.root.append(this.slider, row, range);
    this.inputs.push(this.slider, this.number, this.setBtn);
  }

  submit() {
    if (this.number.value === "") return;
    this.dirty = false;
    this.panel.request(this, Number(this.number.value));
  }

  revert() {
    this.dirty = false;
    if (this.c.kind === "SP") this.showDraft(this.c.value);
  }

  showDraft(v) {
    if (v === null || v === undefined) return;
    this.number.value = fmt(v);
    this.slider.value = v;
  }

  // ------------------------------------------------------------ mode / switch
  buildChoice() {
    const seg = el("div", "segments");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", this.c.label);
    this.buttons = this.c.options.map((opt) => {
      const b = el("button", "", this.c.kind === "SW" ? (opt === "1" ? "ON" : "OFF") : opt);
      b.type = "button";
      b.dataset.value = opt;
      b.addEventListener("click", () => { if (b.dataset.value !== this.c.value) this.panel.request(this, opt); });
      seg.append(b);
      return b;
    });
    this.root.append(seg);
    this.inputs.push(...this.buttons);
  }

  // ------------------------------------------------------------------ action
  buildAction() {
    const params = this.c.params || [];
    this.paramInputs = params.map((p) => {
      const lab = el("label", "ctl-param", p.label);
      const inp = el("input", "ctl-number");
      Object.assign(inp, { type: "number", min: p.min ?? "", max: p.max ?? "", step: p.step || "any", value: p.default ?? "" });
      lab.append(inp);
      this.root.append(lab);
      this.inputs.push(inp);
      return [p.id, inp];
    });
    const b = el("button", "btn ghost ctl-action", params.length ? "Send" : this.c.label);
    b.type = "button";
    b.addEventListener("click", () => {
      const value = Object.fromEntries(this.paramInputs.map(([id, inp]) => [id, inp.value]));
      this.panel.request(this, value);
    });
    this.root.append(b);
    this.inputs.push(b);
    if (!params.length) this.root.querySelector(".ctl-head").hidden = true;
  }

  // ------------------------------------------------------------------ common
  setEnabled(on) {
    for (const i of this.inputs) {
      i.disabled = !on;
      i.title = on ? "" : "Locked: press Arm (top right) to change";
    }
    this.root.classList.toggle("locked", !on);
  }

  update(c) {
    this.c = c;
    const u = c.unit ? ` ${c.unit}` : "";
    if (c.kind === "SP") {
      this.valueEl.textContent = c.value === null || c.value === undefined ? "–" : `${fmt(c.value)}${u}`;
      if (!this.dirty && document.activeElement !== this.number) this.showDraft(c.value);
    } else if (c.kind === "MODE" || c.kind === "SW") {
      this.valueEl.textContent = "";
      const wanted = c.pending && ["sent", "queued"].includes(c.pending.state) ? String(c.pending.to) : null;
      for (const b of this.buttons) {
        b.classList.toggle("on", b.dataset.value === c.value);
        b.classList.toggle("wanted", b.dataset.value === wanted);
        b.setAttribute("aria-pressed", String(b.dataset.value === c.value));
      }
    }
    if (Date.now() < this.errorUntil) return;   // keep the refusal readable
    const p = c.pending;
    if (!p) { this.clearStatus(); return; }
    if (p.state === "confirmed") {
      const key = `${p.sid}|${p.n}`;
      if (this.confirmedKey === key && !this.confirmedTimer) return;   // already shown and faded
      if (this.confirmedKey !== key) {
        this.confirmedKey = key;
        clearTimeout(this.confirmedTimer);
        this.confirmedTimer = setTimeout(() => { this.confirmedTimer = null; this.clearStatus(); }, CONFIRMED_SHOW_MS);
      }
    }
    const to = typeof p.to === "number" ? `${fmt(p.to)}${u}` : typeof p.to === "object" ? "" : p.to;
    const applied = p.applied && p.applied !== String(p.to) && p.state === "confirmed" ? ` (device set ${p.applied})` : "";
    this.statusEl.textContent = `${to ? to + ": " : ""}${STATE_TEXT[p.state] || p.state}${applied}${p.reason ? " – " + p.reason : ""}`;
    this.statusEl.className = `ctl-status s-${p.state}`;
  }

  clearStatus() {
    this.statusEl.textContent = "";
    this.statusEl.className = "ctl-status";
  }

  showError(reason) {
    this.errorUntil = Date.now() + ERROR_SHOW_MS;
    this.statusEl.textContent = `Not sent: ${reason}`;
    this.statusEl.className = "ctl-status s-failed";
    this.revert();
  }
}
