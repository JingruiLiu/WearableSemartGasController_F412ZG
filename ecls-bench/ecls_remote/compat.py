"""Compatibility adapter: finds numeric values in free-form printf text.

Firmware that doesn't send a descriptor still gets channels, with no PC-side setup.
Every "Label: number", "Label = number" or "Label is number" in a line becomes a value, e.g.

    [Plot][Current Flow: 1.234] [Flow Setpoint: 2.000]  -> Current Flow=1.234, Flow Setpoint=2.0
    Gas: 0.512 - Temperature: 24.8                       -> Gas=0.512, Temperature=24.8
    [sweep_P = 0.120]                                    -> sweep_P=0.12
    [Blower M2 Sweep is 512]                             -> Blower M2 Sweep=512

Not values:
    Self Test: 0x0000 (hex: ids and status words, not measurements)
    0.512             (no label: shown in the terminal only)
    CO2 Error: 3      (label contains "error": reported as an error event instead)
    [SHT4 id: 333599720]  (ids, serial/product numbers, versions: a number, but not a measurement)
    [Sensor Warning: Flow = 12.3 out of [0.0, 10.0]]   (a warning line: no values at all,
                                                        else 12.3 would land in "Flow")
"""

import re

# label: starts with a letter; may contain letters, digits, spaces and _ / % ( ) . -
# value: decimal or scientific; must not run on into more word characters (rejects 0x1F).
PAIR = re.compile(
    r"(?P<label>[A-Za-z][A-Za-z0-9 _/%().-]*?)(?:\s*[:=]\s*|\s+is\s+)"
    r"(?P<value>[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(?![\w.])"
)


def slug(label: str) -> str:
    """Channel id from a label: 'Current Flow' -> 'current_flow'."""
    return re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_")[:32] or "value"


ERROR_WORDS = re.compile(r"\b(error|fault|fail(ed|ure)?)\b", re.IGNORECASE)
WARN_WORDS = re.compile(r"\bwarn(ing)?\b", re.IGNORECASE)
# Labels naming an identity, not a quantity. "\bid\b" doesn't match "PID" (no word boundary).
ID_WORDS = re.compile(r"\b(id|serial|s/?n|product|version|firmware|fw|rev)\b", re.IGNORECASE)


def parse_text(line: str):
    """Returns (values, level): values is a list of (id, label, float); level is "" for a
    normal line, "warn" or "err". Warning and error lines carry no values: the numbers in
    them are the reason for the message, not a measurement to plot."""
    level = "err" if ERROR_WORDS.search(line) else "warn" if WARN_WORDS.search(line) else ""
    if level:
        return [], level
    values = []
    for m in PAIR.finditer(line):
        label = m.group("label").strip()
        if ID_WORDS.search(label):
            continue
        values.append((slug(label), label, float(m.group("value"))))
    return values, level
