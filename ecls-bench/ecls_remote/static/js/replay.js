// Replay (M7): load a recording and play it back on the same screen it was recorded with.
//
// The recording's session.json says what was connected (descriptors, profiles, channels,
// controls) and which layout was in use, so the dashboard rebuilds exactly as it was. The
// samples go into a ReplayStore whose "latest" means "latest at the replay cursor", so tiles,
// gauges and controls show the values of that moment. Plots draw the window ending at it.

import { Store } from "./store.js";

// Index of the last sample with t <= x, or -1.
function lastAtOrBefore(t, x) {
  let lo = 0, hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid] <= x) lo = mid + 1; else hi = mid;
  }
  return lo - 1;
}

export class ReplayStore extends Store {
  constructor() {
    super();
    this.cursor = 0;
  }

  latest(sid, id) {
    const s = this.get(sid, id);
    if (!s) return null;
    const i = lastAtOrBefore(s.t, this.cursor);
    if (i < 0) return null;
    // Age it relative to the cursor, so "stale" (no update for 3 s) means the same as live.
    return { t: Date.now() - (this.cursor - s.t[i]), v: s.v[i] };
  }
}

// samples.csv: time,t_ms,t_s,link,channel,value (values are numbers, or MODE/SW text)
function parseSamples(text, store) {
  const lines = text.split("\n");
  const series = new Map();
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const f = line.replace(/\r$/, "").split(",");
    if (f.length < 6) continue;
    const key = `${f[3]}|${f[4]}`;
    let s = series.get(key);
    if (!s) series.set(key, (s = { sid: f[3], id: f[4], t: [], v: [] }));
    const raw = f.slice(5).join(",");
    const num = Number(raw);
    s.t.push(Number(f[1]));
    s.v.push(raw !== "" && Number.isFinite(num) ? num : raw);
  }
  for (const s of series.values()) store.series.set(`${s.sid}|${s.id}`, { t: s.t, v: s.v });
  store.version++;
}

// events.csv: time,t_ms,t_s,link,type,text (text is quoted by Python's csv when needed)
function parseEvents(text) {
  const out = [];
  for (const line of text.split("\n").slice(1)) {
    if (!line.trim()) continue;
    const m = /^([^,]*),(\d+),([^,]*),([^,]*),([^,]*),(.*)$/.exec(line.replace(/\r$/, ""));
    if (!m) continue;
    let txt = m[6];
    if (txt.startsWith('"') && txt.endsWith('"')) txt = txt.slice(1, -1).replace(/""/g, '"');
    out.push({ t: Number(m[2]), sid: m[4], type: m[5], text: txt });
  }
  return out;
}

export async function loadRecording(name) {
  const base = `/recordings/${encodeURIComponent(name)}/`;
  const get = async (file) => {
    const r = await fetch(base + file);
    if (!r.ok) throw new Error(`${file}: ${r.status}`);
    return r;
  };
  const info = await (await get("session.json")).json();
  const store = new ReplayStore();
  parseSamples(await (await get("samples.csv")).text(), store);
  const events = parseEvents(await (await get("events.csv")).text());
  return new Replay(info, store, events);
}

export class Replay {
  constructor(info, store, events) {
    this.info = info;
    this.store = store;
    this.events = events;
    this.notes = events.filter((e) => e.type === "note").map((e) => [e.t, e.text]);
    this.start = info.started_ms;
    let end = info.stopped_ms || info.started_ms;
    for (const s of store.series.values()) if (s.t.length) end = Math.max(end, s.t[s.t.length - 1]);
    this.end = end;
    this.speed = 1;
    this.playing = false;
    this.lastTick = null;
    this.seek(Math.min(this.end, this.start + 30_000));   // show the first 30 s to begin with
    this.onChange = () => {};
  }

  // The recording's devices as the dashboard knows sessions: same sids, so its saved layout
  // (keyed by descriptor/profile, widgets by sid) applies unchanged.
  sessions() {
    return Object.entries(this.info.devices).map(([sid, d]) => ({
      sid, label: d.link, transport: d.transport, connected: false, framed: true,
      started_at: d.started_at || this.start, channels: d.channels, descriptor: d.descriptor,
      desc_state: d.descriptor ? "ok" : "none", profile: d.profile, states: {}, stats: {},
      controls: (d.controls || []).map((c) => ({ ...c, value: this.controlValue(sid, c), pending: null })),
    }));
  }

  controlValue(sid, c) {
    const state = c.kind === "MODE" || c.kind === "SW";
    const last = this.store.latest(sid, state ? c.id : c.report || c.id);
    if (!last) return null;
    return state ? String(last.v) : last.v;     // "1" read back from the CSV as a number
  }

  seek(t) {
    this.cursor = Math.max(this.start, Math.min(this.end, t));
    this.store.cursor = this.cursor;
    this.store.version++;
    this.onChange?.();
  }

  play(on) {
    if (on && this.cursor >= this.end) this.seek(this.start);
    this.playing = on;
    this.lastTick = null;
    this.onChange?.();
  }

  tick(now) {                          // from the dashboard's render loop
    if (!this.playing) return;
    if (this.lastTick !== null) this.seek(this.cursor + (now - this.lastTick) * this.speed);
    this.lastTick = now;
    if (this.cursor >= this.end) this.play(false);
  }
}
