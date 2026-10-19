// WebSocket client to the ECLS-Remote server, with automatic reconnect.
//
// Usage:
//   const link = new ServerLink();
//   link.on("tick", msg => ...);            // one handler per message "type"
//   link.onState(state => ...);             // "connecting" | "open" | "closed"
//   link.send({ type: "...", ... });
//
// If the server stops (or the PC sleeps), it retries with growing delays
// (0.5 s, 1 s, 2 s ... up to 5 s), so restarting the server just works.

export class ServerLink {
  constructor(path = "/ws") {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    this.url = `${proto}//${location.host}${path}`;
    this.handlers = new Map();
    this.stateHandlers = [];
    this.delay = 500;
    this.connect();
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
  }

  onState(fn) { this.stateHandlers.push(fn); }

  send(msg) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  setState(state) { this.stateHandlers.forEach(fn => fn(state)); }

  connect() {
    this.setState("connecting");
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => { this.delay = 500; this.setState("open"); };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      (this.handlers.get(msg.type) || []).forEach(fn => fn(msg));
    };
    ws.onclose = () => {
      this.setState("closed");
      setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(this.delay * 2, 5000);
    };
    // onerror is always followed by onclose, which does the reconnect.
  }
}
