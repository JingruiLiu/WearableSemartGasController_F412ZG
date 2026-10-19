#!/usr/bin/env python3
"""
lung_logger.py - PC end of the ECLS telemetry link (Phase 5).

The ESP32 runs ESP-AT in passthrough mode and connects *to us*, so this script
is the TCP server. It replaces `nc -l 3333`.

    python3 lung_logger.py                    # port 3333, log to telemetry_<time>.csv
    python3 lung_logger.py --log run1.csv
    python3 lung_logger.py --no-ping          # stop the heartbeat (tests STM32 recovery)

Every line, in both directions, is   <body>*<CRC-16/CCITT-FALSE as 4 hex digits>
    STM32 -> PC    body = seq,ms,TYPE,...      TYPE is T (telemetry), ACK or NAK
    PC -> STM32    body = seq,VERB,args...

Type at the prompt:
    SET,FLOW,4500        framed and sent; resent (same seq) if no reply in 2 s
    GET                  read back all setpoints
    corrupt SET,FLOW,1   sent with a deliberately wrong CRC  -> expect NAK,?,BADCRC
    raw hello            sent with no frame at all           -> expect NAK,?,NOFRAME
    dup SET,FLOW,3000    sent twice with the same seq        -> applied once
    stats                counters so far
    quit
"""

import argparse
import os
import socket
import sys
import threading
import time
from datetime import datetime

PING_PERIOD_S = 5.0     # must be well under the STM32's HEARTBEAT_TIMEOUT_MS
ACK_TIMEOUT_S = 2.0     # resend a command if no ACK/NAK within this long
MAX_RESENDS = 2


