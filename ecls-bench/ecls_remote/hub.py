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
import shutil
import time
from datetime import datetime
from pathlib import Path

from . import __version__, config, controls
from .layouts import LayoutStore, ScreenStore
from .awake import keep_awake
from .recorder import Recording, recover_unfinished
from .settings import Settings, list_dir, make_dir, shortcuts
from .session import Session, _public
from .transports import serial_port
from .transports.tcp import TcpServer, local_ip

FLUSH_S = 0.1           # batch terminal lines + values to the browser this often
SUMMARY_S = 1.0         # resend link stats at least this often


LOW_DISK_MB = 200           # warn while recording when less than this is left


def _columns(points) -> list:
    """[(t, v), ...] -> [[t, ...], [v, ...]]: the column layout uPlot draws from directly."""
    return [[p[0] for p in points], [p[1] for p in points]]


class Hub:
    def __init__(self, tcp_port: int | None, log_dir: Path | None = None):
        # Arm-to-edit: one switch for the whole screen. Controls are refused unless armed;
        # it switches itself off ARM_S after the last change (or when asked).
        self.armed_until = 0.0          # monotonic time; 0 = locked
        self.log_dir = log_dir if log_dir is not None else Path.cwd() / "logs"
        self.layouts = LayoutStore(self.log_dir.parent / "layouts")
        self.screens = ScreenStore(self.log_dir.parent / "screens")    # startup screens
        self.settings = Settings(self.log_dir.parent / "ecls-remote-settings.json")
        self.default_rec_root = self.log_dir.parent / "recordings"
        # Device configs: built-in ones plus those uploaded from the page (saved in configs/).
        self.config_dir = self.log_dir.parent / "configs"
        self.profiles, self.config_problems = config.load_all(self.config_dir)
        self.recording = None           # the Recording being written, or None
        self.rec_states = {}            # sid -> MODE/SW states already written
        self.rec_msg_t = 0.0            # when the recording status last went to the browsers
        self.quit_hook = None           # set by __main__: stops the program (Quit button)
        self.clients = set()
        self.sessions = {}               # sid -> Session
        self.serial_links = {}           # sid -> SerialLink (open ports only)
        self.tcp_port = tcp_port
        self.tcp = None
        self.tasks = []

    # ------------------------------------------------------------- lifecycle
    async def start(self):
        # Recordings that never got their Stop (crash, power cut) are finished first.
        try:
            self.recovered = recover_unfinished(self.rec_root)
        except OSError:
            self.recovered = []
        if self.tcp_port:
            s = self._session("tcp", "tcp", "Wi-Fi (ESP32)")
            self.tcp = TcpServer(s, self.tcp_port, allow=self._tcp_allowed)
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

    # ------------------------------------------------------ one device at a time
    # The screen shows one device. While one is connected, another link is refused (a USB port
    # isn't opened; the ESP32 is hung up on), and once a device connects, links left over from
    # an earlier one are forgotten, so nothing of the old device stays on the page.
    def connected_other(self, sid: str):
        return next((s for s in self.sessions.values() if s.sid != sid and s.connected), None)

    def _tcp_allowed(self) -> bool:
        other = self.connected_other("tcp")
        if other is None:
            return True
        now = time.monotonic()
        if now - getattr(self, "_tcp_refused_t", 0) > 30:     # say it once in a while, not every retry
            self._tcp_refused_t = now
            asyncio.get_running_loop().create_task(self.broadcast({"type": "notice", "text":
                f"The ESP32 (Wi-Fi) tried to connect, but {other.label} is connected: one device at a time. "
                "Disconnect it first."}))
        return False

    async def _forget_leftovers(self):
        live = [s for s in self.sessions.values() if s.connected]
        if not live:
            return
        for s in list(self.sessions.values()):
            # Only links that were really connected at some point: a link that never connected
            # (the idle Wi-Fi listener with a remembered setup file) has nothing to forget, and
            # forgetting it would just recreate it, over and over.
            if s is not live[0] and not s.connected and s.started_at is not None and (s.channels or s.controls()):
                await self._forget(s.sid)

    def _session(self, sid, transport, label) -> Session:
        if sid not in self.sessions:
            s = Session(sid, transport, label, self.profiles)
            s.log_hook = self.write_command_log
            for problem in self.config_problems:
                s.note("warn", f"config not loaded: {problem}")
            choice = (self.settings.get("device_configs") or {}).get(sid, "auto")
            if choice != "auto":
                s.choose_config(choice)             # remembered from last time for this link
            self.sessions[sid] = s
        return self.sessions[sid]

    # ------------------------------------------------------- arm + commands
    def armed_s(self) -> int:
        return max(0, round(self.armed_until - time.monotonic()))

    def _arm_msg(self) -> dict:
        return {"type": "arm", "remaining": self.armed_s(), "period": controls.ARM_S}

    # ------------------------------------------------------------- recording
    @property
    def rec_root(self) -> Path:
        chosen = self.settings.get("recordings_dir")
        return Path(chosen) if chosen else self.default_rec_root

    @rec_root.setter
    def rec_root(self, path):           # tests point it at a temporary folder
        self.default_rec_root = Path(path)
        self.settings.data["recordings_dir"] = None

    def _settings_msg(self) -> dict:
        return {"type": "settings", "recordings_dir": str(self.rec_root.resolve())}

    @staticmethod
    def device_info(s) -> dict:
        """What a device looked like, for session.json (replay rebuilds the screen from it)."""
        d = s.descriptor if s.desc_state == "ok" else None
        return {"name": f"{d['name']} {d['fw']}".strip() if d else (s.profile["name"] if s.profile else s.label),
                "link": s.label, "transport": s.transport, "descriptor": d,
                "profile": s.profile["name"] if s.profile else None, "config": s.config_desc(),
                "channels": s.channels,
                "controls": [{k: v for k, v in c.items() if k != "value"} for c in s.controls()],
                "started_at": s.started_at}

    def _rec_msg(self) -> dict:
        r = self.recording
        if r is None:
            return {"type": "recording", "active": False}
        return {"type": "recording", "active": True, "name": r.name, "started_ms": r.started_ms,
                "samples": r.samples, "notes": r.notes}

    async def record_start(self, name: str, layout_key, folder: str | None = None):
        if self.recording:
            return
        if not any(ch.isalnum() for ch in name):
            await self.broadcast({"type": "recording", "active": False, "error": "a recording needs a name"})
            return
        if folder:
            err = self.use_folder(folder)
            if err:
                await self.broadcast({"type": "recording", "active": False, "error": err})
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
        if not keep_awake(True):
            await self.broadcast({"type": "notice", "text": "Recording. This computer may still go to "
                                  "sleep on its own: check its power settings for long recordings."})
        free = self._free_mb()
        if free is not None and free < LOW_DISK_MB * 5:
            await self.broadcast({"type": "notice", "text": f"Recording, but only {free:.0f} MB free "
                                  f"on {self.rec_root}: it stops if the disk fills up."})
        await self.broadcast(self._rec_msg())

    def _free_mb(self):
        try:
            return shutil.disk_usage(self.rec_root).free / 1e6
        except OSError:
            return None

    async def record_stop(self, error: str = ""):
        r, self.recording = self.recording, None
        if r is None:
            return
        keep_awake(False)
        try:
            r.stop()
        except OSError as e:
            error = error or str(e)
        msg = {"type": "recording", "active": False, "stopped": r.name}
        if error:
            msg["error"] = error
        await self.broadcast(msg)

    def use_folder(self, folder: str) -> str | None:
        """Make `folder` the recordings folder (created if needed). Returns why not, or None."""
        p = Path(folder).expanduser()
        try:
            p.mkdir(parents=True, exist_ok=True)
            probe = p / ".ecls-remote-write-test"
            probe.write_text("ok")
            probe.unlink()
        except OSError as e:
            return f"can't write to {p}: {e.strerror or e}"
        self.settings.set("recordings_dir", str(p.resolve()))
        return None

    def _record(self, s, fresh_data, items):
        """Called from the pump with what is about to go to the browsers."""
        r = self.recording
        r.tick()                                     # written through to disk every second
        if fresh_data:
            r.add_samples(s.sid, fresh_data)
        for it in items:
            r.add_line(s.sid, it)                                  # everything, in terminal.csv
            if it["dir"] == "sys" or it["level"] in ("warn", "err", "alarm"):
                r.add_event(s.sid, it["level"] or "info", it["text"], it["t"])
            elif it["dir"] == "tx" and it.get("kind") != "hb":     # every command sent, typed ones too
                r.add_event(s.sid, "sent", it["text"], it["t"])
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
                                     f"{' ' + e['reason'] if e['reason'] else ''}".strip(),
                                     data={"id": e["id"], "label": e["label"], "kind": e.get("kind"),
                                           "report": e.get("report"), "to": e["to"], "state": e["state"]})

    # ------------------------------------------------------- to the browser
    async def _send(self, ws, msg: dict):
        try:
            await ws.send_str(json.dumps(msg))
        except (ConnectionResetError, RuntimeError):
            self.clients.discard(ws)

    async def broadcast(self, msg: dict):
        for ws in list(self.clients):
            await self._send(ws, msg)

    # --------------------------------------------------------------- configs
    def _configs_msg(self) -> dict:
        return {"type": "configs", "list": [config.summary(c) for c in self.profiles]}

    def config_text(self, file: str):
        """The file of a known config, for Download (only known configs, nothing else on disk).
        One file per device: if its screen was arranged on the page, that arrangement goes in
        as the file's 'screen', so the download is the whole setup, ready to share."""
        cfg = next((c for c in self.profiles if c["file"] == file), None)
        if not cfg:
            return None
        saved = self.layouts.load(config.layout_key(cfg["name"]))
        if not saved:
            return cfg["text"]
        data = json.loads(cfg["text"])
        data["screen"] = {k: v for k, v in saved.items() if k != "active"}
        return json.dumps(data, indent=2, ensure_ascii=False) + "\n"

    def _remember_choice(self, sid: str, choice: str):
        chosen = dict(self.settings.get("device_configs") or {})
        if choice == "auto":
            chosen.pop(sid, None)
        else:
            chosen[sid] = choice
        self.settings.set("device_configs", chosen)

    def config_upload(self, sid: str, filename: str, text: str) -> dict:
        """Check an uploaded config, save it in configs/, and use it for that link."""
        try:
            cfg = config.parse(text, source="uploaded")
        except config.ConfigError as e:
            return {"ok": False, "file": filename, "errors": e.problems}
        name = config.file_name(cfg["name"])
        try:
            self.config_dir.mkdir(parents=True, exist_ok=True)
            tmp = self.config_dir / (name + ".tmp")
            tmp.write_text(text, encoding="utf-8")
            tmp.replace(self.config_dir / name)
        except OSError as e:
            return {"ok": False, "file": filename, "errors": [f"could not save it: {e.strerror or e}"]}
        self.profiles, self.config_problems = config.load_all(self.config_dir)
        for s in self.sessions.values():
            s.set_configs(self.profiles)
        screen_key = None
        if cfg["screen"]:
            screen_key = config.layout_key(cfg["name"])
            self.layouts.delete(screen_key)
        s = self.sessions.get(sid)
        if s is not None:
            s.choose_config(cfg["name"])
            self._remember_choice(sid, cfg["name"])
        return {"ok": True, "file": filename, "name": cfg["name"], "saved": str(self.config_dir / name),
                "screen_key": screen_key}

    def config_delete(self, name: str) -> dict:
        """Delete an uploaded config. Links that used it fall back to a built-in config of the
        same name if there is one, otherwise to automatic. Built-in configs can't be deleted."""
        cfg = next((c for c in self.profiles if c["name"] == name), None)
        if cfg is None or cfg["source"] != "uploaded":
            return {"ok": False, "deleted": name, "errors": [f"'{name}' is not an uploaded config"]}
        try:
            (self.config_dir / cfg["file"]).unlink()
        except FileNotFoundError:
            pass                                    # already gone: the list just catches up
        except OSError as e:
            return {"ok": False, "deleted": name, "errors": [f"could not delete it: {e.strerror or e}"]}
        self.profiles, self.config_problems = config.load_all(self.config_dir)
        remaining = {c["name"] for c in self.profiles}
        for s in self.sessions.values():
            s.set_configs(self.profiles)
            if s.config_choice not in ("auto", "none") and s.config_choice not in remaining:
                s.choose_config("auto")
        chosen = self.settings.get("device_configs") or {}
        if any(v not in remaining for v in chosen.values()):
            self.settings.set("device_configs", {k: v for k, v in chosen.items() if v in remaining})
        return {"ok": True, "deleted": name, "file": cfg["file"]}

    def _sessions_msg(self) -> dict:
        return {"type": "sessions", "list": [s.summary() for s in self.sessions.values()]}

    async def add_client(self, ws):
        """New browser tab: send it everything it needs to draw the current state."""
        self.clients.add(ws)
        await self._send(ws, {"type": "hello", "version": __version__,
                              "tcp": {"port": self.tcp_port if self.tcp else None, "ip": local_ip()}})
        await self._send(ws, self._sessions_msg())
        if getattr(self, "recovered", None):             # said once, to the first tab that opens
            names, self.recovered = self.recovered, []
            await self._send(ws, {"type": "notice", "text": f"Finished {len(names)} recording(s) that were not "
                                  f"stopped normally (crash or power cut): {', '.join(names)}. Their data up to the "
                                  "last second is kept."})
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
        await self._send(ws, self._settings_msg())
        await self._send(ws, self._configs_msg())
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
            if self.recording and time.monotonic() - getattr(self, "_disk_t", 0) >= 60:
                self._disk_t = time.monotonic()          # once a minute: room left for the recording?
                free = self._free_mb()
                if free is not None and free < LOW_DISK_MB:
                    await self.broadcast({"type": "notice", "text": f"Only {free:.0f} MB left on the "
                                          f"recordings disk: the recording stops when it is full."})
            if self.armed_until and time.monotonic() >= self.armed_until:
                self.armed_until = 0.0          # lock again by itself
            arm = self.armed_s()
            if arm != last_arm:
                last_arm = arm
                await self.broadcast(self._arm_msg())
            for s in list(self.sessions.values()):     # a copy: a link can be forgotten meanwhile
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
            await self._forget_leftovers()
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
                # A typed change (SET, DO, or a device's own [..] command) needs the controls
                # unlocked, like the on-screen controls; typing it is its confirmation.
                changes = text.split(",")[0].upper() in ("SET", "DO") or text.startswith("[")
                if changes and not self.armed_s():
                    await self._send(ws, {"type": "notice", "text": "Not sent: unlock the controls first "
                                          "(Controls locked, top right). Typed changes need it too."})
                    return
                (s.send_raw if msg.get("raw") else s.send_command)(text)
                if changes:
                    self.armed_until = time.monotonic() + controls.ARM_S   # using it keeps it unlocked
        elif kind == "arm":
            self.armed_until = time.monotonic() + controls.ARM_S if msg.get("on") else 0.0
            await self.broadcast(self._arm_msg())
        elif kind == "control":
            await self._send(ws, {"type": "control_result", "req": msg.get("req"), **self._control(msg)})
        elif kind == "quit":
            # Quit button. Close the recording properly first, tell every tab, then stop.
            await self.record_stop()
            await self.broadcast({"type": "bye"})
            if self.quit_hook:
                self.quit_hook()
        elif kind == "record_start":
            await self.record_start(str(msg.get("name", "")), msg.get("layout_key"), msg.get("folder"))
            await self.broadcast(self._settings_msg())
        elif kind == "set_recordings_dir":
            err = self.use_folder(str(msg.get("path", "")))
            await self._send(ws, {"type": "folder_result", "error": err})
            await self.broadcast(self._settings_msg())
        elif kind == "list_dir":
            here = [{"label": "ECLS-Remote folder", "path": str(self.log_dir.parent.resolve())}]
            path = str(msg.get("path") or "")
            if msg.get("child"):                    # one folder further down (the server knows the OS separator)
                path = str(Path(path) / str(msg["child"]))
            listing = await asyncio.get_running_loop().run_in_executor(None, list_dir, path)
            await self._send(ws, {"type": "dir", **listing, "shortcuts": shortcuts(here)})
        elif kind == "make_dir":
            path, err = make_dir(str(msg.get("parent", "")), str(msg.get("name", "")))
            listing = list_dir(path or str(msg.get("parent", "")))
            await self._send(ws, {"type": "dir", **listing, "error": err or listing["error"],
                                  "shortcuts": shortcuts([{"label": "ECLS-Remote folder", "path": str(self.log_dir.parent.resolve())}])})
        elif kind == "record_stop":
            await self.record_stop()
        elif kind == "note":
            text = " ".join(str(msg.get("text", "")).split())[:500]
            if self.recording and text:
                # A note for a chosen moment (clicked on a plot), kept within the recording.
                now = int(time.time() * 1000)
                t = msg.get("t")
                t = min(now, max(self.recording.started_ms, int(t))) if isinstance(t, (int, float)) else now
                self.recording.add_event("", "note", text, t)
                await self.broadcast(self._rec_msg())
        elif kind == "layout_get":
            key = str(msg.get("key", ""))
            await self._send(ws, {"type": "layout", "key": key, "layout": self.layouts.load(key),
                                  "startup": self.screens.startup(key)})
        elif kind == "screen_save":
            # Edit layout > Save as startup screen: this arrangement becomes what the device's
            # page starts with (on any browser of this PC) and what Reset layout returns to.
            key = str(msg.get("key", ""))
            err = self.screens.save(key, str(msg.get("name", "")), msg.get("layout"))
            await self._send(ws, {"type": "screen_saved", "key": key, "ok": not err, "reason": err})
            if not err:
                for c in list(self.clients):
                    await self._send(c, {"type": "startup", "key": key, "startup": self.screens.startup(key)})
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
        elif kind == "config_upload":
            result = self.config_upload(str(msg.get("sid", "")), str(msg.get("file", "")), str(msg.get("text", "")))
            await self._send(ws, {"type": "config_result", **result})
            if result.get("screen_key"):
                # The uploaded file brings its own screen: it replaces the arrangement saved on
                # this PC, and every open page switches to it.
                await self.broadcast({"type": "layout", "key": result.pop("screen_key"), "layout": None})
            if result["ok"]:
                await self.broadcast(self._configs_msg())
                await self.broadcast(self._sessions_msg())
        elif kind == "config_delete":
            result = self.config_delete(str(msg.get("name", "")))
            await self._send(ws, {"type": "config_result", **result})
            if result["ok"]:
                await self.broadcast(self._configs_msg())
                await self.broadcast(self._sessions_msg())
        elif kind == "config_use":
            s = self.sessions.get(msg.get("sid"))
            choice = str(msg.get("choice", "auto"))
            if s and (choice in ("auto", "none") or any(c["name"] == choice for c in self.profiles)):
                s.choose_config(choice)
                self._remember_choice(s.sid, s.config_choice)
                await self.broadcast(self._sessions_msg())
        elif kind == "list_ports":
            await self._send(ws, {"type": "ports", "list": serial_port.available_ports()})
        elif kind == "serial_open":
            await self._serial_open(ws, str(msg.get("port", "")), int(msg.get("baud", 115200)))
        elif kind == "serial_close":
            link = self.serial_links.pop(msg.get("sid"), None)
            if link:
                link.close()
        elif kind == "forget":
            await self._forget(str(msg.get("sid", "")), by_user=True)
        elif kind == "ack_alarm":
            s = self.sessions.get(msg.get("sid"))
            if s:
                s.acknowledge(str(msg.get("code", "")))

    def _control(self, msg: dict) -> dict:
        s = self.sessions.get(msg.get("sid"))
        if s is None:
            return {"ok": False, "reason": "unknown link"}
        if not self.armed_s():
            return {"ok": False, "reason": "locked: press Arm first"}
        result = s.apply_control(str(msg.get("id", "")), msg.get("value"), bool(msg.get("confirmed")),
                                 bool(msg.get("override")))
        if result.get("ok"):
            self.armed_until = time.monotonic() + controls.ARM_S   # using it keeps it armed
        return result

    async def _forget(self, sid: str, by_user: bool = False):
        """Forget a link that is no longer connected: its channels, controls and widgets go
        (what it already wrote to a recording stays there). A USB port comes back when it is
        opened again; the Wi-Fi link gets a fresh, empty session and keeps listening.
        by_user (the Forget button): its remembered setup file is forgotten too."""
        s = self.sessions.get(sid)
        if s is None or s.connected:
            return
        if by_user and sid in (self.settings.get("device_configs") or {}):
            chosen = dict(self.settings.get("device_configs"))
            del chosen[sid]
            self.settings.set("device_configs", chosen)
        link = self.serial_links.pop(sid, None)
        if link:
            link.close()
        del self.sessions[sid]
        self.rec_states.pop(sid, None)
        if sid == "tcp" and self.tcp_port:
            fresh = self._session("tcp", "tcp", "Wi-Fi (ESP32)")
            if self.tcp:
                self.tcp.session = fresh
            else:
                fresh.note("err", f"cannot listen on TCP port {self.tcp_port}")
        await self.broadcast({"type": "forgotten", "sid": sid})
        await self.broadcast(self._sessions_msg())

    async def _serial_open(self, ws, port: str, baud: int):
        if not port:
            return
        sid = f"serial:{port}"
        other = self.connected_other(sid)
        if other is not None:
            await self._send(ws, {"type": "notice", "text":
                f"{other.label} is connected. One device at a time: disconnect it first (Links tab)."})
            return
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
