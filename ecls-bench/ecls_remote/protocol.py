"""Phase 5 line framing, shared by every transport (see docs/LINK.md, docs/PLATFORM_PLAN.md).

Every framed line is   <body>*<CRC-16/CCITT-FALSE as 4 hex digits>
    device -> PC   body = seq,ms,TYPE,fields...   TYPE: T ACK NAK D E L
    PC -> device   body = seq,VERB,args...

A line without a frame is not an error here: it is plain text from a device that doesn't
frame its output (e.g. the lab firmware's printf on USB serial). The compat adapter reads it.
"""

from dataclasses import dataclass, field

LINE_MAX = 4096   # longest line we buffer while waiting for '\n' (the STM32 sends <= 128)


def crc16(data: bytes) -> int:
    """CRC-16/CCITT-FALSE, identical to crc16() on the STM32. crc16(b'123456789') == 0x29B1."""
    crc = 0xFFFF
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def frame(body: str) -> bytes:
    """Wrap a body in the frame: 'body*XXXX\\r\\n'."""
    return f"{body}*{crc16(body.encode()):04X}\r\n".encode()


@dataclass
class Line:
    """One received line, classified.

    status: "framed"  valid frame; seq/ms/kind/fields are filled in
            "text"    no frame at all; text is the whole line
            "corrupt" looked framed but the CRC or the seq,ms header is wrong; dropped
    """
    status: str
    text: str
    seq: int = -1
    ms: int = -1
    kind: str = ""
    fields: list = field(default_factory=list)
    why: str = ""


def _has_frame(line: str) -> bool:
    star = line.rfind("*")
    if star < 0 or len(line) - star != 5:
        return False
    return all(c in "0123456789abcdefABCDEF" for c in line[star + 1:])


def parse_line(line: str) -> Line:
    if not _has_frame(line):
        return Line("text", line)

    body, crc_txt = line[:-5], line[-4:]
    if crc16(body.encode()) != int(crc_txt, 16):
        return Line("corrupt", line, why="CRC mismatch")

    f = body.split(",")
    if len(f) < 3 or not f[0].isdigit() or not f[1].isdigit() or not f[2]:
        return Line("corrupt", line, why="bad seq,ms,TYPE header")
    return Line("framed", ",".join(f[2:]), seq=int(f[0]), ms=int(f[1]), kind=f[2], fields=f[3:])


class LineSplitter:
    """Turns a byte stream into text lines. Handles \\n and \\r\\n, and lines split across reads."""

    def __init__(self):
        self.buf = b""
        self.overflows = 0

    def feed(self, data: bytes) -> list:
        self.buf += data
        lines = []
        while b"\n" in self.buf:
            raw, self.buf = self.buf.split(b"\n", 1)
            text = raw.decode("utf-8", errors="replace").strip("\r")
            if text:
                lines.append(text)
        if len(self.buf) > LINE_MAX:   # binary junk or a device that never sends '\n'
            self.buf = b""
            self.overflows += 1
        return lines
