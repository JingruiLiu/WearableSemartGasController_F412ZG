"""Compiles firmware/descriptor/descriptor_snippets.c on this PC (with a stand-in for the HAL)
and checks that ECLS-Remote accepts exactly what the C code produces. If the firmware and
the PC side ever disagree about the descriptor, this fails. Skipped without a C compiler."""

import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from ecls_remote.session import Session

ROOT = Path(__file__).resolve().parent.parent
CC = shutil.which("cc") or shutil.which("clang") or shutil.which("gcc")


class Conn:
    def write(self, data):
        pass

    def close(self):
        pass


@unittest.skipUnless(CC, "no C compiler")
class FirmwareSnippets(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        src = (ROOT / "firmware/descriptor/descriptor_snippets.c").read_text()
        # Segment M2-H is a fragment for inside handle_frame(), not file-level code.
        src = re.sub(r"/\* ===== Segment M2-H.*?(?=/\* ===== Segment M2-I)", "", src, flags=re.S)
        cls.tmp = tempfile.mkdtemp()
        snippets = Path(cls.tmp) / "snippets.c"
        snippets.write_text(src)
        exe = Path(cls.tmp) / "harness"
        build = subprocess.run([CC, "-std=c11", "-Wall", "-Wextra", "-Werror", "-Wno-unused-function",
                                f'-DSNIPPETS="{snippets}"', "-o", str(exe), str(ROOT / "tests/firmware_harness.c")],
                               capture_output=True, text=True)
        if build.returncode:
            raise AssertionError("firmware snippets don't compile:\n" + build.stderr)
        cls.out = subprocess.run([str(exe)], capture_output=True, text=True, check=True).stdout.splitlines()

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def frames(self):
        return [l for l in self.out if not l.startswith("#")]

    def replies(self):
        return dict(re.match(r"# (\S+)\s+-> (.*)", l).groups() for l in self.out if l.startswith("# ") and "->" in l)

    def test_lines_fit_the_firmware_buffer(self):
        for line in self.frames():
            self.assertLessEqual(len(line) + 1, 128, line)   # + '\0'

    def test_pc_accepts_the_descriptor_and_telemetry(self):
        s = Session("tcp", "tcp", "Wi-Fi")
        s.attach(Conn())
        for line in self.frames():
            s.on_line(line)
        self.assertEqual(s.desc_state, "ok", [i["text"] for i in s.history])
        d = s.descriptor
        self.assertEqual(d["warnings"], [])
        self.assertEqual(d["items"]["TSWEEP"]["min"], 0.7)
        self.assertEqual(d["items"]["SW_P"]["min"], None)        # NAN -> no limit
        self.assertEqual(d["items"]["FLOW"]["hint"], "gauge")
        self.assertEqual(s.states, {"BLOWER1": "run", "BLOWER2": "idle", "MOTOR": "1"})
        self.assertEqual(s.samples["TEGCO2"][-1][1], 42.153)     # the SET took effect

    def test_set_replies(self):
        r = self.replies()
        self.assertEqual(r["SET,TEGCO2,42.153"], "ACK TEGCO2=42.153")
        for cmd, reason in [("SET,TEGCO2,99", "RANGE"), ("SET,TEGCO2,abc", "BADNUM"), ("SET,TEGCO2,nan", "BADNUM"),
                            ("SET,BLOWER1,fast", "BADOPT"), ("SET,MOTOR,2", "BADNUM"),
                            ("SET,NOPE,1", "UNKNOWN_PARAM"), ("SET,KP", "NOVALUE"), ("FOO", "UNKNOWN_CMD")]:
            self.assertEqual(r[cmd], f"NAK {reason}", cmd)


if __name__ == "__main__":
    unittest.main()
