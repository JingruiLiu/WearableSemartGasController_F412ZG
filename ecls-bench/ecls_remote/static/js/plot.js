// One live plot: a measured channel (plus any others its group puts on the same axis),
// optionally with its target drawn as a dashed step line.
// One y axis per plot, always: two different quantities get two plots, never two axes.
//
// Each frame the plot takes only the samples inside the visible time window (binary search),
// and if there are more than ~2 per pixel it keeps the min and max of each pixel column.
// That keeps every spike visible while drawing at most a few thousand points, which is
// what lets a 10-minute window at 500 Hz stay smooth.

import uPlot from "../vendor/uplot/uPlot.esm.js";
import { lowerBound } from "./store.js";

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// Keep the min and max of each of `buckets` equal time slices (in time order).
function decimate(t, v, i0, i1, x0, x1, buckets) {
  const n = i1 - i0;
  if (n <= buckets * 2) return [t.slice(i0, i1), v.slice(i0, i1)];
  const ot = [], ov = [];
  const width = (x1 - x0) / buckets;
  let i = i0;
  for (let b = 0; b < buckets && i < i1; b++) {
    const end = x0 + (b + 1) * width;
    let lo = i, hi = i;
    for (; i < i1 && t[i] < end; i++) {
      if (v[i] < v[lo]) lo = i;
      if (v[i] > v[hi]) hi = i;
    }
    if (i === lo && i === hi) continue;          // empty bucket
    const [a, c] = lo <= hi ? [lo, hi] : [hi, lo];
    ot.push(t[a]); ov.push(v[a]);
    if (c !== a) { ot.push(t[c]); ov.push(v[c]); }
  }
  return [ot, ov];
}

// Merge sorted (t, v) series onto one shared x array, null where a series has no sample.
function join(list) {
  if (list.length === 1) return [list[0][0], list[0][1]];
  const x = [], ys = list.map(() => []), pos = list.map(() => 0);
  for (;;) {
    let t = Infinity;
    list.forEach(([ts], k) => { if (pos[k] < ts.length && ts[pos[k]] < t) t = ts[pos[k]]; });
    if (t === Infinity) break;
    x.push(t);
    list.forEach(([ts, vs], k) => { ys[k].push(pos[k] < ts.length && ts[pos[k]] === t ? vs[pos[k]++] : null); });
  }
  return [x, ...ys];
}

// Hover readout for one series: series are thinned separately and then merged, so at the
// hovered x a series may have no sample (null). Show its nearest sample instead of a blank.
function nearestValue(u, v, sidx, idx) {
  if (v !== null && v !== undefined) return fmtValue(v);
  if (idx === null || idx === undefined) return "–";
  const ys = u.data[sidx];
  for (let d = 1; d < 200; d++) {
    if (ys[idx - d] != null) return fmtValue(ys[idx - d]);
    if (ys[idx + d] != null) return fmtValue(ys[idx + d]);
  }
  return "–";
}

function fmtValue(v) {
  return Math.abs(v) >= 10000 || Number.isInteger(v) ? v.toFixed(0) : String(Number(v.toPrecision(5)));
}

// Markers: a dashed vertical line with a short label at the top. Notes (amber, "N1") and
// control changes (blue, "tSweep → 3"), so a plot shows what happened when.
// marks: [{ t, label, color }]
function drawMarks(u, marks, origin) {
  if (!marks.length) return;
  const { ctx, bbox } = u;
  const dpr = devicePixelRatio;
  ctx.save();
  ctx.lineWidth = dpr;
  ctx.setLineDash([4 * dpr, 3 * dpr]);
  ctx.font = `500 ${10 * dpr}px ${css("--font")}`;
  let lastLabelX = -Infinity, row = 0;
  for (const m of marks) {
    const x = u.valToPos((m.t - origin) / 1000, "x", true);
    if (x < bbox.left || x > bbox.left + bbox.width) continue;
    ctx.strokeStyle = ctx.fillStyle = m.color;
    ctx.beginPath();
    ctx.moveTo(x, bbox.top);
    ctx.lineTo(x, bbox.top + bbox.height);
    ctx.stroke();
    row = x - lastLabelX < 90 * dpr ? (row + 1) % 3 : 0;      // stagger labels that would overlap
    ctx.fillText(m.label, x + 3 * dpr, bbox.top + (10 + row * 11) * dpr);
    lastLabelX = x;
  }
  ctx.restore();
}

function pad(n, w = 2) { return String(n).padStart(w, "0"); }

function clockText(sec, withMs) {
  const d = new Date(sec * 1000);
  const hms = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return withMs ? `${hms}.${pad(d.getMilliseconds(), 3)}` : hms;
}

