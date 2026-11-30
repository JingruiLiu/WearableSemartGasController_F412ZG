"""Recording (M7): everything that arrives while Record is on, written to a folder.

    recordings/<YYYYmmdd-HHMMSS>[ <name>]/
        samples.csv       every sample, one row each: when, which link, which channel, value
                          (MODE/SW states too, as their text). One row per sample, so channels
                          that appear halfway through a run need no special handling.
        samples_wide.csv  the same, one column per channel, written at Stop (for Excel)
        events.csv        notes, control commands and their outcome, every command sent (also typed
                          in the terminal), warnings and errors, connects and disconnects
        terminal.csv      every line in and out, exactly as in the Terminal tab (nothing left out)
        session.json      what was connected (descriptors, profiles, names, units, ranges),
                          the screen layout in use, start/stop time. Replay rebuilds the screen
                          from it.

The recorder lives on the server, where all data passes, so a recording keeps going even if
the browser is closed. Files are flushed every second; a full disk stops the recording and
says so, it never stops the data flow.
"""

import csv
import json
import re
import time
from datetime import datetime
from pathlib import Path

FLUSH_S = 1.0
NAME_RE = re.compile(r"[^A-Za-z0-9 _.-]+")


def _iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000).isoformat(timespec="milliseconds")


class Recording:
    def __init__(self, root: Path, name: str, devices: dict, layout_key, layout):
        self.started_ms = int(time.time() * 1000)
        stamp = datetime.fromtimestamp(self.started_ms / 1000).strftime("%Y%m%d-%H%M%S")
        clean = NAME_RE.sub("", name or "").strip()[:60]
        self.name = f"{stamp} {clean}".strip()
        self.dir = root / self.name
        self.dir.mkdir(parents=True, exist_ok=False)
        self.devices = devices              # sid -> what the device looked like (kept up to date)
        self.layout_key, self.layout = layout_key, layout
        self.samples = 0
        self.notes = []                     # [(t_ms, text)], also sent to browsers for plot markers
        self._samples_f = (self.dir / "samples.csv").open("w", newline="", encoding="utf-8")
        self._samples = csv.writer(self._samples_f)
        self._samples.writerow(["time", "t_ms", "t_s", "link", "channel", "value"])
        self._events_f = (self.dir / "events.csv").open("w", newline="", encoding="utf-8")
        self._events = csv.writer(self._events_f)
        self._events.writerow(["time", "t_ms", "t_s", "link", "type", "text", "data"])
        self._term_f = (self.dir / "terminal.csv").open("w", newline="", encoding="utf-8")
        self._term = csv.writer(self._term_f)
        self._term.writerow(["time", "t_ms", "t_s", "link", "direction", "kind", "level", "text"])
        self._last_flush = time.monotonic()
        self.write_session()

    # ------------------------------------------------------------------ write
    def add_samples(self, sid: str, data: dict):
        for cid, (ts, vs) in data.items():
            for t, v in zip(ts, vs):
                self._samples.writerow([_iso(t), t, round((t - self.started_ms) / 1000, 3), sid, cid, v])
                self.samples += 1
        self._maybe_flush()

    def add_state(self, sid: str, cid: str, value: str):
        t = int(time.time() * 1000)
        self._samples.writerow([_iso(t), t, round((t - self.started_ms) / 1000, 3), sid, cid, value])
        self.samples += 1

    def add_event(self, sid: str, kind: str, text: str, t: int | None = None, data: dict | None = None):
        """data: optional details as JSON (commands: which control, its channel, the new value),
        so replay can draw the same markers as the live screen."""
        t = t or int(time.time() * 1000)
        self._events.writerow([_iso(t), t, round((t - self.started_ms) / 1000, 3), sid, kind, text,
                               json.dumps(data) if data else ""])
        if kind == "note":
            self.notes.append((t, text))
            self.notes.sort()
        self._maybe_flush(force=kind == "note")

    def add_line(self, sid: str, item: dict):
        """One terminal line (in, out or a status message), as the Terminal tab shows it."""
        t = item.get("t") or int(time.time() * 1000)
        self._term.writerow([_iso(t), t, round((t - self.started_ms) / 1000, 3), sid, item.get("dir", ""),
                             item.get("kind", ""), item.get("level", ""), item.get("text", "")])

    def _maybe_flush(self, force=False):
        if force or time.monotonic() - self._last_flush >= FLUSH_S:
            self._samples_f.flush()
            self._events_f.flush()
            self._term_f.flush()
            self._last_flush = time.monotonic()

    def write_session(self, stopped_ms: int | None = None):
        info = {"name": self.name, "started": _iso(self.started_ms), "started_ms": self.started_ms,
                "stopped": _iso(stopped_ms) if stopped_ms else None, "stopped_ms": stopped_ms,
                "samples": self.samples, "devices": self.devices,
                "layout_key": self.layout_key, "layout": self.layout,
                "files": {"samples": "samples.csv", "wide": "samples_wide.csv", "events": "events.csv",
                          "terminal": "terminal.csv"}}
        tmp = self.dir / "session.json.tmp"
        tmp.write_text(json.dumps(info, indent=1), encoding="utf-8")
        tmp.replace(self.dir / "session.json")

    # ------------------------------------------------------------------- stop
    def stop(self):
        stopped = int(time.time() * 1000)
        self._samples_f.close()
        self._events_f.close()
        self._term_f.close()
        self.write_session(stopped)
        write_wide(self.dir)
        return stopped


def write_wide(folder: Path):
    """samples.csv -> samples_wide.csv: one row per moment, one column per link/channel.
    Cells are empty where a channel had no sample at that moment."""
    rows, columns = {}, []
    seen = set()
    with (folder / "samples.csv").open(newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            col = f"{r['link']}/{r['channel']}"
            if col not in seen:
                seen.add(col)
                columns.append(col)
            row = rows.setdefault(int(r["t_ms"]), {"time": r["time"], "t_s": r["t_s"]})
            row[col] = r["value"]
    with (folder / "samples_wide.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["time", "t_s"] + columns)
        for t in sorted(rows):
            row = rows[t]
            w.writerow([row["time"], row["t_s"]] + [row.get(c, "") for c in columns])


def list_recordings(root: Path) -> list:
    out = []
    if not root.is_dir():
        return out
    for d in sorted(root.iterdir(), reverse=True):
        try:
            info = json.loads((d / "session.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        end = info.get("stopped_ms") or int(time.time() * 1000)
        out.append({"name": info["name"], "started": info["started"], "done": bool(info.get("stopped_ms")),
                    "duration_s": round((end - info["started_ms"]) / 1000),
                    "samples": info.get("samples", 0),
                    "devices": [dv.get("name") or sid for sid, dv in info.get("devices", {}).items()],
                    "path": str(d.resolve())})
    return out
