"""The Hub connects device sessions to browser tabs.

    transports --bytes--> Session --(outbox, samples, summary)--> Hub --JSON--> browser tabs
    browser tabs --JSON (send, serial_open, ...)--> Hub --> Session --> transport

Everything runs on the single asyncio loop thread, so no locks are needed.
Messages to the browser are batched every FLUSH_S: at 50 Hz one message per record per tab
would be wasteful, and the eye can't follow faster than ~10 updates a second anyway.
"""

import asyncio
import json
import time

from . import __version__
from .session import Session
from .transports import serial_port
from .transports.tcp import TcpServer, local_ip

FLUSH_S = 0.1           # batch terminal lines + values to the browser this often
SUMMARY_S = 1.0         # resend link stats at least this often


def _columns(points) -> list:
    """[(t, v), ...] -> [[t, ...], [v, ...]]: the column layout uPlot draws from directly."""
    return [[p[0] for p in points], [p[1] for p in points]]


class Hub:
    def __init__(self, tcp_port: int | None):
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
        for link in list(self.serial_links.values()):
            link.close()
        if self.tcp:
            await self.tcp.stop()

    def _session(self, sid, transport, label) -> Session:
        if sid not in self.sessions:
            self.sessions[sid] = Session(sid, transport, label)
        return self.sessions[sid]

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

    def remove_client(self, ws):
        self.clients.discard(ws)

    async def _pump(self):
        last_summary = 0.0
        while True:
            await asyncio.sleep(FLUSH_S)
            changed = False
            for s in self.sessions.values():
                s.tick()
                if s.outbox:
                    items, s.outbox = s.outbox, []
                    await self.broadcast({"type": "term", "sid": s.sid, "items": items})
                if s.fresh:
                    fresh, s.fresh = s.fresh, {}
                    data = {cid: _columns(pts) for cid, pts in fresh.items()}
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
        elif kind == "list_ports":
            await self._send(ws, {"type": "ports", "list": serial_port.available_ports()})
        elif kind == "serial_open":
            await self._serial_open(ws, str(msg.get("port", "")), int(msg.get("baud", 115200)))
        elif kind == "serial_close":
            link = self.serial_links.pop(msg.get("sid"), None)
            if link:
                link.close()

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
