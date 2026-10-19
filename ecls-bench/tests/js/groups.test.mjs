// Channel grouping (groups.js): name heuristics and descriptor groups.
const { groupChannels } = await import(process.argv[2]);
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`); };
const mk = (sid, labels) => labels.map((l) => ({ sid, id: l.toLowerCase().replace(/\W+/g, "_"), label: l }));
const show = (g) => `${g.title || g.measured.label}${g.target ? " <- " + g.target.label : ""}${g.plot ? "" : g.gauge ? " (gauge)" : " (tile)"}`;

let r = groupChannels(mk("s", ["Current temperature", "Gas", "Current Flow", "Flow Setpoint", "flow_P", "PWMout", "ADC1 Reading"]));
eq(r.main.map(show), ["Current Flow <- Flow Setpoint", "Current temperature", "Gas"], "lab main");
eq(r.diag.map(show), ["flow_P", "PWMout", "ADC1 Reading"], "lab diag");

r = groupChannels(mk("s", ["tEGCO2", "EGCO2", "tSweep", "Sweep Flow Rate", "QWE"]));
eq(r.main.map(show), ["EGCO2 <- tEGCO2", "Sweep Flow Rate <- tSweep", "QWE"], "synex names");

const D = (id, kind, label, extra = {}) => ({ sid: "tcp", id, kind, label, source: "D", role: "main", hint: "", ...extra });
const chans = [D("EGCO2", "CH", "EGCO2"), D("TEGCO2", "SP", "tEGCO2"), D("FLOW", "CH", "Flow Rate", { hint: "gauge", min: 0, max: 8 }),
  D("NORANGE", "CH", "No range", { hint: "gauge" }), D("TEMP", "CH", "Temp", { hint: "tile" }), D("HID", "CH", "Hidden", { hint: "hidden" }),
  D("SW_P", "CH", "sweep P", { role: "diag" }), D("KP", "SP", "Kp", { role: "tuning" }), { sid: "tcp", id: "EXTRA", label: "EXTRA", source: "T" }];
r = groupChannels(chans, new Map([["tcp", { groups: [{ name: "CO2", ids: ["EGCO2", "TEGCO2"] }] }]]));
eq(r.main.map(show), ["CO2 <- tEGCO2", "Flow Rate (gauge)", "No range", "Temp (tile)", "EXTRA"], "descriptor main");
eq(r.diag.map(show), ["sweep P", "Kp (tile)"], "descriptor diag");
console.log("ok");
