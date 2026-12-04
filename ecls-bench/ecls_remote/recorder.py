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
the browser is closed, the device is unplugged (a gap, then it continues) or the page reloads.
Every second the files are written through to the disk (fsync), so a crash or power cut loses at
most the last second; session.json is refreshed every 10 s, and a recording left unfinished
that way is finished at the next start (recover_unfinished: end time, samples_wide.csv).
While recording, the computer is kept from going to sleep (awake.py). A full disk stops the
recording and says so; it never stops the data flow.
"""

import csv
import json
import os
import re
import time
from datetime import datetime
from pathlib import Path

FLUSH_S = 1.0
SESSION_EVERY_S = 10.0       # session.json (devices, sample count) refreshed this often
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
        self._last_session = time.monotonic()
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
            for f in (self._samples_f, self._events_f, self._term_f):
                f.flush()
                os.fsync(f.fileno())          # on the disk itself, not just in the OS's buffers
            self._last_flush = time.monotonic()

    def tick(self):
        """Called a few times a second by the Hub, data or not: nothing waits in memory for
        long, even when the device has gone quiet."""
        self._maybe_flush()
        if time.monotonic() - self._last_session >= SESSION_EVERY_S:
            self._last_session = time.monotonic()
            self.write_session()

    def write_session(self, stopped_ms: int | None = None):
        info = {"name": self.name, "started": _iso(self.started_ms), "started_ms": self.started_ms,
                "stopped": _iso(stopped_ms) if stopped_ms else None, "stopped_ms": stopped_ms,
                "samples": self.samples, "devices": self.devices,
                "layout_key": self.layout_key, "layout": self.layout,
                "files": {"samples": "samples.csv", "wide": "samples_wide.csv", "events": "events.csv",
                          "terminal": "terminal.csv"}}
        _write_json(self.dir / "session.json", info)

    # ------------------------------------------------------------------- stop
    def stop(self):
        stopped = int(time.time() * 1000)
        self._samples_f.close()
        self._events_f.close()
        self._term_f.close()
        self.write_session(stopped)
        write_wide(self.dir)
        return stopped


MERGE_MS = 2        # samples_wide.csv: a moment this close after the last one, with none of its
                    # columns, is the same moment (one control cycle split by a millisecond)


def _printf_duplicates(folder: Path) -> set:
    """link/channel columns that were read from a device's printf text although the device also
    sent them as telemetry (it has a descriptor): recordings made before 2.4.3 have every value
    twice like that. Left out of samples_wide.csv; samples.csv keeps everything."""
    try:
        devices = json.loads((folder / "session.json").read_text(encoding="utf-8")).get("devices") or {}
    except (OSError, ValueError):
        return set()
    out = set()
    for sid, d in devices.items():
        if not isinstance(d, dict) or not d.get("descriptor") or d.get("profile"):
            continue
        for cid, ch in (d.get("channels") or {}).items():
            if isinstance(ch, dict) and ch.get("source") == "compat":
                out.add(f"{sid}/{cid}")
    return out


def write_wide(folder: Path):
    """samples.csv -> samples_wide.csv: one row per moment (one control cycle), one column per
    link/channel. Cells are empty where a channel had no sample at that moment."""
    rows, columns = {}, []
    seen = set()
    skip = _printf_duplicates(folder)
    with (folder / "samples.csv").open(newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            col = f"{r['link']}/{r['channel']}"
            if col in skip:
                continue
            if col not in seen:
                seen.add(col)
                columns.append(col)
            row = rows.setdefault(int(r["t_ms"]), {"time": r["time"], "t_s": r["t_s"]})
            row[col] = r["value"]
    merged, last_t = [], None
    for t in sorted(rows):
        row = rows[t]
        prev = merged[-1] if merged else None
        if prev is not None and t - last_t <= MERGE_MS and not any(c in prev for c in row if c in seen):
            prev.update({c: v for c, v in row.items() if c in seen})
        else:
            merged.append(row)
        last_t = t
    with (folder / "samples_wide.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["time", "t_s"] + columns)
        for row in merged:
            w.writerow([row["time"], row["t_s"]] + [row.get(c, "") for c in columns])


def _write_json(path: Path, info: dict):
    """Written to a temporary file, then renamed: a crash never leaves half a session.json."""
    tmp = path.with_suffix(".json.tmp")
    with tmp.open("w", encoding="utf-8") as f:
        f.write(json.dumps(info, indent=1))
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(path)


def recover_unfinished(root: Path) -> list:
    """Recordings that never got their Stop (ECLS-Remote crashed, the computer lost power):
    give them an end time (their last sample) and samples_wide.csv, so they list and replay
    like any other. Call only when nothing is recording. Returns the names recovered."""
    done = []
    if not root.is_dir():
        return done
    for d in root.iterdir():
        try:
            info = json.loads((d / "session.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if info.get("stopped_ms"):
            continue
        last, count = info["started_ms"], 0
        try:
            with (d / "samples.csv").open(newline="", encoding="utf-8") as f:
                for r in csv.DictReader(f):
                    count += 1
                    last = max(last, int(r["t_ms"]))
            write_wide(d)
        except (OSError, ValueError, KeyError):
            pass                              # a torn last line: keep what could be read
        info.update(stopped_ms=last, stopped=_iso(last), samples=max(count, info.get("samples", 0)),
                    recovered="not stopped normally (crash or power cut): finished at the next start")
        try:
            _write_json(d / "session.json", info)
            done.append(info["name"])
        except OSError:
            pass
    return done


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
                    "samples": info.get("samples", 0), "recovered": bool(info.get("recovered")),
                    "devices": [dv.get("name") or sid for sid, dv in info.get("devices", {}).items()],
                    "path": str(d.resolve())})
    return out


if __name__ == "__main__":
    # Rebuild samples_wide.csv of recordings made earlier (samples.csv is not changed):
    #   python -m ecls_remote.recorder <recording folder> [more folders...]
    import sys
    if len(sys.argv) < 2:
        sys.exit("usage: python -m ecls_remote.recorder <recording folder>...")
    for arg in sys.argv[1:]:
        folder = Path(arg)
        if not (folder / "samples.csv").is_file():
            print(f"{folder}: no samples.csv, skipped")
            continue
        write_wide(folder)
        print(f"{folder}: samples_wide.csv rebuilt")
