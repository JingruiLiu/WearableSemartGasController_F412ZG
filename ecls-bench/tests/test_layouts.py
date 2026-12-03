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

from ecls_remote.layouts import BUILTIN_SCREENS, LayoutStore, ScreenStore, device_of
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
        key = "link:serial:/dev/cu.usbmodem1103 + profile:ECLS wearable"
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
        tmp = Path(tempfile.mkdtemp())
        app = make_app(None, data_dir=tmp)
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

    async def next_layout(self, ws, timeout=3.0, kind="layout"):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            try:
                m = json.loads((await ws.receive(timeout=end - time.monotonic())).data)
            except asyncio.TimeoutError:
                break
            if m["type"] == kind:
                return m
        self.fail(f"no {kind} message")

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

    async def test_startup_screen_comes_with_the_layout(self):
        await self.a.send_json({"type": "layout_get", "key": "desc:ECLS wearable:ABCD"})
        m = await self.next_layout(self.a)
        self.assertIsNone(m["layout"])
        self.assertEqual([w["name"] for w in m["startup"]["workspaces"]], ["WSR#1 In-Vitro LabView", "Control", "Tab 3"])
        await self.a.send_json({"type": "layout_get", "key": "config:ECLS wearable"})     # setup file: other ids
        self.assertIsNone((await self.next_layout(self.a))["startup"])

    async def test_make_startup_screen(self):
        await self.a.send_json({"type": "screen_save", "key": "desc:X:1", "name": "Mine", "layout": LAYOUT})
        self.assertTrue((await self.next_layout(self.a, kind="screen_saved"))["ok"])
        self.assertEqual((await self.next_layout(self.b, kind="startup"))["startup"]["workspaces"], LAYOUT["workspaces"])
        await self.a.send_json({"type": "layout_get", "key": "desc:X:2"})       # same device, new firmware
        self.assertEqual((await self.next_layout(self.a))["startup"]["workspaces"], LAYOUT["workspaces"])
        await self.a.send_json({"type": "screen_save", "key": "desc:X:1 + link:tcp", "layout": LAYOUT})
        self.assertFalse((await self.next_layout(self.a, kind="screen_saved"))["ok"])


class Screens(unittest.TestCase):
    def setUp(self):
        tmp = Path(tempfile.mkdtemp())
        self.builtin, self.mine = tmp / "builtin", tmp / "screens"
        self.builtin.mkdir()
        (self.builtin / "a.json").write_text(json.dumps({"device": "Dev", "name": "built-in", "layout": LAYOUT}))
        self.store = ScreenStore(self.mine, self.builtin)

    def test_device_of_key(self):
        self.assertEqual(device_of("desc:ECLS wearable:1A2B"), ("desc", "ECLS wearable"))
        self.assertEqual(device_of("config:ECLS wearable"), ("config", "ECLS wearable"))
        self.assertIsNone(device_of("link:serial:COM3"))
        self.assertIsNone(device_of("desc:A:1 + desc:B:2"))

    def test_find_by_device_and_kind(self):
        self.assertEqual(self.store.find("desc:Dev:FFFF")["name"], "built-in")
        self.assertIsNone(self.store.find("config:Dev"))          # 'match' defaults to desc
        self.assertIsNone(self.store.find("desc:Other:1"))

    def test_saved_one_wins_over_built_in(self):
        self.assertIsNone(self.store.save("desc:Dev:1", "mine", LAYOUT))
        self.assertEqual(self.store.find("desc:Dev:2")["name"], "mine")
        self.assertNotIn("active", self.store.startup("desc:Dev:2"))
        self.assertEqual(list(self.mine.glob("*.tmp")), [])

    def test_built_in_wearable_screen(self):
        """The shipped startup screen: three tabs, unique widget ids, and every channel and
        control it names is one the wearable firmware describes (the sim mirrors it)."""
        from ecls_remote import sim
        data = json.loads((BUILTIN_SCREENS / "ecls-wearable.json").read_text())
        self.assertEqual(data["device"], sim.Wearable.NAME)
        ids = [iid for w in data["layout"]["workspaces"] for iid in w["items"]]
        self.assertEqual(len(ids), len(set(ids)))
        src = Path(sim.__file__).read_text()
        for w in data["layout"]["workspaces"]:
            for e in w["items"].values():
                for ref in e.get("lines", []) + [e.get("target"), e.get("control")]:
                    if ref:
                        self.assertIn(f'"{ref}', src, ref)


if __name__ == "__main__":
    unittest.main()
