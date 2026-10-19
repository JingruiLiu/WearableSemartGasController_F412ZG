// Turns a flat channel list into what the screen shows: one group per measured quantity,
// with its target (setpoint) attached, and diagnostics kept apart.
//
// Without a descriptor (M2) we can only guess from names, so these rules are heuristics:
//   target:      "Flow Setpoint", "Target CO2", "CO2 SP", or a t-prefix like tEGCO2 / tSweep
//   its partner: the channel with the same name once that marker is removed, ignoring
//                words like "current" / "measured" ("Current Flow" <-> "Flow Setpoint").
//                tSweep also matches "Sweep Flow Rate" (same first word).
//   diagnostic:  PID terms (flow_P, sweep_I, pidFlow), PWM, raw ADC, offsets
// When a device sends a descriptor, its CH/SP/GRP records replace all of this.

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

// channels: [{ sid, id, label, source, ... }] in arrival order.
// Returns { main: [group], diag: [group] }; group = { key, sid, measured, target }.
export function groupChannels(channels) {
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
    const g = { key: `${ch.sid}|${ch.id}`, sid: ch.sid, measured: ch, target: partner.get(ch) || null };
    (DIAG.test(ch.label) || DIAG.test(ch.id) ? diag : main).push(g);
  }
  // A target with no partner still gets shown, as its own group.
  for (const { ch } of targets) {
    if (!used.has(ch)) main.push({ key: `${ch.sid}|${ch.id}`, sid: ch.sid, measured: ch, target: null });
  }
  // Control loops (a measured value with a target) first, like Synex; otherwise arrival order.
  const loops = main.filter((g) => g.target);
  return { main: [...loops, ...main.filter((g) => !g.target)], diag };
}