// Tick labels for the shared x axis. In "since connect" mode x is seconds since connect;
// in clock mode x is epoch seconds on uPlot's time scale (plain-number ticks lose precision
// at ~1.8e9 s), which places ticks on whole clock seconds/minutes.
function xTicks(view) {
  return (u, splits) => {
    const span = (u.scales.x.max - u.scales.x.min) || 1;
    if (view.axis === "clock") {
      const whole = splits.every((s) => Math.abs(s - Math.round(s)) < 1e-6);
      return splits.map((s) => clockText(s, span < 10 && !whole));
    }
    const dec = span < 1 ? 3 : span < 10 ? 2 : span < 60 ? 1 : 0;
    return splits.map((s) => s.toFixed(dec));
  };
}

export class Plot {
  // group: { key, sid, measured, target, extra }; colors: one per measured + extra channel;
  // view: shared window/axis/pause state.
  constructor(container, group, colors, store, view) {
    this.group = group;
    this.store = store;
    this.view = view;
    this.colors = colors;
    this.lines = [group.measured, ...(group.extra || [])];

    this.el = document.createElement("div");
    this.el.className = "plot";
    this.el.innerHTML = '<div class="plot-head"><span class="swatch"></span><span class="title"></span>' +
      '<span class="plot-unit"></span></div><div class="plot-body"></div>';
    this.el.querySelector(".swatch").style.background = colors[0];
    this.el.querySelector(".title").textContent = group.title || group.measured.label;
    this.el.querySelector(".plot-unit").textContent = group.measured.unit || "";
    container.appendChild(this.el);
    this.body = this.el.querySelector(".plot-body");
    this.u = null;          // created on the first fit() with a real size, see fit()
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(this.body);
  }

