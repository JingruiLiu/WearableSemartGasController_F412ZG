// Page entry point: wires the server link to the dashboard, the drawer and its panels.

import { CommandLog } from "./commandlog.js";
import { ConfigPanel } from "./configpanel.js";
import { ControlPanel } from "./controlpanel.js";
import { Dashboard } from "./dashboard.js";
import { RecordingUI } from "./recording.js";
import { commandMark } from "./replay.js";
import { renderLinks } from "./links.js";
import { Store } from "./store.js";
import { Terminal } from "./terminal.js";
import { initTheme } from "./theme.js";
import { ServerLink } from "./ws.js";

const $ = (id) => document.getElementById(id);

initTheme($("theme-btn"));

const link = new ServerLink();
const store = new Store();
const term = new Terminal($("term"), { autoscroll: $("autoscroll") });
let sessions = [];
let tcp = null;

// ---------------------------------------------------------------- controls
let reqId = 0;
function sendRequest(msg) {
  reqId += 1;
  link.send({ ...msg, req: reqId });
  return reqId;
}

// The page's own question box (never the browser's popups). Resolves true only if the OK
// button was pressed.
function confirmDialog(title, detail, okLabel = "Change it") {
  const dlg = $("confirm-dialog");
  $("confirm-title").textContent = title;
  $("confirm-detail").textContent = detail;
  $("confirm-ok").textContent = okLabel;
  $("confirm-input").hidden = true;
  dlg.returnValue = "cancel";
  dlg.showModal();
  $("confirm-ok").focus();
  return new Promise((resolve) => dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok"), { once: true }));
}

// The same box with a text field. Resolves the text, or null if cancelled or left empty.
function promptDialog(title, detail, value = "", okLabel = "OK") {
  const dlg = $("confirm-dialog"), input = $("confirm-input");
  $("confirm-title").textContent = title;
  $("confirm-detail").textContent = detail;
  $("confirm-ok").textContent = okLabel;
  input.hidden = false;
  input.value = value;
  dlg.returnValue = "cancel";
  dlg.showModal();
  input.focus();
  input.select();
  const enter = (e) => { if (e.key === "Enter") { e.preventDefault(); dlg.close("ok"); } };
  input.addEventListener("keydown", enter);
  return new Promise((resolve) => dlg.addEventListener("close", () => {
    input.removeEventListener("keydown", enter);
    resolve(dlg.returnValue === "ok" && input.value.trim() ? input.value.trim() : null);
  }, { once: true }));
}

// Short messages at the bottom of the screen: shown for `ms`, then they fade out.
let toastTimer, toastFade;
function toast(text, ms = 4500) {
  const t = $("toast");
  t.textContent = text;
  clearTimeout(toastTimer);
  clearTimeout(toastFade);
  t.hidden = false;
  t.classList.remove("fading");
  toastTimer = setTimeout(() => {
    t.classList.add("fading");                                  // CSS fades it out
    toastFade = setTimeout(() => { t.hidden = true; t.classList.remove("fading"); }, 400);
  }, ms);
}

const panel = new ControlPanel(sendRequest, confirmDialog);
panel.toast = toast;
const dashboard = new Dashboard({
  window: $("window"), pause: $("pause"), zoomIn: $("zoom-in"), zoomOut: $("zoom-out"), toast, confirm: confirmDialog,
  banner: $("view-banner"), bannerText: $("vb-text"), bannerZoom: $("vb-zoom"), bannerLive: $("vb-live"),
  layout: { grid: $("grid"), gridWrap: $("grid-wrap"), graph: $("graph-view"), tabs: $("ws-tabs"), edit: $("layout-edit"),
            reset: $("layout-reset"), undo: $("layout-undo"), redo: $("layout-redo"), empty: $("empty"),
            screenMenu: $("screen-menu"), screenBtn: $("screen-btn"), screenPop: $("screen-pop"), screenLoad: $("screen-load"),
            screenDownload: $("screen-download"), screenStartup: $("screen-startup"), screenFile: $("screen-file") },
  channels: { panel: $("chpanel"), list: $("ch-list"), search: $("ch-search"), filters: $("ch-filters"),
              close: $("ch-close"), toggle: $("channels-toggle"), hint: $("ch-hint") },
}, store, panel, (msg) => link.send(msg));
link.on("layout", (msg) => dashboard.workspace.receive(msg));
link.on("startup", (msg) => dashboard.workspace.receiveStartup(msg));
link.on("screen_saved", (msg) => (msg.ok ? toast("Saved: this is now the device's startup screen on this PC.")
                                         : alert(`Startup screen not saved: ${msg.reason}`)));

// ------------------------------------------------------------ device configs
const configs = new ConfigPanel({
  sid: $("cfg-sid"), choice: $("cfg-choice"), upload: $("cfg-upload"), download: $("cfg-download"),
  file: $("cfg-file"), status: $("cfg-status"), errors: $("cfg-errors"), delete: $("cfg-delete"),
}, (msg) => link.send(msg), confirmDialog);
link.on("configs", (msg) => configs.setConfigs(msg.list));
link.on("config_result", (msg) => configs.show(msg));

// ------------------------------------------------------- recording + replay
// In replay the screen shows the recording; live data keeps arriving (and recording, if on)
// in the background, into the live store, so "Back to live" is instant.
let mode = "live";
let replayTimer = null;
const liveStore = store;
const recording = new RecordingUI({
  record: $("rec-btn"), recPop: $("rec-pop"), recName: $("rec-name"), recFolder: $("rec-folder"),
  recChoose: $("rec-choose"), recCancel: $("rec-cancel"), recError: $("rec-error"),
  fb: $("fb"), fbPath: $("fb-path"), fbList: $("fb-list"), fbShortcuts: $("fb-shortcuts"),
  fbUp: $("fb-up"), fbNew: $("fb-new"), fbUse: $("fb-use"),
  noteBtn: $("note-btn"), notePop: $("note-pop"), noteText: $("note-text"), noteWhen: $("note-when"),
  noteCancel: $("note-cancel"), notesList: $("notes-list"), notesEmpty: $("notes-empty"), toast: $("toast"),
  list: $("rec-list"), listEmpty: $("rec-empty"), where: $("rec-where"), refresh: $("rec-refresh"),
  bar: $("replay-bar"), barName: $("replay-name"), play: $("replay-play"), speed: $("replay-speed"),
  scrub: $("replay-scrub"), time: $("replay-time"), exit: $("replay-exit"),
}, {
  send: (msg) => link.send(msg),
  ask: promptDialog,
  layoutKey: () => dashboard.workspace.key,
  view: dashboard.view,
  setNotes: (notes) => { dashboard.view.notes = notes; dashboard.view.redraw(); },
  // Show moment t in the middle of the plots (a note clicked in the Notes tab).
  jumpTo(t) {
    const v = dashboard.view;
    v.zoom = null;
    if (v.replay) { v.replay.play(false); v.replay.seek(t + v.windowMs / 2); return; }
    if (!v.paused) dashboard.setPaused(true);
    v.pausedAt = Math.min(Date.now(), t + v.windowMs / 2);
    v.redraw();
  },
  enterReplay(replay) {
    mode = "replay";
    document.body.classList.add("replaying");
    panel.replay = true;
    panel.setArmed(false);
    dashboard.setStore(replay.store);
    dashboard.view.replay = replay;
    dashboard.view.zoom = null;
    dashboard.view.notes = replay.notes;
    dashboard.view.commands = replay.commands;
    dashboard.workspace.setReplay(true, replay.info.layout);
    showReplaySessions(replay);
    dashboard.workspace.rebuildContents();            // every widget reads the recording now
    renderDevices();
    replayTimer = setInterval(() => showReplaySessions(replay), 300);   // controls follow the cursor
  },
  exitReplay() {
    clearInterval(replayTimer);
    mode = "live";
    document.body.classList.remove("replaying");
    panel.replay = false;
    dashboard.setStore(liveStore);
    dashboard.view.replay = null;
    dashboard.view.commands = liveCommands;
    dashboard.workspace.setReplay(false);
    showLiveSessions();
    dashboard.workspace.rebuildContents();
    panel.setArmed(armed);
  },
});
link.on("recording", (msg) => recording.status(msg));
link.on("settings", (msg) => recording.settings(msg));
link.on("dir", (msg) => recording.dir(msg));

// Confirmed control changes, drawn as markers on the plots they concern.
const liveCommands = [];
dashboard.view.commands = liveCommands;
link.on("cmdlog", (msg) => {
  for (const e of msg.entries) {
    if (e.state !== "confirmed" || liveCommands.some((c) => c.key === `${e.sid}|${e.n}`)) continue;
    liveCommands.push({ key: `${e.sid}|${e.n}`, ...commandMark(e.t, e.sid, e) });
  }
  dashboard.view.redraw();
});
document.querySelector('.drawer .tab[data-tab="recordings"]').addEventListener("click", () => recording.refreshList());

function showReplaySessions(replay) {
  const rs = replay.sessions();
  const names = new Map(Object.entries(replay.info.devices).map(([sid, d]) => [sid, d.name]));
  dashboard.setSessions(rs, panel.setSessions(rs, names));
}
link.on("layout_error", (msg) => alert(`Layout not saved: ${msg.reason}`));
const cmdlog = new CommandLog($("cmdlog"), $("cmdlog-empty"));
link.on("control_result", (msg) => panel.result(msg));
link.on("cmdlog", (msg) => cmdlog.add(msg.entries));

// Arm-to-edit. The server owns the state (and refuses commands while locked); this only
// shows it and asks to change it.
let armed = false;
link.on("arm", (msg) => {
  armed = msg.remaining > 0;
  const btn = $("arm-btn");
  btn.classList.toggle("armed", armed);
  btn.setAttribute("aria-pressed", String(armed));
  const m = Math.floor(msg.remaining / 60), sec = String(msg.remaining % 60).padStart(2, "0");
  btn.querySelector(".label").textContent = armed ? `Controls unlocked ${m}:${sec}` : "Controls locked";
  btn.title = armed ? "Controls are live. Click to lock them now." :
    `Controls are locked. Arm to change values; they lock again after ${msg.period} s without use.`;
  panel.setArmed(armed);
});
$("arm-btn").addEventListener("click", () => link.send({ type: "arm", on: !armed }));

// ------------------------------------------------------------- help + quit
$("help-btn").addEventListener("click", () => $("help-dialog").showModal());
$("help-close").addEventListener("click", () => $("help-dialog").close());
$("help-dialog").addEventListener("click", (e) => { if (e.target === $("help-dialog")) $("help-dialog").close(); });
$("quit-btn").addEventListener("click", async () => {
  const rec = recording.state.active ? " The recording is stopped and saved first." : "";
  if (await confirmDialog("Quit ECLS-Remote?", `This stops the program on this PC.${rec}`, "Quit")) {
    link.send({ type: "quit" });
  }
});
link.on("bye", () => { $("bye").hidden = false; });

// ---------------------------------------------------------- server connection
const LABELS = { connecting: "Server: connecting…", open: "Server", closed: "Server not running" };
link.onState((state) => {
  $("link").dataset.state = state;
  $("link").querySelector(".label").textContent = LABELS[state];
  $("send-btn").disabled = state !== "open";
});

link.on("hello", (msg) => {
  $("bye").hidden = true;
  // Fresh start (also after the server restarted): drop what the old server sent.
  term.clear();
  liveStore.clear();
  cmdlog.clear();
  tcp = msg.tcp;
  link.send({ type: "list_ports" });           // fill the port picker
  $("server-info").textContent = `ECLS-Remote ${msg.version}`;
  $("version").textContent = `v${msg.version}`;
  $("tcp-info").textContent = tcp.port ? `device link: TCP port ${tcp.port}, PC_HOST = ${tcp.ip}` : "device link: TCP off";
});

link.on("term", (msg) => term.add(msg.sid, msg.items, shortName(msg.sid)));
link.on("samples", (msg) => liveStore.add(msg.sid, msg.data));
link.on("forgotten", (msg) => liveStore.forget(msg.sid));
link.on("notice", (msg) => toast(msg.text));

// A connected device that sends values but that no setup file matched (and that doesn't describe
// itself): ECLS-Remote only knows the names it prints, so there are no controls, units or ranges.
// Say so, and offer the place to pick its setup file.
const dismissedBanner = new Set();
function syncDeviceBanner() {
  const s = mode === "live" && sessions.find((x) => x.connected && Object.keys(x.channels).length);
  const unknown = s && !s.config && s.desc_state !== "ok" && !dismissedBanner.has(s.sid);
  $("device-banner").hidden = !unknown;
  if (!unknown) return;
  $("device-banner").dataset.sid = s.sid;
  $("db-text").textContent = `${s.label}: no setup file matched this device, so ECLS-Remote doesn't know its controls, ` +
    "units or ranges (values are named from the text it prints). If it is a known device, pick its setup file.";
}
$("db-choose").addEventListener("click", () => {
  drawerState.tab = "links";
  drawerState.open = true;
  applyDrawer();
  const sel = $("cfg-sid");
  if ([...sel.options].some((o) => o.value === $("device-banner").dataset.sid)) {
    sel.value = $("device-banner").dataset.sid;
    sel.dispatchEvent(new Event("change"));
  }
  $("cfg-choice").focus();
});
$("db-dismiss").addEventListener("click", () => { dismissedBanner.add($("device-banner").dataset.sid); syncDeviceBanner(); });

// Alarms the device raised (E,alarm, protocol v2): a red bar across the top of every view that
// stays until someone presses Acknowledge, also after the device says the condition is over
// ("cleared"), so an alarm that came and went is never missed. Acknowledged, it leaves the bar;
// while the device still reports it, a small chip next to the device name says so.
function syncAlarms() {
  const bar = $("alarm-bar");
  const rows = [];
  for (const s of sessions) for (const a of s.alarms || []) if (!a.acked_at) rows.push({ s, a });
  bar.hidden = !rows.length;
  bar.replaceChildren();
  rows.sort((x, y) => (!!x.a.acked_at - !!y.a.acked_at) || (y.a.since - x.a.since));
  for (const { s, a } of rows) {
    const row = document.createElement("div");
    row.className = `alarm-row${a.acked_at ? " acked" : ""}${a.active ? "" : " cleared"}`;
    const when = new Date(a.since).toLocaleTimeString();
    const state = !a.active ? `cleared ${new Date(a.cleared_at).toLocaleTimeString()}`
      : a.acked_at ? `acknowledged ${new Date(a.acked_at).toLocaleTimeString()}, still active` : "active";
    const txt = document.createElement("span");
    txt.innerHTML = "<b></b> <span></span> <small></small>";
    txt.querySelector("b").textContent = `ALARM ${a.code}`;
    txt.querySelector("span").textContent = a.text && a.text !== a.code ? a.text : "";
    txt.querySelector("small").textContent = `${s.label} · since ${when} · ${state}`;
    row.append(txt);
    if (!a.acked_at) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn";
      b.textContent = "Acknowledge";
      b.addEventListener("click", () => link.send({ type: "ack_alarm", sid: s.sid, code: a.code }));
      row.append(b);
    }
    bar.append(row);
  }
}

