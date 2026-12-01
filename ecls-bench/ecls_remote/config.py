"""Device configs: a JSON file on the PC that describes a device, instead of a descriptor in
its firmware (docs/CONFIG.md has the format).

A config says what a descriptor would (channel names, units, ranges, which values share a
plot, gauges) and, for firmware with its own text commands, which controls it has and the
command text for each. The firmware stays exactly as it is: the PC matches the config's
channel ids against what the compat adapter (or T records) already produce.

Built-in configs live in ecls_remote/configs/ (the lab firmware is the default); configs
uploaded from the page are saved in configs/ next to logs/ and override a built-in of the
same name. Everything is checked here before use: a config sets control limits, which are
the only guard for firmware that doesn't range-check, so a malformed one is refused whole
with a list of what is wrong rather than half-applied.
"""

import json
import math
import re
from pathlib import Path

from .compat import slug
from .protocol import crc16

FORMAT = 1
BUILTIN_DIR = Path(__file__).parent / "configs"
MAX_BYTES = 64 * 1024
ROLES_CH = ("main", "diag")
ROLES_CTL = ("main", "tuning")
HINTS = ("", "plot", "tile", "gauge", "hidden")
PLACEHOLDER = re.compile(r"\{([^{}]*)\}")


class ConfigError(ValueError):
    def __init__(self, problems: list):
        super().__init__("; ".join(problems))
        self.problems = problems


def _num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _regex(text, where, problems):
    if text is None:
        return None
    if not isinstance(text, str) or not text:
        problems.append(f"{where}: must be text")
        return None
    try:
        return re.compile(text)
    except re.error as e:
        problems.append(f"{where}: not a valid pattern ({e})")
        return None


def _range(obj, where, problems, required=False):
    lo, hi = obj.get("min"), obj.get("max")
    for k, v in (("min", lo), ("max", hi)):
        if v is not None and _num(v) is None:
            problems.append(f"{where}: {k} must be a number")
    if required and (_num(lo) is None or _num(hi) is None):
        problems.append(f"{where}: needs min and max (they are the only guard against a wrong value)")
    if _num(lo) is not None and _num(hi) is not None and lo >= hi:
        problems.append(f"{where}: min must be less than max")
    return _num(lo), _num(hi)


def _channel(c, i, problems):
    where = f"channels[{i}]"
    if not isinstance(c, dict):
        problems.append(f"{where}: must be an object")
        return None
    cid = c.get("id") or (slug(c["printed"]) if isinstance(c.get("printed"), str) else None)
    if not isinstance(cid, str) or not cid:
        problems.append(f"{where}: needs an id (or 'printed': the label the device prints)")
        return None
    where = f"channels[{i}] ({cid})"
    kind = c.get("kind", "CH")
    if kind not in ("CH", "SP"):
        problems.append(f"{where}: kind must be CH (a measurement) or SP (a target)")
    role = c.get("role", "main")
    if role not in ROLES_CH + ("tuning",):
        problems.append(f"{where}: role must be one of {', '.join(ROLES_CH + ('tuning',))}")
    hint = c.get("hint", "")
    if hint not in HINTS:
        problems.append(f"{where}: hint must be one of plot, tile, gauge, hidden (or leave it out)")
    lo, hi = _range(c, where, problems)
    if hint == "gauge" and (lo is None or hi is None):
        problems.append(f"{where}: a gauge needs min and max to draw its scale")
    for k in ("label", "unit", "printed", "from", "topic"):
        if k in c and not isinstance(c[k], str):
            problems.append(f"{where}: {k} must be text")
    out = {"id": cid, "kind": kind, "label": c.get("label") or c.get("printed") or cid,
           "unit": c.get("unit", ""), "min": lo, "max": hi, "role": role, "hint": hint}
    if isinstance(c.get("topic"), str) and c["topic"].strip():
        out["topic"] = c["topic"].strip()[:40]      # the heading it is listed under in the channel panel
    if c.get("from"):
        scale, offset = c.get("scale", 1), c.get("offset", 0)
        if _num(scale) is None or _num(offset) is None:
            problems.append(f"{where}: scale and offset must be numbers")
        out |= {"from": c["from"], "scale": _num(scale) or 0, "offset": _num(offset) or 0}
    return out


