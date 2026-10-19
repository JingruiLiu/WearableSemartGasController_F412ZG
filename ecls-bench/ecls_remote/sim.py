"""Device simulator: test ECLS-Remote without hardware.

    python -m ecls_remote.sim                      # Phase 5 firmware over TCP (like the ESP32)
    python -m ecls_remote.sim --style lab          # lab firmware printf output, framed as L records
    python -m ecls_remote.sim --style lab --unframed   # lab firmware as it is today (plain printf)
    python -m ecls_remote.sim --pty                # macOS/Linux: act as a USB serial port instead
    python -m ecls_remote.sim --loss 0.05 --corrupt 0.02   # make the link unreliable

Replies to commands exactly like firmware/phase5/phase5_snippets.c: PING -> ACK,seq,PONG,
GET, SET,<name>,<int> with range checks, the same NAK reasons, duplicate seq replayed.
Reconnects by itself if ECLS-Remote restarts, like the ESP32 does.
"""

import argparse
import math
import os
import random
import select
import socket
import sys
import time

from .protocol import LineSplitter, crc16, frame

SETPOINTS = {"FLOW": [0, 7000, 0], "SWEEP": [0, 10000, 0], "FIO2": [21, 100, 21]}  # min, max, value


class Device:
    def __init__(self, args):
        self.a = args
        self.t0 = time.monotonic()
        self.seq = 0
        self.have_cmd = False
        self.last_cmd_seq = None
        self.last_reply = ""
        self.lab_step = 0
        self.splitter = LineSplitter()
        self.out = []                    # bytes waiting to be written

    def ms(self) -> int:
        return int((time.monotonic() - self.t0) * 1000)

    # ------------------------------------------------------------ device -> PC
    def send(self, fields: str):
        """frame_send() from the firmware: seq always increments, even if the line is 'lost'."""
        seq, self.seq = self.seq, self.seq + 1
        if random.random() < self.a.loss:
            return                       # lost on the way (like the ESP32 reconnecting)
        body = f"{seq},{self.ms()},{fields}"
        data = frame(body)
        if random.random() < self.a.corrupt:
            # frame ends "*XXXX\r\n": change the first CRC digit so it no longer matches
            data = data[:-6] + (b"1" if data[-6:-5] == b"0" else b"0") + data[-5:]
        self.out.append(data)

    def text(self, line: str):
        if self.a.unframed:
            self.out.append(line.encode() + b"\r\n")
        else:
            self.send("L," + line)

    def periodic(self):
        t = time.monotonic() - self.t0
        if self.a.style == "phase5":
            flow = SETPOINTS["FLOW"][2] + 40 * math.sin(t * 2) + random.gauss(0, 5)
            self.send(f"T,FLOW,{flow:.0f},SWEEP,{SETPOINTS['SWEEP'][2]},FIO2,{SETPOINTS['FIO2'][2]},"
                      f"P_ART,{120 + 15 * math.sin(t * 7):.1f}")
            return
        # Lab firmware style: one line per tick, cycling through what its main loop prints.
        # The flow setpoint steps every 20 s; the measured flow chases it with some noise.
        sp = (1.5, 2.5, 1.0)[int(t // 20) % 3]
        self.flow = getattr(self, "flow", sp) + (sp - getattr(self, "flow", sp)) * 0.15
        lines = [
            "------------------------Report_Before_Lung------------------------",
            f"[Current temperature: {24 + math.sin(t / 10):.6f}][Current relative humidity: {40 + 3 * math.sin(t / 7):.6f}]",
            f"Gas: {4.2 + 0.3 * math.sin(t / 5):.6f} - Temperature: {25 + 0.5 * math.sin(t / 9):.6f}",
            f"{31.5 + 2 * math.sin(t / 5):.6f}",
            f"[Plot][Current Flow: {self.flow + random.gauss(0, 0.05):.3f}] [Flow Setpoint: {sp:.3f}] ",
            f"[flow_P = {0.1 * math.sin(t):.3f}][flow_I = {0.02:.3f}][flow_D = {0.001:.3f}] ",
            f"[PWMout = {500 + 50 * math.sin(t):.6f}] ",
        ]
        self.text(lines[self.lab_step % len(lines)])
        self.lab_step += 1
        if self.lab_step % 40 == 0:
            self.text("CO2 Error: 3")

    # ------------------------------------------------------------ PC -> device
    def receive(self, data: bytes):
        for line in self.splitter.feed(data):
            self.handle_frame(line)

    def handle_frame(self, line: str):
        if self.a.unframed:
            self.out.append(f"echo: {line}\r\n".encode())   # lab firmware: unknown parser
            return
        star = line.rfind("*")
        if star < 0 or len(line) - star != 5:
            return self.send("NAK,?,NOFRAME")
        try:
            want = int(line[star + 1:], 16)
        except ValueError:
            return self.send("NAK,?,BADHEX")
        body = line[:star]
        if crc16(body.encode()) != want:
            return self.send("NAK,?,BADCRC")
        if "," not in body:
            return self.send("NAK,?,NOVERB")
        seq_txt, cmd = body.split(",", 1)
        if not seq_txt.isdigit():
            return self.send("NAK,?,BADSEQ")
        seq = int(seq_txt)
        if self.have_cmd and seq == self.last_cmd_seq:
            return self.send(self.last_reply)          # duplicate: answer again, don't re-apply
        err, detail = self.run_command(cmd)
        if err:
            self.last_reply = f"NAK,{seq},{err}"
        else:
            self.last_reply = f"ACK,{seq},{detail}" if detail else f"ACK,{seq}"
        self.have_cmd, self.last_cmd_seq = True, seq
        self.send(self.last_reply)

    @staticmethod
    def run_command(cmd: str):
        verb, _, args = cmd.partition(",")
        if verb == "PING":
            return None, "PONG"
        if verb == "GET":
            return None, ";".join(f"{k}={v[2]}" for k, v in SETPOINTS.items())
        if verb == "SET":
            if not args:
                return "NOARGS", ""
            name, sep, val = args.partition(",")
            if not sep:
                return "NOVALUE", ""
            try:
                v = int(val)
            except ValueError:
                return "BADNUM", ""
            if name not in SETPOINTS:
                return "UNKNOWN_PARAM", ""
            lo, hi, _ = SETPOINTS[name]
            if not lo <= v <= hi:
                return "RANGE", ""
            SETPOINTS[name][2] = v
            return None, f"{name}={v}"
        return "UNKNOWN_CMD", ""


def run(dev: Device, fd_read, fd_write, period: float):
    """Main loop for one connection: send telemetry on time, answer whatever arrives."""
    next_t = time.monotonic()
    while True:
        r, _, _ = select.select([fd_read], [], [], max(0.0, next_t - time.monotonic()))
        if r:
            data = fd_read.recv(4096) if isinstance(fd_read, socket.socket) else os.read(fd_read, 4096)
            if not data:
                return
            dev.receive(data)
        if time.monotonic() >= next_t:
            next_t += period
            dev.periodic()
        while dev.out:
            data = dev.out.pop(0)
            if isinstance(fd_write, socket.socket):
                fd_write.sendall(data)
            else:
                try:
                    os.write(fd_write, data)
                except BlockingIOError:
                    pass                 # nobody has the port open: dropped, like a real UART


def main():
    ap = argparse.ArgumentParser(prog="python -m ecls_remote.sim", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1", help="where ECLS-Remote runs (default this PC)")
    ap.add_argument("--port", type=int, default=3333)
    ap.add_argument("--style", choices=["phase5", "lab"], default="phase5")
    ap.add_argument("--unframed", action="store_true", help="plain printf lines, no framing")
    ap.add_argument("--rate", type=float, default=10.0, help="lines per second (default 10)")
    ap.add_argument("--loss", type=float, default=0.0, help="fraction of records lost, e.g. 0.05")
    ap.add_argument("--corrupt", type=float, default=0.0, help="fraction with a bad CRC")
    ap.add_argument("--pty", action="store_true", help="be a serial port instead of TCP (macOS/Linux)")
    args = ap.parse_args()
    if args.unframed and args.style == "phase5":
        args.style = "lab"               # Phase 5 telemetry only exists framed
    period = 1.0 / args.rate

    if args.pty:
        import tty
        master, slave = os.openpty()
        tty.setraw(slave)                # no echo, no line editing: a plain byte pipe
        print(f"Serial port ready: {os.ttyname(slave)}  (open it in ECLS-Remote; Ctrl+C to stop)")
        os.set_blocking(master, False)
        dev = Device(args)
        while True:
            try:
                run(dev, master, master, period)
            except KeyboardInterrupt:
                return
            except OSError:
                time.sleep(0.2)          # port closed on the other side; keep waiting

    print(f"Simulating {args.style}{' unframed' if args.unframed else ''} device -> "
          f"{args.host}:{args.port} at {args.rate:g} lines/s (Ctrl+C to stop)")
    dev = Device(args)                   # one device: seq continues across reconnects, like the STM32
    while True:
        try:
            with socket.create_connection((args.host, args.port), timeout=3) as s:
                s.settimeout(None)
                print("connected")
                run(dev, s, s, period)
            print("connection closed, retrying")
        except KeyboardInterrupt:
            return
        except OSError as e:
            print(f"cannot connect ({e.strerror or e}), retrying in 2 s")
        try:
            time.sleep(2)
        except KeyboardInterrupt:
            return


if __name__ == "__main__":
    sys.exit(main())
