// Commands tab: every control command and what the device answered, newest first.
// The same entries are written to logs/commands-<date>.csv by the server.

import { fmt } from "./tiles.js";

const STATE = { sent: "sent", queued: "queued", confirmed: "confirmed", failed: "refused by device",
                unconfirmed: "no confirmation", blocked: "not sent" };

function clock(ms) {
  const d = new Date(ms);
  return d.toLocaleTimeString([], { hour12: false });
}

function show(v, unit) {
  if (v === null || v === undefined) return "–";
  if (typeof v === "number") return `${fmt(v)}${unit ? " " + unit : ""}`;
  if (typeof v === "object") return Object.entries(v).map(([k, x]) => `${k}=${fmt(x)}`).join(" ");
  return String(v);
}

export class CommandLog {
  constructor(tbody, emptyEl) {
    this.tbody = tbody;
    this.emptyEl = emptyEl;
    this.rows = new Map();          // "sid|n" -> <tr>
  }

  add(entries) {
    for (const e of entries) {
      const key = `${e.sid}|${e.n}`;
      let tr = this.rows.get(key);
      if (!tr) {
        tr = document.createElement("tr");
        for (let i = 0; i < 6; i++) tr.appendChild(document.createElement("td"));
        this.tbody.prepend(tr);
        this.rows.set(key, tr);
      }
      const cells = [clock(e.t), e.label, `${show(e.from, e.unit)} → ${show(e.to, e.unit)}`, e.text || "–",
                     STATE[e.state] || e.state, [e.applied ? `device: ${e.applied}` : "", e.reason].filter(Boolean).join(" · ")];
      cells.forEach((text, i) => { tr.children[i].textContent = text; });
      tr.className = `s-${e.state}`;
    }
    this.emptyEl.hidden = this.rows.size > 0;
  }

  clear() {
    this.tbody.replaceChildren();
    this.rows.clear();
    this.emptyEl.hidden = false;
  }
}
