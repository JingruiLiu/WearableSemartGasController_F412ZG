"""Runs firmware/lab_link/lab_link_snippets.c on this PC against a fake ESP32 and a fake
version of the firmware's main loop (tests/lab_link_harness.c), then checks the result the way
ECLS-Remote sees it. Skipped without a C compiler."""

import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from ecls_remote.protocol import parse_line
from ecls_remote.session import Session

ROOT = Path(__file__).resolve().parent.parent
CC = shutil.which("cc") or shutil.which("clang") or shutil.which("gcc")


class Conn:
    def write(self, data):
        pass

    def close(self):
        pass


@unittest.skipUnless(CC, "no C compiler")
class LabLink(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        src = (ROOT / "firmware/lab_link/lab_link_snippets.c").read_text()
        # Segment R-K is one statement for inside main(); the harness calls link_init() itself.
        src = re.sub(r"/\* ===== Segment R-K.*?(?=/\* ===== Segment R-L)", "", src, flags=re.S)
        cls.tmp = tempfile.mkdtemp()
        snippets = Path(cls.tmp) / "snippets.c"
        snippets.write_text(src)
        exe = Path(cls.tmp) / "harness"
        build = subprocess.run([CC, "-std=c11", "-Wall", "-Wextra", "-Werror", "-Wno-unused-function",
                                f'-DSNIPPETS="{snippets}"', "-o", str(exe), str(ROOT / "tests/lab_link_harness.c")],
                               capture_output=True, text=True)
        if build.returncode:
            raise AssertionError("lab_link snippets don't compile:\n" + build.stderr)
        run = subprocess.run([str(exe)], capture_output=True, text=True, timeout=120, check=True)
        cls.lines = run.stdout.splitlines()
        cls.pc = [l[4:] for l in cls.lines if l.startswith("PC< ")]
        cls.ev = dict(kv.split("=", 1) for l in cls.lines if l.startswith("EV  ")
                      for kv in l[4:].split() if "=" in kv)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def replies(self):
        out = {}
        for l in self.pc:
            p = parse_line(l)
            if p.status == "framed" and p.kind in ("ACK", "NAK"):
                out.setdefault(p.fields[0], []).append(",".join([p.kind] + p.fields[1:]))
        return out

    def test_comes_online(self):
        self.assertEqual(self.ev["online"], "1")

    def test_every_frame_is_valid_and_fits(self):
        self.assertTrue(self.pc)
        for l in self.pc:
            self.assertEqual(parse_line(l).status, "framed", l)
            self.assertLessEqual(len(l) + 1, 128, l)

    def test_printf_arrives_as_L_records_and_compat_reads_it(self):
        s = Session("tcp", "tcp", "Wi-Fi")
        s.attach(Conn())
        for l in self.pc:
            s.on_line(l)
        texts = [i["text"] for i in s.history if i["kind"] == "L"]
        self.assertTrue(any(t.startswith("[Plot][Current Flow: ") for t in texts))
        self.assertIn("current_flow", s.samples)
        self.assertIn("Target EGCO2 = 42.500 mmHg", texts)        # the firmware's reply to the Wi-Fi command
        self.assertEqual(s.stats["corrupt"], 0)

    def test_commands_reach_the_firmware_parser_once(self):
        r = self.replies()
        # sent once, resent at once (a PING in between), resent again after another command:
        self.assertEqual(r["1792390001"], ["ACK,QUEUED"] * 3)              # same answer each time...
        replies = [l for l in self.pc if "Target EGCO2 = 42.500" in l]
        self.assertEqual(len(replies), 1)                                 # ...but run only once
        self.assertEqual(r["1792390005"], ["ACK,QUEUED"])
        self.assertEqual(r["1792389990"], ["NAK,STALE"])                  # would undo the 45
        self.assertEqual(r["1792300000"], ["ACK,QUEUED"])                 # new PC session
        self.assertEqual(self.ev["t_egco2"], "46.0")

    def test_desc_and_unknown_are_refused_cleanly(self):
        r = self.replies()
        self.assertEqual(r["1792390002"], ["NAK,UNKNOWN_CMD"])   # ECLS-Remote: "no descriptor"
        self.assertEqual(r["1792390003"], ["NAK,UNKNOWN_CMD"])
        self.assertIn("?", r)                                    # the corrupted frame
        self.assertEqual(r["?"], ["NAK,BADCRC"])

    def test_heartbeat_answered(self):
        pongs = [l for l in self.pc if ",PONG*" in l]
        self.assertGreater(len(pongs), 3)

    def test_link_recovers_when_pc_goes_quiet(self):
        self.assertGreaterEqual(int(self.ev["heartbeat_recovery_resets"]), 1)
        self.assertEqual(self.ev["online_again"], "1")
        self.assertEqual(self.ev["dropped"], "0")

    def test_hal_delay_stays_close(self):
        line = next(l for l in self.lines if "HAL_Delay(10) took" in l)
        took = float(re.search(r"took ([\d.]+)", line).group(1))
        self.assertGreaterEqual(took, 10)
        self.assertLess(took, 30)


if __name__ == "__main__":
    unittest.main()
