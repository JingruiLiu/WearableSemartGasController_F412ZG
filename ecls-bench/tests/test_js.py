"""Runs the browser-side tests in tests/js/ with Node (skipped if Node isn't installed)."""

import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NODE = shutil.which("node")
JS = ROOT / "ecls_remote" / "static" / "js"


@unittest.skipUnless(NODE, "Node.js not installed")
class BrowserCode(unittest.TestCase):
    def run_js(self, test: str, module: str):
        r = subprocess.run([NODE, str(ROOT / "tests" / "js" / test), str(JS / module)],
                           capture_output=True, text=True, timeout=30)
        self.assertEqual(r.returncode, 0, r.stderr or r.stdout)
        self.assertEqual(r.stdout.strip(), "ok")

    def test_controls_stay_disabled_during_replay(self):
        self.run_js("controlpanel_replay.test.mjs", "controlpanel.js")

    def test_store_keeps_time_order(self):
        self.run_js("store_order.test.mjs", "store.js")

    def test_channel_grouping(self):
        self.run_js("groups.test.mjs", "groups.js")

    def test_screen_model(self):
        self.run_js("layoutmodel.test.mjs", "layoutmodel.js")


if __name__ == "__main__":
    unittest.main()
