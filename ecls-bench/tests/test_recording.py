"""M7: a real recording from the simulator, and what replay needs from the server."""

import asyncio
import csv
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

from ecls_remote.server import HUB, make_app


def free_port():
    with socket.socket() as so:
        so.bind(("127.0.0.1", 0))
        return so.getsockname()[1]


class Recording(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.ui, self.tcp = free_port(), free_port()
        self.tmp = Path(tempfile.mkdtemp())
        app = make_app(self.tcp, data_dir=self.tmp)
        hub = app[HUB]
        hub.rec_root = self.tmp / "recordings"
        self.runner = web.AppRunner(app)
        await self.runner.setup()
        await web.TCPSite(self.runner, "127.0.0.1", self.ui).start()
        self.http = aiohttp.ClientSession()
        self.ws = await self.http.ws_connect(f"http://127.0.0.1:{self.ui}/ws")
        self.sim = subprocess.Popen([sys.executable, "-m", "ecls_remote.sim", "--style", "ecls", "--port",
                                     str(self.tcp), "--rate", "40"], stdout=subprocess.DEVNULL)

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

    async def test_record_note_command_stop_and_files(self):
        await self.wait_for(lambda m: m["type"] == "sessions" and any(s["desc_state"] == "ok" for s in m["list"]))
        await self.ws.send_json({"type": "record_start", "name": "bench test / run 1", "layout_key": None})
        r = await self.wait_for(lambda m: m["type"] == "recording" and m["active"])
        self.assertTrue(r["name"].endswith("bench test  run 1"))        # unsafe characters dropped
        await asyncio.sleep(1.0)
        await self.ws.send_json({"type": "note", "text": "  raised sweep   to 3 "})
        await self.wait_for(lambda m: m["type"] == "recording" and m.get("notes"))
        await self.ws.send_json({"type": "arm", "on": True})
        await self.ws.send_json({"type": "control", "sid": "tcp", "id": "TSWEEP", "value": 3, "req": 1})
        await self.wait_for(lambda m: m["type"] == "cmdlog" and any(e["state"] == "confirmed" for e in m["entries"]))
        await self.ws.send_json({"type": "control", "sid": "tcp", "id": "BLOWER2", "value": "idle", "req": 2,
                                 "confirmed": True})
        await asyncio.sleep(1.0)
        await self.ws.send_json({"type": "record_stop"})
        done = await self.wait_for(lambda m: m["type"] == "recording" and not m["active"])
        folder = self.tmp / "recordings" / done["stopped"]

        info = json.loads((folder / "session.json").read_text())
        self.assertIsNotNone(info["stopped_ms"])
        self.assertEqual(info["devices"]["tcp"]["descriptor"]["name"], "ECLS bench")
        self.assertIn("EGCO2", info["devices"]["tcp"]["channels"])

        with (folder / "samples.csv").open() as f:
            rows = list(csv.DictReader(f))
        self.assertGreater(len(rows), 50)
        self.assertEqual(info["samples"], len(rows))
        self.assertIn("EGCO2", {r["channel"] for r in rows})
        states = [r for r in rows if r["channel"] == "BLOWER2"]
        self.assertEqual([r["value"] for r in states][-1], "idle")         # the mode change is recorded
        t = [int(r["t_ms"]) for r in rows if r["channel"] == "EGCO2"]
        self.assertEqual(t, sorted(t))

        with (folder / "events.csv").open() as f:
            events = list(csv.DictReader(f))
        self.assertIn(("note", "raised sweep to 3"), {(e["type"], e["text"]) for e in events})
        self.assertTrue(any(e["type"] == "command" and "SET,TSWEEP,3" in e["text"] and "confirmed" in e["text"]
                            for e in events))

        # Every command sent is an event (not the heartbeat pings), and every line is in terminal.csv.
        sent = [e["text"] for e in events if e["type"] == "sent"]
        self.assertTrue(any("SET,TSWEEP,3" in t for t in sent), sent)
        self.assertFalse(any("PING" in t for t in sent))
        with (folder / "terminal.csv").open() as f:
            lines = list(csv.DictReader(f))
        self.assertEqual(set(lines[0]), {"time", "t_ms", "t_s", "link", "direction", "kind", "level", "text"})
        self.assertIn("rx", {r["direction"] for r in lines})
        self.assertTrue(any(r["direction"] == "tx" and "SET,TSWEEP,3" in r["text"] for r in lines))

        with (folder / "samples_wide.csv").open() as f:
            header = next(csv.reader(f))
        self.assertEqual(header[:2], ["time", "t_s"])
        self.assertIn("tcp/EGCO2", header)

        # What the replay page fetches:
        async with self.http.get(f"http://127.0.0.1:{self.ui}/api/recordings") as resp:
            listed = await resp.json()
        self.assertEqual(listed[0]["name"], done["stopped"])
        self.assertTrue(listed[0]["done"])
        url = f"http://127.0.0.1:{self.ui}/recordings/{done['stopped']}/session.json"
        async with self.http.get(url) as resp:
            self.assertEqual(resp.status, 200)
        for bad in [f"/recordings/{done['stopped']}/..%2F..%2Fetc%2Fpasswd", "/recordings/../hub.py/session.json",
                    f"/recordings/{done['stopped']}/other.txt", "/recordings/nope/session.json"]:
            async with self.http.get(f"http://127.0.0.1:{self.ui}{bad}") as resp:
                self.assertEqual(resp.status, 404, bad)

    async def test_note_without_recording_is_ignored(self):
        await self.ws.send_json({"type": "note", "text": "hello"})
        await asyncio.sleep(0.3)
        self.assertFalse((self.tmp / "recordings").exists())


if __name__ == "__main__":
    unittest.main()


class RecoverUnfinished(unittest.TestCase):
    """A recording that never got its Stop (crash, power cut) is finished at the next start."""

    def test_recover(self):
        import json
        import tempfile
        from pathlib import Path
        from ecls_remote.recorder import Recording as Rec, list_recordings, recover_unfinished
        root = Path(tempfile.mkdtemp())
        r = Rec(root, "crash test", {}, None, None)
        r.add_samples("tcp", {"EGCO2": ([r.started_ms + 100, r.started_ms + 2500], [40.0, 41.0])})
        r._maybe_flush(force=True)                 # what the 1-second fsync had written ...
        # ... and then the process dies: no stop(), files never closed
        self.assertEqual(recover_unfinished(root), [r.name])
        info = json.loads((r.dir / "session.json").read_text())
        self.assertEqual(info["stopped_ms"], r.started_ms + 2500)
        self.assertEqual(info["samples"], 2)
        self.assertIn("crash", info["recovered"])
        self.assertTrue((r.dir / "samples_wide.csv").exists())
        rec = list_recordings(root)[0]
        self.assertTrue(rec["done"] and rec["recovered"])
        self.assertEqual(recover_unfinished(root), [])   # done once


class WideFile(unittest.TestCase):
    """samples_wide.csv: one row per control cycle, no printf copies (2.4.3)."""

    def test_split_cycle_merged_and_printf_copies_left_out(self):
        from ecls_remote.recorder import write_wide
        d = Path(tempfile.mkdtemp())
        rows = [(1000, "FLOW", 0.7), (1000, "PWM", 1000), (1001, "SWEEP_P", -4.2),   # one cycle, split 1 ms
                (995, "flow_p", 63), (1780, "FLOW", 0.71), (1782, "FLOW", 0.72)]     # 1782: next value: own row
        with (d / "samples.csv").open("w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["time", "t_ms", "t_s", "link", "channel", "value"])
            for t, c, v in rows:
                w.writerow([f"T{t}", t, t / 1000, "serial:COM9", c, v])
        (d / "session.json").write_text(json.dumps({"devices": {"serial:COM9": {
            "descriptor": {"name": "X"}, "profile": None,
            "channels": {"FLOW": {"source": "D"}, "flow_p": {"source": "compat"}}}}}))
        write_wide(d)
        out = list(csv.reader((d / "samples_wide.csv").open()))
        self.assertEqual(out[0], ["time", "t_s", "serial:COM9/FLOW", "serial:COM9/PWM", "serial:COM9/SWEEP_P"])
        self.assertEqual(out[1], ["T1000", "1.0", "0.7", "1000", "-4.2"])
        self.assertEqual([r[0] for r in out[1:]], ["T1000", "T1780", "T1782"])
