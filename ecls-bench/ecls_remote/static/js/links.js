// Links panel: one card per link (Wi-Fi/TCP, each USB serial port) with its health stats.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function stat(label, value, bad = false) {
  return `<dt>${esc(label)}</dt><dd${bad ? ' class="bad"' : ""}>${esc(value)}</dd>`;
}

function idle(s) {
  if (s === null || s === undefined) return "–";
  return s < 1 ? "now" : s < 120 ? `${s.toFixed(0)} s ago` : `${(s / 60).toFixed(0)} min ago`;
}

const DESC_TEXT = {
  asked: "Asking for descriptor…",
  receiving: "Receiving descriptor…",
  none: "No descriptor: names come from its telemetry",
  failed: "Descriptor incomplete, retrying every 10 s",
};

function descriptorBlock(s) {
  const d = s.descriptor;
  if (s.desc_state === "ok" && d) {
    const rows = [["Device", `${d.name} ${d.fw}`], ["Descriptor", `#${d.crc}, ${Object.keys(d.items).length} items`],
                  ...(d.uid ? [["Board id", d.uid]] : []), ...d.info];
    return `<dl class="stats desc">${rows.map(([k, v]) => stat(k, v)).join("")}</dl>` +
      (d.warnings.length ? `<div class="sub warn">${d.warnings.map(esc).join("<br>")}</div>` : "");
  }
  const text = DESC_TEXT[s.desc_state];
  return text && s.framed ? `<div class="sub${s.desc_state === "failed" ? " warn" : ""}">${esc(text)}</div>` : "";
}

export function renderLinks(el, sessions, tcp, onDisconnect) {
  el.innerHTML = sessions.map((s) => {
    const st = s.stats;
    let sub = s.connected ? s.peer : "";
    if (s.transport === "tcp") {
      sub = s.connected ? `ESP32 at ${s.peer}`
        : tcp && tcp.port ? `Waiting on port ${tcp.port}. PC_HOST = ${tcp.ip}` : "TCP listener is off";
    } else if (!s.connected) {
      sub = "Closed";
    }
    return `
      <div class="link-card">
        <header>
          <span class="name">${esc(s.label)}</span>
          <span class="badge ${s.connected ? "on" : "off"}">${s.connected ? "connected" : "offline"}</span>
        </header>
        <div class="sub">${esc(sub)}</div>
        <dl class="stats">
          ${stat("Framed records/s", st.rate.toFixed(1))}
          ${stat("Records / text lines", `${st.records} / ${st.text}`)}
          ${stat("Lost (seq gaps)", st.lost, st.lost > 0)}
          ${stat("Corrupt (bad CRC)", st.corrupt, st.corrupt > 0)}
          ${stat("Device restarts", st.restarts, st.restarts > 0)}
          ${stat("ACK / NAK / no reply", `${st.acks} / ${st.naks} / ${st.timeouts}`, st.timeouts > 0)}
          ${stat("Ping round trip", st.rtt_ms === null ? "–" : `${st.rtt_ms} ms`)}
          ${stat("Last data", idle(st.idle_s))}
        </dl>
        ${descriptorBlock(s)}
        ${s.transport === "serial" && s.connected
          ? `<button type="button" class="btn danger" data-close="${esc(s.sid)}">Disconnect</button>` : ""}
      </div>`;
  }).join("");
  el.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => onDisconnect(b.dataset.close)));
}
