"""The Hub connects device sessions to browser tabs.

    transports --bytes--> Session --(outbox, samples, summary)--> Hub --JSON--> browser tabs
    browser tabs --JSON (send, serial_open, ...)--> Hub --> Session --> transport

Everything runs on the single asyncio loop thread, so no locks are needed.
Messages to the browser are batched every FLUSH_S: at 50 Hz one message per record per tab
would be wasteful, and the eye can't follow faster than ~10 updates a second anyway.
"""

import asyncio
import csv
import json
import time
from datetime import datetime
from pathlib import Path

from . import __version__, controls
from .layouts import LayoutStore
from .recorder import Recording
from .session import Session, _public
from .transports import serial_port
from .transports.tcp import TcpServer, local_ip

FLUSH_S = 0.1           # batch terminal lines + values to the browser this often
SUMMARY_S = 1.0         # resend link stats at least this often


def _columns(points) -> list:
    """[(t, v), ...] -> [[t, ...], [v, ...]]: the column layout uPlot draws from directly."""
    return [[p[0] for p in points], [p[1] for p in points]]


class Hub:
    def __init__(self, tcp_port: int | None, log_dir: Path | None = None):
        self.profiles = controls.load_profiles()
        # Arm-to-edit: one switch for the whole screen. Controls are refused unless armed;
        # it switches itself off ARM_S after the last change (or when asked).
        self.armed_until = 0.0          # monotonic time; 0 = locked
        self.log_dir = log_dir if log_dir is not None else Path.cwd() / "logs"
        self.layouts = LayoutStore(self.log_dir.parent / "layouts")
        self.rec_root = self.log_dir.parent / "recordings"
        self.recording = None           # the Recording being written, or None
        self.rec_states = {}            # sid -> MODE/SW states already written
        self.rec_msg_t = 0.0            # when the recording status last went to the browsers
        self.clients = set()
        self.sessions = {}               # sid -> Session
        self.serial_links = {}           # sid -> SerialLink (open ports only)
        self.tcp_port = tcp_port
        self.tcp = None
        self.tasks = []

    # ------------------------------------------------------------- lifecycle
    async def start(self):
        if self.tcp_port:
            s = self._session("tcp", "tcp", "Wi-Fi (ESP32)")
            self.tcp = TcpServer(s, self.tcp_port)
            try:
                await self.tcp.start()
            except OSError as e:
                self.tcp = None
                s.note("err", f"cannot listen on TCP port {self.tcp_port}: {e}")
        self.tasks.append(asyncio.create_task(self._pump()))

    async def stop(self):
        for t in self.tasks:
            t.cancel()
        if self.recording:              # server shutting down: close the files properly
            self.recording.stop()
            self.recording = None
        for link in list(self.serial_links.values()):
            link.close()
        if self.tcp:
            await self.tcp.stop()

    def _session(self, sid, transport, label) -> Session:
        if sid not in self.sessions:
            s = Session(sid, transport, label, self.profiles)
            s.log_hook = self.write_command_log
            self.sessions[sid] = s
        return self.sessions[sid]

    # ------------------------------------------------------- arm + commands
    def armed_s(self) -> int:
        return max(0, round(self.armed_until - time.monotonic()))

    def _arm_msg(self) -> dict:
        return {"type": "arm", "remaining": self.armed_s(), "period": controls.ARM_S}

    # ------------------------------------------------------------- recording
    @staticmethod
    def device_info(s) -> dict:
        """What a device looked like, for session.json (replay rebuilds the screen from it)."""
        d = s.descriptor if s.desc_state == "ok" else None
        return {"name": f"{d['name']} {d['fw']}".strip() if d else (s.profile["name"] if s.profile else s.label),
                "link": s.label, "transport": s.transport, "descriptor": d,
                "profile": s.profile["name"] if s.profile else None, "channels": s.channels,
                "controls": [{k: v for k, v in c.items() if k != "value"} for c in s.controls()],
                "started_at": s.started_at}

    def _rec_msg(self) -> dict:
        r = self.recording
        if r is None:
            return {"type": "recording", "active": False}
        return {"type": "recording", "active": True, "name": r.name, "started_ms": r.started_ms,
                "samples": r.samples, "notes": r.notes}

    async def record_start(self, name: str, layout_key):
        if self.recording:
            return
        devices = {sid: self.device_info(s) for sid, s in self.sessions.items() if s.channels}
        layout = self.layouts.load(layout_key) if layout_key else None
        try:
            self.recording = Recording(self.rec_root, name, devices, layout_key, layout)
        except OSError as e:
            await self.broadcast({"type": "recording", "active": False, "error": f"cannot start: {e}"})
            return
        self.rec_states = {sid: dict(s.states) for sid, s in self.sessions.items()}
        for sid, s in self.sessions.items():            # the starting states, so replay knows them
            for cid, v in s.states.items():
                self.recording.add_state(sid, cid, v)
        await self.broadcast(self._rec_msg())

    async def record_stop(self, error: str = ""):
        r, self.recording = self.recording, None
        if r is None:
            return
        try:
            r.stop()
        except OSError as e:
            error = error or str(e)
        msg = {"type": "recording", "active": False, "stopped": r.name}
        if error:
            msg["error"] = error
        await self.broadcast(msg)

    def _record(self, s, fresh_data, items):
        """Called from the pump with what is about to go to the browsers."""
        r = self.recording
        if fresh_data:
            r.add_samples(s.sid, fresh_data)
        for it in items:
            if it["dir"] == "sys" or it["level"] in ("warn", "err"):
                r.add_event(s.sid, it["level"] or "info", it["text"], it["t"])
        last = self.rec_states.setdefault(s.sid, {})
        for cid, v in s.states.items():
            if last.get(cid) != v:
                last[cid] = v
                r.add_state(s.sid, cid, v)
        if s.channels and (s.sid not in r.devices or s.changed):
            r.devices[s.sid] = self.device_info(s)

    def write_command_log(self, e: dict):
        """Every control command and every change of its state, one CSV row each, so there
        is a record on disk of what was asked of the device and what it answered."""
        try:
            self.log_dir.mkdir(parents=True, exist_ok=True)
            path = self.log_dir / f"commands-{datetime.now():%Y%m%d}.csv"
            new = not path.exists()
            with path.open("a", newline="", encoding="utf-8") as f:
                w = csv.writer(f)
                if new:
                    w.writerow(["pc_time", "link", "n", "control", "from", "to", "unit", "sent", "state", "applied", "reason"])
                w.writerow([datetime.now().isoformat(timespec="milliseconds"), e["sid"], e["n"], e["label"],
                            e["from"], e["to"], e["unit"], e["text"], e["state"], e["applied"] or "", e["reason"]])
        except OSError as err:          # a full disk must not stop the controls
            print(f"command log not written: {err}")
        if self.recording:
            to = e["to"] if not isinstance(e["to"], float) else controls.fmt(e["to"])
            self.recording.add_event(e["sid"], "command",
                                     f"{e['label']}: {e['from']} -> {to} ({e['text'] or 'not sent'}) {e['state']}"
                                     f"{' ' + e['reason'] if e['reason'] else ''}".strip())

    # ------------------------------------------------------- to the browser
    async def _send(self, ws, msg: dict):
        try:
            await ws.send_str(json.dumps(msg))
        except (ConnectionResetError, RuntimeError):
            self.clients.discard(ws)

    async def broadcast(self, msg: dict):
        for ws in list(self.clients):
            await self._send(ws, msg)

    def _sessions_msg(self) -> dict:
        return {"type": "sessions", "list": [s.summary() for s in self.sessions.values()]}

    async def add_client(self, ws):
        """New browser tab: send it everything it needs to draw the current state."""
        self.clients.add(ws)
        await self._send(ws, {"type": "hello", "version": __version__,
                              "tcp": {"port": self.tcp_port if self.tcp else None, "ip": local_ip()}})
        await self._send(ws, self._sessions_msg())
        for s in self.sessions.values():
            # The newest items are still in the outbox and reach this tab with the next
            # flush, so replay only the part of the history that was already sent.
            past = list(s.history)[:max(0, len(s.history) - len(s.outbox))]
            if past:
                await self._send(ws, {"type": "term", "sid": s.sid, "items": past, "replay": True})
            # Same for samples: everything kept, minus what is still waiting in s.fresh.
            data = {}
            for cid, hist in s.samples.items():
                keep = len(hist) - len(s.fresh.get(cid, ()))
                if keep > 0:
                    data[cid] = _columns(list(hist)[:keep])
            if data:
                await self._send(ws, {"type": "samples", "sid": s.sid, "data": data, "replay": True})
        await self._send(ws, {"type": "ports", "list": serial_port.available_ports()})
        await self._send(ws, self._arm_msg())
        await self._send(ws, self._rec_msg())
        log = [_public(e) for s in self.sessions.values() for e in s.cmd_log]
        if log:
            await self._send(ws, {"type": "cmdlog", "entries": log, "replay": True})

    def remove_client(self, ws):
        self.clients.discard(ws)

    async def _pump(self):
        last_summary = 0.0
        last_arm = None
        while True:
            await asyncio.sleep(FLUSH_S)
            changed = False
            if self.recording and time.monotonic() - self.rec_msg_t >= 1.0:
                self.rec_msg_t = time.monotonic()
                await self.broadcast(self._rec_msg())    # sample count, once a second
            if self.armed_until and time.monotonic() >= self.armed_until:
                self.armed_until = 0.0          # lock again by itself
            arm = self.armed_s()
            if arm != last_arm:
                last_arm = arm
                await self.broadcast(self._arm_msg())
            for s in self.sessions.values():
                s.tick()
                items, data = s.outbox, ({cid: _columns(pts) for cid, pts in s.fresh.items()} if s.fresh else {})
                if self.recording:
                    try:
                        self._record(s, data, items)
                    except OSError as e:                  # full disk etc.: stop recording, keep going
                        await self.record_stop(f"recording stopped: {e}")
                if s.outbox:
                    s.outbox = []
                    await self.broadcast({"type": "term", "sid": s.sid, "items": items})
                if s.log_fresh:
                    entries, s.log_fresh = s.log_fresh, []
                    await self.broadcast({"type": "cmdlog", "entries": [_public(e) for e in entries]})
                if s.fresh:
                    s.fresh = {}
                    await self.broadcast({"type": "samples", "sid": s.sid, "data": data})
                changed |= s.changed
                s.changed = False
            t = time.monotonic()
            if changed or t - last_summary >= SUMMARY_S:
                last_summary = t
                await self.broadcast(self._sessions_msg())

    # ----------------------------------------------------- from the browser
    async def handle(self, ws, msg: dict):
        kind = msg.get("type")
        if kind == "send":
            s = self.sessions.get(msg.get("sid"))
            text = str(msg.get("text", "")).strip()
            if s and text:
                (s.send_raw if msg.get("raw") else s.send_command)(text)
        elif kind == "arm":
            self.armed_until = time.monotonic() + controls.ARM_S if msg.get("on") else 0.0
            await self.broadcast(self._arm_msg())
        elif kind == "control":
            await self._send(ws, {"type": "control_result", "req": msg.get("req"), **self._control(msg)})
        elif kind == "record_start":
            await self.record_start(str(msg.get("name", "")), msg.get("layout_key"))
        elif kind == "record_stop":
            await self.record_stop()
        elif kind == "note":
            text = " ".join(str(msg.get("text", "")).split())[:500]
            if self.recording and text:
                self.recording.add_event("", "note", text)
                await self.broadcast(self._rec_msg())
        elif kind == "layout_get":
            key = str(msg.get("key", ""))
            await self._send(ws, {"type": "layout", "key": key, "layout": self.layouts.load(key)})
        elif kind == "layout_save":
            key = str(msg.get("key", ""))
            if msg.get("layout") is None:
                self.layouts.delete(key)        # "reset to automatic"
            elif err := self.layouts.save(key, msg.get("layout")):
                await self._send(ws, {"type": "layout_error", "key": key, "reason": err})
                return
            # Other open tabs showing the same device follow along.
            for other in list(self.clients):
                if other is not ws:
                    await self._send(other, {"type": "layout", "key": key, "layout": msg.get("layout")})
        elif kind == "list_ports":
            await self._send(ws, {"type": "ports", "list": serial_port.available_ports()})
        elif kind == "serial_open":
            await self._serial_open(ws, str(msg.get("port", "")), int(msg.get("baud", 115200)))
        elif kind == "serial_close":
            link = self.serial_links.pop(msg.get("sid"), None)
            if link:
                link.close()

    def _control(self, msg: dict) -> dict:
        s = self.sessions.get(msg.get("sid"))
        if s is None:
            return {"ok": False, "reason": "unknown link"}
        if not self.armed_s():
            return {"ok": False, "reason": "locked: press Arm first"}
        result = s.apply_control(str(msg.get("id", "")), msg.get("value"), bool(msg.get("confirmed")))
        if result.get("ok"):
            self.armed_until = time.monotonic() + controls.ARM_S   # using it keeps it armed
        return result

    async def _serial_open(self, ws, port: str, baud: int):
        if not port:
            return
        sid = f"serial:{port}"
        s = self._session(sid, "serial", f"USB {port}")
        old = self.serial_links.pop(sid, None)
        if old is not None:
            if s.conn is old:
                self.serial_links[sid] = old
                return                   # already open
            old.close()                  # left over from an unplugged cable
        link = serial_port.SerialLink(s, asyncio.get_running_loop(), port, baud)
        try:
            await asyncio.get_running_loop().run_in_executor(None, link.open_port)
        except Exception as e:
            s.note("err", f"cannot open {port}: {e}")
            return
        self.serial_links[sid] = link
        link.start()
