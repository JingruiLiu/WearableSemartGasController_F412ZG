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
  // Widget ids must be unique across ALL tabs (widgets are kept by id). Older automatic layouts
  // numbered each tab from 1: a repeated id gets a new one.
  const seen = new Set(l.workspaces.flatMap((w) => (w && w.items && typeof w.items === "object" ? Object.keys(w.items) : [])));
  const used = new Set();
  const unique = (iid) => {
    if (!used.has(iid)) { used.add(iid); return iid; }
    const prefix = iid.replace(/\d+$/, "") || "w";
    let k = 1;
    while (seen.has(`${prefix}${k}`) || used.has(`${prefix}${k}`)) k++;
    used.add(`${prefix}${k}`);
    return `${prefix}${k}`;
  };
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
        const item = { ...e };
        if (item.show !== "control") {
          // Repairs layouts saved by an older settings bug: a line listed twice, or the target
          // also listed as a line (it then drew as neither).
          item.lines = [...new Set(item.lines.filter((r) => typeof r === "string" && r !== item.target))];
          if (!item.lines.length) {
            if (typeof item.target !== "string") continue;
            item.lines = [item.target];
            delete item.target;
          }
        }
        items[unique(iid)] = item;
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

// Any channel can be a gauge: its scale is automatic (from recent values) unless the widget
// says otherwise (⚙ Range: Device or Fixed).
export function canGauge() {
  return true;
}

// A widget's scale (plot y axis, gauge dial). entry.range: absent = automatic, [lo, hi] =
// manual (typed in ⚙ → Range). "device" (from older layouts) = manual with the device's range.
// Returns { mode: "auto" } or { mode: "device"|"fixed", lo, hi }.
export function widgetScale(entry, ch) {
  if (Array.isArray(entry.range) && entry.range[1] > entry.range[0]) return { mode: "fixed", lo: entry.range[0], hi: entry.range[1] };
  if (entry.range === "device" && hasRange(ch)) return { mode: "device", lo: ch.min, hi: ch.max };
  return { mode: "auto" };
}

// Automatic scale: a nice range around the recent values, kept until a value leaves it or the
// values shrink to under a fifth of it, so it doesn't jump around with every sample.
export function autoScale(values, current) {
  const v = values.filter(Number.isFinite);
  if (!v.length) return current || null;
  let lo = Infinity, hi = -Infinity;
  for (const x of v) { if (x < lo) lo = x; if (x > hi) hi = x; }
  if (current && lo >= current[0] && hi <= current[1] && (hi - lo) * 5 >= current[1] - current[0]) return current;
  const next = niceRange(v);
  return current && next[0] === current[0] && next[1] === current[1] ? current : next;
}

// A "nice" range around the values seen (for a gauge on a channel without one): rounded out
// to round numbers, with some room on both sides.
export function niceRange(values) {
  const v = values.filter(Number.isFinite);
  if (!v.length) return [0, 100];
  let lo = Infinity, hi = -Infinity;
  for (const x of v) { if (x < lo) lo = x; if (x > hi) hi = x; }
  if (lo === hi) { lo -= Math.abs(lo) * 0.5 || 1; hi += Math.abs(hi) * 0.5 || 1; }
  const pad = (hi - lo) * 0.25;
  lo = lo >= 0 && lo - pad < 0 ? 0 : lo - pad;
  hi += pad;
  const step = 10 ** Math.floor(Math.log10(hi - lo));
  const clean = (x) => Number(x.toPrecision(12));     // no 3.3000000000000003
  return [clean(Math.floor(lo / step) * step), clean(Math.ceil(hi / step) * step)];
}

// Double-click: plot -> tile -> gauge -> plot (any channel: a gauge scales itself).
export function nextStyle(entry, catalog) {
  if (entry.show === "control") return "control";
  const order = STYLES.filter((s) => s !== "gauge" || canGauge(entry, catalog));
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

// Pack widgets in rows, left to right, each row stretched to the full width (so the screen
// fills across, not down). perRow widgets per row; a row's height is its tallest widget.
function packRows(entries, perRow, h, y, items, id, prefix) {
  for (let i = 0; i < entries.length; i += perRow) {
    const row = entries.slice(i, i + perRow);
    const base = Math.floor(COLS / row.length), extra = COLS - base * row.length;
    let x = 0;
    row.forEach((e, k) => {
      const w = base + (k < extra ? 1 : 0);
      const { h: eh, ...rest } = e;
      items[id(prefix)] = { ...rest, x, y, w, h: eh || h };
      x += w;
    });
    y += Math.max(...row.map((e) => e.h || h));
  }
  return y;
}

// The automatic screen for a device without a "screen" in its config. groups: groupChannels()
// output; controls: [{ sid, id, kind, role, params }]; rows: visible height in grid rows.
// Rows across the full width: controls (4 per row), value tiles (4), plots (2), gauges (4).
//   Main:    everything measured, and the controls
//   Control: tuning controls, plots of several lines (PID terms), compact tiles
export function autoLayout(groups, controls, catalog, rows) {
  const refOf = (ch) => catalog.refOf(ch.sid, ch.id);
  const workspaces = [];
  let n = 0;                                   // one count for all tabs: a widget id is unique everywhere
  const id = (p) => `${p}${++n}`;
  for (const home of ["main", "diag"]) {
    const items = {};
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
    let y = 0;
    y = packRows(ctlEntries, 4, SIZES.control[1], y, items, id, "c");
    y = packRows(tiles, 4, SIZES.tile[1], y, items, id, "t");
    // Plots share what height is left on the screen (at least their normal size).
    const plotRows = Math.ceil(plots.length / 2);
    const left = rows - y - (gauges.length ? SIZES.gauge[1] : 0);
    const ph = plotRows ? Math.max(SIZES.plot[1], Math.floor(left / plotRows)) : 0;
    y = packRows(plots, 2, ph, y, items, id, "p");
    packRows(gauges, 4, SIZES.gauge[1], y, items, id, "g");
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
