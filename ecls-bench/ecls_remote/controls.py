"""Controls (M5): what the operator may change on a device, and the checks before it is sent.

A control comes from the device's descriptor (SP, MODE, SW records) or, for firmware without
a descriptor, from a device config (config.py; e.g. The lab firmware). Either way it
ends up as the same dict, so the safety rules below apply to both:

  - a value outside min..max, an unknown option or a bad number is refused here, on the
    server, whatever the browser sent;
  - a change bigger than BIG_CHANGE of the range must be explicitly confirmed, and so must
    any change while the device hasn't reported its current value (its size can't be judged),
    and every mode or switch change (one click can start a blower);
  - the screen must be armed (enforced by the Hub, which owns the arm state);
  - a value outside the normal limits is only sent as an OVERRIDE, after the operator confirmed
    it, and only inside the device's hard limits (protocol v2); the device checks both again.

"Confirmed" means the DEVICE reported the new value, never that the PC sent it:
  descriptor devices answer ACK,<seq>,<id>=<applied value>;
  profile devices answer with printf text that the compat adapter turns into the 'report'
  channel (or that matches 'confirm' for actions).
"""

import math

from . import config

ARM_S = 60                 # controls lock again after this long without use
BIG_CHANGE = 0.2           # changes bigger than this fraction of the range need confirming
CONFIRM_TIMEOUT_S = 5.0    # profile devices: their reply should show up within this long


def load_profiles() -> list:
    """The built-in device configs (the Hub also loads uploaded ones)."""
    return config.load_all()[0]


def from_descriptor(desc: dict) -> list:
    out = []
    for cid, it in desc["items"].items():
        if it["kind"] == "SP":
            out.append({"id": cid, "kind": "SP", "label": it["label"], "unit": it["unit"], "min": it["min"],
                        "max": it["max"], "step": it["step"], "role": it["role"], "source": "descriptor",
                        "report": cid, "limits_confirmed": True,
                        **{k: it[k] for k in ("hard_min", "hard_max") if k in it}})
        elif it["kind"] == "MODE":
            out.append({"id": cid, "kind": "MODE", "label": it["label"], "options": it["options"],
                        "role": "main", "source": "descriptor"})
        elif it["kind"] == "SW":
            out.append({"id": cid, "kind": "SW", "label": it["label"], "options": ["0", "1"],
                        "role": "main", "source": "descriptor"})
    for aid, act in desc.get("actions", {}).items():     # v2: D,ACT, run with DO
        out.append({"id": aid, "kind": "ACTION", "label": act["label"], "params": act["params"],
                    "role": act["role"], "source": "descriptor", "limits_confirmed": True})
    return out


def from_profile(profile: dict) -> list:
    out = []
    for c in profile["controls"]:
        out.append({k: v for k, v in c.items() if not k.endswith("_re")} |
                   {"role": c.get("role", "main"), "source": "profile", "profile": profile["name"]})
    return out


def _number(raw, lo, hi, what: str, limits=None):
    """limits: the dict with hard_min/hard_max (protocol v2 overrides). Returns (v, None),
    (v, "override") when v is past the normal limits but inside the hard ones, or (None, why)."""
    try:
        v = float(raw)
    except (TypeError, ValueError):
        return None, f"{what}: not a number"
    if not math.isfinite(v):
        return None, f"{what}: not a number"
    if lo is not None and v < lo or hi is not None and v > hi:
        hlo, hhi = (limits or {}).get("hard_min"), (limits or {}).get("hard_max")
        if hlo is not None and hhi is not None and hlo <= v <= hhi:
            return v, "override"
        bounds = f"{_g(lo)}..{_g(hi)}" + (f" (override up to {_g(hlo)}..{_g(hhi)})" if hlo is not None else "")
        return None, f"{what}: {v:g} is outside {bounds}"
    return v, None


def _g(x) -> str:
    return "–" if x is None else f"{x:g}"


def fmt(v: float) -> str:
    """Shortest text for a number, as the firmware would print it ('42.153', '4', '0.001')."""
    return f"{v:.6g}"


def validate(control: dict, value, current=None, confirmed=False, override=False):
    """Check a requested change. Returns (normalised value, None) or (None, reason); reason
    "confirm" = ask first, "override" = past the normal limits: ask, then send with override.
    value: a number for SP, option text for MODE/SW, {param: number} for ACTION."""
    kind = control["kind"]
    if kind == "SP":
        v, err = _number(value, control.get("min"), control.get("max"), control["label"], control)
        if err == "override":
            return (v, None) if override else (None, "override")
        if err:
            return None, err
        lo, hi = control.get("min"), control.get("max")
        if not confirmed:
            if current is None:
                return None, "confirm"       # unknown starting point: can't tell if it's big
            if lo is not None and hi is not None and hi > lo and abs(v - current) > BIG_CHANGE * (hi - lo):
                return None, "confirm"       # big change: the browser must ask first
        return v, None
    if kind in ("MODE", "SW"):
        v = str(value)
        if v not in control["options"]:
            return None, f"{control['label']}: '{v}' is not one of {', '.join(control['options'])}"
        if not confirmed:
            return None, "confirm"
        return v, None
    if kind == "ACTION":
        params = {}
        past = False
        for p in control.get("params", []):
            raw = (value or {}).get(p["id"]) if isinstance(value, dict) else None
            v, err = _number(raw, p.get("min"), p.get("max"), p["label"], p)
            if err == "override":
                past = True
            elif err:
                return None, err
            params[p["id"]] = v
        if past and not override:
            return None, "override"
        return params, None
    return None, f"unknown control kind {kind}"


def needs_override(control: dict, value) -> bool:
    """Is this (already validated) value past the normal limits?"""
    if control["kind"] == "SP":
        return _number(value, control.get("min"), control.get("max"), "", control)[1] == "override"
    if control["kind"] == "ACTION":
        return any(_number(value[p["id"]], p.get("min"), p.get("max"), "", p)[1] == "override"
                   for p in control.get("params", []))
    return False


def command_text(control: dict, value, override=False) -> str:
    """The text to send. Descriptor devices take SET (or DO for an action, its parameters
    in the order the device listed them); profile devices take their template."""
    flag = ",OVERRIDE" if override else ""
    if control["source"] == "descriptor" and control["kind"] == "ACTION":
        return ",".join(["DO", control["id"]] + [fmt(value[p["id"]]) for p in control.get("params", [])]) + flag
    if control["source"] == "descriptor":
        return f"SET,{control['id']},{fmt(value) if control['kind'] == 'SP' else value}{flag}"
    template = control["command"]
    if control["kind"] == "ACTION":
        for pid, v in value.items():
            template = template.replace("{" + pid + "}", fmt(v))
        return template
    return template.replace("{value}", fmt(value))


def matches(control: dict, requested, reported) -> bool:
    """Is the device-reported value the one we asked for (within half a step)?"""
    if reported is None:
        return False
    if control["kind"] == "SP":
        tol = max((control.get("step") or 0) / 2, abs(requested) * 1e-6, 1e-9)
        return abs(float(reported) - requested) <= tol
    return str(reported) == str(requested)