  build(width, height) {
    const g = this.group, view = this.view;
    const ink = css("--muted"), grid = css("--grid");
    const clock = view.axis === "clock";
    const series = [{
      label: clock ? "Time" : "Time (s)",
      value: (u, v) => (v === null || v === undefined ? "–" : clock ? clockText(v, true) : v.toFixed(3)),
    }, ...this.lines.map((ch, i) => ({
      label: ch.label, stroke: this.colors[i], width: 2, spanGaps: true, value: nearestValue,
      // Zoomed in far enough to tell samples apart: draw each one as a dot, so it is clear the
      // line only joins measured points.
      points: { show: (u, si, i0, i1) => i1 - i0 < u.bbox.width / devicePixelRatio / 8, size: 5, fill: this.colors[i] },
    }))];
    if (g.target) {
      series.push({
        label: g.target.label, stroke: css("--target"), width: 2, dash: [8, 5], points: { show: false },
        value: nearestValue,
        spanGaps: true, paths: uPlot.paths.stepped({ align: 1 }),
      });
    }
    const axis = { stroke: ink, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid, width: 1 },
                   font: `11px ${css("--font")}` };
    const opts = {
      width, height,
      series,
      scales: {
        x: { time: clock, range: () => [(this.windowStart() - this.origin()) / 1000, (view.x1 - this.origin()) / 1000] },
        y: { range: (u, min, max) => (min === max ? [min - 1, max + 1] : uPlot.rangeNum(min, max, 0.1, true)) },
      },
      axes: [
        { ...axis, values: xTicks(view), space: 70 },
        { ...axis, size: 64 },
      ],
      // One series: the title names it, no legend. Several: the legend sits in the title row,
      // where it can never cover the data (targets are often drawn near the top).
      legend: { show: series.length > 2, live: true, mount: (self, el) => this.el.querySelector(".plot-head").appendChild(el) },
      // The hover dot sits on the nearest real sample of each line (not between samples).
      cursor: { drag: { x: true, y: false }, points: { size: 7 } },
      hooks: {
        draw: [(u) => drawMarks(u, this.marks(), this.origin())],
        // Drag across a plot to zoom all plots to that time span (this pauses the live view).
        setSelect: [(u) => {
          if (u.select.width > 4) {
            const ms = (px) => u.posToVal(px, "x") * 1000 + this.origin();
            view.zoomTo(ms(u.select.left), ms(u.select.left + u.select.width));
          }
          u.setSelect({ left: 0, width: 0, top: 0, height: 0 }, false);
        }],
      },
    };
    this.u = new uPlot(opts, series.map(() => []), this.body);
    this.u.over.addEventListener("dblclick", () => view.resetZoom());
    // Wheel / trackpad: go back (and forward) in time. This pauses the view; Live returns.
    this.u.over.addEventListener("wheel", (e) => {
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!d) return;
      e.preventDefault();
      view.scrollBy?.(d * view.windowMs / 1000);
    }, { passive: false });
    // Note mode: a click picks the moment for the note.
    this.u.over.addEventListener("click", (e) => {
      if (!view.pickTime) return;
      const t = this.u.posToVal(e.offsetX, "x") * 1000 + this.origin();
      view.pickTime(t, e.clientX, e.clientY);
    });
    this.badge = document.createElement("div");
    this.badge.className = "plot-badge";
    this.body.appendChild(this.badge);
    this.stats = document.createElement("div");        // like Synex: redraws per second, samples shown
    this.stats.className = "plot-stats";
    this.stats.title = "Redraws per second · samples in view";
    this.body.appendChild(this.stats);
    this.frames = 0;
    this.fpsT = performance.now();
  }

  // Left edge of the view. Live, it never goes back past the link's first connect: there is
  // no data before it, so a fresh link fills the plot instead of half of it.
  windowStart() {
    const v = this.view;
    const t0 = v.replay ? v.replay.start : v.t0(this.group.sid);   // replay: the recording's start
    return !v.zoom && t0 && t0 > v.x0 && t0 < v.x1 - 1000 ? t0 : v.x0;
  }

  // Notes everywhere; control changes only where they belong: a setpoint on the plot that shows
  // it (its target or channel), modes, switches and actions on every plot.
  marks() {
    const v = this.view, g = this.group;
    const ids = new Set([g.measured.id, ...(g.extra || []).map((c) => c.id), g.target && g.target.id]);
    const out = (v.notes || []).map(([t], i) => ({ t, label: `N${i + 1}`, color: css("--warn") }));
    for (const c of v.commands || []) {
      if (c.sid !== g.sid) continue;
      if (c.kind === "SP" && !ids.has(c.report) && !ids.has(c.id)) continue;
      out.push({ t: c.t, label: c.label, color: css("--accent") });
    }
    return out.sort((a, b) => a.t - b.t);
  }

  // ms that x = 0 stands for: the link's first connect, or the epoch in clock mode.
  origin() {
    return this.view.axis === "clock" ? 0 : this.view.t0(this.group.sid) ?? 0;
  }

  // A plot inside a collapsed section has no size. uPlot built at 0 px has no room for
  // axis ticks and its tick search never ends, so the chart is only created (and resized)
  // once its box is actually visible. Once built it follows its box down to that minimum
  // (smaller is clipped by .plot-body), instead of keeping an old, larger size that spills out.
  fit() {
    const w = this.body.clientWidth, h = this.body.clientHeight;
    if (!this.u) {
      if (w < 50 || h < 60) return;
      this.build(w, h);
      this.view.redraw?.();
    }
    this.u.setSize({ width: Math.max(w, 50), height: Math.max(h, 60) });
  }

  // Called by the dashboard's render loop.
  draw() {
    if (!this.u) return;
    const { x0, x1 } = this.view;
    const buckets = Math.max(50, Math.floor(this.u.bbox.width / devicePixelRatio));
    const slice = (ch) => {
      const s = this.store.get(ch.sid, ch.id);
      if (!s) return [[], []];
      // One sample before the window, so the line enters from the left edge.
      const i0 = Math.max(0, lowerBound(s.t, x0) - 1), i1 = lowerBound(s.t, x1 + 1);
      return decimate(s.t, s.v, i0, i1, x0, x1, buckets);
    };
    let points = 0;
    const count = (ch) => {
      const s = this.store.get(ch.sid, ch.id);
      if (s) points += lowerBound(s.t, x1 + 1) - lowerBound(s.t, x0);
    };
    this.lines.forEach(count);
    const parts = this.lines.map(slice);
    if (this.group.target) parts.push(slice(this.group.target));
    const data = join(parts);
    const origin = this.origin();
    data[0] = data[0].map((t) => (t - origin) / 1000);   // uPlot x is in seconds
    this.frames++;
    const now = performance.now();
    if (now - this.fpsT >= 1000) {
      this.fps = Math.round((this.frames * 1000) / (now - this.fpsT));
      this.frames = 0;
      this.fpsT = now;
    }
    this.stats.textContent = `${this.fps ?? "–"} fps · ${points.toLocaleString()} pts`;
    this.badge.textContent = this.view.badge || "";
    this.badge.hidden = !this.view.badge;
    this.u.setData(data);
  }

  destroy() {
    this.resize.disconnect();
    if (this.u) this.u.destroy();
    this.el.remove();
  }
}
