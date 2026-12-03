// Screen model (layoutmodel.js): refs, the channel panel's sections, style cycling, adding
// lines, the automatic screen and checking saved layouts.
const M = await import(process.argv[2]);
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`); };
const ok = (c, what) => { if (!c) throw new Error(what); };

// Refs: plain ids for the first device, "n:id" for the others.
eq(M.makeRef(0, "egco2"), "egco2", "ref dev 0");
eq(M.makeRef(1, "egco2"), "1:egco2", "ref dev 1");
eq(M.parseRef("1:egco2"), [1, "egco2"], "parse dev 1");
eq(M.parseRef("egco2"), [0, "egco2"], "parse dev 0");

const C = (id, label, extra = {}) => ({ sid: "serial:/dev/x", id, label, unit: "", kind: "CH", role: "main", hint: "", ...extra });
const chans = [
  C("current_flow", "Sweep flow", { unit: "LPM", min: 0, max: 20, topic: "Sweep flow" }),
  C("flow_setpoint", "Sweep setpoint", { unit: "LPM", min: 0, max: 20, kind: "SP", topic: "Sweep flow" }),
  C("egco2", "EGCO2", { unit: "mmHg", min: 0, max: 80, topic: "CO2" }),
  C("temp", "Temp", { unit: "°C" }),
  C("flow_p", "Flow P", { role: "diag" }),
  C("other", "Other dev", { sid: "tcp" }),
];
const cat = M.buildCatalog([{ sid: "serial:/dev/x", name: "Lab" }, { sid: "tcp", name: "Bench" }], chans,
  [{ sid: "serial:/dev/x", id: "TEGCO2", label: "tEGCO2", kind: "SP" }]);
ok(cat.channels.has("egco2") && cat.channels.has("1:other") && cat.controls.has("TEGCO2"), "catalog refs");
eq(cat.refOf("tcp", "other"), "1:other", "refOf");

// Sections: config topics in order, then Values / Diagnostics, then controls; diagnostics closed.
eq(M.topics(cat).map((t) => [t.device, t.name, t.refs.length, t.closed]),
   [[0, "Sweep flow", 2, false], [0, "CO2", 1, false], [0, "Values", 1, false], [0, "Diagnostics", 1, true],
    [0, "Controls", 1, false], [1, "Values", 1, false]], "topics");

// Double-click order: plot -> tile -> gauge -> plot, for any channel (gauges scale themselves).
eq(M.nextStyle({ show: "plot", lines: ["egco2"] }, cat), "tile", "plot->tile");
eq(M.nextStyle({ show: "tile", lines: ["egco2"] }, cat), "gauge", "tile->gauge");
eq(M.nextStyle({ show: "gauge", lines: ["egco2"] }, cat), "plot", "gauge->plot");
eq(M.nextStyle({ show: "tile", lines: ["temp"] }, cat), "gauge", "no range: still a gauge (automatic scale)");

// New widgets: measurement -> plot, setpoint -> tile, control -> control.
eq(M.newWidget("egco2", cat).show, "plot", "new plot");
eq(M.newWidget("flow_setpoint", cat).show, "tile", "new tile for a setpoint");
eq(M.newWidget("TEGCO2", cat), { show: "control", control: "TEGCO2", w: 3, h: 4 }, "new control");

// Adding lines: same unit only; a setpoint becomes the target.
const plot = { show: "plot", lines: ["current_flow"] };
ok(!M.canAddLine(plot, "egco2", cat).ok, "different unit refused");
ok(/graph tab/.test(M.canAddLine(plot, "egco2", cat).reason), "reason names graph tabs");
ok(!M.canAddLine(plot, "current_flow", cat).ok, "already there");
ok(M.canAddLine(plot, "flow_setpoint", cat).ok, "same unit ok");
eq(M.addLine(plot, "flow_setpoint", cat), { show: "plot", lines: ["current_flow"], target: "flow_setpoint" }, "setpoint -> target");
eq(M.addLine({ show: "tile", lines: ["egco2"] }, "egco2", cat).show, "plot", "adding makes it a plot");

// Removing lines and switching roles.
eq(M.removeLine({ show: "plot", lines: ["a", "b"], target: "t" }, "a"), { show: "plot", lines: ["b"], target: "t" }, "remove line");
eq(M.removeLine({ show: "plot", lines: ["a"], target: "t" }, "a"), { show: "plot", lines: ["t"] }, "target takes over");
eq(M.removeLine({ show: "plot", lines: ["a"] }, "a"), null, "last line: widget goes");
eq(M.setRole({ show: "plot", lines: ["a", "b"] }, "b", "target"), { show: "plot", lines: ["a"], target: "b" }, "line -> target");
eq(M.setRole({ show: "plot", lines: ["a"], target: "b" }, "b", "line"), { show: "plot", lines: ["a", "b"] }, "target -> line");
eq(M.setRole({ show: "plot", lines: ["a"] }, "a", "target"), { show: "plot", lines: ["a"] }, "only line can't be the target");

// Automatic screen: Main = control left, the loop as a plot with its target, a gauge; Control = PID plot.
const meas = cat.channels.get("current_flow"), sp = cat.channels.get("flow_setpoint"), eg = cat.channels.get("egco2");
const groups = {
  main: [{ measured: meas, target: sp, extra: [], plot: true, tile: true, gauge: false },
         { measured: eg, target: null, extra: [], plot: false, tile: true, gauge: true }],
  diag: [{ measured: cat.channels.get("flow_p"), target: null, extra: [cat.channels.get("temp")], plot: true, tile: true, gauge: false, title: "PID" }],
};
const auto = M.autoLayout(groups, [{ sid: "serial:/dev/x", id: "TEGCO2", kind: "SP", role: "main" }], cat, 60);
eq(auto.workspaces.map((w) => [w.id, w.kind]), [["main", "dash"], ["diag", "dash"]], "auto tabs");
const main = Object.values(auto.workspaces[0].items);
eq(main.map((e) => e.show).sort(), ["control", "gauge", "plot"], "auto main widgets");
eq(main.find((e) => e.show === "plot").target, "flow_setpoint", "auto plot target");
eq(main.find((e) => e.show === "control").x, 0, "controls on the left");
eq(Object.values(auto.workspaces[1].items)[0].title, "PID", "diag plot keeps its title");
ok(main.every((e) => e.x + e.w <= M.COLS), "fits 12 columns");
// Rows fill the whole width (the screen fills across, not down).
const rowsOf = (items) => Object.values(items).reduce((m, e) => ((m[e.y] = (m[e.y] || 0) + e.w), m), {});
ok(Object.values(rowsOf(auto.workspaces[0].items)).every((w) => w === M.COLS), "every row is full width");
const many = M.autoLayout({ main: [1, 2, 3].map(() => ({ measured: meas, target: null, extra: [], plot: true, tile: true, gauge: false })), diag: [] }, [], cat, 30);
eq(Object.values(many.workspaces[0].items).map((e) => [e.x, e.w]), [[0, 6], [6, 6], [0, 12]], "plots two per row, last one stretched");
// A gauge works with the widget's own range too.
// Widget scales: automatic by default, the device's range or a fixed one on request.
const egco2 = cat.channels.get("egco2"), temp = cat.channels.get("temp");
eq(M.widgetScale({ lines: ["egco2"] }, egco2), { mode: "auto" }, "default: automatic");
eq(M.widgetScale({ range: "device" }, egco2), { mode: "device", lo: 0, hi: 80 }, "device range");
eq(M.widgetScale({ range: "device" }, temp), { mode: "auto" }, "no device range: automatic");
eq(M.widgetScale({ range: [10, 20] }, egco2), { mode: "fixed", lo: 10, hi: 20 }, "fixed");
eq(M.autoScale([-3.1, -2.6], null), [-3.3, -2.4], "automatic scale around negative values");
eq(M.autoScale([-3.0, -2.8], [-3.3, -2.4]), [-3.3, -2.4], "kept while the values stay inside");
eq(M.autoScale([5, 6], [-3.3, -2.4]), [4, 7], "redone when they leave it");
eq(M.autoScale([], [1, 2]), [1, 2], "no values: unchanged");
eq(M.niceRange([24.1, 25.6]), [23, 26], "nice range around the values");
eq(M.niceRange([]), [0, 100], "no values: 0-100");

// Checking layouts: format 1 (old) is not used; junk widgets are dropped; graph tabs kept.
eq(M.normalize({ v: 2, workspaces: [{ id: "a", name: "A", items: {} }] }), null, "old format ignored");
// Widget ids repeated on two tabs (older automatic layouts): renamed, so they are unique.
const dup = M.normalize({ v: 3, workspaces: [
  { id: "m", name: "M", kind: "dash", items: { c1: { show: "control", control: "A" }, t2: { show: "tile", lines: ["x"] } } },
  { id: "c", name: "C", kind: "dash", items: { c1: { show: "control", control: "B" }, t3: { show: "tile", lines: ["y"] } } }] });
const allIds = dup.workspaces.flatMap((w) => Object.keys(w.items));
eq(new Set(allIds).size, allIds.length, "widget ids unique across tabs");
eq(dup.workspaces[0].items.c1.control, "A", "the first keeps its id");
eq(Object.values(dup.workspaces[1].items).map((e) => e.control || e.lines[0]), ["B", "y"], "the repeated one renamed, not lost");

// Layouts saved by the old Line/Target settings bug: duplicate lines, the target also a line.
const fixed = M.normalize({ v: 3, workspaces: [{ id: "m", name: "M", kind: "dash", items: {
  p1: { show: "plot", lines: ["egco2", "tegco2", "tegco2"], target: "tegco2", x: 0, y: 0, w: 6, h: 4 },
  p2: { show: "plot", lines: ["tegco2"], target: "tegco2" } } }] });
eq(fixed.workspaces[0].items.p1.lines, ["egco2"], "duplicate lines and the target removed from lines");
eq(fixed.workspaces[0].items.p1.target, "tegco2", "target kept");
eq([fixed.workspaces[0].items.p2.lines, fixed.workspaces[0].items.p2.target], [["tegco2"], undefined], "only the target: it becomes the line");
const n = M.normalize({ v: 3, active: "nope", workspaces: [
  { id: "a", name: "A", items: { ok: { show: "plot", lines: ["x"] }, bad: { show: "pie", lines: ["x"] }, empty: { show: "tile", lines: [] } } },
  { id: "g", name: "G", kind: "graph", lines: ["x", 3] }] });
eq(Object.keys(n.workspaces[0].items), ["ok"], "junk widgets dropped");
eq(n.workspaces[1], { id: "g", name: "G", kind: "graph", lines: ["x"] }, "graph tab");
eq(n.active, "a", "unknown active -> first tab");
eq([...M.refsOn({ kind: "dash", items: { p: { show: "plot", lines: ["a"], target: "t" }, c: { show: "control", control: "C" } } })].sort(),
   ["C", "a", "t"], "refs on a tab");
eq(M.freshId({ workspaces: [{ id: "w1", items: { w2: {} } }] }, "w"), "w3", "fresh id");
// Suggested spaces: standard sizes, kept inside 12 columns, shrunk to what's free.
eq(M.suggestSpot({ x: 10, y: 4 }, () => true), { x: 6, y: 4, w: 6, h: 6 }, "spot moved in");
eq(M.suggestSpot({ x: 0, y: 0 }, (x, y, w) => w <= 3), { x: 0, y: 0, w: 3, h: 6 }, "spot shrinks to fit");
eq(M.suggestSpot({ x: 2, y: 1 }, () => false), { x: 2, y: 1, w: 6, h: 6 }, "nothing free: plot size");
// Colours drawn together are all different (unless set on purpose).
eq(M.distinctColors([{ ref: "a" }, { ref: "b" }, { ref: "c" }], () => "red", ["red", "blue", "green"]), ["red", "blue", "green"], "distinct");
eq(M.distinctColors([{ ref: "a" }, { ref: "b" }], () => "red", ["red", "blue"], { b: "red" }), ["red", "red"], "override kept");
// The shipped startup screen (ecls_remote/screens/) survives normalize() unchanged: nothing dropped.
{
  const fs = await import("node:fs");
  const file = new URL("../../ecls_remote/screens/ecls-wearable.json", import.meta.url);
  const screen = JSON.parse(fs.readFileSync(file, "utf8"));
  const n = M.normalize(screen.layout);
  eq(n.workspaces.map((w) => [w.name, Object.keys(w.items).length]),
     [["WSR#1 In-Vitro LabView", 14], ["Control", 3], ["Tab 3", 6]], "startup screen tabs");
  for (const [i, w] of screen.layout.workspaces.entries())
    for (const [iid, e] of Object.entries(w.items)) {
      const m = n.workspaces[i].items[iid];
      eq([m.x, m.y, m.w, m.h, m.show], [e.x, e.y, e.w, e.h, e.show], `startup ${iid}`);
    }
}
console.log("ok");