async function forgetLink(sid, label) {
  const ok = await confirmDialog(`Forget ${label}?`,
    "Its widgets and live data leave the screen (recordings keep it). It comes back when it connects again.", "Forget");
  if (ok) link.send({ type: "forget", sid });
}

// Short tag for terminal lines: "Wi-Fi", or the last part of the serial port name.
function shortName(sid) {
  return sid === "tcp" ? "Wi-Fi" : sid.replace(/^serial:/, "").split(/[\\/]/).pop().replace(/^(cu|tty)\./, "");
}

link.on("sessions", (msg) => {
  sessions = msg.list;
  syncDeviceBanner();
  syncAlarms();
  if (mode === "live") showLiveSessions();
  renderLinks($("links"), sessions, tcp, (sid) => link.send({ type: "serial_close", sid }), forgetLink);
  configs.setSessions(sessions);
  const live = sessions.filter((s) => s.connected);
  renderDevices();
  $("link-summary").textContent = sessions.map(summaryText).join("   ·   ");
  fillSelect($("term-filter-sid"), [["", "All links"], ...sessions.map((s) => [s.sid, s.label])]);
  const before = $("send-sid").value;
  fillSelect($("send-sid"), live.map((s) => [s.sid, s.label]));
  if ($("send-sid").value !== before) suggestRaw();
});

