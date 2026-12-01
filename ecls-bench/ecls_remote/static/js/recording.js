// Recording UI (M7): the Record panel, notes, the Notes and Recordings tabs, the replay bar.
// The recording itself happens on the server (recorder.py); this only shows and asks.
//
// Nothing here blocks the page: the Record panel and the note box are ordinary panels, so the
// plots keep running while you type.

import { loadRecording } from "./replay.js";

function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const p = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`;
}

function timeOfDay(ms) {
  return new Date(ms).toLocaleTimeString([], { hour12: false });
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class RecordingUI {
  // hooks: { send(msg), layoutKey(), view, enterReplay(replay), exitReplay(), setNotes(notes), jumpTo(t) }
  constructor(els, hooks) {
    this.els = els;
    this.hooks = hooks;
    this.state = { active: false };
    this.replay = null;
    this.folder = "";
    this.noteT = null;

    // ---- Record panel
    els.record.addEventListener("click", () => this.toggle());
    els.recCancel.addEventListener("click", () => this.closePanel());
    // Folder browser: the server (same PC) lists folders; click through, then "Use this folder".
    els.recChoose.addEventListener("click", () => {
      els.fb.hidden = !els.fb.hidden;
      if (!els.fb.hidden) hooks.send({ type: "list_dir", path: els.recFolder.value.trim() || this.folder });
    });
    els.fbUp.addEventListener("click", () => this.listing?.parent && hooks.send({ type: "list_dir", path: this.listing.parent }));
    els.fbUse.addEventListener("click", () => {
      if (this.listing) els.recFolder.value = this.listing.path;
      els.fb.hidden = true;
    });
    els.fbNew.addEventListener("click", async () => {
      const name = await hooks.ask("New folder", "Name of the new folder:", "ECLS recordings", "Create");
      if (name && this.listing) hooks.send({ type: "make_dir", parent: this.listing.path, name });
    });
    els.recPop.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!/[A-Za-z0-9]/.test(els.recName.value)) {      // a recording needs a name you can find it by
        this.showError("Give the recording a name (letters or numbers), e.g. \u201cpump test 2\u201d.");
        els.recName.focus();
        return;
      }
      hooks.send({ type: "record_start", name: els.recName.value.trim(), folder: els.recFolder.value.trim(),
                   layout_key: hooks.layoutKey() });
    });

    // ---- notes
    els.noteBtn.addEventListener("click", () => this.startNoteMode());
    els.noteCancel.addEventListener("click", () => this.closeNote());
    els.notePop.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = els.noteText.value.trim();
      if (text) hooks.send({ type: "note", text, t: Math.round(this.noteT) });
      this.closeNote();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (!els.notePop.hidden || hooks.view.pickTime) this.closeNote();
      if (!els.recPop.hidden) this.closePanel();
    });

    // ---- recordings list + replay bar
    els.refresh.addEventListener("click", () => this.refreshList());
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
    if (!this.els.recPop.hidden) { this.closePanel(); return; }
    const r = this.els.record.getBoundingClientRect();
    this.els.recPop.style.top = `${r.bottom + 6}px`;
    this.els.recPop.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
    this.els.recFolder.value = this.folder;
    this.els.recError.hidden = true;
    this.els.fb.hidden = true;
    this.els.recPop.hidden = false;
    this.els.record.setAttribute("aria-expanded", "true");
    this.els.recName.focus();
  }

  closePanel() {
    this.els.recPop.hidden = true;
    this.els.record.setAttribute("aria-expanded", "false");
  }

  settings(msg) {
    this.folder = msg.recordings_dir || "";
    if (this.els.recPop.hidden) this.els.recFolder.value = this.folder;
    this.els.where.textContent = `Saved in ${this.folder}`;
  }

  // A folder listing from the server.
  dir(msg) {
    this.listing = msg;
    const { fbPath, fbList, fbShortcuts, fbUp } = this.els;
    fbPath.textContent = msg.path;
    fbPath.title = msg.path;
    fbUp.disabled = !msg.parent;
    fbShortcuts.replaceChildren(...msg.shortcuts.map((sc) => {
      const b = el("button", `fb-chip${sc.label === "Dropbox" || sc.label === "OneDrive" || sc.label === "Google Drive" ? " cloud" : ""}`, sc.label);
      b.type = "button";
      b.title = sc.path;
      b.addEventListener("click", () => this.hooks.send({ type: "list_dir", path: sc.path }));
      return b;
    }));
    fbList.replaceChildren(...msg.folders.map((name) => {
      const li = el("li");
      const b = el("button", "fb-item", `📁 ${name}`);
      b.type = "button";
      b.addEventListener("click", () => this.hooks.send({ type: "list_dir", path: msg.path, child: name }));
      li.append(b);
      return li;
    }));
    if (!msg.folders.length) fbList.append(el("li", "fb-empty", msg.error ? `Can't open: ${msg.error}` : "No folders inside. Use this one, or make a new folder."));
    if (msg.error && msg.folders.length) this.showError(msg.error);
  }

  showError(text) {
    this.els.recError.textContent = text;
    this.els.recError.hidden = false;
  }

  status(msg) {
    const was = this.state.active;
    this.state = msg;
    const b = this.els.record;
    b.classList.toggle("recording", !!msg.active);
    b.setAttribute("aria-pressed", String(!!msg.active));
    b.title = msg.active ? `Recording "${msg.name}". Click to stop.` : "Start a recording";
    this.els.noteBtn.hidden = !msg.active;
    if (msg.active) this.closePanel();
    if (msg.error) {
      if (!this.els.recPop.hidden) this.showError(msg.error); else this.toast(`Recording: ${msg.error}`);
    }
    if (!this.replay) {
      this.hooks.setNotes(msg.active ? msg.notes || [] : []);
      this.renderNotes(msg.active ? msg.notes || [] : [], msg.started_ms);
    }
    if (!msg.active) this.closeNote();
    this.tickTimer();
    if (was && !msg.active) {
      this.refreshList();
      if (msg.stopped) this.toast(`Saved "${msg.stopped}"`);
    }
  }

  tickTimer() {
    const label = this.els.record.querySelector(".label");
    label.textContent = this.state.active ? `Stop ${clock(Date.now() - this.state.started_ms)}` : "Record";
    if (this.replay) this.syncBar();
  }

  toast(text) {
    const t = this.els.toast;
    t.textContent = text;
    t.hidden = false;
    t.classList.remove("fading");
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
  }

  // ----------------------------------------------------------------- notes
  // + Note, then click the moment on any plot: the note goes exactly there.
  startNoteMode() {
    const view = this.hooks.view;
    document.body.classList.add("picking-time");
    this.toast("Click the moment on a plot for the note (Esc to cancel)");
    view.pickTime = (t, x, y) => {
      view.pickTime = null;
      document.body.classList.remove("picking-time");
      this.openNote(Math.min(Date.now(), Math.max(this.state.started_ms, t)), x, y);
    };
  }

  openNote(t, x, y) {
    this.noteT = t;
    const p = this.els.notePop;
    this.els.noteWhen.textContent = `${timeOfDay(t)} (${clock(t - this.state.started_ms)} into the recording)`;
    this.els.noteText.value = "";
    p.hidden = false;
    const w = p.offsetWidth, h = p.offsetHeight;
    p.style.left = `${Math.min(window.innerWidth - w - 8, Math.max(8, x - w / 2))}px`;
    p.style.top = `${Math.min(window.innerHeight - h - 8, y + 12)}px`;
    this.els.toast.hidden = true;
    this.els.noteText.focus();
  }

  closeNote() {
    this.hooks.view.pickTime = null;
    document.body.classList.remove("picking-time");
    this.els.notePop.hidden = true;
  }

  // The Notes tab: every note with its time; click to jump there.
  renderNotes(notes, start) {
    const list = this.els.notesList;
    list.replaceChildren();
    notes.forEach(([t, text], i) => {
      const li = el("li");
      const b = el("button", "note-item");
      b.type = "button";
      b.append(el("span", "note-n", `N${i + 1}`), el("span", "note-t", `${timeOfDay(t)}  +${clock(t - start)}`),
               el("span", "note-text", text));
      b.title = "Show this moment on the plots";
      b.addEventListener("click", () => this.hooks.jumpTo(t));
      li.append(b);
      list.append(li);
    });
    this.els.notesEmpty.hidden = notes.length > 0;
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
      const name = el("td", "", r.name);
      if (r.recovered) {
        const tag = el("span", "rec-recovered", " recovered");
        tag.title = "Not stopped normally (crash or power cut): finished at the next start, data up to the last second kept";
        name.append(tag);
      }
      tr.append(name, el("td", "", r.started.replace("T", " ").slice(0, 19)),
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
  }

  // ----------------------------------------------------------------- replay
  async openReplay(name) {
    let replay;
    try {
      replay = await loadRecording(name);
    } catch (e) {
      this.toast(`Could not open the recording: ${e.message}`);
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
    this.renderNotes(replay.notes, replay.start);
    this.syncBar();
  }

  exitReplay() {
    if (!this.replay) return;
    this.replay.play(false);
    this.replay = null;
    this.els.bar.hidden = true;
    this.hooks.exitReplay();
    const notes = this.state.active ? this.state.notes || [] : [];
    this.hooks.setNotes(notes);
    this.renderNotes(notes, this.state.started_ms);
  }

  syncBar() {
    const r = this.replay;
    if (!r) return;
    this.els.play.textContent = r.playing ? "❚❚ Pause" : "▶ Play";
    if (document.activeElement !== this.els.scrub) this.els.scrub.value = String((r.cursor - r.start) / 1000);
    this.els.time.textContent = `${clock(r.cursor - r.start)} / ${clock(r.end - r.start)}`;
  }
}
