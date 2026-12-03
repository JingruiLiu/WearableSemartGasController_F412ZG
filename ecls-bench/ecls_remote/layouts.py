"""Saved screen layouts (M4): one JSON file per device, in layouts/ next to logs/.

The browser decides the key: the device's descriptor checksum, the profile name, or the
set of channels (see workspace.js). So a layout is reused only for a device that describes
itself the same way; new firmware with other channels starts from the automatic layout.
Files are written to a temporary name and then renamed, so a crash never leaves half a file.
"""

import hashlib
import json
import os
from pathlib import Path

MAX_BYTES = 256 * 1024     # a layout is a few KB; refuse anything absurd


class LayoutStore:
    def __init__(self, directory: Path):
        self.dir = directory

    def _path(self, key: str) -> Path:
        digest = hashlib.sha1(key.encode()).hexdigest()[:16]   # safe file name for any key
        return self.dir / f"{digest}.json"

    def load(self, key: str):
        try:
            data = json.loads(self._path(key).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return data.get("layout") if data.get("key") == key else None

    def save(self, key: str, layout) -> str | None:
        """Returns None, or why it wasn't saved."""
        text = json.dumps({"key": key, "layout": layout}, indent=1)
        if len(text) > MAX_BYTES:
            return "layout too large"
        try:
            self.dir.mkdir(parents=True, exist_ok=True)
            path = self._path(key)
            tmp = path.with_suffix(".tmp")
            tmp.write_text(text, encoding="utf-8")
            os.replace(tmp, path)       # atomic on macOS and Windows
        except OSError as e:
            return str(e)
        return None

    def delete(self, key: str):
        try:
            self._path(key).unlink()
        except OSError:
            pass


# --------------------------------------------------------------------------- startup screens
BUILTIN_SCREENS = Path(__file__).parent / "screens"


def device_of(key: str):
    """'desc:ECLS wearable:1A2B' -> ('desc', 'ECLS wearable'). None for links, several devices."""
    if not key or " + " in key:
        return None
    kind, _, rest = key.partition(":")
    if kind == "desc":
        rest = rest.rpartition(":")[0]          # drop the descriptor checksum
    elif kind not in ("config", "profile"):
        return None
    return (kind, rest) if rest else None


class ScreenStore:
    """Startup screens: what a device's page looks like before anything is arranged on this PC
    (and what Reset layout goes back to). One file per device:
        {"device": "ECLS wearable", "match": "desc", "name": "...", "layout": {...}}
    Built-in ones ship in ecls_remote/screens/; "Save as startup screen" writes screens/ next to
    logs/, which wins over a built-in one for the same device. 'match' says which kind of key it
    is for (desc = the firmware's own descriptor, config = a setup file, profile), since a setup
    file can share the device's name but use other channel ids."""

    def __init__(self, directory: Path, builtin: Path = BUILTIN_SCREENS):
        self.dir = directory
        self.builtin = builtin

    def _files(self):
        for d in (self.builtin, self.dir):      # later wins
            try:
                yield from sorted(d.glob("*.json"))
            except OSError:
                pass

    def find(self, key: str):
        dev = device_of(key)
        if not dev:
            return None
        found = None
        for path in self._files():
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if (isinstance(data, dict) and isinstance(data.get("layout"), dict)
                    and data.get("device") == dev[1] and data.get("match", "desc") == dev[0]):
                found = data
        return found

    def startup(self, key: str):
        s = self.find(key)
        return s["layout"] if s else None

    def save(self, key: str, name: str, layout) -> str | None:
        dev = device_of(key)
        if not dev:
            return "a startup screen is for one device at a time"
        if not isinstance(layout, dict):
            return "no layout"
        layout = {k: v for k, v in layout.items() if k != "active"}
        text = json.dumps({"device": dev[1], "match": dev[0], "name": name or dev[1], "layout": layout}, indent=1)
        if len(text) > MAX_BYTES:
            return "layout too large"
        slug = "".join(c if c.isalnum() else "-" for c in dev[1].lower()).strip("-") or "device"
        try:
            self.dir.mkdir(parents=True, exist_ok=True)
            path = self.dir / f"{slug}.{dev[0]}.json"
            tmp = path.with_suffix(".tmp")
            tmp.write_text(text, encoding="utf-8")
            os.replace(tmp, path)
        except OSError as e:
            return str(e)
        return None
