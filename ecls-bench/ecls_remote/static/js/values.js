// Values panel: the latest value of every channel, updated in place.
// A temporary view so M1 output is visible; M3 replaces it with tiles and plots.

const STALE_MS = 3000;   // grey out a value that hasn't updated for this long

function fmt(v) {
  if (!Number.isFinite(v)) return String(v);
  if (Math.abs(v) >= 10000 || Number.isInteger(v)) return v.toFixed(0);
  return String(Number(v.toPrecision(5)));
}

export class ValuesTable {
  constructor(tbody, emptyNote) {
    this.tbody = tbody;
    this.emptyNote = emptyNote;
    this.rows = new Map();       // "sid|id" -> { tr, value cell, last update }
    this.links = new Map();      // sid -> link label
    setInterval(() => this.markStale(), 1000);
  }

  // From the sessions summary: channel labels and where they come from.
  setSessions(sessions) {
    for (const s of sessions) {
      this.links.set(s.sid, s.label);
      for (const [id, ch] of Object.entries(s.channels)) this.row(s.sid, id, ch);
    }
    const many = new Set(sessions.filter((s) => Object.keys(s.channels).length).map((s) => s.sid)).size > 1;
    for (const r of this.rows.values()) r.src.textContent = many ? `${r.source} · ${this.links.get(r.sid)}` : r.source;
  }

  row(sid, id, ch = { label: id, source: "" }) {
    const key = `${sid}|${id}`;
    let r = this.rows.get(key);
    if (!r) {
      const tr = document.createElement("tr");
      tr.className = "stale";
      tr.innerHTML = '<td class="label"></td><td class="num">–</td><td class="src"></td>';
      tr.children[0].textContent = ch.label;
      this.tbody.appendChild(tr);
      r = { tr, val: tr.children[1], src: tr.children[2], sid, source: ch.source, t: 0 };
      r.src.textContent = ch.source;
      this.rows.set(key, r);
      this.emptyNote.hidden = true;
    }
    return r;
  }

  update(sid, values) {
    const now = Date.now();
    for (const [id, v] of Object.entries(values)) {
      const r = this.row(sid, id);
      r.val.textContent = fmt(v);
      r.t = now;
      r.tr.classList.remove("stale");
    }
  }

  markStale() {
    const now = Date.now();
    for (const r of this.rows.values()) r.tr.classList.toggle("stale", now - r.t > STALE_MS);
  }
}
