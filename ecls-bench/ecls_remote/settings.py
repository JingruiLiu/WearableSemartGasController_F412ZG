"""User settings that outlive a restart (ecls-remote-settings.json, next to logs/), and the
folder browsing behind the page's "Choose…" folder browser for the recordings folder.

(Asking the operating system for its own folder window from this background program was
unreliable: on macOS it waits for a permission prompt or opens behind other windows. The page
lists folders through the server instead; it is on the same PC, so it sees the same folders.)
"""

import json
import os
import platform
from pathlib import Path

DEFAULTS = {"recordings_dir": None}     # None = recordings/ in the folder ECLS-Remote runs from


class Settings:
    def __init__(self, path: Path):
        self.path = path
        self.data = dict(DEFAULTS)
        try:
            self.data.update(json.loads(path.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            pass

    def get(self, key):
        return self.data.get(key)

    def set(self, key, value):
        self.data[key] = value
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, indent=1), encoding="utf-8")
        tmp.replace(self.path)


def _cloud_folders() -> list:
    """Synced folders of desktop apps (Dropbox, OneDrive, Google Drive), where they usually are.
    Recordings saved inside one are uploaded by that app: ECLS-Remote needs no account."""
    home = Path.home()
    found = []
    try:                                                    # Dropbox writes its real location here
        info = json.loads((home / ".dropbox" / "info.json").read_text())
        for acct in info.values():
            if isinstance(acct, dict) and acct.get("path"):
                found.append(("Dropbox", Path(acct["path"])))
    except (OSError, ValueError):
        pass
    found += [("Dropbox", home / "Dropbox")]
    cloud = home / "Library" / "CloudStorage"               # macOS: Dropbox, OneDrive, Google Drive
    if cloud.is_dir():
        for d in sorted(cloud.iterdir()):
            for name in ("Dropbox", "OneDrive", "GoogleDrive"):
                if d.name.startswith(name):
                    found.append((name.replace("GoogleDrive", "Google Drive"), d))
    for var in ("OneDrive", "OneDriveCommercial"):          # Windows
        if os.environ.get(var):
            found.append(("OneDrive", Path(os.environ[var])))
    # One shortcut per account: a team Dropbox shows up both as the folder the app reports (the
    # member's own folder) and as its root in CloudStorage, one inside the other. Keep the first
    # found (the app's own report comes first) and drop folders of the same service that
    # contain it or are inside it. Symlinks (~/Dropbox-… -> CloudStorage) count as the same folder.
    kept, out = [], []
    for label, p in found:
        if not p.is_dir():
            continue
        real = p.resolve()
        if any(lab == label and (real == q or real.is_relative_to(q) or q.is_relative_to(real)) for lab, q in kept):
            continue
        kept.append((label, real))
        out.append({"label": label, "path": str(p)})
    return out


def shortcuts(extra: list) -> list:
    home = Path.home()
    out = [{"label": "Home", "path": str(home)}]
    for name in ("Desktop", "Documents"):
        if (home / name).is_dir():
            out.append({"label": name, "path": str(home / name)})
    out += _cloud_folders() + extra
    if platform.system() == "Windows":                      # drive letters
        for letter in "CDEFGHIJ":
            if Path(f"{letter}:/").exists():
                out.append({"label": f"{letter}:", "path": f"{letter}:\\"})
    return out


def list_dir(path: str) -> dict:
    """The folders inside `path` (not files: only a folder can be chosen), for the page's
    folder browser. Hidden folders are left out."""
    p = Path(path).expanduser() if path else Path.home()
    try:
        p = p.resolve()
        names = sorted((e.name for e in os.scandir(p) if e.is_dir() and not e.name.startswith(".")), key=str.lower)
    except OSError as e:
        return {"path": str(p), "parent": str(p.parent), "folders": [], "error": e.strerror or str(e)}
    return {"path": str(p), "parent": str(p.parent) if p.parent != p else None, "folders": names, "error": None}


def make_dir(parent: str, name: str) -> tuple[str | None, str | None]:
    name = name.strip()
    if not name or any(c in name for c in '/\\:*?"<>|') or name in (".", ".."):
        return None, "not a valid folder name"
    target = Path(parent).expanduser() / name
    try:
        target.mkdir(parents=False, exist_ok=False)
    except OSError as e:
        return None, e.strerror or str(e)
    return str(target), None
