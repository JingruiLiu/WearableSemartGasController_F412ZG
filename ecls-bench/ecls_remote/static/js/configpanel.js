// Device config panel (Links tab): which config describes each link, Upload and Download.
//
// A config is a JSON file that describes a device on the PC side (channels, units, ranges,
// groups, controls) for firmware that has no descriptor. The server checks an upload and
// either uses it or sends back the list of what is wrong; this panel only picks and shows.
// Delete removes an uploaded config (the one picked in the menu); built-in ones ship with the
// program and stay.

const MAX_BYTES = 64 * 1024;     // same limit as the server (config.py)

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// Replace a <select>'s options only when they changed, so an open menu isn't reset every second.
function fill(sel, options, value) {
  const same = sel.options.length === options.length &&
    options.every(([v, t], i) => sel.options[i].value === v && sel.options[i].text === t);
  if (!same) sel.replaceChildren(...options.map(([v, t]) => new Option(t, v)));
  if (value !== undefined && document.activeElement !== sel) sel.value = value;
}

export class ConfigPanel {
  constructor(els, send, confirmDialog) {
    this.els = els;
    this.send = send;
    this.sessions = [];
    this.configs = [];
    this.result = null;           // the last upload's outcome, shown until the device changes

    els.sid.addEventListener("change", () => { this.result = null; this.render(); });
    els.choice.addEventListener("change", () => {
      this.result = null;
      send({ type: "config_use", sid: els.sid.value, choice: els.choice.value });
    });
    els.upload.addEventListener("click", () => els.file.click());
    els.file.addEventListener("change", () => this.upload(els.file.files[0]));
    els.download.addEventListener("click", () => this.download());
    els.delete.addEventListener("click", async () => {
      const cfg = this.picked();
      if (!cfg || cfg.source !== "uploaded") return;
      const builtin = this.configs.some((c) => c.name === cfg.name && c.source === "built-in");
      const users = this.sessions.filter((s) => s.config_choice === cfg.name).length;
      const ok = await confirmDialog(`Delete "${cfg.name}"?`,
        `${cfg.file} is removed from the configs folder.` +
        (users ? ` Links using it go back to ${builtin ? "the built-in one" : "Automatic"}.` : "") +
        " Download it first if you may want it again.", "Delete");
      if (ok) send({ type: "config_delete", name: cfg.name });
    });
  }

  setSessions(sessions) { this.sessions = sessions; this.render(); }
  setConfigs(list) { this.configs = list; this.render(); }

  current() { return this.sessions.find((s) => s.sid === this.els.sid.value); }

  // The config named in the menu ("Automatic" / "None" name none).
  picked() { return this.configs.find((c) => c.name === this.els.choice.value); }

  async upload(file) {
    this.els.file.value = "";     // choosing the same file again must fire "change" again
    if (!file) return;
    const s = this.current();
    if (!s) { this.show({ ok: false, file: file.name, errors: ["Pick a device first."] }); return; }
    if (file.size > MAX_BYTES) { this.show({ ok: false, file: file.name, errors: ["File is too big (over 64 KB)."] }); return; }
    this.send({ type: "config_upload", sid: s.sid, file: file.name, text: await file.text() });
  }

  // The config in use for this device, else the one picked in the menu, else the default.
  download() {
    const s = this.current();
    const byName = (n) => this.configs.find((c) => c.name === n);
    const cfg = (s && s.profile && byName(s.profile)) || byName(this.els.choice.value)
      || this.configs.find((c) => c.source === "built-in") || this.configs[0];
    if (!cfg) return;
    const a = document.createElement("a");
    a.href = `/api/configs/${encodeURIComponent(cfg.file)}`;
    a.download = cfg.file;
    a.click();
  }

  show(result) {
    this.result = result;
    this.render();
  }

  render() {
    const { sid, choice, status, errors, upload, download, delete: del } = this.els;
    const known = this.sessions.filter((s) => s.connected || Object.keys(s.channels).length || s.transport === "tcp");
    fill(sid, known.map((s) => [s.sid, s.label]));
    const s = this.current();
    upload.disabled = !s;
    download.disabled = !this.configs.length;

    const auto = s && s.config_choice === "auto" && s.profile ? `Automatic (now: ${s.profile})` : "Automatic";
    fill(choice, [["auto", auto],
                  ...this.configs.map((c) => [c.name, `${c.name} (${c.source})`]),
                  ["none", "None (guess from the text)"]], s ? s.config_choice : "auto");
    choice.disabled = !s;
    const picked = this.picked();
    del.disabled = !(picked && picked.source === "uploaded");
    del.title = del.disabled ? "Pick an uploaded config in the menu to delete it (built-in ones stay)"
      : `Delete ${picked.file} from the configs folder`;

    let text = "", level = "";
    if (!s) text = "No device yet. Connect one first.";
    else if (s.config) text = `In use: ${s.profile}, ${Object.keys(s.config.items).length} channels, ${s.controls.length} controls.`;
    else if (s.desc_state === "ok" && s.descriptor) text = "In use: the device's own descriptor.";
    else if (s.config_choice === "auto") text = "Nothing matched its output yet: names and groups are guessed.";
    else text = "No config: names and groups are guessed from the text.";
    const r = this.result;
    if (r && r.ok && !r.deleted) {
      text = `Uploaded "${r.name}": in use for this device, saved as ${r.saved.split(/[\\/]/).pop()} in the configs folder.`;
      level = "ok";
    }
    else if (r && r.ok && r.deleted) { text = `Deleted "${r.deleted}".`; level = "ok"; }
    else if (r && r.deleted) { text = `"${r.deleted}" was not deleted:`; level = "err"; }
    else if (r) { text = `${r.file} was not used:`; level = "err"; }
    status.textContent = text;
    status.className = `cfg-status${level ? " " + level : ""}`;
    errors.replaceChildren(...(r && !r.ok ? r.errors.map((e) => el("li", "", e)) : []));
    errors.hidden = !(r && !r.ok);
  }
}
