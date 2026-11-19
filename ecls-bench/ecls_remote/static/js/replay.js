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

// One CSV line as Python's csv module writes it: fields with commas or quotes are quoted,
// quotes inside doubled.
function csvFields(line) {
  const out = [];
  let i = 0;
  while (i <= line.length) {
    if (line[i] === '"') {
      let v = "";
      i++;
      while (i < line.length) {
        if (line[i] === '"' && line[i + 1] === '"') { v += '"'; i += 2; }
        else if (line[i] === '"') { i++; break; }
        else v += line[i++];
      }
      out.push(v);
      i++;                                  // the comma after the closing quote
    } else {
      const j = line.indexOf(",", i);
      out.push(line.slice(i, j < 0 ? line.length : j));
      i = j < 0 ? line.length + 1 : j + 1;
    }
  }
  return out;
}

// events.csv: time,t_ms,t_s,link,type,text,data (data = JSON details, e.g. of a command)
function parseEvents(text) {
  const out = [];
  for (const line of text.split("\n").slice(1)) {
    if (!line.trim()) continue;
    const f = csvFields(line.replace(/\r$/, ""));
    if (f.length < 6) continue;
    let data = null;
    try { data = f[6] ? JSON.parse(f[6]) : null; } catch { data = null; }
    out.push({ t: Number(f[1]), sid: f[3], type: f[4], text: f[5], data });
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

export function commandMark(t, sid, d) {
  const to = typeof d.to === "number" ? Number(d.to.toPrecision(6)) : typeof d.to === "object" && d.to ? "" : d.to;
  return { t, sid, id: d.id, kind: d.kind, report: d.report, label: to === "" ? d.label : `${d.label} → ${to}` };
}

export class Replay {
  constructor(info, store, events) {
    this.info = info;
    this.store = store;
    this.events = events;
    this.notes = events.filter((e) => e.type === "note").map((e) => [e.t, e.text]).sort((a, b) => a[0] - b[0]);
    // Confirmed control changes, for the same plot markers as live.
    this.commands = events.filter((e) => e.type === "command" && e.data?.state === "confirmed")
      .map((e) => commandMark(e.t, e.sid, e.data));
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
      started_at: d.started_at || this.start, channels: d.channels, descriptor: d.descriptor, config: d.config || null,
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
