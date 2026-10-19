// Turns a flat channel list into what the screen shows: one group per measured quantity,
// with its target (setpoint) attached, and diagnostics kept apart.
//
// Without a descriptor (M2) we can only guess from names, so these rules are heuristics:
//   target:      "Flow Setpoint", "Target CO2", "CO2 SP", or a t-prefix like tEGCO2 / tSweep
//   its partner: the channel with the same name once that marker is removed, ignoring
//                words like "current" / "measured" ("Current Flow" <-> "Flow Setpoint").
//                tSweep also matches "Sweep Flow Rate" (same first word).
//   diagnostic:  PID terms (flow_P, sweep_I, pidFlow), PWM, raw ADC, offsets
// When a device sends a descriptor, its CH/SP/GRP records replace all of this
// (fromDescriptor below); only channels it doesn't mention still go through the guesses.
//
// A group is { key, sid, measured, target, extra: [more channels on the same axis],
//              plot: show a plot?, tile: show a tile?, gauge: show a dial gauge? }.

const TARGET_WORDS = /\b(set ?point|setpoint|target|sp)\b/i;
const FILLER_WORDS = /\b(current|measured|actual|meas|value|reading)\b/gi;
const DIAG = /(^pid|_[pide]$|pwm|\badc\d*\b|offset|\braw\b)/i;

function words(label) {
  return label.replace(/[_\-]+/g, " ").replace(FILLER_WORDS, " ").toLowerCase().split(/\s+/).filter(Boolean);
}

function targetBase(label) {
  if (TARGET_WORDS.test(label)) return words(label.replace(TARGET_WORDS, " "));
  const m = /^t([A-Z].*)$/.exec(label.trim());          // tEGCO2, tSweep
  return m ? words(m[1]) : null;
}

function group(ch, target = null, extra = [], plot = true) {
  return { key: `${ch.sid}|${ch.id}`, sid: ch.sid, measured: ch, target, extra, plot, tile: true, gauge: false };
}

// hint "gauge" gets a dial instead of a plot, but only with a real range to draw the scale.
function wantsGauge(c) {
  return c.hint === "gauge" && Number.isFinite(c.min) && Number.isFinite(c.max) && c.max > c.min;
}

// What the device declared. GRP: one plot per group; a CH + SP pair is a value with its target.
function fromDescriptor(sid, desc, channels) {
  const byId = new Map(channels.map((c) => [c.id, c]));
  const main = [], diag = [];
  const placed = new Set();
  for (const grp of desc.groups) {
    const chs = grp.ids.map((id) => byId.get(id)).filter(Boolean);
    const measured = chs.filter((c) => c.kind === "CH");
    const target = chs.find((c) => c.kind === "SP") || null;
    if (!measured.length) continue;
    const g = group(measured[0], target, measured.slice(1));
    g.title = grp.name;
    (measured[0].role === "diag" ? diag : main).push(g);
    chs.forEach((c) => placed.add(c.id));
  }
  for (const c of channels) {
    if (placed.has(c.id) || c.hint === "hidden") continue;
    if (c.kind === "CH") {
      const g = group(c, null, [], c.hint !== "tile" && !wantsGauge(c));
      g.gauge = wantsGauge(c);
      (c.role === "diag" ? diag : main).push(g);
    } else if (c.kind === "SP") {
      // A setpoint on its own is a tile (its control arrives in M5); tuning goes with diagnostics.
      (c.role === "tuning" ? diag : main).push(group(c, null, [], false));
    }
  }
  return { main, diag };
}

// channels: [{ sid, id, label, source, kind?, role?, ... }] in arrival order;
// descriptors: Map sid -> descriptor (only sessions that have a verified one).
// Returns { main: [group], diag: [group] }.
export function groupChannels(channels, descriptors = new Map()) {
  const main = [], diag = [];
  for (const [sid, desc] of descriptors) {
    const r = fromDescriptor(sid, desc, channels.filter((c) => c.sid === sid && c.source === "D"));
    main.push(...r.main); diag.push(...r.diag);
  }
  const guessed = guess(channels.filter((c) => !(descriptors.has(c.sid) && c.source === "D")));
  return { main: [...main, ...guessed.main], diag: [...diag, ...guessed.diag] };
}

function guess(channels) {
  const targets = [], others = [];
  for (const ch of channels) {
    const base = targetBase(ch.label);
    (base ? targets : others).push({ ch, base });
  }

  const partner = new Map();     // measured key -> target channel
  const used = new Set();
  for (const pass of ["exact", "prefix"]) {
    for (const t of targets) {
      if (used.has(t.ch)) continue;
      const want = t.base.join(" ");
      const match = others.find(({ ch }) => {
        if (ch.sid !== t.ch.sid || partner.has(ch)) return false;
        const w = words(ch.label);
        return pass === "exact" ? w.join(" ") === want : w.length > t.base.length && w.slice(0, t.base.length).join(" ") === want;
      });
      if (match) { partner.set(match.ch, t.ch); used.add(t.ch); }
    }
  }

  const main = [], diag = [];
  for (const { ch } of others) {
    (DIAG.test(ch.label) || DIAG.test(ch.id) ? diag : main).push(group(ch, partner.get(ch) || null));
  }
  // A target with no partner still gets shown, as its own group.
  for (const { ch } of targets) {
    if (!used.has(ch)) main.push(group(ch));
  }
  // Control loops (a measured value with a target) first, like Synex; otherwise arrival order.
  const loops = main.filter((g) => g.target);
  return { main: [...loops, ...main.filter((g) => !g.target)], diag };
}
