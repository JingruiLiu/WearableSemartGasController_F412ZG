"""M5 controls: the safety checks, and the full path from a control to the device's answer."""

import asyncio
import json
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

import aiohttp
from aiohttp import web

from ecls_remote import controls
from ecls_remote.descriptor import describe
from ecls_remote.protocol import frame
from ecls_remote.server import HUB, make_app
from ecls_remote.session import Session

SP = {"id": "TEGCO2", "kind": "SP", "label": "tEGCO2", "unit": "mmHg", "min": 10, "max": 80, "step": 0.1,
      "source": "descriptor", "report": "TEGCO2"}


class Rules(unittest.TestCase):
    def test_range_and_numbers(self):
        self.assertEqual(controls.validate(SP, "42.5", current=40), (42.5, None))
        for bad in ["9", "81", "abc", "nan", "inf", None]:
            v, err = controls.validate(SP, bad, current=40)
            self.assertIsNone(v, bad)
            self.assertTrue(err, bad)

    def test_big_change_needs_confirming(self):
        # 20% of the 10..80 range = 14: 40 -> 55 is big, 40 -> 53 isn't.
        self.assertEqual(controls.validate(SP, 55, current=40), (None, "confirm"))
        self.assertEqual(controls.validate(SP, 55, current=40, confirmed=True), (55.0, None))
        self.assertEqual(controls.validate(SP, 53, current=40), (53.0, None))
        self.assertEqual(controls.validate(SP, 41, current=None), (None, "confirm"))  # unknown start
        self.assertEqual(controls.validate(SP, 41, current=None, confirmed=True), (41.0, None))

    def test_modes_and_actions(self):
        mode = {"id": "B1", "kind": "MODE", "label": "Blower", "options": ["idle", "run"], "source": "descriptor"}
        self.assertEqual(controls.validate(mode, "run"), (None, "confirm"))            # always asks
        self.assertEqual(controls.validate(mode, "run", confirmed=True), ("run", None))
        self.assertIsNone(controls.validate(mode, "fast")[0])
        pid = controls.from_profile(controls.load_profiles()[0])[3]
        self.assertEqual(pid["id"], "FLOWPID")
        v, err = controls.validate(pid, {"Kp": "1.2", "Ki": "0.1", "Kd": "0"})
        self.assertEqual(controls.command_text(pid, v), "[PID]1.2 0.1 0")
        self.assertIsNone(controls.validate(pid, {"Kp": "1.2", "Ki": "0.1"})[0])     # Kd missing
        self.assertIsNone(controls.validate(pid, {"Kp": "500", "Ki": "0", "Kd": "0"})[0])

    def test_command_text(self):
        self.assertEqual(controls.command_text(SP, 42.153), "SET,TEGCO2,42.153")
        prof = {c["id"]: c for c in controls.from_profile(controls.load_profiles()[0])}
        self.assertEqual(controls.command_text(prof["TEGCO2"], 42.0), "[SetEGCO2]42")
        self.assertEqual(controls.command_text(prof["AUTOSWEEP"], {}), "[AutoSweep]")


class Conn:
    def __init__(self):
        self.sent = []

    def write(self, data):
        self.sent.append(data.decode().strip())

    def close(self):
        pass


