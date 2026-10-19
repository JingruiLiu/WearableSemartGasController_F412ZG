"""M4: saved layouts, per device, through the same WebSocket messages the browser uses."""

import asyncio
import json
import socket
import tempfile
import time
import unittest
from pathlib import Path

import aiohttp
from aiohttp import web

from ecls_remote.layouts import LayoutStore
from ecls_remote.server import HUB, make_app

LAYOUT = {"v": 1, "active": "main", "removed": ["tile:tcp|QWE"],
          "workspaces": [{"id": "main", "name": "Main", "items": {"plot:tcp|SWEEP": {"x": 2, "y": 0, "w": 6, "h": 30}}}]}


class Store(unittest.TestCase):
    def setUp(self):
        self.store = LayoutStore(Path(tempfile.mkdtemp()) / "layouts")

    def test_roundtrip_per_key(self):
        self.assertIsNone(self.store.load("desc:ECLS bench:958C"))
        self.assertIsNone(self.store.save("desc:ECLS bench:958C", LAYOUT))
        self.assertEqual(self.store.load("desc:ECLS bench:958C"), LAYOUT)
        self.assertIsNone(self.store.load("desc:ECLS bench:FFFF"))      # other firmware: its own layout

    def test_odd_keys_are_safe_file_names(self):
        key = "link:serial:/dev/cu.usbmodem1103 + profile:Rui ECLS firmware"
        self.assertIsNone(self.store.save(key, LAYOUT))
        self.assertEqual(self.store.load(key), LAYOUT)
        self.assertEqual(len(list(self.store.dir.glob("*.json"))), 1)
        self.assertEqual(list(self.store.dir.glob("*.tmp")), [])         # written atomically

    def test_delete_and_too_large(self):
        self.store.save("k", LAYOUT)
        self.store.delete("k")
        self.assertIsNone(self.store.load("k"))
        self.assertEqual(self.store.save("k", {"junk": "x" * 300_000}), "layout too large")


def free_port():
    with socket.socket() as so:
        so.bind(("127.0.0.1", 0))
        return so.getsockname()[1]


class Messages(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.ui = free_port()
        app = make_app(None)
        tmp = Path(tempfile.mkdtemp())
        app[HUB].log_dir = tmp / "logs"
        app[HUB].layouts = LayoutStore(tmp / "layouts")
        self.runner = web.AppRunner(app)
        await self.runner.setup()
        await web.TCPSite(self.runner, "127.0.0.1", self.ui).start()
        self.http = aiohttp.ClientSession()
        self.a = await self.http.ws_connect(f"http://127.0.0.1:{self.ui}/ws")
        self.b = await self.http.ws_connect(f"http://127.0.0.1:{self.ui}/ws")

    async def asyncTearDown(self):
        await self.a.close()
        await self.b.close()
        await self.http.close()
        await self.runner.cleanup()

    async def next_layout(self, ws, timeout=3.0):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            try:
                m = json.loads((await ws.receive(timeout=end - time.monotonic())).data)
            except asyncio.TimeoutError:
                break
            if m["type"] == "layout":
                return m
        self.fail("no layout message")

    async def test_get_save_and_other_tab_follows(self):
        await self.a.send_json({"type": "layout_get", "key": "desc:X:1"})
        self.assertIsNone((await self.next_layout(self.a))["layout"])           # nothing saved yet
        await self.a.send_json({"type": "layout_save", "key": "desc:X:1", "layout": LAYOUT})
        self.assertEqual((await self.next_layout(self.b))["layout"], LAYOUT)     # the other tab follows
        await self.b.send_json({"type": "layout_get", "key": "desc:X:1"})
        self.assertEqual((await self.next_layout(self.b))["layout"], LAYOUT)     # and it's on disk

    async def test_reset_deletes(self):
        await self.a.send_json({"type": "layout_save", "key": "k", "layout": LAYOUT})
        await self.a.send_json({"type": "layout_save", "key": "k", "layout": None})
        await asyncio.sleep(0.2)
        await self.a.send_json({"type": "layout_get", "key": "k"})
        self.assertIsNone((await self.next_layout(self.a))["layout"])


if __name__ == "__main__":
    unittest.main()
