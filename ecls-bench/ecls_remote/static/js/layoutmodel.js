// The screen model (layout format 3), with no browser or GridStack in it so it can be tested
// on its own (tests/js/layoutmodel.test.mjs).
//
// A layout is what a device's screen looks like, saved per device on the PC (layouts/) and,
// for a device config, also as the config file's "screen" section (docs/CONFIG.md):
//
//   { v: 3, active: "<workspace id>", workspaces: [
//       { id, name, kind: "dash", items: { <widget id>: WIDGET } },      a grid of widgets
//       { id, name, kind: "graph", lines: [REF, ...], colors?: {REF: colour} } ] }   a graph tab
//
//   WIDGET = { show: "plot" | "tile" | "gauge", lines: [REF, ...], target?: REF, title?,
//              colors?: { REF: colour }, x, y, w, h }
//          | { show: "control", control: REF, x, y, w, h }
//
// A REF names a channel (or a control) by its id: "egco2". With two devices on one screen the
// second one's are "1:egco2" (device index, in the screen key's order). Ids, not checksums or
// ports, so editing a config's names or units, or plugging into another COM port, keeps the screen.

export const COLS = 12;
export const ROW_PX = 40;   // one grid row. Coarse on purpose: widgets line up, sizes come in steps.
export const VERSION = 3;   // 3: rows of 40 px (format 2 had 10 px rows and isn't read any more)
export const STYLES = ["plot", "tile", "gauge"];
export const STYLE_NAMES = { plot: "Plot", tile: "Value tile", gauge: "Gauge", control: "Control" };
// Default size per widget type, in grid columns (of 12) and rows. Heights are multiples of 3 so
// two tiles stack to exactly one plot's height.
export const SIZES = { plot: [6, 6], tile: [3, 3], gauge: [3, 6], control: [3, 4] };
export const MIN = { plot: [3, 3], tile: [2, 2], gauge: [2, 3], control: [2, 3] };

export function makeRef(dev, id) { return dev ? `${dev}:${id}` : id; }
export function parseRef(ref) {
  const m = /^(\d+):(.+)$/.exec(ref);
  return m ? [Number(m[1]), m[2]] : [0, ref];
}

export const hasRange = (c) => !!c && Number.isFinite(c.min) && Number.isFinite(c.max) && c.max > c.min;
const unitOf = (c) => (c && c.unit) || "";

// Everything one screen can show. devices: [{ sid, name, topics? }] in key order;
// channels: [{ sid, id, label, unit, min, max, kind, role, hint, topic }]; controls: [{ sid, id, ... }].
export function buildCatalog(devices, channels, controls) {
  const index = new Map(devices.map((d, i) => [d.sid, i]));
  const ch = new Map(), ctl = new Map();
  for (const c of channels) {
    if (!index.has(c.sid)) continue;
    const ref = makeRef(index.get(c.sid), c.id);
    ch.set(ref, { ...c, ref });
  }
  for (const c of controls) {
    if (!index.has(c.sid)) continue;
    const ref = makeRef(index.get(c.sid), c.id);
    ctl.set(ref, { ...c, ref });
  }
  return { devices, channels: ch, controls: ctl, refOf: (sid, id) => (index.has(sid) ? makeRef(index.get(sid), id) : null) };
}

// The channel panel's sections: per device, the config's topics in file order; channels
// without a topic go under "Values" (or "Diagnostics" for PID terms and the like). A section
// of only diagnostics starts collapsed.
export function topics(catalog) {
  const out = [];
  catalog.devices.forEach((d, di) => {
    const byName = new Map();
    for (const c of catalog.channels.values()) {
      if (c.sid !== d.sid) continue;
      const name = c.topic || (c.role === "diag" || c.role === "tuning" ? "Diagnostics" : "Values");
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(c.ref);
    }
    for (const [name, refs] of byName) {
      const quiet = refs.every((r) => ["diag", "tuning"].includes(catalog.channels.get(r).role));
      out.push({ device: di, name, refs, closed: quiet });
    }
    const ctls = [...catalog.controls.values()].filter((c) => c.sid === d.sid).map((c) => c.ref);
    if (ctls.length) out.push({ device: di, name: "Controls", refs: ctls, controls: true, closed: false });
  });
  return out;
}