function showLiveSessions() {
  const names = new Map(sessions.map((s) => [s.sid, s.profile ? `${s.profile} (${shortName(s.sid)})` : deviceName(s)]));
  dashboard.setSessions(sessions, panel.setSessions(sessions, names));
  renderDevices();
}

// One chip per device in the header: its name and whether data is actually arriving. (The
// "Server" dot only says whether this page reaches the ECLS-Remote program, not the device.)
function renderDevices() {
  const box = $("devices");
  const chips = [];
  if (mode === "replay") {
    chips.push(["replay", `Replay: ${recording.replay?.info.name ?? ""}`, "Showing a recording; live data continues in the background"]);
  } else {
    for (const s of sessions) {
      if (!s.connected && (!Object.keys(s.channels).length || !s.started_at)) continue;   // never used
      const idle = s.stats.idle_s;
      const [state, what] = !s.connected ? ["off", "offline"]
        : idle === null || idle > 3 ? ["quiet", "connected, no data"] : ["on", "receiving"];
      chips.push([state, `${deviceName(s)}: ${what}`, s.connected ? `${s.label}, last data ${idle ?? "–"} s ago` : `${s.label} is not connected`]);
      // Acknowledged alarms the device still reports: off the red bar, but not out of sight.
      for (const a of (s.alarms || []).filter((x) => x.acked_at && x.active)) {
        chips.push(["alarm", `${a.code} (acknowledged)`, `${a.text}: still reported by the device; acknowledged ` +
          `${new Date(a.acked_at).toLocaleTimeString()}. It comes back on the red bar if it clears and happens again.`]);
      }
    }
  }
  if (!chips.length) chips.push(["none", "No device connected", "Connect one in the Links tab (bottom), or let the ESP32 dial in"]);
  const key = JSON.stringify(chips);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren(...chips.map(([state, text, title]) => {
    const c = document.createElement("span");
    c.className = `device-chip ${state}`;
    c.title = title;
    c.innerHTML = '<span class="dot"></span>';
    c.append(text);
    return c;
  }));
}

