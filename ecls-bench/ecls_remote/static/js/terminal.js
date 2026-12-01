// Terminal panel: every line in and out of every link, newest at the bottom.
//
// Lines are plain DOM rows, capped at MAX_ROWS so a long run can't slow the page down.
// Each row has a readable form (names, units, sentences, made by the server from the device's
// descriptor) and the raw protocol text; "Show raw" (CSS class show-raw) switches between them
// and also shows the line numbers (#seq). Recordings always keep the raw text.
// The telemetry / heartbeat filters are CSS classes on the container (hide-T, hide-hb), so
// toggling them is instant even with thousands of rows.

const MAX_ROWS = 2000;
const DIR = { rx: "←", tx: "→", sys: "•" };

function clock(ms) {
  const d = new Date(ms);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export class Terminal {
  constructor(el, { autoscroll }) {
    this.el = el;
    this.autoscroll = autoscroll;   // checkbox
    this.sidFilter = "";
    // Scrolling up to read pauses auto-scroll; scrolling back to the bottom resumes it.
    el.addEventListener("scroll", () => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
      if (atBottom !== this.autoscroll.checked) this.autoscroll.checked = atBottom;
    });
  }

  add(sid, items, tag = "") {
    const frag = document.createDocumentFragment();
    for (const it of items) {
      const row = document.createElement("div");
      row.className = `ln ${it.dir} k-${it.kind}${it.level ? " " + it.level : ""}`;
      row.dataset.sid = sid;
      if (this.sidFilter && sid !== this.sidFilter) row.hidden = true;
      const cells = [
        ["ts", clock(it.t)],
        ["src", tag],
        ["dir", DIR[it.dir] || ""],
        ["seq", it.seq !== undefined ? `#${it.seq}` : ""],
        ...(it.pretty ? [["txt pretty-only", it.pretty], ["txt raw-only", it.text]] : [["txt", it.text]]),
      ];
      for (const [cls, text] of cells) {
        const span = document.createElement("span");
        span.className = cls;
        span.textContent = text;   // textContent, never innerHTML: device text is not trusted
        row.appendChild(span);
      }
      frag.appendChild(row);
    }
    this.el.appendChild(frag);
    while (this.el.childElementCount > MAX_ROWS) this.el.firstElementChild.remove();
    if (this.autoscroll.checked) this.el.scrollTop = this.el.scrollHeight;
  }

  showRaw(on) {
    this.el.classList.toggle("show-raw", on);
    if (this.autoscroll.checked) this.el.scrollTop = this.el.scrollHeight;
  }

  show(kind, visible) {
    this.el.classList.toggle(`hide-${kind}`, !visible);
    if (this.autoscroll.checked) this.el.scrollTop = this.el.scrollHeight;
  }

  filterSid(sid) {
    this.sidFilter = sid;
    for (const row of this.el.children) row.hidden = !!sid && row.dataset.sid !== sid;
  }

  clear() { this.el.replaceChildren(); }
}
