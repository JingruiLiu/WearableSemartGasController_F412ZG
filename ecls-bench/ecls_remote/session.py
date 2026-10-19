"""One device link: everything that happens to the lines once a transport has delivered them.

A Session outlives its connections. The ESP32 drops and re-opens TCP silently, so the
"tcp" session keeps its seq history across reconnects: a gap spanning a reconnect is still
counted as lost records, exactly like pc/lung_logger.py.

Transports only call attach() / feed() / detach(). The Hub calls tick() a few times per
second and drains the outbox (terminal lines, samples, state changes) to the browser.

Sample times: a framed record carries the STM32's own clock (ms since boot), which is far
steadier than the moment its line happened to arrive (Wi-Fi delivers in bursts). We map it
onto PC time with an offset = the smallest (arrival - ms) seen, i.e. the least-delayed
record, so plots stay smooth. Unframed text has no device clock: it uses arrival time.
"""

import time
from collections import deque

from . import compat
from .descriptor import Assembler
from .protocol import LineSplitter, frame, parse_line

PING_PERIOD_S = 5.0     # must be well under the STM32's HEARTBEAT_TIMEOUT_MS (15 s)
ACK_TIMEOUT_S = 2.0     # resend a command if no ACK/NAK within this long
MAX_RESENDS = 2
HISTORY = 500           # terminal lines kept for a browser tab that opens later
SAMPLE_HISTORY_MS = 10 * 60 * 1000   # samples kept per channel, for plots in a newly opened tab
SAMPLE_HISTORY_MAX = 100_000         # ...but never more than this many (500 Hz = 200 s)
CLOCK_DRIFT = 0.001     # how fast the clock offset may creep up (crystals drift ~50 ppm)
DESC_TIMEOUT_S = 3.0    # all D records should have arrived this long after DESC was ACKed
DESC_TRIES = 3          # quick tries; after that, one more every DESC_RETRY_S (bad Wi-Fi days)
DESC_RETRY_S = 10.0


def _now_ms() -> int:
    return int(time.time() * 1000)


