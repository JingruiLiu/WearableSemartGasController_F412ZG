"""The firmware's protocol code, compiled and run on this PC: firmware/ecls_wearable's
ecls_device.c (the device table) + ecls_link.c (the protocol library), with stand-ins for
the STM32 HAL and the original setters (tests/fw_host). ECLS-Remote's own checker and Session talk to
it, so the firmware and the PC side can't drift apart. Skipped without a C compiler."""

import os
import re
import shutil
import subprocess
import tempfile
import time
import unittest
from unittest import mock
from pathlib import Path

from ecls_remote.check import Checker, ProcessLink, SimLink
from ecls_remote.protocol import frame, parse_line
from ecls_remote.session import Session

ROOT = Path(__file__).resolve().parent.parent
FW = ROOT / "firmware/ecls_wearable"
CC = shutil.which("cc") or shutil.which("clang") or shutil.which("gcc")


def quiet(*_):
    pass


@unittest.skipUnless(CC, "no C compiler")
class FirmwareProtocol(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp())
        # control.h stand-in with the real constants, taken from the firmware's file every time.
        src = (FW / "Core/Inc/control.h").read_text()
        defs = "\n".join(l for l in src.splitlines()
                         if re.match(r"#define (SWEEP|FLOW)_(K[PID]_DEFAULT|OUT_M(IN|AX))\b", l))
        (cls.tmp / "control.h").write_text(
            "#ifndef CONTROL_H\n#define CONTROL_H\n" + defs + "\n"
            "void PID_Sweep_Init(float Kp, float Ki, float Kd);\nvoid PID_Flow_Init(float Kp, float Ki, float Kd);\n"
            "void Set_Manual_Sweep(float newSweep);\nvoid Set_PID_Sweep(void);\nvoid Set_tEGCO2(float newEGCO2);\n#endif\n")
        cls.exe = cls.tmp / "harness"
        build = subprocess.run(
            [CC, "-std=c11", "-D_POSIX_C_SOURCE=200809L", "-DNO_FLOW_MS=1000u", "-Wall", "-Wextra", "-Werror",
             f"-I{cls.tmp}", f"-I{ROOT / 'tests/fw_host'}", f"-I{FW / 'Core/Inc'}", "-o", str(cls.exe),
             str(ROOT / "tests/fw_host/harness.c"), str(FW / "Core/Src/ecls_device.c"),
             str(FW / "Core/Src/ecls_link.c"), "-lm"], capture_output=True, text=True)
        if build.returncode:
            raise AssertionError("firmware protocol code doesn't compile:\n" + build.stderr)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def start(self, scenario="normal"):
        self.calls = tempfile.TemporaryFile("w+")
        link = ProcessLink([str(self.exe), scenario], stderr=self.calls)
        self.addCleanup(link.close)
        return link

    def original_calls(self) -> list:
        self.calls.seek(0)
        return [l.strip()[5:] for l in self.calls if l.startswith("CALL ")]

    # ------------------------------------------------------------------ tests
    def test_library_copy_is_the_reference(self):
        for name, sub in (("ecls_link.c", "Src"), ("ecls_link.h", "Inc")):
            self.assertEqual((FW / "Core" / sub / name).read_text(), (ROOT / "firmware/ecls_link" / name).read_text(),
                             f"firmware/ecls_wearable/Core/{sub}/{name} differs from firmware/ecls_link/{name}")

    def test_checker_says_it_conforms(self):
        link = self.start()
        c = Checker(link, listen_s=1.0, out=quiet)
        ok = c.run(write=True)
        self.assertTrue(ok, [r for r in c.results if r[0] != "PASS"])
        self.assertFalse([r for r in c.results if r[0] == "WARN"])
        self.assertEqual(self.original_calls(), [], "a refused command reached the original setters")

    def test_simulator_conforms_and_matches_the_firmware(self):
        c = Checker(SimLink("wearable"), listen_s=1.0, out=quiet)
        self.assertTrue(c.run(write=True), [r for r in c.results if r[0] != "PASS"])
        f = Checker(self.start(), listen_s=0.5, out=quiet)
        f.listen(0.5)
        f.check_descriptor()
        same = lambda d: (d["items"], d["actions"], d["sections"], d["groups"])
        self.assertEqual(same(c.desc), same(f.desc), "the simulator's table differs from ecls_device.c")

    def test_commands_call_the_original_setters_like_the_old_commands(self):
        link = self.start()
        c = Checker(link, listen_s=0.3, out=quiet)
        c.listen(0.3)
        for cmd, want in [("SET,TEGCO2,45", "ACK"), ("SET,MSWEEP,3", "ACK"), ("SET,SWMODE,auto", "ACK"),
                          ("SET,SWMODE,manual", "ACK"), ("DO,SWEEPPID,0.2,0.00001,0", "ACK"),
                          ("SET,TEGCO2,70", "NAK"), ("SET,TEGCO2,70,OVERRIDE", "ACK"),
                          ("SET,TEGCO2,101,OVERRIDE", "NAK"), ("DO,SWEEPPID,20,0,0", "NAK"),
                          ("DO,SWEEPPID,20,0,0,OVERRIDE", "ACK"),
                          ("DO,FLOWPID,200,0.2,0.01", "ACK"), ("DO,FLOWPID,1000,0,0", "NAK"),
                          ("DO,FLOWPID,1000,0,0,OVERRIDE", "ACK"), ("DO,FLOWPID,3000,0,0,OVERRIDE", "NAK"),
                          ("DO,FLOWPID,1,2", "NAK")]:
            reply, _ = c.command(cmd)
            self.assertIsNotNone(reply, cmd)
            self.assertEqual(reply.kind, want, f"{cmd} -> {reply.text}")
        time.sleep(0.1)
        self.assertEqual(self.original_calls(), [
            "Set_PID_Sweep()", "Set_tEGCO2(45)",             # tEGCO2 switches the sweep to auto, like [SetEGCO2]
            "Set_Manual_Sweep(3)",                           # [SetSweep]
            "Set_PID_Sweep()",                               # [AutoSweep]
            "Set_Manual_Sweep(3)",                           # manual again, at the last manual sweep
            "PID_Sweep_Init(0.2,1e-05,0)",                   # [PID] (sweep), integrator reset as in the original
            "Set_PID_Sweep()", "Set_tEGCO2(70)",             # the override
            "PID_Sweep_Init(20,0,0)",
            "PID_Flow_Init(200,0.2,0.01)",                   # [PID] in the original: the flow PID
            "PID_Flow_Init(1000,0,0)",                       # override; 3000 is past the hard limit
        ])

    def test_pc_session_builds_the_screen_from_it(self):
        link = self.start()

        class Conn:
            def write(self, data):
                link.write(data)

            def close(self):
                pass

        s = Session("serial:/dev/x", "serial", "USB")
        s.attach(Conn())
        end = time.monotonic() + 4
        while time.monotonic() < end and not (s.desc_state == "ok" and s.samples.get("SWEEPPID_Kp")
                                              and s.samples.get("FLOWPID_Kp") and "SWMODE" in s.states):
            s.feed(link.read(0.05))
            s.tick()
        self.assertEqual(s.desc_state, "ok", [i["text"] for i in s.history][-10:])
        d = s.descriptor
        self.assertEqual(d["warnings"], [])
        self.assertEqual([x["name"] for x in d["sections"]], ["Sweep flow", "CO2", "Flow PID", "Sweep PID"])
        self.assertEqual(d["items"]["EGCO2"]["topic"], "CO2")
        ctl = {c["id"]: c for c in s.controls()}
        self.assertEqual(sorted(ctl), ["FLOWPID", "MSWEEP", "SWEEPPID", "SWMODE", "TEGCO2"])
        self.assertEqual((ctl["TEGCO2"]["min"], ctl["TEGCO2"]["max"], ctl["TEGCO2"]["hard_min"], ctl["TEGCO2"]["hard_max"]),
                         (20, 60, 0, 100))
        self.assertNotIn("hard_min", ctl["MSWEEP"])               # manual sweep: no override
        self.assertEqual([p["id"] for p in ctl["SWEEPPID"]["params"]], ["Kp", "Ki", "Kd"])
        self.assertEqual(ctl["SWEEPPID"]["role"], "tuning")
        self.assertEqual(s.control_value(ctl["SWEEPPID"]), {"Kp": 0.1, "Ki": 2e-06, "Kd": 0.0})
        self.assertEqual(s.states["SWMODE"], "auto")
        # The flow PID defaults are tuned on the bench: read them from control.h, don't hard-code them.
        src = (FW / "Core/Inc/control.h").read_text()
        default = lambda k: float(re.search(rf"#define FLOW_{k}_DEFAULT\s+([-\d.eE]+)f?", src).group(1))
        self.assertEqual(s.control_value(ctl["FLOWPID"]), {"Kp": default("KP"), "Ki": default("KI"), "Kd": default("KD")})
        self.assertEqual((ctl["FLOWPID"]["params"][0]["max"], ctl["FLOWPID"]["params"][0]["hard_max"]), (500, 2000))
        self.assertIn("FLOW_E", d["items"])

    def test_one_timestamp_per_control_cycle(self):
        # main.c calls ecls_cycle_done() after Act_Blower(): all of a cycle's T lines carry the
        # same ms, together hold every channel, and each cycle is sent once.
        c = Checker(self.start(), listen_s=1.2, out=quiet)
        t_lines = [l for l in c.listen(1.2) if l.kind == "T"]
        cycles = {}
        for l in t_lines:
            cycles.setdefault(l.ms, []).append(l)
        self.assertGreaterEqual(len(cycles), 5)
        channels = {"FLOW", "FLOW_SP", "PWM", "EGCO2", "CO2", "TEMP", "HUMI", "FLOW_OUT", "FLOW_E",
                    "SWEEP_OUT", "SWEEP_E", "SWEEP_P", "SWEEP_I", "SWEEP_D"}
        for ms, lines in list(cycles.items())[1:-1]:          # the first/last may be cut by the window
            self.assertGreater(len(lines), 1, "a cycle should need several T lines (128-byte limit)")
            ids = {f for l in lines for f in l.fields[0::2]}
            self.assertTrue(channels <= ids, f"cycle at {ms} ms lacks {channels - ids}")
            self.assertEqual(len(ids), sum(len(l.fields) // 2 for l in lines), f"a value sent twice at {ms} ms")

        # ...and the PC files a whole cycle under one moment.
        s = Session("t", "tcp", "t")
        s.attach(type("C", (), {"write": lambda self, d: None, "close": lambda self: None})())
        for k, l in enumerate(t_lines):                   # arriving with jittery delays, as over USB
            with mock.patch("ecls_remote.session._now_ms", return_value=1_000_000 + l.ms + 3 + 7 * (k % 3)):
                s.on_line(frame(f"{l.seq},{l.ms},{l.text}").decode().strip())
        times = {}
        for cid, hist in s.samples.items():
            for t, _ in hist:
                times.setdefault(t, set()).add(cid)
        self.assertEqual(len(times), len(cycles), "one PC time per device cycle")

    def test_boot_text_events_and_alarms(self):
        def lines(scenario, seconds):
            c = Checker(self.start(scenario), listen_s=seconds, out=quiet)
            return [l.text for l in c.listen(seconds)]
        boot = lines("normal", 1.0)
        self.assertIn("L,Product Number: 0x08010301", boot)        # printf before init: a framed L line
        self.assertTrue(any(t.startswith("E,info,BOOT,ECLS wearable") for t in boot))
        fault = lines("sensorfault", 2.0)
        self.assertTrue(any(t.startswith("E,warn,SENSOR_CO2,CO2 sensor read failed (error 3)") for t in fault), fault[:5])
        self.assertIn("E,info,SENSOR_CO2,CO2 sensor reading again", fault)
        noflow = lines("noflow", 1.6)
        self.assertTrue(any(t.startswith("E,alarm,NO_FLOW,Blower at 100%") for t in noflow))

    def test_override_reaches_the_firmware_from_the_screen(self):
        """The whole path: Session.apply_control(override) -> SET ...,OVERRIDE -> applied."""
        link = self.start()

        class Conn:
            def write(self, data):
                link.write(data)

            def close(self):
                pass

        s = Session("serial:/dev/x", "serial", "USB")
        s.attach(Conn())
        def pump(cond, t=4):
            end = time.monotonic() + t
            while time.monotonic() < end and not cond():
                s.feed(link.read(0.05))
                s.tick()
        pump(lambda: s.desc_state == "ok" and s.samples.get("TEGCO2"))
        r = s.apply_control("TEGCO2", 75, confirmed=True)
        self.assertTrue(r.get("override"), r)                      # the screen must ask first
        self.assertTrue(s.apply_control("TEGCO2", 75, confirmed=True, override=True)["ok"])
        pump(lambda: s.ctl_pending["TEGCO2"]["state"] == "confirmed")
        self.assertEqual(s.ctl_pending["TEGCO2"]["state"], "confirmed")
        self.assertEqual(s.ctl_pending["TEGCO2"]["text"], "SET,TEGCO2,75,OVERRIDE")
        pump(lambda: s.samples["TEGCO2"] and s.samples["TEGCO2"][-1][1] == 75)
        self.assertEqual(s.samples["TEGCO2"][-1][1], 75)


if __name__ == "__main__":
    unittest.main()
