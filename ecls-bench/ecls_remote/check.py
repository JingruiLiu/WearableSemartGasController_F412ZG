"""Protocol checker: does a device follow ECLS-Remote protocol v2 (docs/PROTOCOL.md)?

    python -m ecls_remote.check --port COM3            # a board on a serial port (close ECLS-Remote first)
    python -m ecls_remote.check --port /dev/cu.usbmodem1103
    python -m ecls_remote.check --tcp 3333             # wait for a device connecting over Wi-Fi
    python -m ecls_remote.check --sim wearable         # the built-in simulator (no hardware)
    ... --write                                        # also test SET/DO refusals (see below)

It talks to the device the way ECLS-Remote does and lists what doesn't conform, each line
PASS / WARN / FAIL. Exit code 1 if anything FAILed.

By default it only READS: it listens, sends PING, DESC and GET, a corrupted frame, an
unknown command and a repeated command. Nothing on the device changes.
--write adds the refusal tests: SET and DO with bad numbers, wrong argument counts and
values past the limits (also past the override limits, and an override without OVERRIDE).
A conforming device refuses all of them, so nothing changes either - but on firmware with a
broken range check they WOULD be applied, so run --write on the bench, not on a circuit in use.
It never sends an action with valid parameters and never sets a value to something new.
"""

import argparse
import math
import queue
import socket
import subprocess
import sys
import threading
import time

from .descriptor import Assembler
from .protocol import LINE_MAX, LineSplitter, crc16, frame, parse_line

FRAME_MAX = 128          # the firmware's line buffer, '\0' included


# ------------------------------------------------------------------------- links
class _QueueLink:
    """Bytes arrive on a background thread into a queue; read() takes what is there."""

    def __init__(self):
        self.q = queue.Queue()

    def read(self, timeout: float) -> bytes:
        try:
            data = self.q.get(timeout=timeout)
        except queue.Empty:
            return b""
        while not self.q.empty():
            data += self.q.get_nowait()
        return data


class SerialLink(_QueueLink):
    def __init__(self, port: str, baud: int):
        super().__init__()
        import serial                         # pyserial, already needed by ECLS-Remote
        self.s = serial.Serial(port, baud, timeout=0.05)
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self):
        while True:
            try:
                data = self.s.read(4096)
            except Exception:
                return
            if data:
                self.q.put(data)

    def write(self, data: bytes):
        self.s.write(data)

    def close(self):
        self.s.close()


class TcpLink(_QueueLink):
    def __init__(self, port: int, wait_s: float = 60):
        super().__init__()
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(("0.0.0.0", port))
        srv.listen(1)
        srv.settimeout(wait_s)
        print(f"waiting up to {wait_s:.0f} s for the device to connect to port {port}…")
        self.c, peer = srv.accept()
        srv.close()
        print(f"connected from {peer[0]}")
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self):
        while True:
            try:
                data = self.c.recv(4096)
            except OSError:
                return
            if not data:
                return
            self.q.put(data)

    def write(self, data: bytes):
        self.c.sendall(data)

    def close(self):
        self.c.close()


class ProcessLink(_QueueLink):
    """A program that is the device on its stdin/stdout (the compiled firmware in the tests)."""

    def __init__(self, argv: list, stderr=None):
        super().__init__()
        self.p = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=stderr, bufsize=0)
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self):
        while True:
            data = self.p.stdout.read1(4096) if hasattr(self.p.stdout, "read1") else self.p.stdout.read(1)
            if not data:
                return
            self.q.put(data)

    def write(self, data: bytes):
        self.p.stdin.write(data)
        self.p.stdin.flush()

    def close(self):
        self.p.kill()
        self.p.wait()


class SimLink:
    """The built-in simulator, in this process."""

    def __init__(self, style: str):
        from .sim import Device
        args = argparse.Namespace(style=style, unframed=False, loss=0.0, corrupt=0.0, rate=10.0, fault="")
        self.dev = Device(args)
        self.period = 1.0 / args.rate
        self.next = time.monotonic()

    def read(self, timeout: float) -> bytes:
        end = time.monotonic() + timeout
        while not self.dev.out and time.monotonic() < end:
            if time.monotonic() >= self.next:
                self.next += self.period
                self.dev.periodic()
            else:
                time.sleep(min(0.01, max(0.0, end - time.monotonic())))
        data, self.dev.out = b"".join(self.dev.out), []
        return data

    def write(self, data: bytes):
        self.dev.receive(data)

    def close(self):
        pass


