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
  if (s.config) {
    const c = s.config;
    const rows = [["Device config", c.name], ...c.info, ["Describes", `${Object.keys(c.items).length} channels, ${s.controls.length} controls`]];
    return `<dl class="stats desc">${rows.map(([k, v]) => stat(k, v)).join("")}</dl>`;
  }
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

// A link that is offline but still has widgets (it sent data earlier) can be forgotten.
function canForget(s) {
  return !s.connected && (Object.keys(s.channels).length > 0 || s.controls.length > 0);
}

// The cards are rebuilt only when something other than the numbers changes (connected or not,
// buttons, descriptor). Stats refresh every second; rebuilding a card that often would replace
// its buttons between press and release, and the click would be lost.
// onForget(sid, label) asks and forgets (the page's own confirmation, not a browser popup).
export function renderLinks(el, sessions, tcp, onDisconnect, onForget) {
  // The Wi-Fi listener with nothing on it is a line, not a card (it isn't a device).
  const idleTcp = (s) => s.transport === "tcp" && !s.connected && !canForget(s);
  const listening = sessions.some(idleTcp) && tcp && tcp.port
    ? `<p class="links-note">Wi-Fi: waiting for the ESP32 on port ${esc(tcp.port)} (PC_HOST = ${esc(tcp.ip)}).</p>` : "";
  const cards = sessions.filter((s) => !idleTcp(s)).map((s) => ({ s, frame: cardFrame(s, tcp), stats: statsHtml(s) }));
  const key = listening + cards.map((c) => c.frame).join("");
  if (el.dataset.key !== key) {
    el.dataset.key = key;
    el.innerHTML = listening + cards.map((c) =>
      `<div class="link-card" data-sid="${esc(c.s.sid)}">${c.frame.replace("<!--stats-->", `<dl class="stats">${c.stats}</dl>`)}</div>`).join("");
  } else {
    for (const c of cards) {
      const dl = el.querySelector(`.link-card[data-sid="${CSS.escape(c.s.sid)}"] dl.stats`);
      if (dl && dl.innerHTML !== c.stats) dl.innerHTML = c.stats;
    }
  }
  el._links = { sessions, onDisconnect, onForget };
  if (!el._bound) {                    // one listener for every card, now and later
    el._bound = true;
    el.addEventListener("click", (e) => {
      const { sessions: list, onDisconnect: close, onForget: forget } = el._links;
      const d = e.target.closest("[data-close]");
      if (d) { d.disabled = true; d.textContent = "Disconnecting…"; close(d.dataset.close); return; }
      const f = e.target.closest("[data-forget]");
      if (f) {
        const s = list.find((x) => x.sid === f.dataset.forget);
        forget(f.dataset.forget, s ? s.label : f.dataset.forget);
      }
    });
  }
}

function cardFrame(s, tcp) {
  let sub = s.connected ? s.peer : "";
  if (s.transport === "tcp") {
    sub = s.connected ? `ESP32 at ${s.peer}`
      : tcp && tcp.port ? `Waiting on port ${tcp.port}. PC_HOST = ${tcp.ip}` : "TCP listener is off";
  } else if (!s.connected) {
    sub = "Closed";
  }
  return `
        <header>
          <span class="name">${esc(s.label)}</span>
          <span class="badge ${s.connected ? "on" : "off"}">${s.connected ? "connected" : "offline"}</span>
        </header>
        <div class="sub">${esc(sub)}</div>
        <!--stats-->
        ${descriptorBlock(s)}
        ${s.transport === "serial" && s.connected
          ? `<button type="button" class="btn danger" data-close="${esc(s.sid)}">Disconnect</button>` : ""}
        ${canForget(s)
          ? `<button type="button" class="btn" data-forget="${esc(s.sid)}"
               title="Remove this link's widgets from the dashboard. Recordings keep its data.">Forget</button>` : ""}`;
}

function statsHtml(s) {
  const st = s.stats;
  return `${stat("Framed records/s", st.rate.toFixed(1))}
          ${stat("Records / text lines", `${st.records} / ${st.text}`)}
          ${stat("Lost (seq gaps)", st.lost, st.lost > 0)}
          ${stat("Corrupt (bad CRC)", st.corrupt, st.corrupt > 0)}
          ${stat("Device restarts", st.restarts, st.restarts > 0)}
          ${stat("ACK / NAK / no reply", `${st.acks} / ${st.naks} / ${st.timeouts}`, st.timeouts > 0)}
          ${stat("Ping round trip", st.rtt_ms === null ? "–" : `${st.rtt_ms} ms`)}
          ${stat("Last data", idle(st.idle_s))}`;
}
