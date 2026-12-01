// One live plot: a measured channel (plus any others its group puts on the same axis),
// optionally with its target drawn as a dashed step line.
// Dashboard plots have one y axis: two different quantities get two plots. A graph tab
// (group.multiAxis) gives each unit its own axis instead: the first on the left, the others
// on the right, their numbers in the colour of the unit's first line.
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
  const visible = marks.map((m) => ({ ...m, x: u.valToPos((m.t - origin) / 1000, "x", true) }))
    .filter((m) => m.x >= bbox.left && m.x <= bbox.left + bbox.width);
  if (!visible.length) return;
  ctx.save();
  // 1. All the dashed lines first...
  ctx.lineWidth = dpr;
  ctx.setLineDash([4 * dpr, 3 * dpr]);
  for (const m of visible) {
    ctx.strokeStyle = m.color;
    ctx.beginPath();
    ctx.moveTo(m.x, bbox.top);
    ctx.lineTo(m.x, bbox.top + bbox.height);
    ctx.stroke();
  }
  // 2. ...then each label on a small tag beside its own line (never across a line): to the
  // right of it, or to the left near the right edge; tags that would overlap go a row lower.
  ctx.setLineDash([]);
  ctx.font = `500 ${10 * dpr}px ${css("--font")}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";                       // uPlot leaves it right-aligned after drawing the axes
  const padX = 4 * dpr, gap = 3 * dpr, h = 14 * dpr, rowsUsed = [];          // rowsUsed[r] = [[x0, x1], ...]
  const bg = css("--panel");
  for (const m of visible) {
    const w = ctx.measureText(m.label).width + 2 * padX;
    let x0 = m.x + gap;
    if (x0 + w > bbox.left + bbox.width) x0 = m.x - gap - w;
    let r = 0;
    while ((rowsUsed[r] || []).some(([a, b]) => x0 < b + gap && x0 + w > a - gap) && r < 4) r++;
    (rowsUsed[r] ||= []).push([x0, x0 + w]);
    const y = bbox.top + 2 * dpr + r * (h + 2 * dpr);
    ctx.fillStyle = bg;
    ctx.strokeStyle = m.color;
    ctx.lineWidth = dpr;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(x0, y, w, h, 3 * dpr) : ctx.rect(x0, y, w, h);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = m.color;
    ctx.fillText(m.label, x0 + padX, y + h / 2);
  }
  ctx.restore();
}

const EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a10 10 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';

function pad(n, w = 2) { return String(n).padStart(w, "0"); }

function clockText(sec, withMs) {
  const d = new Date(sec * 1000);
  const hms = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return withMs ? `${hms}.${Math.floor(d.getMilliseconds() / 100)}` : hms;      // tenths: enough for a tick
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
    // A graph tab has several units: each axis names its own, so the title doesn't.
    this.el.querySelector(".plot-unit").textContent = group.multiAxis ? "" : group.measured.unit || "";
    container.appendChild(this.el);
    this.body = this.el.querySelector(".plot-body");
    this.u = null;          // created on the first fit() with a real size, see fit()
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(this.body);
  }

  // Scale key per line: "y" for all on a dashboard plot; one per unit in a graph tab.
  scaleOf(ch) {
    if (!this.group.multiAxis) return "y";
    const i = this.units.indexOf(ch.unit || "");
    return i <= 0 ? "y" : `y${i}`;
  }

  build(width, height) {
    const g = this.group, view = this.view;
    const ink = css("--muted"), grid = css("--grid");
    const clock = view.axis === "clock";
    this.units = [...new Set(this.lines.map((ch) => ch.unit || ""))];
    const series = [{
      label: clock ? "Time" : "Time (s)",
      value: (u, v) => (v === null || v === undefined ? "–" : clock ? clockText(v, true) : v.toFixed(3)),
    }, ...this.lines.map((ch, i) => ({
      label: ch.label, stroke: this.colors[i], width: 2, spanGaps: true, value: nearestValue, scale: this.scaleOf(ch),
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
    const autoRange = (u, min, max) => (min === max ? [min - 1, max + 1] : uPlot.rangeNum(min, max, 0.1, true));
    const yRange = g.yRange ? () => [...g.yRange] : autoRange;          // fixed in the widget's settings
    const scales = {
      x: { time: clock, range: () => [(this.windowStart() - this.origin()) / 1000, (view.x1 - this.origin()) / 1000] },
      y: { range: yRange },
    };
    const axes = [{ ...axis, values: xTicks(view), space: 70 }, { ...axis, size: 64 }];
    if (g.multiAxis && this.units.length > 1) {
      // Each unit's numbers in the colour of its first line, so it's clear which axis is whose.
      const colorOfUnit = (u) => this.colors[this.lines.findIndex((ch) => (ch.unit || "") === u)];
      axes[1] = { ...axis, size: 64, stroke: colorOfUnit(this.units[0]), label: this.units[0] || undefined, labelSize: 14 };
      this.units.slice(1).forEach((u, i) => {
        scales[`y${i + 1}`] = { range: yRange };
        axes.push({ ...axis, scale: `y${i + 1}`, side: 1, size: 60, grid: { show: false }, stroke: colorOfUnit(u),
                    label: u || undefined, labelSize: 14 });
      });
    }
    const opts = {
      width, height,
      // Room above the top tick labels for the fps counter when there are axes on the right.
      ...(g.multiAxis ? { padding: [18, 8, 0, 0] } : {}),
      series,
      scales,
      axes,
      // uPlot's own legend is off: ours (below) sits in the title row, where it never covers
      // the data, and has an eye per line to hide it for now.
      legend: { show: false },
      // The hover dot sits on the nearest real sample of each line (not between samples).
      cursor: { drag: { x: true, y: false }, points: { size: 7 } },
      hooks: {
        draw: [(u) => drawMarks(u, this.marks(), this.origin())],
        setCursor: [() => this.updateLegend()],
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
    for (const i of this.hidden || []) this.u.setSeries(i + 1, { show: false });
    this.syncAxes();
    this.buildLegend(series.length > 2 && !g.noLegend);
    // Wheel / trackpad: move back and forward in time (zoomed: the zoomed span moves). With
    // Ctrl/⌘ held, or a trackpad pinch (which arrives as Ctrl+wheel): zoom around the pointer.
    this.u.over.addEventListener("wheel", (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (!e.deltaY) return;
        const at = this.u.posToVal(e.offsetX, "x") * 1000 + this.origin();
        // Gentle: proportional to how far the wheel or pinch moved, at most 10% per event.
        view.zoomBy?.(Math.min(1.1, Math.max(1 / 1.1, Math.exp(e.deltaY * 0.004))), at);
        return;
      }
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!d) return;
      e.preventDefault();
      const span = view.zoom ? view.zoom[1] - view.zoom[0] : view.windowMs;
      view.scrollBy?.(d * span / 1000);
    }, { passive: false });
    // Note mode: a click picks the moment for the note.
    this.u.over.addEventListener("click", (e) => {
      if (!view.pickTime) return;
      const t = this.u.posToVal(e.offsetX, "x") * 1000 + this.origin();
      view.pickTime(t, e.clientX, e.clientY);
    });
    this.badge = document.createElement("div");
    this.badge.className = "plot-badge";
    // Zoomed: the badge is the way out (double-click is for changing a widget's style).
    this.badge.addEventListener("click", () => { if (view.zoom) view.resetZoom(); });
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
    if (this.u.cursor.idx === null || this.u.cursor.idx === undefined) this.updateLegend();
    // At the zoom limit, dragging across the plot can't zoom in any further: don't offer it.
    const span = this.view.zoom ? this.view.zoom[1] - this.view.zoom[0] : this.view.windowMs;
    const canZoom = span > (this.view.minSpanMs || 0) + 1;
    if (this.u.cursor.drag.x !== canZoom) {
      this.u.cursor.drag.x = canZoom;
      this.u.over.classList.toggle("no-zoom", !canZoom);
      this.u.over.title = canZoom ? "" : "Zoomed in as far as it goes (− or Ctrl/⌘ + scroll to zoom out)";
    }
  }

  // The legend: one entry per line (and the target): colour, name, value (where the pointer
  // is, else the latest), and an eye that hides the line until pressed again (not saved).
  buildLegend(show) {
    this.legend?.remove();
    this.legend = null;
    if (!show) return;
    const g = this.group;
    const items = [...this.lines.map((ch, i) => ({ ch, color: this.colors[i] })), ...(g.target ? [{ ch: g.target, target: true }] : [])];
    const box = document.createElement("span");
    box.className = "plot-legend";
    this.legendVals = [];
    items.forEach((it, i) => {
      const item = document.createElement("span");
      item.className = `pl-item${this.hidden?.has(i) ? " off" : ""}`;
      const sw = document.createElement("i");
      sw.className = it.target ? "pl-target" : "swatch pl-sw";
      if (!it.target) { sw.style.background = it.color; sw.title = "Change colour"; }
      const name = document.createElement("span");
      name.textContent = it.ch.label;
      const val = document.createElement("b");
      this.legendVals.push({ el: val, ch: it.ch, si: i + 1 });
      const eye = document.createElement("button");
      eye.type = "button";
      eye.className = "pl-eye";
      const paint = () => {
        const off = this.hidden?.has(i);
        eye.innerHTML = off ? EYE_OFF : EYE;
        eye.title = off ? `Show ${it.ch.label} again` : `Hide ${it.ch.label} for now`;
        eye.setAttribute("aria-label", eye.title);
        eye.setAttribute("aria-pressed", String(!!off));
        item.classList.toggle("off", !!off);
      };
      eye.addEventListener("click", (e) => { e.stopPropagation(); this.setHidden(i, !this.hidden?.has(i)); paint(); });
      eye.addEventListener("dblclick", (e) => e.stopPropagation());     // not a style change
      paint();
      item.append(sw, name, val, eye);
      box.append(item);
    });
    this.el.querySelector(".plot-head").append(box);
    this.legend = box;
    this.updateLegend();
  }

  updateLegend() {
    if (!this.legend || !this.u) return;
    const idx = this.u.cursor.idx;
    for (const { el, ch, si } of this.legendVals) {
      let text;
      if (idx !== null && idx !== undefined) text = nearestValue(this.u, this.u.data[si]?.[idx], si, idx);
      else { const last = this.store.latest(ch.sid, ch.id); text = last ? fmtValue(last.v) : "–"; }
      if (el.textContent !== text) el.textContent = text;
    }
  }

  // Hide or show line i (0 = the first line) without rebuilding; kept across rebuilds.
  setHidden(i, hidden) {
    this.hidden = new Set(this.hidden || []);
    if (hidden) this.hidden.add(i); else this.hidden.delete(i);
    if (!this.u) return;
    this.u.setSeries(i + 1, { show: !hidden });
    this.syncAxes();
  }

  // Graph tab: an axis whose lines are all hidden goes too (an empty scale only confuses).
  syncAxes() {
    if (!this.group.multiAxis || !this.u || this.units.length < 2) return;
    this.units.forEach((u, k) => {
      const visible = this.lines.some((ch, i) => (ch.unit || "") === u && !this.hidden?.has(i));
      const axis = this.u.axes[k + 1];
      if (axis && axis.show !== visible) axis.show = visible;
    });
    this.u.redraw(false, true);
  }

  destroy() {
    this.resize.disconnect();
    if (this.u) this.u.destroy();
    this.el.remove();
  }
}