def _control(c, i, problems):
    where = f"controls[{i}]"
    if not isinstance(c, dict):
        problems.append(f"{where}: must be an object")
        return None
    cid = c.get("id")
    if not isinstance(cid, str) or not cid:
        problems.append(f"{where}: needs an id")
        return None
    where = f"controls[{i}] ({cid})"
    kind = c.get("kind")
    if kind not in ("SP", "MODE", "SW", "ACTION"):
        problems.append(f"{where}: kind must be SP, MODE, SW or ACTION")
        return None
    out = dict(c)
    out["label"] = c.get("label") or cid
    out["role"] = c.get("role", "main")
    if out["role"] not in ROLES_CTL:
        problems.append(f"{where}: role must be main or tuning")
    command = c.get("command")
    if not isinstance(command, str) or not command.strip():
        problems.append(f"{where}: needs a command (the text the device expects)")
        command = ""
    allowed = {"value"}
    if kind == "SP":
        _range(c, where, problems, required=True)
        if c.get("step") is not None and (_num(c["step"]) is None or c["step"] <= 0):
            problems.append(f"{where}: step must be a positive number")
    elif kind == "MODE":
        if not isinstance(c.get("options"), list) or not c["options"] or \
                not all(isinstance(o, str) and o for o in c["options"]):
            problems.append(f"{where}: a MODE needs 'options', a list of texts")
    elif kind == "SW":
        out["options"] = ["0", "1"]
    else:
        allowed = set()
        params = c.get("params", [])
        if not isinstance(params, list):
            problems.append(f"{where}: params must be a list")
            params = []
        for j, p in enumerate(params):
            pw = f"{where} params[{j}]"
            if not isinstance(p, dict) or not isinstance(p.get("id"), str) or not p.get("id"):
                problems.append(f"{pw}: needs an id")
                continue
            allowed.add(p["id"])
            p.setdefault("label", p["id"])
            _range(p, f"{pw} ({p['id']})", problems, required=True)
    for name in PLACEHOLDER.findall(command):
        if name not in allowed:
            want = ", ".join("{" + a + "}" for a in sorted(allowed)) or "nothing (it has no params)"
            problems.append(f"{where}: command uses {{{name}}}, which isn't known here (can use {want})")
    if kind == "ACTION" and allowed - set(PLACEHOLDER.findall(command)):
        problems.append(f"{where}: command doesn't use param(s) {', '.join(sorted(allowed - set(PLACEHOLDER.findall(command))))}")
    if c.get("report") is not None and not isinstance(c["report"], str):
        problems.append(f"{where}: report must be a channel id (the value the device prints back)")
    if "confirm" in c:
        rx = _regex(c["confirm"], f"{where} confirm", problems)
        if rx:
            out["confirm_re"] = rx
    out["limits_confirmed"] = bool(c.get("limits_confirmed", False))
    return out


SHOWS = ("plot", "tile", "gauge", "control")
SCREEN_VERSION = 3          # grid rows of 40 px; must match VERSION in static/js/layoutmodel.js


