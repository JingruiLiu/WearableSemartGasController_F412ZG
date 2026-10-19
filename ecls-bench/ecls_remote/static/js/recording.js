// Recording UI (M7): the Record button, notes, the Recordings tab and the replay bar.
// The recording itself happens on the server (recorder.py); this only shows and asks.

import { loadRecording } from "./replay.js";

function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const p = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class RecordingUI {
  // hooks: { send(msg), layoutKey(), enterReplay(replay), exitReplay(), setNotes(notes) }
  constructor(els, hooks) {
    this.els = els;
    this.hooks = hooks;
    this.state = { active: false };
    this.replay = null;
    els.record.addEventListener("click", () => this.toggle());
    els.noteForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = els.noteText.value.trim();
      if (text) hooks.send({ type: "note", text });
      els.noteText.value = "";
    });
    els.refresh.addEventListener("click", () => this.refreshList());
    // replay bar
    els.play.addEventListener("click", () => this.replay?.play(!this.replay.playing));
    els.speed.addEventListener("change", () => { if (this.replay) this.replay.speed = Number(els.speed.value); });
    els.scrub.addEventListener("input", () => this.replay?.seek(this.replay.start + Number(els.scrub.value) * 1000));
    els.exit.addEventListener("click", () => this.exitReplay());
    setInterval(() => this.tickTimer(), 500);
  }

  // ------------------------------------------------------------ recording
  toggle() {
    if (this.state.active) {
      this.hooks.send({ type: "record_stop" });
      return;
    }
    const name = prompt("Name this recording (optional), e.g. \"pump test 2\":", "");
    if (name === null) return;                           // cancelled
    this.hooks.send({ type: "record_start", name, layout_key: this.hooks.layoutKey() });
  }

  status(msg) {
    const was = this.state.active;
    this.state = msg;
    const b = this.els.record;
    b.classList.toggle("recording", !!msg.active);
    b.setAttribute("aria-pressed", String(!!msg.active));
    b.title = msg.active ? `Recording to recordings/${msg.name}. Click to stop.` : "Record everything to a folder in recordings/";
    this.els.noteForm.hidden = !msg.active;
    if (!this.replay) this.hooks.setNotes(msg.active ? msg.notes || [] : []);
    if (msg.error) alert(`Recording: ${msg.error}`);
    this.tickTimer();
    if (was && !msg.active) this.refreshList();          // a new one is ready
  }

  tickTimer() {
    const label = this.els.record.querySelector(".label");
    if (this.state.active) {
      label.textContent = `Stop ${clock(Date.now() - this.state.started_ms)}`;
    } else {
      label.textContent = "Record";
    }
    if (this.replay) this.syncBar();
  }

  // ------------------------------------------------------- recordings list
  async refreshList() {
    let list = [];
    try {
      list = await (await fetch("/api/recordings")).json();
    } catch {
      return;
    }
    const tbody = this.els.list;
    tbody.replaceChildren();
    for (const r of list) {
      const tr = el("tr");
      tr.append(el("td", "", r.name), el("td", "", r.started.replace("T", " ").slice(0, 19)),
                el("td", "", r.done ? clock(r.duration_s * 1000) : "recording…"),
                el("td", "", r.devices.join(", ") || "–"), el("td", "num", r.samples.toLocaleString()));
      const td = el("td");
      const open = el("button", "btn ghost", "Replay");
      open.type = "button";
      open.disabled = !r.done;
      open.title = r.done ? `Open ${r.path}` : "Still being recorded";
      open.addEventListener("click", () => this.openReplay(r.name));
      td.append(open);
      tr.append(td);
      tbody.append(tr);
    }
    this.els.listEmpty.hidden = list.length > 0;
    if (list[0]) this.els.where.textContent = `Saved in ${list[0].path.replace(/[\\/][^\\/]+$/, "")}`;
  }

  // ----------------------------------------------------------------- replay
  async openReplay(name) {
    let replay;
    try {
      replay = await loadRecording(name);
    } catch (e) {
      alert(`Could not open the recording: ${e.message}`);
      return;
    }
    if (this.replay) this.exitReplay();
    this.replay = replay;
    replay.onChange = () => this.syncBar();
    this.els.bar.hidden = false;
    this.els.barName.textContent = replay.info.name;
    this.els.scrub.max = String(Math.max(1, (replay.end - replay.start) / 1000));
    this.els.speed.value = "1";
    this.hooks.enterReplay(replay);
    this.syncBar();
  }

  exitReplay() {
    if (!this.replay) return;
    this.replay.play(false);
    this.replay = null;
    this.els.bar.hidden = true;
    this.hooks.exitReplay();
    this.hooks.setNotes(this.state.active ? this.state.notes || [] : []);
  }

  syncBar() {
    const r = this.replay;
    if (!r) return;
    this.els.play.textContent = r.playing ? "❚❚ Pause" : "▶ Play";
    if (document.activeElement !== this.els.scrub) this.els.scrub.value = String((r.cursor - r.start) / 1000);
    this.els.time.textContent = `${clock(r.cursor - r.start)} / ${clock(r.end - r.start)}`;
  }
}
