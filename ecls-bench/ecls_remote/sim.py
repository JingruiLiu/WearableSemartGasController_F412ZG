"""Device simulator: test ECLS-Remote without hardware.

    python -m ecls_remote.sim                      # Phase 5 firmware over TCP (like the ESP32)
    python -m ecls_remote.sim --style ecls         # ECLS bench with a descriptor (like the Synex screen)
    python -m ecls_remote.sim --style lab          # lab firmware printf output, framed as L records
    python -m ecls_remote.sim --style lab --unframed   # lab firmware as it is today (plain printf)
    python -m ecls_remote.sim --pty                # macOS/Linux: act as a USB serial port instead
    python -m ecls_remote.sim --serial COM11       # any OS: be the device on a serial port, e.g. one
                                                   # end of a virtual COM pair (com0com on Windows)
    python -m ecls_remote.sim --loss 0.05 --corrupt 0.02   # make the link unreliable

Replies to commands exactly like firmware/phase5/phase5_snippets.c: PING -> ACK,seq,PONG,
GET, SET,<name>,<int> with range checks, the same NAK reasons, duplicate seq replayed.
--style ecls also answers DESC (docs/DESCRIPTOR.md) and takes decimal SET, modes and switches.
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

from .descriptor import describe
from .protocol import LineSplitter, crc16, frame

SETPOINTS = {"FLOW": [0, 7000, 0], "SWEEP": [0, 10000, 0], "FIO2": [21, 100, 21]}  # min, max, value


class EclsBench:
    """--style ecls: an ECLS bench that describes itself, modelled on the Synex screen.

    The sweep flow chases its target (tSweep) with noise; EGCO2 falls as sweep rises (more gas
    exchange), with a few seconds' lag. Blower #1 must be "run" for sweep to flow, and
    MotorInit must be on for the blood flow (the gauge) to run.
    """
    # The single source of truth for limits, like the firmware's constants: the descriptor
    # and the SET range check both read this table.
    SP = {  # id: [label, unit, min, max, step, role, value]
        "TEGCO2": ["tEGCO2", "mmHg", 10, 80, 0.1, "main", 40.0],
        "TSWEEP": ["tSweep", "LPM", 0.7, 10, 0.1, "main", 4.0],
        "KP": ["Kp", "", 0, 10, 0.01, "tuning", 1.2],
    }
    MODES = {"BLOWER1": ["Blower #1", ["idle", "ready", "run"], "run"],
             "BLOWER2": ["Blower #2", ["idle", "ready", "run"], "ready"]}
    SWITCHES = {"MOTOR": ["MotorInit", 1]}

    def __init__(self):
        self.sweep = 4.0
        self.co2 = 40.0
        self.flow = 2.4

    def records(self) -> list:
        items = ["D,INFO,CO2 sensor,STC31 #8812", "D,INFO,Self test,OK",
                 "D,CH,EGCO2,EGCO2,mmHg,0,100,main",
                 "D,SP,TEGCO2,{0},{1},{2},{3},{4},{5}".format(*self.SP["TEGCO2"]),
                 "D,CH,SWEEP,Sweep Flow Rate,LPM,0,10,main",
                 "D,SP,TSWEEP,{0},{1},{2},{3},{4},{5}".format(*self.SP["TSWEEP"]),
                 "D,CH,FLOW,Flow Rate,LPM,0,8,main,gauge",
                 "D,CH,QWE,QWE,V,-1,1,main,gauge"]
        items += [f"D,MODE,{k},{v[0]},{'|'.join(v[1])}" for k, v in self.MODES.items()]
        items += [f"D,SW,{k},{v[0]}" for k, v in self.SWITCHES.items()]
        items += ["D,CH,SW_P,sweep P,,,,diag", "D,CH,SW_I,sweep I,,,,diag",
                  "D,SP,KP,{0},{1},{2},{3},{4},{5}".format(*self.SP["KP"]),
                  "D,GRP,CO2,EGCO2|TEGCO2", "D,GRP,Sweep,SWEEP|TSWEEP"]
        return describe(items, name="ECLS bench", fw="0.3.0", uid="3F0042000E51333435353530")

    def step(self, dt: float, t: float):
        target = self.SP["TSWEEP"][6] if self.MODES["BLOWER1"][2] == "run" else 0.0
        self.sweep += (target - self.sweep) * min(1.0, dt * 2)
        co2_ss = 160 / (self.sweep + 3)
        self.co2 += (co2_ss - self.co2) * min(1.0, dt / 3)
        flow_target = 2.4 if self.SWITCHES["MOTOR"][1] else 0.0
        self.flow += (flow_target - self.flow) * min(1.0, dt)
        return {
            "fast": f"T,EGCO2,{self.co2 + random.gauss(0, 0.3):.2f},TEGCO2,{self.SP['TEGCO2'][6]:g},"
                    f"SWEEP,{max(0.0, self.sweep + random.gauss(0, 0.6)):.3f},TSWEEP,{self.SP['TSWEEP'][6]:g},"
                    f"FLOW,{self.flow + random.gauss(0, 0.03):.3f},QWE,{math.sin(t / 4):.3f}",
            "slow": f"T,SW_P,{(self.SP['TSWEEP'][6] - self.sweep) * self.SP['KP'][6]:.3f},SW_I,0.020,"
                    f"BLOWER1,{self.MODES['BLOWER1'][2]},BLOWER2,{self.MODES['BLOWER2'][2]},"
                    f"MOTOR,{self.SWITCHES['MOTOR'][1]},KP,{self.SP['KP'][6]:g}",
        }

    def set(self, args: str):
        """SET,<id>,<value> -> (error or None, detail). Same NAK reasons as the firmware."""
        name, sep, val = args.partition(",")
        if not sep:
            return "NOVALUE", ""
        if name in self.SP:
            try:
                v = float(val)            # the firmware uses strtof
            except ValueError:
                return "BADNUM", ""
            sp = self.SP[name]
            if not sp[2] <= v <= sp[3]:
                return "RANGE", ""
            sp[6] = round(round(v / sp[4]) * sp[4], 6)   # snap to the step, like a real control
            return None, f"{name}={sp[6]:g}"
        if name in self.MODES:
            if val not in self.MODES[name][1]:
                return "BADOPT", ""
            self.MODES[name][2] = val
            return None, f"{name}={val}"
        if name in self.SWITCHES:
            if val not in ("0", "1"):
                return "BADNUM", ""
            self.SWITCHES[name][1] = int(val)
            return None, f"{name}={val}"
        return "UNKNOWN_PARAM", ""


class Device:
    def __init__(self, args):
        self.a = args
        self.t0 = time.monotonic()
        self.seq = 0
        self.replies = {}                # seq -> reply, the last REPLY_CACHE commands
        self.newest_cmd_seq = None
        self.lab_step = 0
        self.splitter = LineSplitter()
        self.out = []                    # bytes waiting to be written
        self.bench = EclsBench() if args.style == "ecls" else None
        self.rui = {"tegco2": 40.0, "sweep": 4.0, "auto": True}   # --style lab: Rui's settings
        self.later = []                  # (when, printf line): replies her main loop prints later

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
        now = time.monotonic()
        for item in [x for x in self.later if x[0] <= now]:
            self.later.remove(item)
            self.text(item[1])
        if self.a.style == "ecls":
            lines = self.bench.step(1.0 / self.a.rate, t)
            self.send(lines["fast"])
            self.lab_step += 1
            if self.lab_step % 5 == 0:   # states and diagnostics 5x less often
                self.send(lines["slow"])
            return
        if self.a.style == "phase5":
            flow = SETPOINTS["FLOW"][2] + 40 * math.sin(t * 2) + random.gauss(0, 5)
            self.send(f"T,FLOW,{flow:.0f},SWEEP,{SETPOINTS['SWEEP'][2]},FIO2,{SETPOINTS['FIO2'][2]},"
                      f"P_ART,{120 + 15 * math.sin(t * 7):.1f}")
            return
        # Lab firmware style: one line per tick, cycling through what her main loop prints
        # (control.c, co2.c, blowers.c in firmware/lab_reference). In AUTO the sweep setpoint
        # steps every 20 s; [SetSweep] holds it. The measured flow chases it with some noise.
        r = self.rui
        sp = (1.5, 2.5, 1.0)[int(t // 20) % 3] if r["auto"] else r["sweep"]
        self.flow = getattr(self, "flow", sp) + (sp - getattr(self, "flow", sp)) * 0.15
        co2 = r["tegco2"] / 7.6 + 0.3 * math.sin(t / 5)              # vol%, near the target
        err = co2 * 7.6 - r["tegco2"]
        pwm = max(0, min(1000, round(300 + 120 * self.flow + 20 * math.sin(t))))
        sweep = [f"[sweep_P = {0.1 * err:.3f}][sweep_I = {0.002 * t % 1:.3f}][sweep_D = 0.000][sweep_E = {err:.3f}] ",
                 f"[pidSweep = {sp:.6f}] "] if r["auto"] else []
        lines = [
            f"Exhaust CO2: {co2:.6f} - Temperature: {25 + 0.5 * math.sin(t / 9):.6f}",
            f"{co2 * 7.6:.6f}",
            *sweep,
            "------------------------Blower_Report------------------------",
            f"[Flow Setpoint: {sp:.3f}] ",
            f"[flow_P = {20.8 * (sp - self.flow):.3f}][flow_I = 0.000][flow_D = 0.000] ",
            f"[pidFlow = {pwm:.6f}] ",
            f"[Plot][Current Flow: {self.flow + random.gauss(0, 0.05):.3f}] [Flow Setpoint: {sp:.3f}] ",
            f"[Blower M2 Sweep is {pwm}] ",
        ]
        self.text(lines[self.lab_step % len(lines)])
        self.lab_step += 1
        if self.lab_step % 40 == 0:
            self.text("CO2 Error: 3")

    # ------------------------------------------------------------ PC -> device
    def receive(self, data: bytes):
        for line in self.splitter.feed(data):
            self.handle_frame(line)

    def rui_command(self, text: str):
        """Rui's usart.c Uart_ProcessCommand: the same commands and reply texts. Returns the
        reply line, or None if it isn't one of her. (Her setters don't range-check.)"""
        def num(arg):
            try:
                return float(arg)
            except ValueError:
                return None
        if text.startswith("[SetEGCO2]"):
            v = num(text[10:])
            if v is None:
                return "[Cmd Error: SetEGCO2 expects a number]"
            self.rui["tegco2"] = v
            return f"Target EGCO2 = {v:.3f} mmHg"
        if text.startswith("[SetSweep]"):
            v = num(text[10:])
            if v is None:
                return "[Cmd Error: SetSweep expects a number]"
            self.rui["sweep"], self.rui["auto"] = v, False
            return f"Manual sweep = {v:.3f}"
        if text.startswith("[PID]"):
            parts = (text[5:].split() + ["0", "0", "0"])[:3]
            kp, ki, kd = (num(x) or 0.0 for x in parts)
            return f"Flow PID updated: Kp={kp:.3f} Ki={ki:.3f} Kd={kd:.3f}"
        if text.startswith("[AutoSweep]"):
            self.rui["auto"] = True
            return "Sweep mode: AUTO (PID)"
        if text.startswith("["):
            return "[Cmd Error: unknown command]"
        return None

    def handle_frame(self, line: str):
        if self.a.unframed:
            # Lab firmware over USB: her parser answers in plain text (or ignores the line).
            reply = self.rui_command(line.strip()) if self.a.style == "lab" else None
            if reply:
                self.later.append((time.monotonic() + 0.3, reply))   # her loop runs it later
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
        if cmd == "PING":                              # heartbeat: answered, never remembered
            return self.send(f"ACK,{seq},PONG")
        if seq in self.replies:                        # duplicate: answer again, don't re-apply
            return self.send(self.replies[seq])
        if self.newest_cmd_seq is not None and seq < self.newest_cmd_seq:
            if self.newest_cmd_seq - seq > 1000:
                self.replies.clear()                   # the PC app restarted
            else:
                return self.send(f"NAK,{seq},STALE")   # could undo a newer command
        if self.bench and cmd == "DESC":
            self.remember(seq, f"ACK,{seq}")
            self.send(f"ACK,{seq}")
            for r in self.bench.records():
                self.send(r)             # each one framed, with its own seq (loss applies too)
            return
        if self.a.style == "lab":
            # Rui's firmware with the Wi-Fi link (firmware/rui_link): her commands are queued
            # for her parser (ACK QUEUED), the reply comes later as a printf line.
            reply_text = self.rui_command(cmd) if cmd.startswith("[") else None
            if reply_text is None:
                err, detail = "UNKNOWN_CMD", ""
            else:
                err, detail = None, "QUEUED"
                self.later.append((time.monotonic() + 0.3, reply_text))
        elif self.bench and cmd.startswith("SET,"):
            err, detail = self.bench.set(cmd[4:])
        else:
            err, detail = self.run_command(cmd)
        reply = f"NAK,{seq},{err}" if err else f"ACK,{seq},{detail}" if detail else f"ACK,{seq}"
        self.remember(seq, reply)
        self.send(reply)

    def remember(self, seq: int, reply: str):
        self.replies[seq] = reply
        while len(self.replies) > 4:                   # REPLY_CACHE, like the firmware
            del self.replies[next(iter(self.replies))]
        self.newest_cmd_seq = seq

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


def run_serial(dev: Device, port: str, period: float):
    """--serial: be the device on a real (or virtual) serial port. Polls instead of select(),
    which on Windows only works for sockets."""
    import serial                        # pyserial, already needed by ECLS-Remote itself
    with serial.Serial(port, 115200, timeout=0, write_timeout=0) as ser:
        print(f"Device on {port} at 115200 (open the other end in ECLS-Remote; Ctrl+C to stop)")
        next_t = time.monotonic()
        while True:
            data = ser.read(4096)
            if data:
                dev.receive(data)
            if time.monotonic() >= next_t:
                next_t += period
                dev.periodic()
            while dev.out:
                try:
                    ser.write(dev.out.pop(0))
                except serial.SerialTimeoutException:
                    pass                 # nobody reading the other end: dropped, like a real UART
            time.sleep(0.005)


def main():
    ap = argparse.ArgumentParser(prog="python -m ecls_remote.sim", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1", help="where ECLS-Remote runs (default this PC)")
    ap.add_argument("--port", type=int, default=3333)
    ap.add_argument("--style", choices=["phase5", "ecls", "lab"], default="phase5")
    ap.add_argument("--unframed", action="store_true", help="plain printf lines, no framing")
    ap.add_argument("--rate", type=float, default=10.0, help="lines per second (default 10)")
    ap.add_argument("--loss", type=float, default=0.0, help="fraction of records lost, e.g. 0.05")
    ap.add_argument("--corrupt", type=float, default=0.0, help="fraction with a bad CRC")
    ap.add_argument("--pty", action="store_true", help="be a serial port instead of TCP (macOS/Linux)")
    ap.add_argument("--serial", metavar="PORT",
                    help="be the device on this serial port (e.g. COM11 of a com0com pair) instead of TCP")
    args = ap.parse_args()
    if args.unframed and args.style in ("phase5", "ecls"):
        args.style = "lab"               # Phase 5 telemetry only exists framed
    period = 1.0 / args.rate

    if args.serial:
        try:
            run_serial(Device(args), args.serial, period)
        except KeyboardInterrupt:
            return
        except OSError as e:             # serial.SerialException is an OSError
            print(f"cannot use {args.serial}: {e}")
            return 1
        return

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