// "ECLS bench 0.3.0 (Wi-Fi)" once the device has described itself, else the link's name.
function deviceName(s) {
  const d = s.desc_state === "ok" && s.descriptor;
  if (d) return `${d.name} ${d.fw}`.trim() + ` (${shortName(s.sid)})`;
  return s.profile ? `${s.profile} (${shortName(s.sid)})` : s.label;
}

// Link health in one line, visible even when the drawer is collapsed.
function summaryText(s) {
  if (!s.connected) return `${shortName(s.sid)}: offline`;
  const st = s.stats;
  const rate = s.framed ? `${st.rate.toFixed(0)} rec/s` : `${st.text} lines`;
  const problems = [st.lost && `${st.lost} lost`, st.corrupt && `${st.corrupt} corrupt`].filter(Boolean).join(", ");
  return `${shortName(s.sid)}: ${rate}${problems ? ", " + problems : ""}`;
}

// The port box is a text input with suggestions: pick a detected port, or type any path
// (e.g. the simulator's /dev/ttys003, or socket://host:port).
// Port picker: the ports found on this PC (the ST-LINK one first), then "Other port…" for a path
// that isn't listed (the simulator's /dev/ttys…, a com0com COM port, socket://host:port).
const OTHER = "__other__";
link.on("ports", (msg) => {
  const sel = $("serial-port"), keep = sel.value;
  const list = [...msg.list].sort((a, b) => Number(/st-?link|stm/i.test(b.description)) - Number(/st-?link|stm/i.test(a.description)));
  const opts = list.map((p) => new Option(p.description && p.description !== p.device ? `${p.device}  ·  ${p.description}` : p.device, p.device));
  if (!opts.length) opts.push(new Option("No ports found (plug in the board, then ↻)", ""));
  opts.push(new Option("Other port… (type a path)", OTHER));
  sel.replaceChildren(...opts);
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
  $("serial-other").hidden = sel.value !== OTHER;
});
$("serial-port").addEventListener("change", () => {
  $("serial-other").hidden = $("serial-port").value !== OTHER;
  if (!$("serial-other").hidden) $("serial-other").focus();
});