// The checked form of a saved layout or a config's screen, or null if it isn't format 2.
export function normalize(l) {
  if (!l || l.v !== VERSION || !Array.isArray(l.workspaces)) return null;
  const workspaces = [];
  for (const w of l.workspaces) {
    if (!w || typeof w.id !== "string") continue;
    if (w.kind === "graph") {
      workspaces.push({ id: w.id, name: String(w.name || "Graph"), kind: "graph",
                        lines: Array.isArray(w.lines) ? w.lines.filter((x) => typeof x === "string") : [],
                        ...(w.colors && typeof w.colors === "object" ? { colors: w.colors } : {}) });
    } else {
      const items = {};
      for (const [iid, e] of Object.entries(w.items && typeof w.items === "object" ? w.items : {})) {
        if (!e || !(STYLES.includes(e.show) || e.show === "control")) continue;
        if (e.show === "control" ? typeof e.control !== "string" : !Array.isArray(e.lines) || !e.lines.length) continue;
        items[iid] = { ...e };
      }
      workspaces.push({ id: w.id, name: String(w.name || "Workspace"), kind: "dash", items });
    }
  }
  if (!workspaces.length) return null;
  return { v: VERSION, active: workspaces.some((w) => w.id === l.active) ? l.active : workspaces[0].id, workspaces };
}

// Channel refs (and control refs) a workspace shows.
export function refsOn(ws) {
  const s = new Set();
  if (!ws) return s;
  if (ws.kind === "graph") { ws.lines.forEach((r) => s.add(r)); return s; }
  for (const e of Object.values(ws.items)) {
    if (e.show === "control") s.add(e.control);
    else { e.lines.forEach((r) => s.add(r)); if (e.target) s.add(e.target); }
  }
  return s;
}

// Double-click: plot -> tile -> gauge -> plot. A gauge needs a range to draw its scale.
export function nextStyle(entry, catalog) {
  if (entry.show === "control") return "control";
  const first = catalog.channels.get(entry.lines[0]);
  const order = STYLES.filter((s) => s !== "gauge" || hasRange(first));
  return order[(order.indexOf(entry.show) + 1) % order.length];
}

// A new widget for one channel (dropped on empty space, or "+" in the channel panel).
// Targets (setpoints) start as a value tile; measurements as a plot.
export function newWidget(ref, catalog) {
  if (catalog.controls.has(ref)) {
    const [w, h] = SIZES.control;
    return { show: "control", control: ref, w, h };
  }
  const c = catalog.channels.get(ref);
  const show = c && c.kind === "SP" ? "tile" : "plot";
  const [w, h] = SIZES[show];
  return { show, lines: [ref], w, h };
}

// Can this channel join this widget? One y axis per dashboard plot: same unit only (several
// units on one plot is what graph tabs are for).
export function canAddLine(entry, ref, catalog) {
  const c = catalog.channels.get(ref);
  if (!c) return { ok: false, reason: "That channel isn't known for this device." };
  if (entry.show === "control") return { ok: false, reason: "Drop channels on a plot, or on empty space for a new widget." };
  if (entry.lines.includes(ref) || entry.target === ref) return { ok: false, reason: `${c.label} is already there.` };
  const first = catalog.channels.get(entry.lines[0]);
  if (first && unitOf(first) !== unitOf(c)) {
    return { ok: false, reason: `${c.label} is in ${unitOf(c) || "no unit"}, this plot is in ${unitOf(first) || "no unit"}: ` +
                                "a dashboard plot keeps one axis. Put them together in a graph tab." };
  }
  return { ok: true };
}

// Add a line (a setpoint becomes the plot's dashed target if it has none). Returns the new entry.
export function addLine(entry, ref, catalog) {
  const c = catalog.channels.get(ref);
  const e = { ...entry, lines: [...entry.lines] };
  if (c && c.kind === "SP" && !e.target) e.target = ref;
  else e.lines.push(ref);
  if (e.show !== "plot") e.show = "plot";
  return e;
}

export function removeLine(entry, ref) {
  const e = { ...entry, lines: entry.lines.filter((r) => r !== ref) };
  if (e.target === ref) delete e.target;
  if (!e.lines.length && e.target) { e.lines = [e.target]; delete e.target; }
  return e.lines.length ? e : null;
}

// A line becomes the target, or the target a line.
export function setRole(entry, ref, role) {
  const e = { ...entry, lines: [...entry.lines] };
  if (role === "target") {
    if (e.lines.length === 1 && e.lines[0] === ref) return entry;     // a plot needs one line besides its target
    e.lines = e.lines.filter((r) => r !== ref);
    if (e.target) e.lines.push(e.target);
    e.target = ref;
  } else if (e.target === ref) {
    delete e.target;
    e.lines.push(ref);
  }
  return e;
}

