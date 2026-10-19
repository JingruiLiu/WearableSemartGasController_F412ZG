// Modes and switches from the descriptor (Blower #1: idle | ready | run, MotorInit: ON/OFF),
// drawn like Synex's buttons with the device-reported state highlighted.
//
// Read-only for now: changing them needs the Arm-to-edit safety layer (M5), so the buttons
// are disabled rather than half-working.

export class States {
  constructor(el) {
    this.el = el;
    this.rows = [];
  }

  // items: [{ sid, id, kind: "MODE" | "SW", label, options? }]
  build(items) {
    this.el.replaceChildren();
    this.el.hidden = items.length === 0;
    this.rows = items.map((it) => {
      const box = document.createElement("div");
      box.className = `state ${it.kind === "SW" ? "switch" : "mode"}`;
      const seg = document.createElement("div");
      seg.className = "segments";
      seg.setAttribute("role", "group");
      seg.setAttribute("aria-label", it.label);
      const options = it.kind === "SW" ? ["0", "1"] : it.options;
      const buttons = options.map((opt) => {
        const b = document.createElement("button");
        b.type = "button";
        b.disabled = true;
        b.title = "Read-only: controls arrive with Arm-to-edit (M5)";
        b.textContent = it.kind === "SW" ? (opt === "1" ? "ON" : "OFF") : opt;
        b.dataset.value = opt;
        seg.appendChild(b);
        return b;
      });
      const label = document.createElement("div");
      label.className = "state-label";
      label.textContent = it.label;
      box.append(seg, label);
      this.el.appendChild(box);
      return { it, buttons };
    });
  }

  // statesBySid: Map sid -> { id: value }
  update(statesBySid) {
    for (const { it, buttons } of this.rows) {
      const v = (statesBySid.get(it.sid) || {})[it.id];
      for (const b of buttons) {
        const on = b.dataset.value === v;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", String(on));
      }
    }
  }
}
