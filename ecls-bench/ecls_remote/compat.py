"""Compatibility adapter: finds numeric values in free-form printf text.

Firmware that doesn't send a descriptor still gets channels, with no PC-side setup.
Every "Label: number" or "Label = number" in a line becomes a value, e.g.

    [Plot][Current Flow: 1.234] [Flow Setpoint: 2.000]  -> Current Flow=1.234, Flow Setpoint=2.0
    Gas: 0.512 - Temperature: 24.8                       -> Gas=0.512, Temperature=24.8
    [sweep_P = 0.120]                                    -> sweep_P=0.12

Not values:
    Self Test: 0x0000 (hex: ids and status words, not measurements)
    0.512             (no label: shown in the terminal only)
    CO2 Error: 3      (label contains "error": reported as an error event instead)
"""

import re

# label: starts with a letter; may contain letters, digits, spaces and _ / % ( ) . -
# value: decimal or scientific; must not run on into more word characters (rejects 0x1F).
PAIR = re.compile(
    r"(?P<label>[A-Za-z][A-Za-z0-9 _/%().-]*?)\s*[:=]\s*"
    r"(?P<value>[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(?![\w.])"
)


def slug(label: str) -> str:
    """Channel id from a label: 'Current Flow' -> 'current_flow'."""
    return re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_")[:32] or "value"


def parse_text(line: str):
    """Returns (values, is_error). values is a list of (id, label, float)."""
    values = []
    is_error = False
    for m in PAIR.finditer(line):
        label = m.group("label").strip()
        if "error" in label.lower():
            is_error = True
            continue
        values.append((slug(label), label, float(m.group("value"))))
    if re.search(r"\berror\b", line, re.IGNORECASE):
        is_error = True
    return values, is_error