class Flows(unittest.TestCase):
    def descriptor_session(self):
        s = Session("tcp", "tcp", "Wi-Fi")
        s.attach(Conn())
        seq = 0
        def send(body):
            nonlocal seq
            s.on_line(frame(f"{seq},{seq * 10},{body}").decode().strip())
            seq += 1
        send("T,EGCO2,40")
        send(f"ACK,{s.desc_seq},")
        for r in describe(["D,CH,EGCO2,EGCO2,mmHg,0,100,main", "D,SP,TEGCO2,tEGCO2,mmHg,10,80,0.1,main",
                           "D,MODE,B1,Blower,idle|run"]):
            send(r)
        send("T,TEGCO2,40,B1,idle")
        return s, send

    def test_descriptor_ack_confirms_with_applied_value(self):
        s, send = self.descriptor_session()
        self.assertEqual({c["id"] for c in s.controls()}, {"TEGCO2", "B1"})
        self.assertEqual(s.apply_control("TEGCO2", "42.153"), {"ok": True, "text": "SET,TEGCO2,42.153"})
        self.assertEqual(s.ctl_pending["TEGCO2"]["state"], "sent")
        send(f"ACK,{s.cmd_seq},TEGCO2=42.2")
        p = s.ctl_pending["TEGCO2"]
        self.assertEqual((p["state"], p["applied"], p["from"]), ("confirmed", "42.2", 40.0))

    def test_nak_fails_and_value_stays_device_reported(self):
        s, send = self.descriptor_session()
        s.apply_control("TEGCO2", 45)
        send(f"NAK,{s.cmd_seq},RANGE")
        self.assertEqual(s.ctl_pending["TEGCO2"]["state"], "failed")
        self.assertEqual(s.control_value(next(c for c in s.controls() if c["id"] == "TEGCO2")), 40.0)

    def test_big_change_is_refused_until_confirmed(self):
        s, _ = self.descriptor_session()
        r = s.apply_control("TEGCO2", 70)
        self.assertEqual((r["ok"], r.get("confirm"), r.get("from"), r.get("to")), (False, True, 40.0, 70.0))
        self.assertNotIn("TEGCO2", s.ctl_pending)                     # nothing was sent
        self.assertTrue(s.apply_control("TEGCO2", 70, confirmed=True)["ok"])

    def test_mode_confirmed_by_telemetry(self):
        s, send = self.descriptor_session()
        self.assertTrue(s.apply_control("B1", "run").get("confirm"))
        s.apply_control("B1", "run", confirmed=True)
        send(f"ACK,{s.cmd_seq},B1=run")
        self.assertEqual(s.ctl_pending["B1"]["state"], "confirmed")

    def test_lab_profile_over_usb(self):
        s = Session("serial:x", "serial", "USB", controls.load_profiles())
        conn = Conn()
        s.attach(conn)
        self.assertEqual(s.controls(), [])
        s.on_line("[Plot][Current Flow: 1.234] [Flow Setpoint: 1.500] ")   # recognised by its output
        self.assertEqual(s.profile["name"], "ECLS wearable")
        r = s.apply_control("TEGCO2", 42)                                  # the firmware's target is unknown...
        self.assertEqual((r["ok"], r.get("confirm"), r.get("from")), (False, True, None))   # ...so ask
        self.assertEqual(s.apply_control("TEGCO2", 42, confirmed=True)["text"], "[SetEGCO2]42")
        self.assertEqual(conn.sent[-1], "[SetEGCO2]42")                    # unframed: sent raw
        self.assertEqual(s.ctl_pending["TEGCO2"]["state"], "sent")
        s.on_line("Target EGCO2 = 42.000 mmHg")                            # the firmware's printf reply
        self.assertEqual(s.ctl_pending["TEGCO2"]["state"], "confirmed")
        s.apply_control("AUTOSWEEP", {})
        s.on_line("Sweep mode: AUTO (PID)")
        self.assertEqual(s.ctl_pending["AUTOSWEEP"]["state"], "confirmed")

    def test_lab_reply_that_never_comes_is_flagged(self):
        s = Session("serial:x", "serial", "USB", controls.load_profiles())
        s.attach(Conn())
        s.on_line("[Blower M2 Sweep is 512] ")
        s.apply_control("MSWEEP", 4, confirmed=True)
        s.ctl_pending["MSWEEP"]["t_mono"] -= 60                             # pretend time passed
        s.tick()
        self.assertEqual(s.ctl_pending["MSWEEP"]["state"], "unconfirmed")

    def test_descriptor_wins_over_profile(self):
        s, _ = self.descriptor_session()
        s.profiles = controls.load_profiles()
        s.on_line("[Plot][Current Flow: 1.0]")
        self.assertIsNone(s.profile)


def free_port():
    with socket.socket() as so:
        so.bind(("127.0.0.1", 0))
        return so.getsockname()[1]


class ServerSide(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.ui, self.tcp = free_port(), free_port()
        tmp = Path(tempfile.mkdtemp())
        self.logdir = tmp / "logs"
        app = make_app(self.tcp, data_dir=tmp)
        self.runner = web.AppRunner(app)
        await self.runner.setup()
        await web.TCPSite(self.runner, "127.0.0.1", self.ui).start()
        self.http = aiohttp.ClientSession()
        self.ws = await self.http.ws_connect(f"http://127.0.0.1:{self.ui}/ws")
        self.sim = subprocess.Popen([sys.executable, "-m", "ecls_remote.sim", "--style", "ecls", "--port",
                                     str(self.tcp), "--rate", "20"], stdout=subprocess.DEVNULL)

    async def asyncTearDown(self):
        self.sim.terminate()
        self.sim.wait(timeout=5)
        await self.ws.close()
        await self.http.close()
        await self.runner.cleanup()

    async def wait_for(self, pred, timeout=8.0):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            try:
                m = json.loads((await self.ws.receive(timeout=end - time.monotonic())).data)
            except asyncio.TimeoutError:
                break
            if pred(m):
                return m
        self.fail("expected message never arrived")

    async def test_locked_then_armed(self):
        await self.wait_for(lambda m: m["type"] == "sessions" and any(s["controls"] for s in m["list"]))
        await self.ws.send_json({"type": "control", "sid": "tcp", "id": "TSWEEP", "value": 3, "req": 1})
        r = await self.wait_for(lambda m: m["type"] == "control_result")
        self.assertEqual((r["ok"], r["reason"]), (False, "locked: press Arm first"))

        await self.ws.send_json({"type": "arm", "on": True})
        a = await self.wait_for(lambda m: m["type"] == "arm" and m["remaining"] > 0)
        self.assertEqual(a["period"], controls.ARM_S)
        await self.ws.send_json({"type": "control", "sid": "tcp", "id": "TSWEEP", "value": 3, "req": 2})
        r = await self.wait_for(lambda m: m["type"] == "control_result" and m["req"] == 2)
        self.assertTrue(r["ok"], r)
        e = await self.wait_for(lambda m: m["type"] == "cmdlog" and any(x["state"] == "confirmed" for x in m["entries"]))
        self.assertEqual(e["entries"][-1]["applied"], "3")
        log = next(self.logdir.glob("commands-*.csv")).read_text()
        self.assertIn("SET,TSWEEP,3", log)
        self.assertIn("confirmed", log)

        await self.ws.send_json({"type": "arm", "on": False})
        await self.wait_for(lambda m: m["type"] == "arm" and m["remaining"] == 0)
        await self.ws.send_json({"type": "control", "sid": "tcp", "id": "TSWEEP", "value": 4, "req": 3})
        r = await self.wait_for(lambda m: m["type"] == "control_result" and m["req"] == 3)
        self.assertFalse(r["ok"])


if __name__ == "__main__":
    unittest.main()
