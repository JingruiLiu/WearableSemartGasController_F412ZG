// Controls (M5): setpoints, modes, switches and actions, Synex-style. The panel keeps the
// list of controls and their device-reported values; the workspace (M4) asks it for a widget
// per control and places it in the grid.
//
// Safety, as agreed in docs/PLATFORM_PLAN.md:
//  - Nothing can be changed until the screen is armed (header button); it locks again by
//    itself after a minute without use. The server enforces this too.
//  - A control always shows the value the DEVICE reports. What you type is a draft; once
//    sent it shows "pending" until the device confirms, and a refusal leaves the device value.
//  - Big changes (> 20% of the range) ask first. The server refuses them unconfirmed.
//  - A value past the normal limits (protocol v2 devices with hard limits) asks for an override:
//    confirmed, it is sent marked OVERRIDE; the device still refuses anything past its hard limits.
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
  // send(msg) -> request id; confirmDialog(title, detail) -> Promise<bool>
  constructor(send, confirmDialog) {
    this.send = send;
    this.confirmDialog = confirmDialog;
    this.armed = false;
    this.replay = false;          // replaying a recording: every control stays disabled
    this.list = [];               // every control of every device, with its latest state
    this.names = new Map();       // sid -> device name
    this.widgets = new Map();     // "sid|id" -> Set of widgets: a control can be on several tabs
    this.requests = new Map();    // req id -> { widget, value } (for error messages)
  }

  setArmed(armed) {
    this.armed = armed && !this.replay;   // never while replaying a recording
    for (const set of this.widgets.values()) for (const w of set) w.setEnabled(this.armed);
  }

  // names: sid -> device name. Returns the control list.
  setSessions(sessions, names = new Map()) {
    this.list = [];
    for (const s of sessions) for (const c of s.controls || []) this.list.push({ sid: s.sid, ...c });
    this.names = names;
    for (const c of this.list) for (const w of this.widgets.get(`${c.sid}|${c.id}`) || []) w.update(c);
    return this.list;
  }

  // A widget for one control, put into `container`. Two devices can both have a "tEGCO2":
  // then each widget names its device, so nobody changes the wrong one.
  make(key, container) {
    const c = this.list.find((x) => `${x.sid}|${x.id}` === key);
    if (!c) return null;
    const several = new Set(this.list.map((x) => x.sid)).size > 1;
    const w = new Widget(c, this, several ? this.names.get(c.sid) || c.sid : "");
    container.appendChild(w.root);
    w.setEnabled(this.armed);
    w.update(c);
    if (!this.widgets.has(key)) this.widgets.set(key, new Set());
    this.widgets.get(key).add(w);
    return { el: w.root, destroy: () => { w.root.remove(); this.widgets.get(key)?.delete(w); } };
  }

  // What makes a control widget different (rebuild it if this changes).
  static signature(c) {
    return JSON.stringify([c.kind, c.label, c.unit, c.min, c.max, c.step, c.hard_min, c.hard_max, c.options,
      c.params, c.limits_confirmed]);
  }

  // Send a change; if the server says it's a big change, ask, then send again confirmed.
  request(widget, value, confirmed = false, override = false) {
    const req = this.send({ type: "control", sid: widget.c.sid, id: widget.c.id, value, confirmed, override });
    this.requests.set(req, { widget, value });
  }

  async result(msg) {
    const r = this.requests.get(msg.req);
    if (!r) return;
    this.requests.delete(msg.req);
    if (msg.ok) return;
    if (msg.override) {
      const c = r.widget.c;
      const u = c.unit ? ` ${c.unit}` : "";
      const range = (lo, hi) => `${fmt(lo)}–${fmt(hi)}`;
      let title, why;
      if (c.kind === "ACTION") {
        const past = (c.params || []).filter((p) => {
          const v = Number(r.value[p.id]);
          return (p.min !== null && v < p.min) || (p.max !== null && v > p.max);
        });
        title = `Override the limits of ${c.label}?`;
        why = past.map((p) => `${p.label} ${fmt(Number(r.value[p.id]))} is outside its normal ${range(p.min, p.max)} ` +
          `(override allowed up to ${range(p.hard_min, p.hard_max)}).`).join(" ");
      } else {
        title = `Set ${c.label} to ${fmt(msg.to)}${u}, outside its normal limits?`;
        why = `Normal limits are ${range(c.min, c.max)}${u}. It can be overridden up to ` +
          `${range(c.hard_min, c.hard_max)}${u}; the override is logged and recorded.`;
      }
      if (await this.confirmDialog(title, why, "Override")) {
        this.request(r.widget, r.value, true, true);
      } else {
        r.widget.revert();
      }
      return;
    }
    if (msg.confirm) {
      const c = r.widget.c;
      const u = c.unit ? ` ${c.unit}` : "";
      const unknown = msg.from === null || msg.from === undefined;
      const show = (v) => (c.kind === "SW" ? (String(v) === "1" ? "ON" : "OFF") : v);
      let title, why;
      if (c.kind === "MODE" || c.kind === "SW") {
        title = unknown ? `Set ${c.label} to ${show(msg.to)}?` : `Change ${c.label} from ${show(msg.from)} to ${show(msg.to)}?`;
        why = "Confirm the change?";
      } else if (unknown) {
        title = `Set ${c.label} to ${fmt(msg.to)}${u}?`;
        why = "The device hasn't reported its current value. Confirm the change?";
      } else {
        title = `Change ${c.label} from ${fmt(msg.from)}${u} to ${fmt(msg.to)}${u}?`;
        why = "Confirm change by over 20%?";
      }
      if (await this.confirmDialog(title, why, "Confirm")) {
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
  constructor(c, panel, device = "") {
    this.c = c;
    this.panel = panel;
    this.dirty = false;          // the user is editing a draft: don't overwrite it
    this.errorUntil = 0;         // showing a refusal until this time (Date.now ms)
    this.confirmedKey = null;    // which log entry's "confirmed" we are showing (or have hidden)
    this.confirmedTimer = null;
    this.root = el("div", `ctl ctl-${c.kind.toLowerCase()}`);
    // Locked, its inputs are disabled and disabled inputs report no clicks: a layer over the
    // control (CSS .ctl.locked::after) takes the click, and this says why nothing happens.
    this.root.addEventListener("click", (e) => {
      if (!this.root.classList.contains("locked") || e.target !== this.root) return;
      this.panel.toast?.(this.panel.replay ? "Controls are disabled during replay" : "Controls must be unlocked to proceed", 3000);
    });
    if (device) this.root.append(el("div", "ctl-device", device));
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
    const hard = Number.isFinite(c.hard_min) && Number.isFinite(c.hard_max);
    if (hard) Object.assign(this.number, { min: c.hard_min, max: c.hard_max });   // typing past normal = override
    const unit = c.unit ? ` ${c.unit}` : "";
    // The allowed range, with its unit; a value that can be overridden says how far, in words.
    const range = el("span", "ctl-range", hasRange ? `${fmt(c.min)}–${fmt(c.max)}${unit}` : "");
    range.title = hasRange ? `Allowed: ${fmt(c.min)} to ${fmt(c.max)}${c.unit ? " " + c.unit : ""}` +
      (hard ? `; can be overridden (with a confirmation) up to ${fmt(c.hard_min)} to ${fmt(c.hard_max)}` : "") : "No range given";
    if (hard && hasRange) range.textContent += ` (override up to ${fmt(c.hard_min)}–${fmt(c.hard_max)})`;
    this.slider.addEventListener("input", () => { this.dirty = true; this.number.value = this.slider.value; });
    this.number.addEventListener("input", () => { this.dirty = true; this.slider.value = this.number.value; });
    this.number.addEventListener("keydown", (e) => { if (e.key === "Enter") this.submit(); if (e.key === "Escape") this.revert(); });
    this.setBtn.addEventListener("click", () => this.submit());
    row.append(this.number, this.setBtn, range);
    this.root.append(this.slider, row);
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
      const hard = Number.isFinite(p.hard_min) && Number.isFinite(p.hard_max);
      Object.assign(inp, { type: "number", min: (hard ? p.hard_min : p.min) ?? "", max: (hard ? p.hard_max : p.max) ?? "",
        step: p.step || "any", value: p.default ?? "" });
      inp.title = p.min !== null && p.max !== null ? `Normal ${fmt(p.min)} to ${fmt(p.max)}` +
        (hard ? `; can be overridden (with a confirmation) up to ${fmt(p.hard_min)} to ${fmt(p.hard_max)}` : "") : "";
      inp.addEventListener("input", () => { this.dirty = true; });
      // The allowed range in words, as next to a setpoint's Set.
      const has = Number.isFinite(p.min) && Number.isFinite(p.max);
      const range = el("span", "ctl-range", has ? `${fmt(p.min)}–${fmt(p.max)}` +
        (hard ? ` (override up to ${fmt(p.hard_min)}–${fmt(p.hard_max)})` : "") : "");
      lab.append(range, inp);
      this.root.append(lab);
      this.inputs.push(inp);
      return [p.id, inp];
    });
    // Same look as a setpoint's Set: one press sends all the values above together.
    const b = el("button", "btn ctl-action", params.length ? `Set ${this.c.label}` : this.c.label);
    b.type = "button";
    b.addEventListener("click", () => {
      const value = Object.fromEntries(this.paramInputs.map(([id, inp]) => [id, inp.value]));
      this.dirty = false;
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
      // Some firmware never reports its setpoints (the original): then show what this PC last sent,
      // marked as such, rather than nothing.
      const sent = c.pending && ["sent", "queued", "unconfirmed"].includes(c.pending.state) ? c.pending.to : null;
      this.valueEl.textContent = c.value !== null && c.value !== undefined ? `${fmt(c.value)}${u}`
        : sent !== null && typeof sent === "number" ? `last sent ${fmt(sent)}${u}` : "not reported";
      this.valueEl.classList.toggle("unknown", c.value === null || c.value === undefined);
      if (!this.dirty && document.activeElement !== this.number) this.showDraft(c.value);
    } else if (c.kind === "ACTION" && c.value && typeof c.value === "object") {
      // The device reports the current parameters (e.g. the active PID gains): start from them.
      if (!this.dirty && !this.paramInputs.some(([, inp]) => inp === document.activeElement)) {
        for (const [id, inp] of this.paramInputs) if (c.value[id] !== undefined) inp.value = fmt(c.value[id]);
      }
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