class Session:
    def __init__(self, sid: str, transport: str, label: str):
        self.sid = sid                  # stable id, e.g. "tcp" or "serial:/dev/cu.usbmodem1103"
        self.transport = transport      # "tcp" | "serial"
        self.label = label
        self.conn = None                # object with write(bytes) and close(), or None
        self.peer = ""
        self.splitter = LineSplitter()
        # Start command numbers at the current time in seconds, so a restarted PC app never
        # reuses a seq the STM32 might still remember as "already done" (it would be ignored).
        self.cmd_seq = int(time.time())
        self.pending = {}               # cmd seq -> {"text", "sent", "resends"}
        self.last_seq = None            # last device record seq seen
        self.framed = False             # has this device ever sent a valid frame?
        self.ping_sent = None           # (seq, monotonic time) of the outstanding PING
        self.last_ping = 0.0
        self.last_rx = None             # monotonic time of the last line of any kind
        self.channels = {}              # id -> {"label", "source"}
        self.samples = {}               # id -> deque of (t_ms, value), last SAMPLE_HISTORY_MS
        self.fresh = {}                 # id -> [(t_ms, value), ...] not yet sent to the browser
        self.clock = None               # PC ms minus device ms, see the module docstring
        self.started_at = None          # PC ms of the first connect: zero of "seconds since connect"
        # Descriptor (docs/DESCRIPTOR.md). desc_state: "unknown" (not asked on this connection),
        # "asked", "receiving", "ok", "none" (device doesn't support it), "failed".
        self.descriptor = None
        self.desc_state = "unknown"
        self.desc_seq = None            # cmd seq of the outstanding DESC
        self.desc_deadline = None
        self.desc_tries = 0
        self.assembler = Assembler()
        self.states = {}                # MODE / SW id -> current device-reported value (text)
        self.history = deque(maxlen=HISTORY)
        self.outbox = []                # terminal items not yet sent to the browser
        self.changed = True             # summary changed since last broadcast
        self.stats = dict(lines=0, records=0, text=0, corrupt=0, lost=0, restarts=0,
                          acks=0, naks=0, timeouts=0, connects=0, rtt_ms=None, rate=0.0)
        self._rate_count = 0
        self._rate_t = time.monotonic()

    # ------------------------------------------------------------ connection
    @property
    def connected(self) -> bool:
        return self.conn is not None

    def attach(self, conn, peer: str = ""):
        """A transport (re)connected. A new connection replaces any old, half-dead one."""
        old, self.conn = self.conn, conn
        if old is not None and old is not conn:
            old.close()
        self.peer = peer
        self.desc_state = "unknown"     # ask again on every new connection (could be new firmware)
        self.desc_tries = 0
        if self.started_at is None:
            self.started_at = _now_ms()
        self.splitter = LineSplitter()
        self.stats["connects"] += 1
        self.changed = True
        self.note("info", f"connected{' from ' + peer if peer else ''}")

    def detach(self, conn=None, reason: str = ""):
        if conn is not None and conn is not self.conn:
            return                      # an old connection that was already replaced
        if self.conn is None:
            return
        self.conn = None
        self.ping_sent = None
        self.changed = True
        self.note("warn", f"disconnected{': ' + reason if reason else ''}")

    # --------------------------------------------------------------- receive
    def feed(self, data: bytes):
        for text in self.splitter.feed(data):
            self.on_line(text)

    def on_line(self, text: str):
        self.last_rx = time.monotonic()
        self.stats["lines"] += 1
        line = parse_line(text)

        if line.status == "corrupt":
            self.stats["corrupt"] += 1
            self._term("rx", "bad", f"{line.why}, dropped: {text}")
            return

        if line.status == "text":
            self.stats["text"] += 1
            self._text(text, kind="raw")
            return

        self.framed = True
        self.stats["records"] += 1
        self._rate_count += 1
        self._check_seq(line.seq)
        k = line.kind
        if self.desc_state == "unknown":
            self.request_descriptor()

        if k in ("ACK", "NAK"):
            self._reply(line)
        elif k == "T":
            self._telemetry(line)
        elif k == "L":
            self._text(",".join(line.fields), kind="L", line=line)
        elif k == "E":
            sev = (line.fields[0] if line.fields else "INFO").upper()
            self._term("rx", "E", line.text, line, level={"WARN": "warn", "ERROR": "err"}.get(sev, "info"))
        elif k == "D":
            self._descriptor_record(line)
        else:
            # Unknown record types are shown, never fatal (forward compatibility).
            self._term("rx", k, line.text, line)

    def _check_seq(self, seq: int):
        last = self.last_seq
        if last is not None:
            if seq > last + 1:
                missing = seq - last - 1
                self.stats["lost"] += missing
                self.note("warn", f"GAP: {missing} record(s) never arrived (#{last} -> #{seq})")
            elif seq <= last:
                self.stats["restarts"] += 1
                self.clock = None       # its ms counter restarted too
                self.desc_state = "unknown"   # maybe new firmware: ask again
                self.desc_tries = 0
                self.note("warn", f"device restarted (seq #{last} -> #{seq})")
        self.last_seq = seq

    def _sample_time(self, line=None) -> int:
        now = _now_ms()
        if line is None or line.ms < 0:
            return now
        est = now - line.ms             # offset for this record; delays only ever make it bigger
        if self.clock is None or est < self.clock:
            self.clock = est
        else:
            self.clock += (est - self.clock) * CLOCK_DRIFT
        return round(self.clock + line.ms)

    def _telemetry(self, line):
        t = self._sample_time(line)
        f = line.fields
        items = self.descriptor["items"] if self.descriptor else {}
        for i in range(0, len(f) - 1, 2):
            cid, raw = f[i], f[i + 1]
            kind = items.get(cid, {}).get("kind")
            if kind in ("MODE", "SW"):
                if self.states.get(cid) != raw:   # a state, not a number to plot
                    self.states[cid] = raw
                    self.changed = True
                continue
            try:
                value = float(raw)
            except ValueError:
                continue
            self._value(cid, cid, value, "T", t)
        self._term("rx", "T", line.text, line)

    def _text(self, text: str, kind: str, line=None):
        values, is_error = compat.parse_text(text)
        t = self._sample_time(line) if values else 0
        for cid, label, value in values:
            self._value(cid, label, value, "compat", t)
        self._term("rx", kind, text, line, level="err" if is_error else "")

    def _value(self, cid: str, label: str, value: float, source: str, t: int):
        if cid not in self.channels:
            self.channels[cid] = {"label": label, "source": source}
            self.samples[cid] = deque(maxlen=SAMPLE_HISTORY_MAX)
            self.changed = True
        hist = self.samples[cid]
        if hist and t < hist[-1][0]:
            t = hist[-1][0]             # plots need time to move forward
        hist.append((t, value))
        self.fresh.setdefault(cid, []).append((t, value))

    def _reply(self, line):
        f = line.fields
        cmd = f[0] if f else "?"
        detail = ",".join(f[1:])
        if cmd.isdigit() and int(cmd) == self.desc_seq:
            if line.kind == "ACK" and self.desc_state != "ok":   # records may beat their ACK
                self.desc_state = "receiving"
                self.desc_deadline = time.monotonic() + DESC_TIMEOUT_S
            elif detail == "UNKNOWN_CMD":
                self.desc_state = "none"        # firmware without descriptor support: fine
                self.changed = True
                self.note("info", "device has no descriptor; using names from its telemetry")
            self.desc_seq = None
        if cmd.isdigit() and self.ping_sent and int(cmd) == self.ping_sent[0]:
            self.stats["rtt_ms"] = round((time.monotonic() - self.ping_sent[1]) * 1000)
            self.ping_sent = None
            self.changed = True
            self._term("rx", "hb", line.text, line)
            return
        p = self.pending.pop(int(cmd), None) if cmd.isdigit() else None
        self.stats["acks" if line.kind == "ACK" else "naks"] += 1
        what = f" ({p['text']})" if p else ""
        self._term("rx", line.kind, f"{line.kind} #{cmd}{what} {detail}".rstrip(), line,
                   level="ok" if line.kind == "ACK" else "err")

    # ------------------------------------------------------------ descriptor
    def request_descriptor(self):
        self.desc_tries += 1
        self.desc_state = "asked"
        self.desc_deadline = time.monotonic() + DESC_TIMEOUT_S + ACK_TIMEOUT_S * (MAX_RESENDS + 1)
        if self.send_command("DESC"):
            self.desc_seq = self.cmd_seq

    def _descriptor_record(self, line):
        self._term("rx", "D", line.text, line)
        desc, problem = self.assembler.feed(line.text, line.fields)
        if problem:
            self._descriptor_retry(problem)
        elif desc:
            self._apply_descriptor(desc)

    def _descriptor_retry(self, problem: str):
        if self.desc_tries < DESC_TRIES:
            self.note("warn", f"descriptor {problem}; asking again")
            self.request_descriptor()
        else:
            self.desc_state = "failed"
            self.desc_deadline = time.monotonic() + DESC_RETRY_S
            self.changed = True
            self.note("err", f"descriptor {problem} ({self.desc_tries} tries); "
                             f"trying again every {DESC_RETRY_S:.0f} s")

    def _apply_descriptor(self, desc: dict):
        same = self.descriptor is not None and self.descriptor["crc"] == desc["crc"]
        self.descriptor = desc
        self.desc_state = "ok"
        self.desc_deadline = None
        self.changed = True
        for iid, item in desc["items"].items():
            if item["kind"] in ("CH", "SP"):
                ch = {k: v for k, v in item.items()}
                ch["source"] = "D"
                self.channels[iid] = ch
                self.samples.setdefault(iid, deque(maxlen=SAMPLE_HISTORY_MAX))
        for w in desc["warnings"]:
            self.note("warn", f"descriptor: {w}")
        if not same:
            n = len(desc["items"])
            self.note("ok", f"descriptor: {desc['name']} {desc['fw']}, {n} items (#{desc['crc']})")

    # ------------------------------------------------------------------ send
    def send_command(self, text: str) -> bool:
        """Frame a command, send it, and resend (same seq) until ACK/NAK or MAX_RESENDS."""
        if not self.connected:
            self.note("err", f"not connected, not sent: {text}")
            return False
        self.cmd_seq += 1
        seq = self.cmd_seq
        if not self._write(frame(f"{seq},{text}")):
            return False
        self.pending[seq] = {"text": text, "sent": time.monotonic(), "resends": 0}
        self._term("tx", "cmd", f"#{seq} {text}")
        return True

    def send_raw(self, text: str) -> bool:
        """Send text exactly as typed (+ CRLF), for devices that don't use framing."""
        if not self.connected:
            self.note("err", f"not connected, not sent: {text}")
            return False
        if self._write(text.encode() + b"\r\n"):
            self._term("tx", "txraw", text)
            return True
        return False

    def _write(self, data: bytes) -> bool:
        try:
            self.conn.write(data)
            return True
        except Exception as e:          # the transport will also notice and detach
            self.note("err", f"write failed: {e}")
            return False

    # ------------------------------------------------------------ housekeeping
    def tick(self):
        t = time.monotonic()

        # Heartbeat, only to devices that speak the framed protocol (they reply ACK,seq,PONG).
        if self.connected and self.framed and t - self.last_ping >= PING_PERIOD_S:
            self.last_ping = t
            self.cmd_seq += 1
            if self._write(frame(f"{self.cmd_seq},PING")):
                self.ping_sent = (self.cmd_seq, t)
                self._term("tx", "hb", f"#{self.cmd_seq} PING")

        for seq, p in list(self.pending.items()):
            if t - p["sent"] < ACK_TIMEOUT_S:
                continue
            if p["resends"] < MAX_RESENDS and self.connected:
                p["resends"] += 1
                p["sent"] = t
                self._write(frame(f"{seq},{p['text']}"))
                self._term("tx", "cmd", f"#{seq} {p['text']}  (resend {p['resends']}, no reply yet)")
            else:
                del self.pending[seq]
                self.stats["timeouts"] += 1
                self.note("err", f"#{seq} ({p['text']}) was never acknowledged")

        # A DESC that was ACKed (or never answered) but whose END never came.
        if self.desc_state in ("asked", "receiving") and self.desc_deadline and t > self.desc_deadline:
            self.assembler = Assembler()
            if self.connected:
                self._descriptor_retry("timed out")
        elif self.desc_state == "failed" and self.connected and t > self.desc_deadline:
            self.request_descriptor()   # slow retry

        oldest = _now_ms() - SAMPLE_HISTORY_MS
        for hist in self.samples.values():
            while hist and hist[0][0] < oldest:
                hist.popleft()

        if t - self._rate_t >= 1.0:
            rate = round(self._rate_count / (t - self._rate_t), 1)
            if rate != self.stats["rate"]:
                self.stats["rate"] = rate
                self.changed = True
            self._rate_count = 0
            self._rate_t = t

    # --------------------------------------------------------------- browser
    def note(self, level: str, text: str):
        """A message from the PC side itself (not from the device) for the terminal."""
        self._term("sys", "sys", text, level=level)

    def _term(self, direction: str, kind: str, text: str, line=None, level: str = ""):
        item = {"t": _now_ms(), "dir": direction, "kind": kind, "text": text, "level": level}
        if line is not None and line.seq >= 0:
            item["seq"], item["ms"] = line.seq, line.ms
        self.history.append(item)
        self.outbox.append(item)
        if direction == "sys":
            self.changed = True

    def summary(self) -> dict:
        return {
            "sid": self.sid, "transport": self.transport, "label": self.label,
            "connected": self.connected, "peer": self.peer, "framed": self.framed,
            "started_at": self.started_at,
            "desc_state": self.desc_state,
            "descriptor": self.descriptor,
            "states": self.states,
            "stats": dict(self.stats, pending=len(self.pending),
                          idle_s=None if self.last_rx is None else round(time.monotonic() - self.last_rx, 1)),
            "channels": self.channels,
        }
