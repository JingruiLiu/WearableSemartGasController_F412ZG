"""Device descriptor (docs/DESCRIPTOR.md): turning D records into a description of the device.

The Assembler collects D records as they arrive (they may be interleaved with T records),
and on D,END checks that the count and the CRC match. Only a complete, verified descriptor
is ever used: a half-received one would build a wrong screen, so it is asked for again.
"""

from .protocol import crc16

PROTO = 1


def _num(text: str):
    """Optional number field: '' -> None."""
    text = text.strip()
    if not text:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def _field(f: list, i: int) -> str:
    return f[i].strip() if i < len(f) else ""


def parse_item(kind: str, f: list):
    """f = fields after the record type. Returns (id, item dict) or None if unusable."""
    if kind == "CH" and len(f) >= 6:      # id,label,unit,min,max,role[,hint]
        return f[0], {"kind": "CH", "label": f[1] or f[0], "unit": f[2], "min": _num(f[3]),
                      "max": _num(f[4]), "role": f[5] or "main", "hint": _field(f, 6)}
    if kind == "SP" and len(f) >= 7:      # id,label,unit,min,max,step,role[,hint]
        return f[0], {"kind": "SP", "label": f[1] or f[0], "unit": f[2], "min": _num(f[3]),
                      "max": _num(f[4]), "step": _num(f[5]), "role": f[6] or "main", "hint": _field(f, 7)}
    if kind == "MODE" and len(f) >= 3:
        return f[0], {"kind": "MODE", "label": f[1] or f[0], "options": [o for o in f[2].split("|") if o]}
    if kind == "SW" and len(f) >= 2:
        return f[0], {"kind": "SW", "label": f[1] or f[0]}
    return None


class Assembler:
    def __init__(self):
        self.records = None              # list of record texts since D,DEV, or None

    def feed(self, text: str, fields: list):
        """text = the record as sent ('D,CH,...'), fields = what follows 'D'.
        Returns (descriptor or None, problem or None)."""
        if not fields:
            return None, None
        rtype = fields[0]
        if rtype == "DEV":
            self.records = [text]        # a new descriptor starts (a retry restarts it too)
            return None, None
        if self.records is None:
            return None, None            # middle of one we didn't see start: wait for DEV
        if rtype != "END":
            self.records.append(text)
            return None, None

        records, self.records = self.records, None
        count = _field(fields, 1)
        crc_txt = _field(fields, 2)
        if not count.isdigit() or int(count) != len(records):
            return None, f"incomplete: {len(records)} of {count or '?'} records arrived"
        crc = crc16("\n".join(records).encode())
        try:
            want = int(crc_txt, 16)
        except ValueError:
            return None, "END has no valid crc"
        if crc != want:
            return None, f"checksum mismatch ({crc:04X} != {crc_txt})"
        return build(records, crc), None


def build(records: list, crc: int) -> dict:
    desc = {"name": "", "fw": "", "proto": None, "uid": "", "info": [], "items": {}, "groups": [],
            "crc": f"{crc:04X}", "warnings": []}
    for text in records:
        f = text.split(",")[1:]          # drop the leading "D"
        rtype, rest = f[0], f[1:]
        if rtype == "DEV":
            desc["name"], desc["fw"] = _field(rest, 0), _field(rest, 1)
            desc["proto"] = int(_field(rest, 2)) if _field(rest, 2).isdigit() else None
            desc["uid"] = _field(rest, 3)
        elif rtype == "INFO" and len(rest) >= 2:
            desc["info"].append([rest[0], ",".join(rest[1:])])
        elif rtype == "GRP" and len(rest) >= 2:
            desc["groups"].append({"name": rest[0], "ids": [i for i in rest[1].split("|") if i]})
        elif rtype in ("CH", "SP", "MODE", "SW"):
            parsed = parse_item(rtype, rest)
            if parsed is None:
                desc["warnings"].append(f"ignored malformed record: {text}")
                continue
            iid, item = parsed
            if iid in desc["items"]:
                desc["warnings"].append(f"duplicate id {iid}, later one ignored")
                continue
            desc["items"][iid] = item
        # Unknown record types are ignored on purpose (forward compatibility).

    if desc["proto"] not in (None, PROTO):
        desc["warnings"].append(f"device speaks descriptor protocol {desc['proto']}, this PC knows {PROTO}")
    for g in desc["groups"]:
        missing = [i for i in g["ids"] if i not in desc["items"]]
        if missing:
            desc["warnings"].append(f"group {g['name']} names unknown id(s): {', '.join(missing)}")
            g["ids"] = [i for i in g["ids"] if i in desc["items"]]
    return desc


def describe(items: list, name="device", fw="0", uid="") -> list:
    """Build D record texts (DEV ... END) from simple tuples. Used by the simulator and tests,
    and shows exactly what the firmware has to produce."""
    records = [f"D,DEV,{name},{fw},{PROTO},{uid}"] + list(items)
    crc = crc16("\n".join(records).encode())
    return records + [f"D,END,{len(records)},{crc:04X}"]
