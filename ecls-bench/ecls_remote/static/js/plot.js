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

// Wheel or pinch step: proportional to how far it moved, at most 10% per event.
function wheelFactor(delta) { return Math.min(1.1, Math.max(1 / 1.1, Math.exp(delta * 0.003))); }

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

// One plot at a time can be "selected" (clicked). Only a selected plot takes the wheel (zoom)
// and dragging (move through time); otherwise the wheel scrolls the page as usual and nothing
// pauses by accident. A click anywhere else, or Esc, deselects it.
let selected = null;
function select(plot) {
  if (selected === plot) return;
  if (selected) selected.setSelected(false);
  selected = plot;
  if (plot) plot.setSelected(true);
}
document.addEventListener("pointerdown", (e) => {
  if (selected && !selected.el.contains(e.target)) select(null);
}, true);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") select(null); });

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
    // The header is the name only, like every widget; the unit is on the y axis and after each
    // value in the legend.
    this.el.querySelector(".plot-unit").remove();
    container.appendChild(this.el);
    this.body = this.el.querySelector(".plot-body");
    this.buildScrollbar();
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
    // Each y scale: the user's own range while they have moved or stretched it on this plot
    // (this.yOver, until "Auto Y"), else Manual from the widget's settings, else automatic.
    // The automatic (or Manual) range is kept in this.yAuto for the vertical scrollbar.
    this.yOver = this.yOver || {};
    this.yAuto = {};
    const yRange = (key) => (u, min, max) => {
      const base = g.yRange ? [...g.yRange] : autoRange(u, min, max);
      this.yAuto[key] = base;
      return this.yOver[key] ? [...this.yOver[key]] : base;
    };
    const scales = {
      x: { time: clock, range: () => [(this.windowStart() - this.origin()) / 1000, (view.x1 - this.origin()) / 1000] },
      y: { range: yRange("y") },
    };
    // The y axis always says its unit (a dashboard plot has one unit; a graph tab one axis per unit).
    const unit0 = this.units[0] || undefined;
    const axes = [{ ...axis, values: xTicks(view), space: 70 },
                  { ...axis, size: unit0 ? 52 : 64, label: unit0, labelSize: 14, labelFont: `11px ${css("--font")}` }];
    if (g.multiAxis && this.units.length > 1) {
      // Each unit's numbers in the colour of its first line, so it's clear which axis is whose.
      const colorOfUnit = (u) => this.colors[this.lines.findIndex((ch) => (ch.unit || "") === u)];
      axes[1] = { ...axis, size: 52, stroke: colorOfUnit(this.units[0]), label: this.units[0] || undefined, labelSize: 14,
                  labelFont: `11px ${css("--font")}` };
      this.units.slice(1).forEach((u, i) => {
        scales[`y${i + 1}`] = { range: yRange(`y${i + 1}`) };
        axes.push({ ...axis, scale: `y${i + 1}`, side: 1, size: 52, grid: { show: false }, stroke: colorOfUnit(u),
                    label: u || undefined, labelSize: 14, labelFont: `11px ${css("--font")}` });
      });
    }
    const opts = {
      width, height,
      // Room on the right for the vertical scrollbar; above the top tick labels for the fps
      // counter when there are axes on the right.
      padding: g.multiAxis ? [18, 16, 0, 0] : [null, 30, null, null],
      series,
      scales,
      axes,
      // uPlot's own legend is off: ours (below) sits in the title row, where it never covers
      // the data, and has an eye per line to hide it for now.
      legend: { show: false },
      // The hover dot sits on the nearest real sample of each line (not between samples).
      // No drag-to-zoom: dragging a selected plot moves through time (below).
      cursor: { drag: { x: false, y: false }, points: { size: 7 } },
      hooks: {
        draw: [(u) => drawMarks(u, this.marks(), this.origin())],
        setCursor: [() => this.updateLegend()],
      },
    };
    this.u = new uPlot(opts, series.map(() => []), this.body);
    for (const i of this.hidden || []) this.u.setSeries(i + 1, { show: false });
    this.syncAxes();
    this.buildLegend(!g.noLegend);          // every plot: name and value of each line in the title row
    // Selected (clicked) plot: the wheel (or a trackpad pinch) zooms the time scale around the
    // pointer; live, that just widens or narrows the window and stays live. A sideways trackpad
    // swipe moves through time. Not selected: the wheel is left alone, so the page scrolls.
    this.u.over.addEventListener("wheel", (e) => {
      if (selected !== this) return;
      e.preventDefault();
      if (e.shiftKey) {                                    // Shift + wheel: stretch the y scale at the pointer
        const d = e.deltaY || e.deltaX;                    // (some browsers turn Shift + wheel into sideways)
        if (d) this.zoomY(wheelFactor(d), null, 1 - e.offsetY / Math.max(1, this.u.bbox.height / devicePixelRatio));
        return;
      }
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.5) {
        const span = view.zoom ? view.zoom[1] - view.zoom[0] : view.windowMs;
        view.scrollBy?.(e.deltaX * span / Math.max(200, this.u.bbox.width / devicePixelRatio));
        return;
      }
      if (!e.deltaY) return;
      const at = this.u.posToVal(e.offsetX, "x") * 1000 + this.origin();
      view.zoomBy?.(wheelFactor(e.deltaY), at);
    }, { passive: false });
    // Click selects; on a selected plot, a left-button drag either moves along the timeline
    // (sideways; the view pauses on the past while you look, "Back to live" returns) or moves
    // this plot's y scale (up/down; the view stays live). The first few pixels decide which,
    // and the drag stays that way until released.
    this.u.over.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || view.pickTime) return;          // note mode: the click picks a moment
      if (selected !== this) { select(this); return; }
      const startX = e.clientX, startY = e.clientY, dpr = devicePixelRatio;
      const width = Math.max(50, this.u.bbox.width / dpr), height = Math.max(30, this.u.bbox.height / dpr);
      let lastX = startX, lastY = startY, mode = null;
      this.u.over.setPointerCapture(e.pointerId);
      const move = (ev) => {
        if (!mode) {
          const dx = Math.abs(ev.clientX - startX), dy = Math.abs(ev.clientY - startY);
          if (Math.max(dx, dy) < 5) return;
          mode = dy > dx ? "y" : "x";
          this.u.over.classList.add(mode === "y" ? "panning-y" : "panning");
          lastX = ev.clientX;
          lastY = ev.clientY;
          return;
        }
        if (mode === "y") {
          this.panY((ev.clientY - lastY) / height);         // drag down = see higher values
          lastY = ev.clientY;
        } else {
          const span = view.zoom ? view.zoom[1] - view.zoom[0] : view.windowMs;
          view.scrollBy?.(-(ev.clientX - lastX) * span / width);   // drag right = earlier in time
          lastX = ev.clientX;
        }
      };
      const up = () => {
        this.u.over.classList.remove("panning", "panning-y");
        this.u.over.removeEventListener("pointermove", move);
        this.u.over.removeEventListener("pointerup", up);
        this.u.over.removeEventListener("pointercancel", up);
      };
      this.u.over.addEventListener("pointermove", move);
      this.u.over.addEventListener("pointerup", up);
      this.u.over.addEventListener("pointercancel", up);
    });
    this.u.over.title = "Click to select: then scroll to zoom and drag to move in time";
    this.buildYControls();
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

  // ---- vertical: this plot's own y scale (not saved; "Auto Y" or a double-click on the y axis
  // goes back to the automatic or Manual range).
  yKeys() { return this.u ? Object.keys(this.u.scales).filter((k) => k !== "x") : []; }

  curY(key) {
    const s = this.u.scales[key];
    return Number.isFinite(s.min) && Number.isFinite(s.max) ? [s.min, s.max] : this.yAuto[key] || [0, 1];
  }

  setY(key, lo, hi) {
    if (!(Number.isFinite(lo) && Number.isFinite(hi) && hi - lo > 1e-9 && hi - lo < 1e12)) return;
    this.yOver[key] = [lo, hi];
  }

  applyY() {
    if (!this.u) return;
    this.u.setData(this.u.data, true);                 // the y range functions pick up yOver
    const manual = Object.keys(this.yOver).length > 0;
    if (this.autoBtn) this.autoBtn.hidden = !manual;
    this.updateVScroll();
  }

  // Move every y scale by `frac` of its height (positive = up the scale).
  panY(frac) {
    for (const k of this.yKeys()) {
      const [lo, hi] = this.curY(k), d = (hi - lo) * frac;
      this.setY(k, lo + d, hi + d);
    }
    this.applyY();
  }

  // Stretch (factor < 1: the lines spread out) or shrink a y scale around a point `at`
  // (0 = bottom, 1 = top of the plot). key null = all of this plot's y scales.
  zoomY(factor, key = null, at = 0.5) {
    at = Math.min(1, Math.max(0, at));
    for (const k of key ? [key] : this.yKeys()) {
      const [lo, hi] = this.curY(k), p = lo + (hi - lo) * at;
      this.setY(k, p - (p - lo) * factor, p + (hi - p) * factor);
    }
    this.applyY();
  }

  resetY() {
    this.yOver = {};
    this.applyY();
  }

  // The y axis (drag it to stretch, double-click to reset), the "Auto Y" button and the
  // vertical scrollbar of a selected plot.
  buildYControls() {
    const u = this.u;
    [...u.root.querySelectorAll(".u-axis")].forEach((el, i) => {
      if (i === 0) return;                             // the time axis
      const key = u.axes[i].scale || "y";
      const keyOf = () => (this.group.multiAxis ? key : null);   // a graph tab: only that axis
      el.classList.add("y-drag");
      el.title = "Drag up to stretch this scale, down to shrink it (double-click: automatic again)";
      el.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        select(this);
        let lastY = e.clientY;
        el.setPointerCapture(e.pointerId);
        const move = (ev) => {
          this.zoomY(Math.exp((ev.clientY - lastY) * 0.01), keyOf());
          lastY = ev.clientY;
        };
        const up = () => {
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
          el.removeEventListener("pointercancel", up);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
      });
      el.addEventListener("wheel", (e) => {
        if (selected !== this) return;
        e.preventDefault();
        const d = e.deltaY || e.deltaX;
        if (d) this.zoomY(wheelFactor(d), keyOf());
      }, { passive: false });
      el.addEventListener("dblclick", (e) => { e.stopPropagation(); this.resetY(); });
    });

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "plot-autoy";
    btn.textContent = "Auto Y";
    btn.title = "Back to the automatic vertical scale";
    btn.hidden = !Object.keys(this.yOver).length;
    btn.addEventListener("click", (e) => { e.stopPropagation(); this.resetY(); });
    btn.addEventListener("dblclick", (e) => e.stopPropagation());
    this.body.appendChild(btn);
    this.autoBtn = btn;

    const bar = document.createElement("div");
    bar.className = "plot-vscroll";
    bar.hidden = selected !== this;
    bar.title = "Drag to move the scale up or down (click the track to jump)";
    const thumb = document.createElement("div");
    thumb.className = "plot-scroll-thumb";
    bar.append(thumb);
    this.body.appendChild(bar);
    this.vscroll = bar;
    this.vthumb = thumb;
    bar.addEventListener("dblclick", (e) => e.stopPropagation());
    bar.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const [lo, hi] = this.vTrack(), h = bar.clientHeight || 1;   // fixed while dragging
      if (e.target !== thumb) {                        // click on the track: centre the scale there
        const at = hi - ((e.clientY - bar.getBoundingClientRect().top) / h) * (hi - lo);
        const [clo, chi] = this.curY("y");
        this.panY((at - (clo + chi) / 2) / (chi - clo));
      }
      let lastY = e.clientY;
      bar.setPointerCapture(e.pointerId);
      thumb.classList.add("dragging");
      const move = (ev) => {
        const [clo, chi] = this.curY("y");
        this.panY(-((ev.clientY - lastY) * (hi - lo) / h) / (chi - clo));   // thumb down = lower values
        lastY = ev.clientY;
      };
      const up = () => {
        thumb.classList.remove("dragging");
        bar.removeEventListener("pointermove", move);
        bar.removeEventListener("pointerup", up);
        bar.removeEventListener("pointercancel", up);
      };
      bar.addEventListener("pointermove", move);
      bar.addEventListener("pointerup", up);
      bar.addEventListener("pointercancel", up);
    });
  }

  // What the vertical track stands for: the automatic range and what is on screen, plus half a
  // screen either side once the scale has been moved (so there is always room to move it).
  vTrack() {
    const [clo, chi] = this.curY("y"), [alo, ahi] = this.yAuto.y || [clo, chi];
    const pad = this.yOver.y ? (chi - clo) / 2 : 0;
    return [Math.min(alo, clo) - pad, Math.max(ahi, chi) + pad];
  }

  updateVScroll() {
    const bar = this.vscroll;
    if (!bar || bar.hidden || !this.u) return;
    const dpr = devicePixelRatio, bb = this.u.bbox;
    bar.style.top = `${bb.top / dpr}px`;
    bar.style.height = `${bb.height / dpr}px`;
    const [lo, hi] = this.vTrack(), [clo, chi] = this.curY("y"), total = hi - lo || 1;
    const size = Math.min(1, (chi - clo) / total), top = Math.min(1 - size, Math.max(0, (hi - chi) / total));
    this.vthumb.style.height = `max(20px, ${size * 100}%)`;
    this.vthumb.style.top = `min(${top * 100}%, calc(100% - max(20px, ${size * 100}%)))`;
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
    this.updateScrollbar();
    this.updateVScroll();
  }

  // A timeline scrollbar under a selected plot: the whole recorded history is the track, the
  // part on screen is the thumb. Drag the thumb (or click the track) to move through time with
  // a plain mouse, no trackpad needed. Moving away from now pauses, like dragging the plot.
  buildScrollbar() {
    const bar = document.createElement("div");
    bar.className = "plot-scroll";
    bar.hidden = true;
    bar.title = "Drag to move through time (click the track to jump)";
    const thumb = document.createElement("div");
    thumb.className = "plot-scroll-thumb";
    bar.append(thumb);
    this.el.append(bar);
    this.scrollbar = bar;
    this.thumb = thumb;
    const span = () => {                         // [oldest, newest] the track stands for
      const v = this.view;
      return v.replay ? [v.replay.start, v.replay.end] : [v.oldest?.() ?? v.x0, Date.now()];
    };
    bar.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const [lo, hi] = span(), width = bar.clientWidth || 1, v = this.view;
      if (e.target !== thumb) {                  // click on the track: centre the view there
        const at = lo + ((e.clientX - bar.getBoundingClientRect().left) / width) * (hi - lo);
        v.scrollBy?.(at - (v.x0 + v.x1) / 2);
        this.updateScrollbar();
      }
      let lastX = e.clientX;
      bar.setPointerCapture(e.pointerId);
      thumb.classList.add("dragging");
      const move = (ev) => {
        const [a, b] = span();
        v.scrollBy?.((ev.clientX - lastX) * (b - a) / width);
        lastX = ev.clientX;
        this.updateScrollbar();
      };
      const up = () => {
        thumb.classList.remove("dragging");
        bar.removeEventListener("pointermove", move);
        bar.removeEventListener("pointerup", up);
        bar.removeEventListener("pointercancel", up);
      };
      bar.addEventListener("pointermove", move);
      bar.addEventListener("pointerup", up);
      bar.addEventListener("pointercancel", up);
    });
  }

  updateScrollbar() {
    if (!this.scrollbar || this.scrollbar.hidden) return;
    const v = this.view;
    const [lo, hi] = v.replay ? [v.replay.start, v.replay.end] : [v.oldest?.() ?? v.x0, Date.now()];
    const total = Math.max(hi - lo, v.x1 - v.x0, 1);
    const width = Math.min(1, (v.x1 - v.x0) / total);
    const left = Math.min(1 - width, Math.max(0, (v.x0 - lo) / total));
    this.thumb.style.width = `max(24px, ${width * 100}%)`;
    this.thumb.style.left = `min(${left * 100}%, calc(100% - max(24px, ${width * 100}%)))`;   // never past the end
  }

  setSelected(on) {
    this.el.classList.toggle("plot-selected", on);
    if (this.scrollbar) { this.scrollbar.hidden = !on; this.updateScrollbar(); }
    if (this.vscroll) { this.vscroll.hidden = !on; this.updateVScroll(); }
    if (this.u) this.u.over.title = on ? "Selected: scroll to zoom; drag sideways to move in time, up or down to move the scale (click outside or Esc to release)"
      : "Click to select: then scroll to zoom and drag to move in time";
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
      const unit = document.createElement("small");
      unit.className = "pl-unit";
      unit.textContent = it.ch.unit || "";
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
      item.append(sw, name, val, ...(it.ch.unit ? [unit] : []), eye);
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
      else {
        // Not hovering: the value at the right edge of the view (the latest one when live, the
        // value at that moment when scrolled back).
        const ys = this.u.data[si];
        let v = null;
        if (ys) for (let i = ys.length - 1; i >= 0; i--) if (ys[i] != null) { v = ys[i]; break; }
        if (v === null && !this.view.paused && !this.view.zoom) v = this.store.latest(ch.sid, ch.id)?.v ?? null;
        text = v === null ? "–" : fmtValue(v);
      }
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
    if (selected === this) selected = null;
    this.resize.disconnect();
    if (this.u) this.u.destroy();
    this.el.remove();
  }
}
