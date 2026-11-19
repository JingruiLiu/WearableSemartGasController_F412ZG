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
      if (s.t.length && ts.length && ts[0] < s.t[s.t.length - 1]) {
        // Older samples arriving after newer ones: when a page connects, its history and the
        // first live batch can cross on the way. Merge them into time order: plots, and the
        // binary searches below, need time to only move forward.
        const pairs = s.t.map((t, i) => [t, s.v[i]]);
        for (let i = 0; i < ts.length; i++) pairs.push([ts[i], vs[i]]);
        pairs.sort((a, b) => a[0] - b[0]);
        s.t = pairs.map((p) => p[0]);
        s.v = pairs.map((p) => p[1]);
      } else {
        for (let i = 0; i < ts.length; i++) { s.t.push(ts[i]); s.v.push(vs[i]); }
      }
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

  // A link was forgotten: drop its samples, so a device that later uses the same link starts clean.
  forget(sid) {
    for (const k of [...this.series.keys()]) if (k.startsWith(`${sid}|`)) this.series.delete(k);
    this.version++;
  }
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
