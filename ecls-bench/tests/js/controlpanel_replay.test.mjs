// Safety regression: during replay no control may become usable, even if the server says
// "armed" (bug found 2026-10-19: setArmed passed the raw flag to the widgets).
// Run by tests/test_js.py with node and a minimal DOM stand-in.
class El {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.disabled = false;
    this.classList = { set: new Set(), add: (c) => this.classList.set.add(c), toggle: (c, on) => (on ? this.classList.set.add(c) : this.classList.set.delete(c)) };
    this.style = {}; this.dataset = {}; this.hidden = false; }
  set className(v) { this.classList.set = new Set(v.split(" ").filter(Boolean)); }
  set textContent(v) { this._t = v; } get textContent() { return this._t ?? ""; }
  append(...c) { this.children.push(...c); } appendChild(c) { this.children.push(c); return c; }
  setAttribute(k, v) { this.attrs[k] = v; } addEventListener() {} remove() {}
  querySelector() { return new El("div"); }
}
globalThis.document = { createElement: (t) => new El(t), activeElement: null };
const { ControlPanel } = await import(process.argv[2]);

const panel = new ControlPanel(() => 1, async () => true);
const sp = { sid: "tcp", id: "TSWEEP", kind: "SP", label: "tSweep", unit: "LPM", min: 0.7, max: 10, step: 0.1, value: 4, pending: null };
const mode = { sid: "tcp", id: "B1", kind: "MODE", label: "Blower", options: ["idle", "run"], value: "idle", pending: null };
panel.setSessions([{ sid: "tcp", controls: [sp, mode] }]);
const box = new El("div");
panel.make("tcp|TSWEEP", box);
panel.make("tcp|B1", box);
const inputs = () => [...panel.widgets.values()].flatMap((set) => [...set]).flatMap((w) => w.inputs);

panel.setArmed(true);
if (!inputs().every((i) => !i.disabled)) throw new Error("live + armed: controls should be enabled");
panel.replay = true;
panel.setArmed(false);
panel.setArmed(true);                       // the server's next "armed" message during replay
if (!inputs().every((i) => i.disabled)) throw new Error("replay + armed message: a control became enabled");
panel.make("tcp|TSWEEP", box);              // widgets rebuilt during replay
if (!inputs().every((i) => i.disabled)) throw new Error("replay: a rebuilt control is enabled");
panel.replay = false;
panel.setArmed(true);
if (!inputs().every((i) => !i.disabled)) throw new Error("back to live + armed: controls should be enabled");
console.log("ok");