def crc16(data: bytes) -> int:
    """CRC-16/CCITT-FALSE, identical to crc16() on the STM32. crc16(b'123456789') == 0x29B1."""
    crc = 0xFFFF
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def local_ip() -> str:
    """The address the ESP32 should connect to (PC_HOST on the STM32)."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))       # no packet is sent; this just picks a route
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return "unknown"


def now() -> str:
    return datetime.now().isoformat(timespec="milliseconds")


class Link:
    def __init__(self, log, ping: bool):
        self.lock = threading.Lock()
        self.conn = None
        self.log = log
        self.ping = ping
        # Start command numbers at the current time in seconds, so a restarted
        # logger never reuses a seq the STM32 might still remember as "already done".
        self.cmd_seq = int(time.time())
        self.pending = {}               # seq -> [text, last_sent, resends]
        self.last_seq = None            # last STM32 record seq seen
        self.stats = dict(records=0, acks=0, naks=0, bad=0, lost=0, restarts=0)
        self.stop = threading.Event()

    # ------------------------------------------------------------ sending
    def _send(self, data: bytes) -> bool:
        with self.lock:
            conn = self.conn
        if conn is None:
            return False
        try:
            conn.sendall(data)
            return True
        except OSError:
            return False

    @staticmethod
    def frame(seq: int, text: str, corrupt: bool = False) -> bytes:
        body = f"{seq},{text}"
        crc = crc16(body.encode())
        if corrupt:
            crc ^= 0x0001                       # flip one bit: CRC no longer matches
        return f"{body}*{crc:04X}\r\n".encode()

    def send_cmd(self, text: str, corrupt=False, track=True, twice=False):
        with self.lock:
            self.cmd_seq += 1
            seq = self.cmd_seq
        data = self.frame(seq, text, corrupt)
        if not self._send(data):
            print("  !! not connected - command not sent")
            return
        if twice:
            self._send(data)                    # identical seq: STM32 must apply once
        if track:
            with self.lock:
                self.pending[seq] = [text, time.monotonic(), 0]
        if track or corrupt:
            print(f"  -> #{seq} {text}{'  (corrupted CRC)' if corrupt else ''}"
                  f"{'  (sent twice)' if twice else ''}")

    # ---------------------------------------------------------- receiving
    def bad(self, why: str, line: str):
        self.stats["bad"] += 1
        print(f"  ** {why}: {line!r}")

    def check_seq(self, seq: int):
        last = self.last_seq
        if last is not None:
            if seq > last + 1:
                missing = seq - last - 1
                self.stats["lost"] += missing
                print(f"  ** GAP: {missing} record(s) never arrived ({last} -> {seq})")
            elif seq <= last:
                self.stats["restarts"] += 1
                print(f"  ** STM32 restarted (seq {last} -> {seq})")
        self.last_seq = seq

    def on_line(self, line: str):
        star = line.rfind("*")
        if star < 0 or len(line) - star != 5:
            self.bad("unframed", line)
            return
        body, crc_txt = line[:star], line[star + 1:]
        try:
            want = int(crc_txt, 16)
        except ValueError:
            self.bad("bad CRC digits", line)
            return
        if crc16(body.encode()) != want:
            self.bad("CRC mismatch, discarded", line)
            return

        f = body.split(",")
        if len(f) < 3 or not f[0].isdigit() or not f[1].isdigit():
            self.bad("malformed", line)
            return
        seq, ms, kind, rest = int(f[0]), int(f[1]), f[2], f[3:]
        self.check_seq(seq)

        stamp = now()
        if self.log:
            self.log.write(f"{stamp},{seq},{ms},{','.join(f[2:])}\n")
            self.log.flush()                    # a crash should not cost you the run

        if kind in ("ACK", "NAK"):
            cmd = rest[0] if rest else "?"
            detail = ",".join(rest[1:])
            if kind == "ACK" and detail == "PONG":
                return                          # heartbeat answer: logged, not printed
            with self.lock:
                p = self.pending.pop(int(cmd), None) if cmd.isdigit() else None
            self.stats["acks" if kind == "ACK" else "naks"] += 1
            what = f" ({p[0]})" if p else ""
            print(f"  <- {kind} #{cmd}{what} {detail}")
        else:
            self.stats["records"] += 1
            print(f"{stamp}  #{seq:<6} t={ms}ms  {','.join(f[2:])}")

    def read_loop(self, conn):
        buf = b""
        while not self.stop.is_set():
            try:
                chunk = conn.recv(4096)
            except OSError:
                break
            if not chunk:
                break
            buf += chunk
            while b"\n" in buf:
                raw, buf = buf.split(b"\n", 1)
                line = raw.decode(errors="replace").strip("\r")
                if line:
                    self.on_line(line)
        with self.lock:
            if self.conn is conn:
                self.conn = None
                print(f"[{now()}] device disconnected - waiting for it to reconnect")
        conn.close()

    # ----------------------------------------------------------- server
    def serve(self, port: int):
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(("0.0.0.0", port))
        srv.listen(1)
        print(f"Listening on port {port}. PC_HOST on the STM32 should be {local_ip()}")
        while not self.stop.is_set():
            try:
                conn, peer = srv.accept()
            except OSError:
                break
            conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            # The ESP32 reconnects silently; a new connection replaces any old,
            # half-dead one rather than being refused.
            with self.lock:
                old, self.conn = self.conn, conn
            if old:
                old.close()
            print(f"[{now()}] device connected from {peer[0]}")
            threading.Thread(target=self.read_loop, args=(conn,), daemon=True).start()

    # ------------------------------------------------------ housekeeping
    def housekeeping(self):
        last_ping = 0.0
        while not self.stop.is_set():
            t = time.monotonic()
            if self.ping and t - last_ping >= PING_PERIOD_S:
                last_ping = t
                with self.lock:
                    connected = self.conn is not None
                if connected:
                    self.send_cmd("PING", track=False)

            with self.lock:
                items = list(self.pending.items())
            for seq, (text, sent, resends) in items:
                if t - sent < ACK_TIMEOUT_S:
                    continue
                if resends < MAX_RESENDS:
                    print(f"  .. no reply to #{seq}, resending (same seq)")
                    self._send(self.frame(seq, text))
                    with self.lock:
                        if seq in self.pending:
                            self.pending[seq] = [text, t, resends + 1]
                else:
                    print(f"  !! #{seq} ({text}) was never acknowledged")
                    with self.lock:
                        self.pending.pop(seq, None)
            time.sleep(0.2)

    def print_stats(self):
        s = self.stats
        print(f"records {s['records']}, lost {s['lost']}, corrupt {s['bad']}, "
              f"restarts {s['restarts']}, ACK {s['acks']}, NAK {s['naks']}")


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=3333)
    ap.add_argument("--log", default=None, help="CSV file (default telemetry_<time>.csv)")
    ap.add_argument("--no-ping", action="store_true", help="don't send heartbeat PINGs")
    args = ap.parse_args()

    path = args.log or f"telemetry_{datetime.now():%Y%m%d_%H%M%S}.csv"
    new_file = not os.path.exists(path) or os.path.getsize(path) == 0
    log = open(path, "a", encoding="utf-8")
    if new_file:
        log.write("pc_time,seq,stm_ms,type,fields...\n")
    print(f"Logging to {path}")

    link = Link(log, ping=not args.no_ping)
    threading.Thread(target=link.serve, args=(args.port,), daemon=True).start()
    threading.Thread(target=link.housekeeping, daemon=True).start()

    try:
        for text in sys.stdin:
            text = text.strip()
            if not text:
                continue
            if text == "quit":
                break
            elif text == "stats":
                link.print_stats()
            elif text.startswith("corrupt "):
                link.send_cmd(text[8:], corrupt=True, track=False)
            elif text.startswith("raw "):
                link._send(text[4:].encode() + b"\r\n")
                print(f"  -> (unframed) {text[4:]}")
            elif text.startswith("dup "):
                link.send_cmd(text[4:], twice=True)
            else:
                link.send_cmd(text)
    except KeyboardInterrupt:
        pass
    finally:
        link.stop.set()
        print()
        link.print_stats()
        log.close()


if __name__ == "__main__":
    main()
