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