# ----------------------------------------------------------------------- checker
class Checker:
    def __init__(self, link, listen_s: float = 3.0, out=print):
        self.link = link
        self.listen_s = listen_s
        self.out = out
        self.splitter = LineSplitter()
        self.records = []          # every framed Line received
        self.text = []             # unframed lines
        self.corrupt = []
        self.too_long = []
        self.last_seq = None
        self.gaps = 0
        self.cmd_seq = int(time.time())
        self.results = []          # (status, check, detail)
        self.desc = None

    # -- plumbing
    def _take(self, timeout: float) -> list:
        """Reads what arrives within timeout. Every line is processed (never stopped halfway:
        lines right behind a reply, like a descriptor behind its ACK, must not be lost)."""
        out = []
        for text in self.splitter.feed(self.link.read(timeout)):
            if len(text) + 2 + 1 > FRAME_MAX:          # + "\r\n" + '\0' in the firmware
                self.too_long.append(text)
            line = parse_line(text)
            if line.status == "text":
                self.text.append(text)
            elif line.status == "corrupt":
                self.corrupt.append(text)
            else:
                if self.last_seq is not None and line.seq > self.last_seq + 1:
                    self.gaps += line.seq - self.last_seq - 1
                self.last_seq = line.seq
                self.records.append(line)
                out.append(line)
        return out

    def listen(self, seconds: float) -> list:
        got, end = [], time.monotonic() + seconds
        while time.monotonic() < end:
            got += self._take(min(0.1, max(0.0, end - time.monotonic())))
        return got

    def command(self, text: str, seq: int | None = None, raw: bytes | None = None, wait: float = 3.0):
        """Sends a command; returns (reply Line or None, records received meanwhile)."""
        if seq is None:
            self.cmd_seq += 1
            seq = self.cmd_seq
        self.link.write(raw if raw is not None else frame(f"{seq},{text}"))
        got, end = [], time.monotonic() + wait
        while time.monotonic() < end:
            lines = self._take(0.05)
            got += lines
            for line in lines:
                if line.kind in ("ACK", "NAK") and line.fields and line.fields[0] in (str(seq), "?"):
                    return line, got
        return None, got

    def result(self, status: str, check: str, detail: str = ""):
        self.results.append((status, check, detail))
        self.out(f"{status:4}  {check}" + (f": {detail}" if detail else ""))

    def expect_nak(self, check: str, text: str, reason: str):
        reply, _ = self.command(text)
        if reply is None:
            self.result("FAIL", check, f"no reply to {text}")
        elif reply.kind == "NAK" and len(reply.fields) > 1 and reply.fields[1] == reason:
            self.result("PASS", check, f"{text} -> NAK {reason}")
        else:
            self.result("FAIL", check, f"{text} -> {reply.text} (expected NAK,…,{reason})")

    # -- the checks
    def run(self, write: bool = False) -> bool:
        self.out(f"listening {self.listen_s:g} s…")
        self.listen(self.listen_s)
        if not self.records:
            self.result("FAIL", "framing", f"no framed lines in {self.listen_s:g} s"
                        f"{f' ({len(self.text)} plain text lines: not framed?)' if self.text else ''}")
            return False
        self.result("PASS", "framing", f"{len(self.records)} framed lines")

        reply, _ = self.command("PING")
        if reply and reply.kind == "ACK" and reply.fields[1:2] == ["PONG"]:
            self.result("PASS", "PING", "ACK PONG")
        else:
            self.result("FAIL", "PING", f"got {reply.text if reply else 'no reply'} (expected ACK,<seq>,PONG)")

        self.check_descriptor()
        self.check_values()
        self.check_get()

        reply, _ = self.command("", raw=b"1,PING*0000\r\n")
        ok = reply and reply.kind == "NAK" and reply.fields[1:2] == ["BADCRC"]
        self.result("PASS" if ok else "FAIL", "corrupted frame",
                    "NAK BADCRC" if ok else f"got {reply.text if reply else 'no reply'} (expected NAK,?,BADCRC)")
        self.expect_nak("unknown command", "FOOBAR", "UNKNOWN_CMD")

        self.cmd_seq += 1
        a, _ = self.command("GET", seq=self.cmd_seq)
        b, _ = self.command("GET", seq=self.cmd_seq)
        if a and b and a.text == b.text:
            self.result("PASS", "repeated command", "same seq answered again, identically")
        else:
            self.result("FAIL", "repeated command",
                        f"first {a.text if a else 'no reply'}, again {b.text if b else 'no reply'}")

        if write and self.desc:
            self.check_refusals()

        if self.text:
            self.result("FAIL", "always framed", f"{len(self.text)} plain text line(s), e.g. {self.text[0][:60]!r}")
        if self.corrupt:
            self.result("WARN", "line integrity", f"{len(self.corrupt)} line(s) with a bad CRC (noisy link?)")
        if self.too_long:
            self.result("FAIL", "line length", f"{len(self.too_long)} line(s) longer than {FRAME_MAX - 3} characters")
        if self.gaps:
            self.result("WARN", "lost lines", f"{self.gaps} line(s) missing (seq gaps)")
        fails = sum(1 for r in self.results if r[0] == "FAIL")
        warns = sum(1 for r in self.results if r[0] == "WARN")
        self.out(f"\n{'CONFORMS' if not fails else 'DOES NOT CONFORM'}: {fails} fail, {warns} warning(s)")
        return not fails

    def check_descriptor(self):
        reply, got = self.command("DESC")
        if reply is None or reply.kind != "ACK":
            self.result("FAIL", "DESC", f"got {reply.text if reply else 'no reply'} (expected ACK)")
            return
        asm, desc, problem = Assembler(), None, None
        end = time.monotonic() + 5
        pending = [l for l in got if l.kind == "D"]
        while desc is None and problem is None and time.monotonic() < end:
            for line in pending:
                desc, problem = asm.feed(line.text, line.fields)
                if desc or problem:
                    break
            pending = [l for l in self._take(0.1) if l.kind == "D"]
        if problem or desc is None:
            self.result("FAIL", "descriptor", problem or "D,END never arrived")
            return
        self.desc = desc
        n_items = len(desc["items"]) + len(desc.get("actions", {}))
        self.result("PASS", "descriptor", f"{desc['name']} {desc['fw']}: {n_items} items, checksum {desc['crc']}")
        if desc["proto"] != 2:
            self.result("WARN", "protocol version", f"device says {desc['proto']}, current is 2")
        for w in desc["warnings"]:
            self.result("FAIL", "descriptor", w)
        if not desc.get("sections"):
            self.result("WARN", "sections", "no D,SEC records: the channel list won't have the device's sections")
        for iid in list(desc["items"]) + list(desc.get("actions", {})):
            if not iid.replace("_", "").isalnum() or len(iid) > 12:
                self.result("FAIL", "ids", f"{iid!r}: ids are [A-Za-z0-9_], up to 12 characters")

    def check_values(self):
        if not self.desc:
            return
        window = max(self.listen_s, 2.5)          # settables must come at least once a second
        lines = [l for l in self.listen(window) if l.kind == "T"]
        items = self.desc["items"]
        seen, bad = {}, []
        for line in lines:
            f = line.fields
            for i in range(0, len(f) - 1, 2):
                cid, raw = f[i], f[i + 1]
                it = items.get(cid)
                if it is None:
                    bad.append(f"{cid} isn't in the descriptor")
                    continue
                if it["kind"] == "MODE" and raw not in it["options"]:
                    bad.append(f"{cid}={raw} isn't one of {'|'.join(it['options'])}")
                elif it["kind"] == "SW" and raw not in ("0", "1"):
                    bad.append(f"{cid}={raw}: a switch is 0 or 1")
                elif it["kind"] in ("CH", "SP"):
                    try:
                        if not math.isfinite(float(raw)):
                            raise ValueError
                    except ValueError:
                        bad.append(f"{cid}={raw!r} isn't a number")
                seen[cid] = seen.get(cid, 0) + 1
        if not lines:
            self.result("FAIL", "values", f"no T lines in {window:g} s")
            return
        for b in sorted(set(bad)):
            self.result("FAIL", "values", b)
        never = [i for i, it in items.items() if it["kind"] == "CH" and i not in seen]
        if never:
            self.result("WARN", "values", f"never sent: {', '.join(never)}")
        settable = [i for i, it in items.items() if it["kind"] in ("SP", "MODE", "SW")]
        missing = [i for i in settable if i not in seen]
        if missing:
            self.result("FAIL", "settable values reported", f"not reported within {window:g} s: {', '.join(missing)}")
        elif settable:
            self.result("PASS", "settable values reported", ", ".join(settable))
        if not bad:
            self.result("PASS", "values", f"{len(lines)} T lines, {len(seen)} ids, all known")

    def check_get(self):
        if not self.desc:
            return
        reply, _ = self.command("GET")
        settable = [i for i, it in self.desc["items"].items() if it["kind"] in ("SP", "MODE", "SW")]
        if reply is None or reply.kind != "ACK":
            self.result("FAIL", "GET", f"got {reply.text if reply else 'no reply'}")
            return
        pairs = dict(p.split("=", 1) for p in ",".join(reply.fields[1:]).split(";") if "=" in p)
        missing = [i for i in settable if i not in pairs]
        if missing:
            self.result("FAIL", "GET", f"missing {', '.join(missing)} in {reply.text}")
        else:
            self.result("PASS", "GET", ";".join(f"{k}={v}" for k, v in pairs.items()))
        if settable:
            one, _ = self.command(f"GET,{settable[0]}")
            ok = one and one.kind == "ACK" and ",".join(one.fields[1:]).startswith(settable[0] + "=")
            self.result("PASS" if ok else "FAIL", "GET one value", one.text if one else "no reply")

    def check_refusals(self):
        """--write: commands a conforming device must refuse (so nothing changes)."""
        items, acts = self.desc["items"], self.desc.get("actions", {})
        self.expect_nak("SET unknown id", "SET,NO_SUCH_ID,1", "UNKNOWN_PARAM")
        for cid, it in items.items():
            if it["kind"] == "SP":
                self.expect_nak(f"SET {cid} not a number", f"SET,{cid},abc", "BADNUM")
                lo, hi = it.get("min"), it.get("max")
                if lo is not None and hi is not None:
                    span = hi - lo
                    far = (it.get("hard_max") if it.get("hard_max") is not None else hi) + span + 1
                    self.expect_nak(f"SET {cid} past the limits", f"SET,{cid},{far:g}", "RANGE")
                    self.expect_nak(f"SET {cid} past the limits, with OVERRIDE", f"SET,{cid},{far:g},OVERRIDE", "RANGE")
                    if it.get("hard_max") is not None and it["hard_max"] > hi:
                        mid = (hi + it["hard_max"]) / 2
                        self.expect_nak(f"SET {cid} override without OVERRIDE", f"SET,{cid},{mid:g}", "RANGE")
            elif it["kind"] == "MODE":
                self.expect_nak(f"SET {cid} unknown option", f"SET,{cid},no_such_option", "BADOPT")
            elif it["kind"] == "SW":
                self.expect_nak(f"SET {cid} not 0/1", f"SET,{cid},2", "BADNUM")
        self.expect_nak("DO unknown action", "DO,NO_SUCH_ACT", "UNKNOWN_PARAM")
        for aid, act in acts.items():
            params = act["params"]
            if not params:
                continue                      # only valid DO would test it: never sent
            self.expect_nak(f"DO {aid} too few values", f"DO,{aid}" + ",0" * (len(params) - 1), "BADARGS")
            self.expect_nak(f"DO {aid} too many values", f"DO,{aid}" + ",0" * (len(params) + 1), "BADARGS")
            vals = [f"{p['min']:g}" if p.get("min") is not None else "0" for p in params]
            self.expect_nak(f"DO {aid} not a number", ",".join(["DO", aid, "abc"] + vals[1:]), "BADNUM")
            p0 = params[0]
            if p0.get("max") is not None:
                far = (p0.get("hard_max") if p0.get("hard_max") is not None else p0["max"]) + \
                      (p0["max"] - (p0.get("min") or 0)) + 1
                self.expect_nak(f"DO {aid} past the limits", ",".join(["DO", aid, f"{far:g}"] + vals[1:]), "RANGE")


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m ecls_remote.check", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--port", help="serial port of the device (COM3, /dev/cu.usbmodem…)")
    src.add_argument("--tcp", type=int, metavar="PORT", help="wait for the device on this TCP port (Wi-Fi)")
    src.add_argument("--sim", choices=["ecls", "wearable"], help="check the built-in simulator")
    src.add_argument("--exec", nargs="+", metavar="CMD", help="a program that is the device on stdin/stdout")
    ap.add_argument("--baud", type=int, default=115200)
    ap.add_argument("--listen", type=float, default=3.0, help="seconds to listen before and between checks")
    ap.add_argument("--write", action="store_true", help="also test SET/DO refusals (bench only, see above)")
    a = ap.parse_args(argv)
    link = (SerialLink(a.port, a.baud) if a.port else TcpLink(a.tcp) if a.tcp else
            SimLink(a.sim) if a.sim else ProcessLink(a.exec))
    try:
        ok = Checker(link, a.listen).run(write=a.write)
    finally:
        link.close()
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