// Replace a <select>'s options, keeping the current choice if it still exists.
function fillSelect(sel, options) {
  const keep = sel.value;
  const same = sel.options.length === options.length &&
    options.every(([v, t], i) => sel.options[i].value === v && sel.options[i].text === t);
  if (same) return;
  sel.replaceChildren(...options.map(([v, t]) => new Option(t, v)));
  if (options.some(([v]) => v === keep)) sel.value = keep;
}

// ----------------------------------------------------------------- drawer
// Tab and open/closed state are remembered per browser.
const DRAWER_KEY = "ecls-remote.drawer";
function loadDrawer() {
  try { return JSON.parse(localStorage.getItem(DRAWER_KEY)) || {}; } catch { return {}; }
}
function saveDrawer(state) {
  try { localStorage.setItem(DRAWER_KEY, JSON.stringify(state)); } catch { /* not remembered */ }
}
const drawerState = { open: true, tab: "term", ...loadDrawer() };
// The drawer's height (dragging its top edge), remembered with the rest. Kept between a
// usable minimum and leaving room for the plots above.
const DRAWER_MIN_PX = 170;            // tabs, terminal toolbar, a few lines, the command row
function drawerMax() { return Math.max(DRAWER_MIN_PX, window.innerHeight - 220); }
function applyDrawer() {
  $("drawer").dataset.open = String(drawerState.open);
  const h = drawerState.height ? Math.min(drawerMax(), Math.max(DRAWER_MIN_PX, drawerState.height)) : null;
  $("drawer").style.height = drawerState.open && h ? `${h}px` : "";
  $("drawer-toggle").setAttribute("aria-label", drawerState.open ? "Collapse drawer" : "Expand drawer");
  document.querySelectorAll(".drawer .tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === drawerState.tab)));
  document.querySelectorAll(".drawer-panel").forEach((p) => { p.hidden = p.dataset.panel !== drawerState.tab; });
  saveDrawer(drawerState);
}
document.querySelectorAll(".drawer .tab").forEach((t) => t.addEventListener("click", () => {
  if (t.dataset.tab === "links") link.send({ type: "list_ports" });   // a board plugged in since
  drawerState.tab = t.dataset.tab;
  drawerState.open = true;
  applyDrawer();
}));
$("drawer-toggle").addEventListener("click", () => { drawerState.open = !drawerState.open; applyDrawer(); });
$("drawer-resize").addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  const handle = $("drawer-resize"), drawer = $("drawer");
  const startY = e.clientY, startH = drawer.getBoundingClientRect().height;
  handle.setPointerCapture(e.pointerId);
  drawerState.open = true;
  document.body.classList.add("resizing-drawer");
  const move = (ev) => {
    drawerState.height = Math.round(Math.min(drawerMax(), Math.max(DRAWER_MIN_PX, startH + (startY - ev.clientY))));
    drawer.dataset.open = "true";
    drawer.style.height = `${drawerState.height}px`;
  };
  const up = () => {
    document.body.classList.remove("resizing-drawer");
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", up);
    handle.removeEventListener("pointercancel", up);
    applyDrawer();                                   // also remembers the height
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", up);
  handle.addEventListener("pointercancel", up);
});
$("drawer-resize").addEventListener("dblclick", () => { delete drawerState.height; applyDrawer(); });
window.addEventListener("resize", () => { if (drawerState.height) applyDrawer(); });
applyDrawer();

