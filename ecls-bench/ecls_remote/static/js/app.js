// Page entry point: wires the server link to the panels.

import { renderLinks } from "./links.js";
import { Terminal } from "./terminal.js";
import { initTheme } from "./theme.js";
import { ValuesTable } from "./values.js";
import { ServerLink } from "./ws.js";

const $ = (id) => document.getElementById(id);

initTheme($("theme-btn"));

const link = new ServerLink();
const term = new Terminal($("term"), { autoscroll: $("autoscroll") });
const values = new ValuesTable($("values"), $("values-empty"));
let sessions = [];
let tcp = null;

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
  tcp = msg.tcp;
  $("server-info").textContent = `server: ECLS-Remote ${msg.version}`;
  $("tcp-info").textContent = tcp.port ? `device link: TCP port ${tcp.port}, PC_HOST = ${tcp.ip}` : "device link: TCP off";
});

link.on("term", (msg) => term.add(msg.sid, msg.items, shortName(msg.sid)));

// Short tag for terminal lines: "WiFi", or the last part of the serial port name.
function shortName(sid) {
  return sid === "tcp" ? "WiFi" : sid.replace(/^serial:/, "").split(/[\\/]/).pop().replace(/^(cu|tty)\./, "");
}
link.on("values", (msg) => values.update(msg.sid, msg.values));

link.on("sessions", (msg) => {
  sessions = msg.list;
  renderLinks($("links"), sessions, tcp, (sid) => link.send({ type: "serial_close", sid }));
  values.setSessions(sessions);
  const live = sessions.filter((s) => s.connected);
  $("device").textContent = live.length ? live.map((s) => s.label).join(", ") : "No device";
  fillSelect($("term-filter-sid"), [["", "All links"], ...sessions.map((s) => [s.sid, s.label])]);
  const before = $("send-sid").value;
  fillSelect($("send-sid"), live.map((s) => [s.sid, s.label]));
  if ($("send-sid").value !== before) suggestRaw();
});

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