def _screen(s, ids: set, ctl_ids: set, problems: list):
    """The optional 'screen' section: how the device is shown (workspaces of widgets, and graph
    tabs). Same shape the page saves its layout in (docs/CONFIG.md). Checked for what would
    break the screen: unknown channel or control ids, unknown widget types, bad sizes."""
    if s is None:
        return None
    if not isinstance(s, dict) or not isinstance(s.get("workspaces"), list) or not s["workspaces"]:
        problems.append("screen: needs a 'workspaces' list (at least one)")
        return None
    if s.get("v") != SCREEN_VERSION:
        problems.append(f"screen: written for screen format {s.get('v')}, this version reads {SCREEN_VERSION} "
                        "(arrange the screen on the page and Download the file again)")
        return None
    for i, ws in enumerate(s["workspaces"]):
        where = f"screen.workspaces[{i}]"
        if not isinstance(ws, dict) or not isinstance(ws.get("name"), str) or not isinstance(ws.get("id"), str):
            problems.append(f"{where}: needs an id and a name")
            continue
        where = f"{where} ({ws['name']})"
        kind = ws.get("kind", "dash")
        if kind == "graph":
            lines = ws.get("lines", [])
            if not isinstance(lines, list) or any(x not in ids for x in lines):
                bad = [x for x in lines if x not in ids] if isinstance(lines, list) else lines
                problems.append(f"{where}: lines must list channel ids from 'channels' (unknown: {bad})")
        elif kind == "dash":
            items = ws.get("items", {})
            if not isinstance(items, dict):
                problems.append(f"{where}: items must be an object {{widget id: widget}}")
                continue
            for wid, w in items.items():
                wh = f"{where} widget {wid}"
                if not isinstance(w, dict) or w.get("show") not in SHOWS:
                    problems.append(f"{wh}: 'show' must be one of {', '.join(SHOWS)}")
                    continue
                for k in ("x", "y", "w", "h"):
                    if k in w and (not isinstance(w[k], int) or isinstance(w[k], bool) or w[k] < 0):
                        problems.append(f"{wh}: {k} must be a whole number, 0 or more")
                if w["show"] == "control":
                    if w.get("control") not in ctl_ids:
                        problems.append(f"{wh}: 'control' must name a control id from 'controls'")
                    continue
                lines = w.get("lines")
                if not isinstance(lines, list) or not lines:
                    problems.append(f"{wh}: needs 'lines', a list of channel ids")
                    continue
                bad = [x for x in lines + ([w["target"]] if "target" in w else []) if x not in ids]
                if bad:
                    problems.append(f"{wh}: unknown channel id(s) {', '.join(map(str, bad))}")
        else:
            problems.append(f"{where}: kind must be dash (widgets) or graph")
    return s


