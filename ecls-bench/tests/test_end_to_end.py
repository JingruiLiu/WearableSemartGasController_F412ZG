"""Whole system: real server, the device simulator, and a WebSocket client acting as the browser."""

import asyncio
import json
import os
import socket
import subprocess
import sys
import time
import unittest

import aiohttp
from aiohttp import web

from ecls_remote.server import make_app


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class EndToEnd(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.ui_port, self.tcp_port = free_port(), free_port()
        self.runner = web.AppRunner(make_app(self.tcp_port))
        await self.runner.setup()
        await web.TCPSite(self.runner, "127.0.0.1", self.ui_port).start()
        self.http = aiohttp.ClientSession()
        self.ws = await self.http.ws_connect(f"http://127.0.0.1:{self.ui_port}/ws")
        self.procs = []

    async def asyncTearDown(self):
        for p in self.procs:
            p.terminate()
            p.wait(timeout=5)
        await self.ws.close()
        await self.http.close()
        await self.runner.cleanup()

    def sim(self, *args):
        p = subprocess.Popen([sys.executable, "-m", "ecls_remote.sim", "--port", str(self.tcp_port), *args],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        self.procs.append(p)
        return p

    async def wait_for(self, pred, timeout=6.0):
        """Read messages until pred(msg) is true; returns that message."""
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            try:
                msg = await self.ws.receive(timeout=end - time.monotonic())
            except asyncio.TimeoutError:
                break
            m = json.loads(msg.data)
            if pred(m):
                return m
        self.fail("expected message never arrived")

    @staticmethod
    def term_has(sid, text):
        return lambda m: m["type"] == "term" and m["sid"] == sid and any(text in i["text"] for i in m["items"])

    async def test_phase5_device_over_tcp(self):
        self.sim("--rate", "20")
        await self.wait_for(lambda m: m["type"] == "samples" and "FLOW" in m["data"])
        await self.ws.send_json({"type": "send", "sid": "tcp", "text": "SET,FLOW,4500"})
        await self.wait_for(self.term_has("tcp", "(SET,FLOW,4500) FLOW=4500"))
        await self.ws.send_json({"type": "send", "sid": "tcp", "text": "SET,FLOW,99999"})
        await self.wait_for(self.term_has("tcp", "RANGE"))
        await self.ws.send_json({"type": "send", "sid": "tcp", "text": "hello", "raw": True})
        await self.wait_for(self.term_has("tcp", "NOFRAME"))
        # Heartbeat runs every 5 s; its round trip shows up in the link stats.
        await self.wait_for(lambda m: m["type"] == "sessions" and
                            any(s["sid"] == "tcp" and s["stats"]["rtt_ms"] is not None for s in m["list"]), 8)

    async def test_ecls_bench_describes_itself(self):
        self.sim("--style", "ecls", "--rate", "20")
        m = await self.wait_for(lambda m: m["type"] == "sessions" and
                                any(s["desc_state"] == "ok" for s in m["list"]))
        s = next(x for x in m["list"] if x["sid"] == "tcp")
        d = s["descriptor"]
        self.assertEqual(d["name"], "ECLS bench")
        self.assertEqual(s["channels"]["EGCO2"]["unit"], "mmHg")
        self.assertEqual(d["items"]["BLOWER1"]["options"], ["idle", "ready", "run"])
        await self.ws.send_json({"type": "send", "sid": "tcp", "text": "SET,TEGCO2,42.153"})
        await self.wait_for(self.term_has("tcp", "TEGCO2=42.2"))      # device snaps to its 0.1 step
        await self.ws.send_json({"type": "send", "sid": "tcp", "text": "SET,BLOWER1,idle"})
        await self.wait_for(lambda m: m["type"] == "sessions" and
                            any(x["states"].get("BLOWER1") == "idle" for x in m["list"]))

    async def test_lossy_descriptor_still_arrives(self):
        # 2% loss: a whole 18-record descriptor gets through ~70% of tries, so with the quick
        # retries plus the 10 s slow retry, failing to get it within 30 s is ~1 in 500.
        self.sim("--style", "ecls", "--rate", "20", "--loss", "0.02")
        await self.wait_for(lambda m: m["type"] == "sessions" and
                            any(s["desc_state"] == "ok" for s in m["list"]), timeout=30)

    async def test_new_tab_gets_plot_history(self):
        self.sim("--rate", "50")
        await self.wait_for(lambda m: m["type"] == "samples" and "FLOW" in m["data"])
        await asyncio.sleep(1)
        async with self.http.ws_connect(f"http://127.0.0.1:{self.ui_port}/ws") as late:
            while True:
                m = json.loads((await late.receive(timeout=5)).data)
                if m["type"] == "samples":
                    break
            self.assertTrue(m.get("replay"))
            ts, vs = m["data"]["FLOW"]
            self.assertGreater(len(ts), 30)                     # about a second of 50 Hz history
            self.assertEqual(ts, sorted(ts))                    # plots need time to move forward

    async def test_lab_firmware_framed_as_L(self):
        self.sim("--style", "lab", "--rate", "30")
        m = await self.wait_for(lambda m: m["type"] == "samples" and "current_flow" in m["data"])
        self.assertAlmostEqual(m["data"]["current_flow"][1][-1], 1.5, delta=0.3)
        await self.wait_for(self.term_has("tcp", "Report_Before_Lung"))

    async def test_lossy_link_is_counted(self):
        self.sim("--rate", "50", "--loss", "0.2", "--corrupt", "0.1")
        await self.wait_for(lambda m: m["type"] == "sessions" and any(
            s["stats"]["lost"] > 0 and s["stats"]["corrupt"] > 0 for s in m["list"]))

    @unittest.skipUnless(hasattr(os, "openpty"), "needs a pseudo-terminal (macOS/Linux)")
    async def test_unframed_lab_firmware_over_serial(self):
        p = subprocess.Popen([sys.executable, "-u", "-m", "ecls_remote.sim", "--style", "lab", "--unframed",
                              "--pty", "--rate", "30"], stdout=subprocess.PIPE, text=True)
        self.procs.append(p)
        port = p.stdout.readline().split()[3]          # "Serial port ready: /dev/ttys003 ..."
        await self.ws.send_json({"type": "serial_open", "port": port, "baud": 115200})
        sid = f"serial:{port}"
        await self.wait_for(lambda m: m["type"] == "samples" and m["sid"] == sid and "gas" in m["data"])
        await self.ws.send_json({"type": "send", "sid": sid, "text": "[SetEGCO2]42", "raw": True})
        await self.wait_for(self.term_has(sid, "Target EGCO2 = 42.000 mmHg"))   # Rui's reply text
        await self.ws.send_json({"type": "serial_close", "sid": sid})
        await self.wait_for(lambda m: m["type"] == "sessions" and
                            any(s["sid"] == sid and not s["connected"] for s in m["list"]))

    async def test_bad_serial_port_is_reported(self):
        await self.ws.send_json({"type": "serial_open", "port": "/dev/does-not-exist", "baud": 115200})
        await self.wait_for(self.term_has("serial:/dev/does-not-exist", "cannot open"))


if __name__ == "__main__":
    unittest.main()
