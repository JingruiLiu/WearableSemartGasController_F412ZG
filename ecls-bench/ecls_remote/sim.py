"""Device simulator: test ECLS-Remote without hardware.

    python -m ecls_remote.sim                      # Phase 5 firmware over TCP (like the ESP32)
    python -m ecls_remote.sim --style ecls         # ECLS bench with a descriptor (like the Synex screen)
    python -m ecls_remote.sim --style wearable     # the ECLS wearable ported to protocol v2 (sections,
                                                   # actions, events); add --fault noflow for an alarm
    python -m ecls_remote.sim --style lab          # lab firmware printf output, framed as L records
    python -m ecls_remote.sim --style lab --unframed   # lab firmware as it is today (plain printf)
    python -m ecls_remote.sim --pty                # macOS/Linux: act as a USB serial port instead
    python -m ecls_remote.sim --serial COM11       # any OS: be the device on a serial port, e.g. one
                                                   # end of a virtual COM pair (com0com on Windows)
    python -m ecls_remote.sim --loss 0.05 --corrupt 0.02   # make the link unreliable

Replies to commands exactly like firmware/phase5/phase5_snippets.c: PING -> ACK,seq,PONG,
GET, SET,<name>,<int> with range checks, the same NAK reasons, duplicate seq replayed.
--style ecls also answers DESC (docs/DESCRIPTOR.md) and takes decimal SET, modes and switches.
--style wearable speaks protocol v2 (docs/PROTOCOL.md) exactly like firmware/ecls_link does with
its example table: the same ids, limits, replies and events.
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
        return describe(items, name="ECLS bench", fw="0.3.0", uid="3F0042000E51333435353530", proto=1)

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


class Wearable:
    """--style wearable: the ECLS wearable ported to protocol v2.

    The same table, limits and replies as firmware/ecls_wearable/Core/Src/ecls_device.c, so the
    simulator, the firmware and the PC side can be checked against each other
    (tests/test_ecls_link.py). The blower drives the sweep flow towards its setpoint; in auto
    the sweep PID moves that setpoint to bring EGCO2 to tEGCO2; in manual it is the manual
    sweep. --fault noflow: every 90 s the flow sensor reads nothing for 30 s while the blower
    runs flat out, which raises the NO_FLOW alarm after 10 s.
    """
    NAME, FW, UID = "ECLS wearable", "2.0.0-sim", "3F0042000E51333435350001"
    CH = [  # id, label, unit, min, max, role, hint     (min/max '' = no display limit)
        ("FLOW", "Sweep flow", "LPM", 0, 20, "main", ""),
        ("FLOW_SP", "Sweep setpoint", "LPM", 0, 20, "main", ""),
        ("PWM", "Blower PWM", "", 0, 1000, "main", "gauge"),
        ("EGCO2", "EGCO2", "mmHg", 0, 80, "main", ""),
        ("CO2", "Exhaust CO2", "vol%", 0, 10, "main", "tile"),
        ("TEMP", "CO2 sensor temp", "°C", 0, 60, "diag", ""),
        ("HUMI", "CO2 sensor humidity", "%", 0, 100, "diag", ""),
        ("FLOW_OUT", "Flow PID output", "", 0, 1000, "diag", ""),
        ("FLOW_E", "Flow error", "LPM", "", "", "diag", ""),
        ("FLOW_P", "Flow P", "", "", "", "diag", ""),
        ("FLOW_I", "Flow I", "", "", "", "diag", ""),
        ("FLOW_D", "Flow D", "", "", "", "diag", ""),
        ("FLOWPID_Kp", "Flow Kp", "", "", "", "diag", ""),
        ("FLOWPID_Ki", "Flow Ki", "", "", "", "diag", ""),
        ("FLOWPID_Kd", "Flow Kd", "", "", "", "diag", ""),
        ("SWEEP_OUT", "Sweep PID output", "LPM", 0.7, 20, "diag", ""),
        ("SWEEP_E", "Sweep error", "mmHg", "", "", "diag", ""),
        ("SWEEP_P", "Sweep P", "", "", "", "diag", ""),
        ("SWEEP_I", "Sweep I", "", "", "", "diag", ""),
        ("SWEEP_D", "Sweep D", "", "", "", "diag", ""),
        ("SWEEPPID_Kp", "Sweep Kp", "", "", "", "diag", ""),
        ("SWEEPPID_Ki", "Sweep Ki", "", "", "", "diag", ""),
        ("SWEEPPID_Kd", "Sweep Kd", "", "", "", "diag", ""),
    ]
    SP = {  # id: [label, unit, min, max, step, role, value, hard min, hard max]  (hard None = no override)
        "TEGCO2": ["tEGCO2", "mmHg", 20, 60, 0.1, "main", 40.0, 0, 100],
        "MSWEEP": ["Manual sweep", "LPM", 0.7, 20, 0.1, "main", 1.0, None, None],
    }
    MODES = {"SWMODE": ["Sweep mode", ["auto", "manual"], "auto"]}
    ACTS = {"SWEEPPID": ["Sweep PID", [("Kp", 0, 10, 0.01, 0, 100), ("Ki", 0, 0.001, 0.000001, 0, 0.1),
                                       ("Kd", 0, 10, 0.01, 0, 100)], "tuning", [0.1, 0.000002, 0.0]],
            "FLOWPID": ["Flow PID", [("Kp", 0, 500, 0.1, 0, 2000), ("Ki", 0, 1, 0.001, 0, 10),
                                     ("Kd", 0, 1, 0.001, 0, 10)], "tuning", [250.0, 0.3, 0.04]]}
    SECTIONS = [("Sweep flow", "FLOW|FLOW_SP|MSWEEP|SWMODE|PWM"), ("CO2", "EGCO2|TEGCO2|CO2|TEMP|HUMI"),
                ("Flow PID", "FLOW_OUT|FLOW_E|FLOW_P|FLOW_I|FLOW_D|FLOWPID_Kp|FLOWPID_Ki|FLOWPID_Kd"),
                ("Sweep PID", "SWEEP_OUT|SWEEP_E|SWEEP_P|SWEEP_I|SWEEP_D|SWEEPPID_Kp|SWEEPPID_Ki|SWEEPPID_Kd")]
    GROUPS = [("Sweep flow", "FLOW|FLOW_SP"), ("EGCO2", "EGCO2|TEGCO2"),
              ("Flow PID terms", "FLOW_P|FLOW_I|FLOW_D"), ("Sweep PID terms", "SWEEP_P|SWEEP_I|SWEEP_D")]
    ALARM_REPEAT_S = 10.0

    def __init__(self, fault: str = ""):
        self.fault = fault
        self.v = {c[0]: 0.0 for c in self.CH}
        self.v.update(FLOW=0.0, EGCO2=45.0, TEMP=23.0)
        self.sweep_i = 0.0
        self.noflow_s = 0.0
        self.alarm_active = False
        self.alarm_sent = -1e9
        self.flow_fault = False
        self.booted = False

    @staticmethod
    def _n(x) -> str:
        return "" if x == "" or x is None else f"{x:g}"

    def records(self) -> list:
        items = ["D,INFO,Firmware base,simulator (protocol v2)"]
        items += [f"D,SEC,{n},{ids}" for n, ids in self.SECTIONS]
        for cid, label, unit, lo, hi, role, hint in self.CH:
            items.append(f"D,CH,{cid},{label},{unit},{self._n(lo)},{self._n(hi)},{role}" + (f",{hint}" if hint else ""))
        for cid, (label, unit, lo, hi, step, role, _, hlo, hhi) in self.SP.items():
            hard = f",,{hlo:g},{hhi:g}" if hlo is not None else ""
            items.append(f"D,SP,{cid},{label},{unit},{lo:g},{hi:g},{step:g},{role}{hard}")
        items += [f"D,MODE,{k},{v[0]},{'|'.join(v[1])}" for k, v in self.MODES.items()]
        for aid, (label, params, role, _) in self.ACTS.items():
            spec = ";".join(f"{p}:{lo:g}:{hi:g}:{st:g}:{hlo:g}:{hhi:g}" for p, lo, hi, st, hlo, hhi in params)
            items.append(f"D,ACT,{aid},{label},{spec},{role}")
        items += [f"D,GRP,{n},{ids}" for n, ids in self.GROUPS]
        return describe(items, name=self.NAME, fw=self.FW, uid=self.UID, proto=2)

    def step(self, dt: float, t: float) -> list:
        """One pass of the device's main loop. Returns the record bodies it sends; the caller
        stamps them all with the same ms, like ecls_cycle_done() in the firmware."""
        out = []
        if not self.booted:
            self.booted = True
            out.append(f"E,info,BOOT,{self.NAME} {self.FW} started")
        v, sp = self.v, self.SP
        auto = self.MODES["SWMODE"][2] == "auto"
        err = v["EGCO2"] - sp["TEGCO2"][6]
        if auto:                                   # sweep PID: more sweep when EGCO2 is too high
            kp, ki, _ = self.ACTS["SWEEPPID"][3]
            self.sweep_i = max(-20.0, min(20.0, self.sweep_i + 2000 * ki * err * dt))
            v.update(SWEEP_E=err, SWEEP_P=10 * kp * err, SWEEP_I=self.sweep_i, SWEEP_D=0.0)
            v["SWEEP_OUT"] = max(0.7, min(20.0, 1.0 + v["SWEEP_P"] + v["SWEEP_I"]))
            v["FLOW_SP"] = v["SWEEP_OUT"]
        else:
            v["FLOW_SP"] = sp["MSWEEP"][6]
        broken = self.fault == "noflow" and (t % 90) >= 60
        flow_err = v["FLOW_SP"] - v["FLOW"]
        fkp, fki, _ = self.ACTS["FLOWPID"][3]       # a toy model, scaled so the start-up gains look as before
        v["FLOW_E"] = flow_err
        v["FLOW_P"] = fkp * flow_err / 10
        v["FLOW_I"] = max(-500.0, min(500.0, v["FLOW_I"] + flow_err * dt * fki * 50 / 3))
        v["FLOW_D"] = 0.0
        v["FLOW_OUT"] = max(110.0, min(1000.0, 60 * v["FLOW_SP"] + v["FLOW_P"] + v["FLOW_I"]))
        if broken:
            v["FLOW_OUT"] = 1000.0
        v["PWM"] = round(v["FLOW_OUT"])
        v["FLOW"] = 0.0 if broken else max(0.0, v["FLOW"] + (v["PWM"] / 60.0 - v["FLOW"]) * min(1.0, dt * 2)
                                           + random.gauss(0, 0.02))
        v["EGCO2"] += (160 / (v["FLOW"] + 3) - v["EGCO2"]) * min(1.0, dt / 3)
        v["CO2"] = v["EGCO2"] / 7.6
        v["TEMP"] = 23 + 0.3 * math.sin(t / 30)
        v["HUMI"] = 45 + 2 * math.sin(t / 47)
        v["FLOWPID_Kp"], v["FLOWPID_Ki"], v["FLOWPID_Kd"] = self.ACTS["FLOWPID"][3]
        v["SWEEPPID_Kp"], v["SWEEPPID_Ki"], v["SWEEPPID_Kd"] = self.ACTS["SWEEPPID"][3]
        # NO_FLOW: blower at >= 99 % but < 0.2 LPM for 10 s (as ecls_device.c)
        self.noflow_s = self.noflow_s + dt if v["PWM"] >= 990 and v["FLOW"] < 0.2 else 0.0
        if self.noflow_s >= 10 and (not self.alarm_active or t - self.alarm_sent >= self.ALARM_REPEAT_S):
            self.alarm_active, self.alarm_sent = True, t
            out.append(f"E,alarm,NO_FLOW,Blower at {v['PWM'] / 10:.0f}% but sweep flow only {v['FLOW']:.2f} LPM")
        elif self.alarm_active and self.noflow_s == 0:
            self.alarm_active = False
            out.append("E,clear,NO_FLOW")
        g = lambda k: f"{k},{v[k]:.6g}"
        out.append("T," + ",".join(g(k) for k in ("FLOW", "FLOW_SP", "PWM", "EGCO2", "CO2", "TEMP", "HUMI")))
        out.append(f"T,TEGCO2,{sp['TEGCO2'][6]:g},MSWEEP,{sp['MSWEEP'][6]:g},SWMODE,{self.MODES['SWMODE'][2]}")
        out.append("T," + ",".join(g(k) for k in ("FLOW_OUT", "FLOW_E", "FLOW_P", "FLOW_I", "FLOW_D")))
        out.append("T," + ",".join(g(k) for k in ("FLOWPID_Kp", "FLOWPID_Ki", "FLOWPID_Kd")))
        out.append("T," + ",".join(g(k) for k in ("SWEEP_OUT", "SWEEP_E", "SWEEP_P", "SWEEP_I", "SWEEP_D")))
        out.append("T," + ",".join(g(k) for k in ("SWEEPPID_Kp", "SWEEPPID_Ki", "SWEEPPID_Kd")))
        return out

    @staticmethod
    def _allowed(v, lo, hi, hlo, hhi, override) -> bool:
        return lo <= v <= hi or (override and hlo is not None and hlo <= v <= hhi)

    def set(self, args: str):
        """SET,<id>,<value>[,OVERRIDE] -> (NAK reason or None, ACK detail)."""
        override = args.endswith(",OVERRIDE")
        if override:
            args = args[:-9]
        name, sep, val = args.partition(",")
        if not sep:
            return "NOVALUE", ""
        if name in self.SP:
            v = _float(val)
            if v is None:
                return "BADNUM", ""
            sp = self.SP[name]
            if not self._allowed(v, sp[2], sp[3], sp[7], sp[8], override):
                return "RANGE", ""
            sp[6] = v
            if name == "TEGCO2":
                self.MODES["SWMODE"][2] = "auto"     # like the firmware's [SetEGCO2]
            else:
                self.MODES["SWMODE"][2] = "manual"   # Set_Manual_Sweep switches to manual
            return None, f"{name}={v:g}"
        if name in self.MODES:
            if val not in self.MODES[name][1]:
                return "BADOPT", ""
            self.MODES[name][2] = val
            return None, f"{name}={val}"
        return "UNKNOWN_PARAM", ""

    def do(self, args: str):
        """DO,<id>[,<v1>,...][,OVERRIDE] -> (NAK reason or None, ACK detail)."""
        override = args.endswith(",OVERRIDE")
        if override:
            args = args[:-9]
        name, _, rest = args.partition(",")
        if name not in self.ACTS:
            return "UNKNOWN_PARAM", ""
        _, params, _, current = self.ACTS[name]
        vals = rest.split(",") if rest else []
        if len(vals) != len(params):
            return "BADARGS", ""
        nums = [_float(x) for x in vals]
        if any(n is None for n in nums):
            return "BADNUM", ""
        if not all(self._allowed(n, lo, hi, hlo, hhi, override) for n, (_, lo, hi, _, hlo, hhi) in zip(nums, params)):
            return "RANGE", ""
        current[:] = nums
        return None, f"{name}=" + ";".join(f"{n:g}" for n in nums)

    def get(self, args: str):
        values = {k: f"{v[6]:g}" for k, v in self.SP.items()} | {k: v[2] for k, v in self.MODES.items()}
        if args:
            return (None, f"{args}={values[args]}") if args in values else ("UNKNOWN_PARAM", "")
        return None, ";".join(f"{k}={v}" for k, v in values.items())


def _float(text: str):
    """strtof with the firmware's checks: the whole text is a finite number."""
    try:
        v = float(text)
    except ValueError:
        return None
    return v if math.isfinite(v) else None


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
        self.bench = EclsBench() if args.style == "ecls" else \
            Wearable(getattr(args, "fault", "")) if args.style == "wearable" else None
        self.lab = {"tegco2": 40.0, "sweep": 4.0, "auto": True}   # --style lab: the lab firmware's settings
        self.later = []                  # (when, printf line): replies the firmware's main loop prints later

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
        if self.a.style == "wearable":
            for body in self.bench.step(1.0 / self.a.rate, t):
                self.send(body)
            return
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
        # Lab firmware style: one line per tick, cycling through what the firmware's main loop prints
        # (control.c, co2.c, blowers.c in firmware/lab_reference). In AUTO the sweep setpoint
        # steps every 20 s; [SetSweep] holds it. The measured flow chases it with some noise.
        r = self.lab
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

    def lab_command(self, text: str):
        """the firmware's usart.c Uart_ProcessCommand: the same commands and reply texts. Returns the
        reply line, or None if it isn't one of the firmware's. (the firmware's setters don't range-check.)"""
        def num(arg):
            try:
                return float(arg)
            except ValueError:
                return None
        if text.startswith("[SetEGCO2]"):
            v = num(text[10:])
            if v is None:
                return "[Cmd Error: SetEGCO2 expects a number]"
            self.lab["tegco2"] = v
            return f"Target EGCO2 = {v:.3f} mmHg"
        if text.startswith("[SetSweep]"):
            v = num(text[10:])
            if v is None:
                return "[Cmd Error: SetSweep expects a number]"
            self.lab["sweep"], self.lab["auto"] = v, False
            return f"Manual sweep = {v:.3f}"
        if text.startswith("[PID]"):
            parts = (text[5:].split() + ["0", "0", "0"])[:3]
            kp, ki, kd = (num(x) or 0.0 for x in parts)
            return f"Flow PID updated: Kp={kp:.3f} Ki={ki:.3f} Kd={kd:.3f}"
        if text.startswith("[AutoSweep]"):
            self.lab["auto"] = True
            return "Sweep mode: AUTO (PID)"
        if text.startswith("["):
            return "[Cmd Error: unknown command]"
        return None

    def handle_frame(self, line: str):
        if self.a.unframed:
            # Lab firmware over USB: THE FIRMWARE'S parser answers in plain text (or ignores the line).
            reply = self.lab_command(line.strip()) if self.a.style == "lab" else None
            if reply:
                self.later.append((time.monotonic() + 0.3, reply))   # the firmware's loop runs it later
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
            # The lab firmware with the Wi-Fi link (firmware/lab_link): the firmware's commands are queued
            # for THE FIRMWARE'S parser (ACK QUEUED), the reply comes later as a printf line.
            reply_text = self.lab_command(cmd) if cmd.startswith("[") else None
            if reply_text is None:
                err, detail = "UNKNOWN_CMD", ""
            else:
                err, detail = None, "QUEUED"
                self.later.append((time.monotonic() + 0.3, reply_text))
        elif self.bench and cmd.startswith("SET,"):
            err, detail = self.bench.set(cmd[4:])
        elif self.a.style == "wearable" and cmd.split(",")[0] in ("DO", "GET"):
            verb, _, rest = cmd.partition(",")
            err, detail = (self.bench.do if verb == "DO" else self.bench.get)(rest)
        elif self.a.style == "wearable":
            err, detail = (None, "PONG") if cmd == "PING" else ("UNKNOWN_CMD", "")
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
    ap.add_argument("--style", choices=["phase5", "ecls", "wearable", "lab"], default="phase5")
    ap.add_argument("--fault", choices=["noflow"], default="",
                    help="--style wearable: make a fault happen now and then (noflow: raises the NO_FLOW alarm)")
    ap.add_argument("--unframed", action="store_true", help="plain printf lines, no framing")
    ap.add_argument("--rate", type=float, default=10.0, help="lines per second (default 10)")
    ap.add_argument("--loss", type=float, default=0.0, help="fraction of records lost, e.g. 0.05")
    ap.add_argument("--corrupt", type=float, default=0.0, help="fraction with a bad CRC")
    ap.add_argument("--pty", action="store_true", help="be a serial port instead of TCP (macOS/Linux)")
    ap.add_argument("--serial", metavar="PORT",
                    help="be the device on this serial port (e.g. COM11 of a com0com pair) instead of TCP")
    args = ap.parse_args()
    if args.unframed and args.style in ("phase5", "ecls", "wearable"):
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