def parse(text: str, file: str = "", source: str = "uploaded") -> dict:
    """Check and normalise a config. Raises ConfigError listing every problem found."""
    if len(text.encode()) > MAX_BYTES:
        raise ConfigError([f"file is too big (over {MAX_BYTES // 1024} KB)"])
    try:
        data = json.loads(text)
    except ValueError as e:
        raise ConfigError([f"not valid JSON: {e}"]) from None
    if not isinstance(data, dict):
        raise ConfigError(["the file must contain one JSON object { ... }"])
    problems = []
    if data.get("ecls_remote_config", FORMAT) != FORMAT:
        problems.append(f"written for config format {data.get('ecls_remote_config')}, this version reads {FORMAT}")
    name = data.get("name")
    if not isinstance(name, str) or not name.strip() or len(name) > 60:
        problems.append("needs a 'name' (up to 60 characters)")
        name = "?"
    match_re = _regex(data.get("match"), "match", problems)

    channels, ids = [], set()
    raw_ch = data.get("channels", [])
    if not isinstance(raw_ch, list):
        problems.append("channels must be a list")
        raw_ch = []
    for i, c in enumerate(raw_ch):
        ch = _channel(c, i, problems)
        if ch is None:
            continue
        if ch["id"] in ids:
            problems.append(f"channels[{i}]: id {ch['id']} is used twice")
            continue
        ids.add(ch["id"])
        channels.append(ch)
    derived = {c["id"] for c in channels if "from" in c}
    for c in channels:
        if c.get("from") in derived:
            problems.append(f"channel {c['id']}: 'from' must name a channel the device sends, not another calculated one")

    groups = []
    raw_grp = data.get("groups", [])
    if not isinstance(raw_grp, list):
        problems.append("groups must be a list")
        raw_grp = []
    for i, g in enumerate(raw_grp):
        if not isinstance(g, dict) or not isinstance(g.get("name"), str) or not isinstance(g.get("ids"), list):
            problems.append(f"groups[{i}]: needs a name and a list of channel ids")
            continue
        unknown = [x for x in g["ids"] if x not in ids]
        if unknown:
            problems.append(f"groups[{i}] ({g['name']}): unknown channel id(s) {', '.join(map(str, unknown))}; "
                            "list them under channels first")
        groups.append({"name": g["name"], "ids": [x for x in g["ids"] if x in ids]})

    controls_out, ctl_ids = [], set()
    raw_ctl = data.get("controls", [])
    if not isinstance(raw_ctl, list):
        problems.append("controls must be a list")
        raw_ctl = []
    for i, c in enumerate(raw_ctl):
        ctl = _control(c, i, problems)
        if ctl is None:
            continue
        if ctl["id"] in ctl_ids:
            problems.append(f"controls[{i}]: id {ctl['id']} is used twice")
            continue
        ctl_ids.add(ctl["id"])
        controls_out.append(ctl)

    screen = _screen(data.get("screen"), ids, ctl_ids, problems)

    if not channels and not controls_out:
        problems.append("describes nothing: add channels and/or controls")
    if problems:
        raise ConfigError(problems)

    items = {c["id"]: {k: v for k, v in c.items() if k not in ("id", "from", "scale", "offset")}
             for c in channels}
    canonical = json.dumps([name, channels, groups, [{k: v for k, v in c.items() if not k.endswith("_re")}
                                                      for c in controls_out]], sort_keys=True)
    crc = f"{crc16(canonical.encode()):04X}"
    return {
        "name": name.strip(), "file": file, "source": source, "text": text,
        "match": data.get("match"), "match_re": match_re,
        "channels": channels, "groups": groups, "controls": controls_out, "screen": screen,
        # The same shape as a verified descriptor (descriptor.build), so the dashboard treats
        # a config device exactly like a self-describing one.
        "desc": {"name": name.strip(), "fw": "", "proto": None, "uid": "", "crc": crc,
                 "info": [["Config", f"{file} ({source})" if file else source]],
                 "items": items, "groups": groups, "warnings": [], "screen": screen},
    }


def load_dir(directory: Path, source: str) -> tuple[list, list]:
    """Every config in a folder. Returns (configs, problems): a broken file is reported and
    skipped, never fatal (one bad upload mustn't stop the program from starting)."""
    configs, problems = [], []
    if not directory.is_dir():
        return configs, problems
    for p in sorted(directory.glob("*.json")):
        try:
            configs.append(parse(p.read_text(encoding="utf-8"), p.name, source))
        except (OSError, ConfigError) as e:
            problems.append(f"{p.name}: {e}")
    return configs, problems


def load_all(user_dir: Path | None = None) -> tuple[list, list]:
    """Built-in configs, then uploaded ones; an uploaded config replaces a built-in of the same name."""
    configs, problems = load_dir(BUILTIN_DIR, "built-in")
    if user_dir is not None:
        mine, more = load_dir(user_dir, "uploaded")
        names = {c["name"] for c in mine}
        configs = [c for c in configs if c["name"] not in names] + mine
        problems += more
    return configs, problems


def layout_key(name: str) -> str:
    """Key of the page's saved screen for a device using this config (see dashboard.js)."""
    return f"config:{name}"


def file_name(name: str) -> str:
    return (slug(name) or "config") + ".json"


def summary(cfg: dict) -> dict:
    """What the page's config list shows."""
    return {"name": cfg["name"], "file": cfg["file"], "source": cfg["source"], "auto": cfg["match"] is not None,
            "channels": len(cfg["channels"]), "controls": len(cfg["controls"])}
