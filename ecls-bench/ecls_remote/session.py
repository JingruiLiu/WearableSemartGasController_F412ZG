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
A device sends one control cycle's values as several T lines with the same ms (docs/PROTOCOL.md):
those all get exactly the same PC time, so a cycle stays one moment (one row in samples_wide.csv).
"""

import time
from collections import deque

from . import compat, controls
from .descriptor import Assembler
from .protocol import LineSplitter, frame, parse_line

PING_PERIOD_S = 5.0     # must be well under the STM32's HEARTBEAT_TIMEOUT_MS (15 s)
ACK_TIMEOUT_S = 2.0     # resend a command if no ACK/NAK within this long
MAX_RESENDS = 2
HISTORY = 500           # terminal lines kept for a browser tab that opens later
SAMPLE_HISTORY_MS = 10 * 60 * 1000   # samples kept per channel, for plots in a newly opened tab
SAMPLE_HISTORY_MAX = 100_000         # ...but never more than this many (500 Hz = 200 s)
CLOCK_DRIFT = 0.001     # how fast the clock offset may creep up (crystals drift ~50 ppm)
STALE_LAG_MS = 3000     # every record arriving this much later than its device time...
STALE_FOR_MS = 5000     # ...for this long: the offset is stale (PC clock stepped back?): re-anchor
STAMPS_KEPT = 16         # device times remembered for 'same ms, same PC time'
DESC_TIMEOUT_S = 3.0    # all D records should have arrived this long after DESC was ACKed
DESC_TRIES = 3          # quick tries; after that, one more every DESC_RETRY_S (bad Wi-Fi days)
DESC_RETRY_S = 10.0
# NAK reasons in words, for the readable terminal.
REASONS = {"RANGE": "outside the allowed range", "BADNUM": "not a number", "BADOPT": "not one of the options",
           "UNKNOWN_PARAM": "the device has no such setting", "UNKNOWN_CMD": "the device doesn't know this command",
           "BADARGS": "wrong number of values", "NOVALUE": "no value given", "NOARGS": "nothing to set",
           "STALE": "a newer command was already applied", "BADCRC": "garbled on the way",
           "REFUSED": "the device refused it", "BUSY": "the device is busy", "TOOLONG": "the answer is too long",
           "NOFRAME": "not framed", "BADSEQ": "bad command number", "NOVERB": "empty command",
           "no reply": "no answer from the device"}
EVENT_ICONS = {"info": "ℹ", "warn": "⚠", "err": "✖"}       # alarms: no symbol, just "ALARM"
# E records (docs/PROTOCOL.md 2): the device's own report of a problem. "error" is accepted too.
EVENT_LEVELS = {"info": "info", "warn": "warn", "err": "err", "error": "err", "alarm": "alarm"}


def _now_ms() -> int:
    return int(time.time() * 1000)


class Session:
    def __init__(self, sid: str, transport: str, label: str, profiles=None):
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
        self.stamps = {}                # device ms -> PC ms of recent records: same ms, same time
        self.late_since = None          # PC ms since when every record has looked > STALE_LAG_MS late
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
        # Alarms (E,alarm / E,clear): code -> {code, text, since, last, active, cleared_at, acked_at}.
        # One stays until it is acknowledged on this PC, even after the device clears it, so an
        # alarm that came and went is never missed. Acknowledging an active one keeps it listed
        # (as acknowledged) until the device clears it.
        self.alarms = {}
        # Device config (config.py): describes firmware that has no descriptor of its own.
        # config_choice: "auto" = the device's descriptor if it has one, else the first config
        # whose 'match' fits its output; a config name = always that one (even over a
        # descriptor: the operator chose it); "none" = neither, names guessed from the text.
        self.profiles = profiles or []
        self.profile = None             # the config in use, or None
        self.config_choice = "auto"
        self.config_prev = {}           # channel id -> what it was before the config (to undo)
        self.derived = {}               # source channel id -> [calculated channel, ...]
        self.ctl_pending = {}           # control id -> the latest change: see apply_control()
        self.cmd_log = deque(maxlen=200)
        self.cmd_n = 0                  # numbers the log entries
        self.log_hook = None            # the Hub's function that writes the log file
        self.log_fresh = []             # log entries (new or updated) not yet sent to browsers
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
            self._event(line)
        elif k == "D":
            self._descriptor_record(line)
        else:
            # Unknown record types are shown, never fatal (forward compatibility).
            self._term("rx", k, line.text, line)

    def _event(self, line):
        """E,<level>,<code>,<text> or E,clear,<code>."""
        f = line.fields
        level = (f[0] if f else "info").strip().lower()
        code = f[1].strip() if len(f) > 1 else ""
        if level == "clear":
            self._term("rx", "E", f"CLEAR {code}", line, level="ok", pretty=f"✓ {code} cleared")
            a = self.alarms.get(code)
            if a and a["active"]:
                a["active"], a["cleared_at"] = False, _now_ms()
                if a["acked_at"]:
                    del self.alarms[code]       # seen and over: nothing left to show
                self.changed = True
                self.note("ok", f"alarm {code} cleared by the device")
            return
        text = ",".join(f[2:]).strip() or code
        lvl = EVENT_LEVELS.get(level, "info")
        self._term("rx", "E", f"{level.upper()} {code}: {text}" if code else f"{level.upper()}: {text}",
                   line, level=lvl, pretty=(f"{EVENT_ICONS.get(lvl, '')} {'ALARM ' if lvl == 'alarm' else ''}"
                                            f"{code + ': ' if code and code != text else ''}{text}").strip())
        if lvl == "alarm":
            self._alarm(code or text, text)

    def _alarm(self, code: str, text: str):
        now = _now_ms()
        a = self.alarms.get(code)
        if a and a["active"]:
            a["last"], a["text"] = now, text    # repeated while active: no new alarm
            return
        if a and not a["active"] and not a["acked_at"]:
            # came back before anyone acknowledged it: same alarm, active again
            a.update(active=True, cleared_at=None, last=now, text=text)
        else:
            self.alarms[code] = {"code": code, "text": text, "since": now, "last": now,
                                 "active": True, "cleared_at": None, "acked_at": None}
        self.changed = True
        self.note("alarm", f"ALARM {code}: {text}")

    def acknowledge(self, code: str) -> bool:
        """The operator pressed Acknowledge. Returns False if there was nothing to acknowledge."""
        a = self.alarms.get(code)
        if a is None or a["acked_at"]:
            return False
        a["acked_at"] = _now_ms()
        if not a["active"]:
            del self.alarms[code]
        self.changed = True
        self.note("info", f"alarm {code} acknowledged on this PC"
                          f"{' (still active on the device)' if a['active'] else ''}")
        return True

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
                self.stamps.clear()
                self.desc_state = "unknown"   # maybe new firmware: ask again
                self.desc_tries = 0
                self.note("warn", f"device restarted (seq #{last} -> #{seq})")
        self.last_seq = seq

    def _sample_time(self, line=None) -> int:
        now = _now_ms()
        if line is None or line.ms < 0:
            return now
        if line.ms in self.stamps:
            return self.stamps[line.ms]  # another line of the same cycle: exactly the same moment
        est = now - line.ms             # offset for this record; delays only ever make it bigger
        if self.clock is not None and est - self.clock > STALE_LAG_MS:
            # Late. A Wi-Fi burst is late for a moment; late for seconds on end means the offset
            # itself is wrong (e.g. the PC's clock was set back): start again from this record.
            self.late_since = self.late_since or now
            if now - self.late_since >= STALE_FOR_MS:
                self.note("warn", f"device clock re-synchronised (values were {round((est - self.clock) / 1000)} s behind)")
                self.clock, self.late_since = None, None
        else:
            self.late_since = None
        if self.clock is None or est < self.clock:
            self.clock = est
        else:
            self.clock += (est - self.clock) * CLOCK_DRIFT
        t = round(self.clock + line.ms)
        # Several recent ones, not just the last: a record with another time arriving between two
        # lines of one cycle must not give the rest of the cycle a (1 ms) different time.
        self.stamps[line.ms] = t
        if len(self.stamps) > STAMPS_KEPT:
            del self.stamps[next(iter(self.stamps))]
        return t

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
                    self._check_reported(cid, raw)
                continue
            try:
                value = float(raw)
            except ValueError:
                continue
            self._value(cid, cid, value, "T", t)
        self._term("rx", "T", line.text, line, pretty=self._pretty_values(f))

    def _text_values_wanted(self, line) -> bool:
        """Numbers in printf text become channels only when the device has no other way to send
        them: unframed (older) firmware, a protocol device without a descriptor, or one the
        operator gave a setup file. A device with a descriptor sends its values as T records;
        reading its printf text as well gave every value twice (the original code's printf
        "Flow P: 63" next to FLOW_P), each with its own time and its own row in samples_wide.csv."""
        return line is None or self.profile is not None or self.descriptor is None

    def _text(self, text: str, kind: str, line=None):
        values, level = compat.parse_text(text)
        if not self._text_values_wanted(line):
            values = []                 # still shown in the Terminal and recorded there, as text
        t = self._sample_time(line) if values else 0
        for cid, label, value in values:
            self._value(cid, label, value, "compat", t)
        self._term("rx", kind, text, line, level=level)
        if self.profile is None and self.descriptor is None and self.config_choice == "auto":
            for pr in self.profiles:
                if pr["match_re"] and pr["match_re"].search(text):
                    self._use_config(pr, f"recognised {pr['name']}: using its config ({pr['file']})")
                    break
        if self.profile is not None:
            for c in self.profile["controls"]:          # actions confirmed by their reply text
                p = self.ctl_pending.get(c["id"])
                if c.get("confirm_re") and p and p["state"] in ("sent", "queued") and c["confirm_re"].search(text):
                    self._ctl_state(p, "confirmed")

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
        if self.ctl_pending:
            self._check_reported(cid, value)
        for d in self.derived.get(cid, ()):         # config channels calculated from this one
            self._value(d["id"], d["label"], value * d["scale"] + d["offset"], source, t)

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
        if cmd.isdigit():
            self._ctl_reply(int(cmd), line.kind, detail)
        self.stats["acks" if line.kind == "ACK" else "naks"] += 1
        what = f" ({p['text']})" if p else ""
        self._term("rx", line.kind, f"{line.kind} #{cmd}{what} {detail}".rstrip(), line,
                   level="ok" if line.kind == "ACK" else "err",
                   pretty=self._pretty_reply(line.kind, p["text"] if p else "", detail))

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
        if self.profile is not None and self.config_choice == "auto":
            self._drop_config()         # the device describes itself: that beats a guess from its text
        self.descriptor = desc
        self.desc_state = "ok"
        if self.profile is None:        # numbers read from its printf text before it described itself
            for cid in [c for c, ch in self.channels.items() if ch.get("source") == "compat"]:
                del self.channels[cid]
                self.samples.pop(cid, None)
                self.fresh.pop(cid, None)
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
        if self.profile is not None:    # a config the operator chose stays on top
            self._config_channels(self.profile)

    # ---------------------------------------------------------------- config
    def choose_config(self, choice: str):
        """The operator's pick for this link: "auto", "none" or a config name."""
        self.config_choice = choice
        self.changed = True
        if choice in ("auto", "none"):
            if self.profile is not None:
                self._drop_config()
            if choice == "auto":
                self.note("info", "config: automatic (recognised from the device's output, if it matches one)")
            else:
                self.note("info", "config: none; names and groups are guessed from the text")
            return
        cfg = next((c for c in self.profiles if c["name"] == choice), None)
        if cfg is None:
            self.note("err", f"config '{choice}' not found; using automatic")
            self.config_choice = "auto"
            return
        self._use_config(cfg, f"config: using {cfg['name']} ({cfg['file']}, {cfg['source']})")

    def set_configs(self, configs: list):
        """The list of known configs changed (an upload). Re-apply the one in use from the new list."""
        self.profiles = configs
        if self.profile is not None:
            new = next((c for c in configs if c["name"] == self.profile["name"]), None)
            if new is None:
                self._drop_config()
            elif new is not self.profile:
                self._use_config(new, f"config: {new['name']} updated")

    def _use_config(self, cfg: dict, message: str):
        if self.profile is not None:
            self._drop_config()
        self.profile = cfg
        self._config_channels(cfg)
        self.changed = True
        self.note("info", message)

    def _config_channels(self, cfg: dict):
        """Give the config's channels their names, units and ranges. Samples already received
        stay: only how they are described changes."""
        self.derived = {}
        for ch in cfg["channels"]:
            cid = ch["id"]
            if cid not in self.config_prev:
                self.config_prev[cid] = self.channels.get(cid)
            self.channels[cid] = dict(cfg["desc"]["items"][cid], source="D")
            self.samples.setdefault(cid, deque(maxlen=SAMPLE_HISTORY_MAX))
            if "from" in ch:
                self.derived.setdefault(ch["from"], []).append(ch)
        self.changed = True

    def _drop_config(self):
        """Undo _config_channels: channels go back to what the device itself said about them."""
        self.profile = None
        self.derived = {}
        for cid, before in self.config_prev.items():
            if before is not None:
                self.channels[cid] = before
            elif self.samples.get(cid):
                self.channels[cid] = {"label": cid, "source": "compat"}
            else:
                self.channels.pop(cid, None)
                self.samples.pop(cid, None)
        self.config_prev = {}
        if self.descriptor is not None and self.desc_state == "ok":
            for iid, item in self.descriptor["items"].items():
                if item["kind"] in ("CH", "SP"):
                    self.channels[iid] = dict(item, source="D")
                    self.samples.setdefault(iid, deque(maxlen=SAMPLE_HISTORY_MAX))
        self.changed = True

    def config_desc(self):
        """The config in use, in descriptor shape (what the dashboard builds from), or None."""
        return self.profile["desc"] if self.profile is not None else None

    # -------------------------------------------------------------- controls
    def controls(self) -> list:
        if self.profile is not None and self.config_choice not in ("auto", "none"):
            return controls.from_profile(self.profile)
        if self.descriptor is not None and self.desc_state == "ok":
            return controls.from_descriptor(self.descriptor)
        if self.profile is not None:
            return controls.from_profile(self.profile)
        return []

    def control_value(self, c: dict):
        """The device-reported value: never what the PC last sent."""
        if c["kind"] in ("MODE", "SW"):
            return self.states.get(c["id"])
        if c["kind"] == "ACTION":
            # v2: a channel "<action id>_<param id>" reports a parameter's current value (e.g.
            # SWEEPPID_Kp): the screen starts the action's fields from these.
            vals = {}
            for p in c.get("params", []):
                hist = self.samples.get(f"{c['id']}_{p['id']}")
                if hist:
                    vals[p["id"]] = hist[-1][1]
            return vals or None
        hist = self.samples.get(c.get("report") or "")
        return hist[-1][1] if hist else None

    def apply_control(self, cid: str, value, confirmed: bool = False, override: bool = False) -> dict:
        """Validate, send and start tracking a change. Returns {"ok": bool, ...}."""
        c = next((x for x in self.controls() if x["id"] == cid), None)
        if c is None:
            return {"ok": False, "reason": f"no control {cid} on this device"}
        if not self.connected:
            return {"ok": False, "reason": "device not connected"}
        current = self.control_value(c)
        override = override and c["source"] == "descriptor"    # only v2 devices understand OVERRIDE
        v, err = controls.validate(c, value, current, confirmed, override)
        if err == "override":
            to = float(value) if c["kind"] == "SP" else value
            return {"ok": False, "override": True, "kind": c["kind"], "from": current, "to": to}
        if err == "confirm":
            to = float(value) if c["kind"] == "SP" else str(value)
            return {"ok": False, "confirm": True, "kind": c["kind"], "from": current, "to": to}
        if err:
            self._new_entry(c, current, value, "", "blocked", err)   # logged, never sent
            return {"ok": False, "reason": err}
        past = override and controls.needs_override(c, v)
        text = controls.command_text(c, v, past)
        sent = self.send_command(text) if self.framed else self.send_raw(text)
        if not sent:
            return {"ok": False, "reason": "could not send"}
        self.ctl_pending[cid] = self._new_entry(c, current, v, text, "sent",
                                                "override: past the normal limits" if past else "")
        self.changed = True
        return {"ok": True, "text": text}

    def _new_entry(self, c: dict, current, to, text: str, state: str, reason: str = "") -> dict:
        self.cmd_n += 1
        entry = {"n": self.cmd_n, "t": _now_ms(), "sid": self.sid,
                 "id": c["id"], "label": c["label"], "unit": c.get("unit", ""), "from": current, "to": to,
                 "kind": c["kind"], "report": c.get("report"),
                 "text": text, "state": state, "reason": reason, "applied": None,
                 "seq": self.cmd_seq if self.framed and text else None, "t_mono": time.monotonic(),
                 "control": c}
        self.cmd_log.append(entry)
        self._log(entry)
        return entry

    def _ctl_reply(self, seq: int, kind: str, detail: str):
        for p in self.ctl_pending.values():
            if p["seq"] != seq or p["state"] not in ("sent", "queued"):
                continue
            if kind == "NAK":
                self._ctl_state(p, "failed", detail or "refused")
            elif kind == "TIMEOUT":
                self._ctl_state(p, "failed", detail)
            elif p["control"]["source"] == "descriptor":
                # ACK,<seq>,<id>=<applied value>: the device tells us what it actually set.
                _, _, applied = detail.partition("=")
                p["applied"] = applied or None
                self._ctl_state(p, "confirmed")
            else:
                self._ctl_state(p, "queued")   # Lab-firmware-style: ACK = queued; the firmware's reply confirms
            return

    def _check_reported(self, cid: str, value):
        for p in self.ctl_pending.values():
            c = p["control"]
            if p["state"] in ("sent", "queued") and c.get("report", c["id"]) == cid and c["kind"] != "ACTION":
                if controls.matches(c, p["to"], value):
                    p["applied"] = controls.fmt(value) if isinstance(value, float) else value
                    self._ctl_state(p, "confirmed")

    def _ctl_state(self, p: dict, state: str, reason: str = ""):
        p["state"], p["reason"] = state, reason
        self.changed = True
        self._log(p)
        level = {"confirmed": "ok", "failed": "err", "unconfirmed": "warn"}.get(state)
        if level:
            to = p["to"]
            to = controls.fmt(to) if isinstance(to, float) else \
                ", ".join(f"{k} {controls.fmt(v)}" for k, v in to.items()) if isinstance(to, dict) else to
            what = f"{p['label']} -> {to}"
            self.note(level, f"control {what}: {state}{': ' + reason if reason else ''}")

    def _log(self, entry: dict):
        self.log_fresh.append(entry)
        if self.log_hook:
            self.log_hook(entry)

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
        self._term("tx", "cmd", f"#{seq} {text}", pretty=self._pretty_cmd(text))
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
                nice = self._pretty_cmd(p["text"])
                self._term("tx", "cmd", f"#{seq} {p['text']}  (resend {p['resends']}, no reply yet)",
                           pretty=f"{nice} (sent again: no answer yet)" if nice else None)
            else:
                del self.pending[seq]
                self.stats["timeouts"] += 1
                self.note("err", f"#{seq} ({p['text']}) was never acknowledged")
                self._ctl_reply(seq, "TIMEOUT", "no reply")

        for p in self.ctl_pending.values():          # profile devices: their reply never came
            if p["state"] in ("sent", "queued") and t - p["t_mono"] > controls.CONFIRM_TIMEOUT_S + \
                    (ACK_TIMEOUT_S * (MAX_RESENDS + 1) if p["seq"] is not None else 0):
                self._ctl_state(p, "unconfirmed", "the device did not report the new value")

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

    # ------------------------------------------------------- readable terminal
    def _item(self, cid: str) -> dict:
        """What is known about an id: its channel, else its descriptor/config item."""
        if cid in self.channels:
            return self.channels[cid]
        for d in (self.config_desc(), self.descriptor):
            if d and cid in d.get("items", {}):
                return d["items"][cid]
        return {}

    @staticmethod
    def _num(raw) -> str:
        try:
            v = float(raw)
        except (TypeError, ValueError):
            return str(raw)
        return f"{v:.4g}" if abs(v) < 1e5 else f"{v:.0f}"

    def _with_unit(self, cid: str, raw) -> str:
        it = self._item(cid)
        if it.get("kind") == "SW":
            return "on" if str(raw) == "1" else "off"
        unit = it.get("unit") or ""
        return f"{self._num(raw) if it.get('kind') != 'MODE' else raw}{' ' + unit if unit else ''}"

    def _pretty_values(self, f: list) -> str:
        parts = []
        for i in range(0, len(f) - 1, 2):
            it = self._item(f[i])
            parts.append(f"{it.get('label') or f[i]} {self._with_unit(f[i], f[i + 1])}")
        return " · ".join(parts)

    def _control(self, cid: str):
        return next((c for c in self.controls() if c["id"] == cid), None)

    def _pretty_cmd(self, text: str):
        """'SET,TEGCO2,42' -> 'Set tEGCO2 to 42 mmHg'. None if there is nothing better to say."""
        f = text.split(",")
        override = f[-1] == "OVERRIDE"
        if override:
            f = f[:-1]
        tag = " (override)" if override else ""
        verb = f[0]
        if verb == "SET" and len(f) >= 3:
            c = self._control(f[1])
            label = c["label"] if c else (self._item(f[1]).get("label") or f[1])
            return f"Set {label} to {self._with_unit(f[1], f[2])}{tag}"
        if verb == "DO" and len(f) >= 2:
            c = self._control(f[1])
            label = c["label"] if c else f[1]
            names = [p["label"] for p in (c or {}).get("params", [])]
            vals = [f"{names[i] if i < len(names) else '#' + str(i + 1)} {self._num(v)}" for i, v in enumerate(f[2:])]
            return f"{label}{': ' + ', '.join(vals) if vals else ''}{tag}"
        if verb == "DESC":
            return "Asked the device to describe itself"
        if verb == "GET":
            return "Asked for its current settings" if len(f) == 1 else f"Asked for {self._item(f[1]).get('label') or f[1]}"
        return None

    def _pretty_reply(self, kind: str, cmd_text: str, detail: str):
        what = self._pretty_cmd(cmd_text) if cmd_text else None
        if kind == "NAK":
            return f"✗ {what or cmd_text or 'Command'} refused: {REASONS.get(detail, detail or 'no reason given')}"
        verb = cmd_text.split(",")[0] if cmd_text else ""
        key, _, value = detail.partition("=")
        if verb == "SET" and value:
            c = self._control(key)
            return f"✓ {c['label'] if c else key} = {self._with_unit(key, value)}"
        if verb == "DO":
            c = self._control(key or cmd_text.split(",")[1])
            names = [p["label"] for p in (c or {}).get("params", [])]
            vals = [f"{names[i] + ' ' if i < len(names) else ''}{self._num(v)}" for i, v in enumerate(value.split(";"))] \
                if value else []
            return f"✓ {c['label'] if c else key} applied{': ' + ', '.join(vals) if vals else ''}"
        if verb == "DESC":
            return "✓ The device is sending its description"
        if verb == "GET" and detail:
            return "✓ Settings: " + ", ".join(
                f"{self._item(k).get('label') or k} {self._with_unit(k, v)}"
                for k, _, v in (p.partition("=") for p in detail.split(";")))
        return f"✓ {what or cmd_text or 'Command'} done" if (what or cmd_text) else None

    def _term(self, direction: str, kind: str, text: str, line=None, level: str = "", pretty=None):
        item = {"t": _now_ms(), "dir": direction, "kind": kind, "text": text, "level": level}
        if pretty and pretty != text:
            item["pretty"] = pretty         # the readable form; "text" stays raw (recordings use it)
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
            "alarms": list(self.alarms.values()),
            "profile": self.profile["name"] if self.profile else None,
            "config": self.config_desc(),
            "config_choice": self.config_choice,
            # A link that has never been connected has nothing to control yet (even if a setup
            # file is remembered for it): no controls, so it isn't taken for a device on screen.
            "controls": [dict(c, value=self.control_value(c),
                              pending=_public(self.ctl_pending.get(c["id"])))
                         for c in (self.controls() if self.started_at is not None else [])],
            "stats": dict(self.stats, pending=len(self.pending),
                          idle_s=None if self.last_rx is None else round(time.monotonic() - self.last_rx, 1)),
            "channels": self.channels,
        }


def _public(entry):
    """A command-log entry as the browser sees it (without the internal references)."""
    if entry is None:
        return None
    return {k: v for k, v in entry.items() if k not in ("control", "t_mono")}