// ---------------------------------------------------------------- serial
$("serial-refresh").addEventListener("click", () => link.send({ type: "list_ports" }));
$("serial-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const pick = $("serial-port").value;
  const port = (pick === OTHER ? $("serial-other").value : pick).trim();
  if (port) link.send({ type: "serial_open", port, baud: Number($("serial-baud").value) });
});

// -------------------------------------------------------------- terminal
$("show-T").addEventListener("change", (e) => term.show("T", e.target.checked));
$("show-hb").addEventListener("change", (e) => term.show("hb", e.target.checked));
try { $("show-raw").checked = localStorage.getItem("ecls-term-raw") === "1"; } catch { /* storage blocked */ }
term.showRaw($("show-raw").checked);
$("show-raw").addEventListener("change", (e) => {
  term.showRaw(e.target.checked);
  try { localStorage.setItem("ecls-term-raw", e.target.checked ? "1" : "0"); } catch { /* storage blocked */ }
});
$("term-filter-sid").addEventListener("change", (e) => term.filterSid(e.target.value));
$("term-clear").addEventListener("click", () => term.clear());

// Framed devices get framed commands; a device that only ever sent plain text gets raw.
function suggestRaw() {
  const s = sessions.find((x) => x.sid === $("send-sid").value);
  if (s) $("send-raw").checked = !s.framed && s.stats.text > 0;
}
$("send-sid").addEventListener("change", suggestRaw);

const history = [];
let histPos = 0;
$("term-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("send-text").value.trim();
  const sid = $("send-sid").value;
  if (!text || !sid) return;
  if (link.send({ type: "send", sid, text, raw: $("send-raw").checked })) {
    if (history[history.length - 1] !== text) history.push(text);
    histPos = history.length;
    $("send-text").value = "";
  }
});
// Up/down arrows walk through earlier commands, like a shell.
$("send-text").addEventListener("keydown", (e) => {
  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
  e.preventDefault();
  histPos = Math.max(0, Math.min(history.length, histPos + (e.key === "ArrowUp" ? -1 : 1)));
  $("send-text").value = history[histPos] ?? "";
});

// For poking around in the browser's developer console: ecls.store, ecls.dashboard.
window.ecls = { store, dashboard, link, panel };
