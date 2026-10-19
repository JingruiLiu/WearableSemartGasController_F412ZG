// Page entry point: wires the server link to the dashboard, the drawer and its panels.

import { CommandLog } from "./commandlog.js";
import { ControlPanel } from "./controlpanel.js";
import { Dashboard } from "./dashboard.js";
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
const dashboard = new Dashboard({
  tiles: $("tiles"), plots: $("plots"), gauges: $("gauges"), empty: $("empty"),
  diagSection: $("diag-section"), diagCount: $("diag-count"), diagTiles: $("diag-tiles"), diagPlots: $("diag-plots"),
  window: $("window"), axis: $("axis"), pause: $("pause"), resetZoom: $("reset-zoom"),
}, store);
let sessions = [];
let tcp = null;

// ---------------------------------------------------------------- controls
let reqId = 0;
function sendRequest(msg) {
  reqId += 1;
  link.send({ ...msg, req: reqId });
  return reqId;
}

// The big-change question. Resolves true only if "Change it" was pressed.
function confirmDialog(title, detail) {
  const dlg = $("confirm-dialog");
  $("confirm-title").textContent = title;
  $("confirm-detail").textContent = detail;
  dlg.returnValue = "cancel";
  dlg.showModal();
  $("confirm-ok").focus();
  return new Promise((resolve) => dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok"), { once: true }));
}

const panel = new ControlPanel({ main: $("controls"), tuning: $("tuning"), tuningSection: $("tuning-section") },
                               sendRequest, confirmDialog);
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
  btn.querySelector(".label").textContent = armed ? `Armed ${m}:${sec}` : "Locked";
  btn.title = armed ? "Controls are live. Click to lock now." :
    `Controls are locked. Arm to change values; they lock again after ${msg.period} s without use.`;
  panel.setArmed(armed);
});
$("arm-btn").addEventListener("click", () => link.send({ type: "arm", on: !armed }));

// ---------------------------------------------------------- server connection
const LABELS = { connecting: "Connecting…", open: "Server connected", closed: "Server offline" };
link.onState((state) => {
  $("link").dataset.state = state;
  $("link").querySelector(".label").textContent = LABELS[state];
  $("send-btn").disabled = state !== "open";
});

link.on("hello", (msg) => {
  // Fresh start (also after the server restarted): drop what the old server sent.
  term.clear();
  store.clear();
  cmdlog.clear();
  tcp = msg.tcp;
  $("server-info").textContent = `server: ECLS-Remote ${msg.version}`;
  $("tcp-info").textContent = tcp.port ? `device link: TCP port ${tcp.port}, PC_HOST = ${tcp.ip}` : "device link: TCP off";
});

link.on("term", (msg) => term.add(msg.sid, msg.items, shortName(msg.sid)));
link.on("samples", (msg) => store.add(msg.sid, msg.data));

// Short tag for terminal lines: "WiFi", or the last part of the serial port name.
function shortName(sid) {
  return sid === "tcp" ? "WiFi" : sid.replace(/^serial:/, "").split(/[\\/]/).pop().replace(/^(cu|tty)\./, "");
}

link.on("sessions", (msg) => {
  sessions = msg.list;
  dashboard.setSessions(sessions);
  panel.setSessions(sessions, new Map(sessions.map((s) => [s.sid, s.profile ? `${s.profile} (${shortName(s.sid)})` : deviceName(s)])));
  renderLinks($("links"), sessions, tcp, (sid) => link.send({ type: "serial_close", sid }));
  const live = sessions.filter((s) => s.connected);
  $("device").textContent = live.length ? live.map(deviceName).join(", ") : "No device";
  $("link-summary").textContent = sessions.map(summaryText).join("   ·   ");
  fillSelect($("term-filter-sid"), [["", "All links"], ...sessions.map((s) => [s.sid, s.label])]);
  const before = $("send-sid").value;
  fillSelect($("send-sid"), live.map((s) => [s.sid, s.label]));
  if ($("send-sid").value !== before) suggestRaw();
});

// "ECLS bench 0.3.0 (Wi-Fi)" once the device has described itself, else the link's name.
function deviceName(s) {
  const d = s.desc_state === "ok" && s.descriptor;
  return d ? `${d.name} ${d.fw}`.trim() + ` (${shortName(s.sid)})` : s.label;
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
link.on("ports", (msg) => {
  $("serial-ports").replaceChildren(...msg.list.map((p) => new Option(p.description, p.device)));
  $("serial-port").placeholder = msg.list.length ? "Pick or type a port" : "No ports found; type a path";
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
function applyDrawer() {
  $("drawer").dataset.open = String(drawerState.open);
  $("drawer-toggle").setAttribute("aria-label", drawerState.open ? "Collapse drawer" : "Expand drawer");
  document.querySelectorAll(".drawer .tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === drawerState.tab)));
  document.querySelectorAll(".drawer-panel").forEach((p) => { p.hidden = p.dataset.panel !== drawerState.tab; });
  saveDrawer(drawerState);
}
document.querySelectorAll(".drawer .tab").forEach((t) => t.addEventListener("click", () => {
  drawerState.tab = t.dataset.tab;
  drawerState.open = true;
  applyDrawer();
}));
$("drawer-toggle").addEventListener("click", () => { drawerState.open = !drawerState.open; applyDrawer(); });
applyDrawer();

// ---------------------------------------------------------------- serial
$("serial-refresh").addEventListener("click", () => link.send({ type: "list_ports" }));
$("serial-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const port = $("serial-port").value.trim();
  if (port) link.send({ type: "serial_open", port, baud: Number($("serial-baud").value) });
});

// -------------------------------------------------------------- terminal
$("show-T").addEventListener("change", (e) => term.show("T", e.target.checked));
$("show-hb").addEventListener("change", (e) => term.show("hb", e.target.checked));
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