// The automatic screen for a device without a "screen" in its config. groups: groupChannels()
// output; controls: [{ sid, id, kind, role }]; rows: visible height in grid rows.
//   Main:    controls | plots (sharing the height) + gauges under them | value tiles
//   Control: tuning controls | plots of several lines (PID terms) | compact tiles
export function autoLayout(groups, controls, catalog, rows) {
  const refOf = (ch) => catalog.refOf(ch.sid, ch.id);
  const workspaces = [];
  for (const home of ["main", "diag"]) {
    const items = {};
    let n = 0;
    const id = (p) => `${p}${++n}`;
    const ctls = controls.filter((c) => (c.role === "tuning" ? "diag" : "main") === home && catalog.refOf(c.sid, c.id));
    const plots = [], tiles = [], gauges = [];
    for (const g of home === "main" ? groups.main : groups.diag) {
      const lines = [g.measured, ...g.extra].map(refOf);
      const target = g.target ? refOf(g.target) : undefined;
      if (g.plot && (home === "main" || g.extra.length > 0)) {
        plots.push({ show: "plot", lines, ...(target ? { target } : {}), ...(g.title ? { title: g.title } : {}) });
      } else if (g.gauge) {
        gauges.push({ show: "gauge", lines: [lines[0]], ...(target ? { target } : {}) });
      } else if (g.tile) {
        lines.forEach((r, i) => tiles.push({ show: "tile", lines: [r], ...(i === 0 && target ? { target } : {}) }));
      }
    }
    if (!ctls.length && !plots.length && !tiles.length && !gauges.length) continue;
    const ctlEntries = ctls.map((c) => ({ show: "control", control: catalog.refOf(c.sid, c.id),
                                          h: c.kind === "ACTION" ? (c.params ? 6 : 3) : 4 }));
    const left = ctlEntries.length ? ctlEntries : tiles;
    const right = ctlEntries.length ? tiles : [];
    const cx = left.length ? 3 : 0, cw = COLS - cx - (right.length ? 3 : 0);
    let y = 0;
    for (const e of left) { const h = e.h || SIZES[e.show][1]; items[id(e.show[0])] = { ...e, x: 0, y, w: 3, h }; y += h; }
    y = 0;
    for (const e of right) { const h = SIZES.tile[1]; items[id("t")] = { ...e, x: COLS - 3, y, w: 3, h }; y += h; }
    const gaugeH = gauges.length ? SIZES.gauge[1] : 0;
    const twoUp = plots.length > 3;
    const plotRows = twoUp ? Math.ceil(plots.length / 2) : plots.length;
    const ph = plotRows ? Math.max(home === "main" ? 5 : 4, Math.floor((rows - gaugeH) / plotRows)) : 0;
    const pw = twoUp ? Math.floor(cw / 2) : cw;
    plots.forEach((e, i) => {
      const col = twoUp ? i % 2 : 0, row = twoUp ? Math.floor(i / 2) : i;
      items[id("p")] = { ...e, x: cx + col * pw, y: row * ph, w: twoUp && col === 1 ? cw - pw : pw, h: ph };
    });
    const gw = 3;
    const perRow = Math.max(1, Math.floor(cw / gw));
    gauges.forEach((e, i) => {
      items[id("g")] = { ...e, x: cx + (i % perRow) * gw, y: plotRows * ph + Math.floor(i / perRow) * gaugeH, w: gw, h: gaugeH };
    });
    workspaces.push({ id: home, name: home === "main" ? "Main" : "Control", kind: "dash", items });
  }
  if (!workspaces.length) workspaces.push({ id: "main", name: "Main", kind: "dash", items: {} });
  return { v: VERSION, active: workspaces[0].id, workspaces };
}

// A fresh id that isn't used yet on any workspace.
export function freshId(layout, prefix = "w") {
  const used = new Set(layout.workspaces.flatMap((w) => [w.id, ...Object.keys(w.items || {})]));
  let i = used.size + 1;
  while (used.has(`${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}

// Where a new widget fits at a clicked cell: the largest of a few standard sizes whose area is
// free (isFree(x, y, w, h) asks the grid), moved left if it would stick out. Standard sizes keep
// the screen lined up. Falls back to a plot's size at the cell (the grid then makes room).
export function suggestSpot(cell, isFree) {
  const tries = [[6, 6], [4, 6], [3, 6], [6, 3], [3, 3], [2, 3]];
  for (const [w, h] of tries) {
    const x = Math.max(0, Math.min(cell.x, COLS - w));
    for (const xx of [x, Math.max(0, x - (w - 1))]) if (isFree(xx, cell.y, w, h)) return { x: xx, y: cell.y, w, h };
  }
  const [w, h] = SIZES.plot;
  return { x: Math.max(0, Math.min(cell.x, COLS - w)), y: cell.y, w, h };
}

// Colours for lines drawn together: each its own colour (or its override), never two the same
// while unused ones are left. base(ch) is the channel's usual colour, palette the 8 to pick from.
export function distinctColors(chs, base, palette, overrides = {}) {
  const used = new Set();
  return chs.map((c) => {
    let col = overrides[c.ref] || base(c);
    if (!overrides[c.ref] && used.has(col)) col = palette.find((p) => !used.has(p)) || col;
    used.add(col);
    return col;
  });
}
