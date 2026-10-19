// Sample store: every channel's recent samples, as two parallel arrays (time ms, value).
// Plots and tiles read from here; only the server's "samples" messages write to it.

const MAX_POINTS = 100_000;   // per channel; same cap as the server (500 Hz = 200 s)

export class Store {
  constructor() {
    this.series = new Map();   // "sid|id" -> { t: [], v: [] }
    this.version = 0;          // bumped on every change, so the render loop knows to redraw
  }

  static key(sid, id) { return `${sid}|${id}`; }

  add(sid, data) {
    for (const [id, [ts, vs]] of Object.entries(data)) {
      const k = Store.key(sid, id);
      let s = this.series.get(k);
      if (!s) this.series.set(k, (s = { t: [], v: [] }));
      for (let i = 0; i < ts.length; i++) { s.t.push(ts[i]); s.v.push(vs[i]); }
      // Trim in chunks rather than every sample: shifting a 100k array is not free.
      if (s.t.length > MAX_POINTS * 1.2) {
        const drop = s.t.length - MAX_POINTS;
        s.t.splice(0, drop);
        s.v.splice(0, drop);
      }
    }
    this.version++;
  }

  get(sid, id) { return this.series.get(Store.key(sid, id)); }

  latest(sid, id) {
    const s = this.get(sid, id);
    return s && s.t.length ? { t: s.t[s.t.length - 1], v: s.v[s.v.length - 1] } : null;
  }

  clear() { this.series.clear(); this.version++; }
}

// Index of the first sample with t >= x (binary search; times are sorted).
export function lowerBound(arr, x) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo;
}
