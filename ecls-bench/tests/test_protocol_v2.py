"""Protocol v2 on the PC side (docs/PROTOCOL.md): sections, actions, override limits, events,
alarms that must be acknowledged, and the readable terminal lines."""

import unittest

from ecls_remote import controls
from ecls_remote.descriptor import describe
from ecls_remote.protocol import frame
from ecls_remote.session import Session

ITEMS = ["D,SEC,CO2,EGCO2|TEGCO2", "D,SEC,Sweep,SWMODE",
         "D,CH,EGCO2,EGCO2,mmHg,0,80,main", "D,CH,SWEEPPID_Kp,Sweep Kp,,,,diag",
         "D,SP,TEGCO2,tEGCO2,mmHg,20,60,0.1,main,,0,100",
         "D,SP,MSWEEP,Manual sweep,LPM,0.7,20,0.1,main",
         "D,MODE,SWMODE,Sweep mode,auto|manual",
         "D,ACT,SWEEPPID,Sweep PID,Kp:0:10:0.01:0:100;Ki:0:0.001:1e-06,tuning",
         "D,GRP,EGCO2,EGCO2|TEGCO2"]


class Conn:
    def __init__(self):
        self.sent = []

    def write(self, data):
        self.sent.append(data)

    def close(self):
        pass


class V2(unittest.TestCase):
    def setUp(self):
        self.s = Session("tcp", "tcp", "Wi-Fi")
        self.conn = Conn()
        self.s.attach(self.conn)
        self.seq = 0
        self.send("T,EGCO2,40")
        self.send(f"ACK,{self.s.desc_seq}")
        for r in describe(ITEMS, name="dev", fw="1"):
            self.send(r)

    def send(self, body):
        self.s.on_line(frame(f"{self.seq},{self.seq * 10},{body}").decode().strip())
        self.seq += 1

    def last_cmd(self):
        return self.conn.sent[-1].decode().split(",", 1)[1].rsplit("*", 1)[0]

    def test_sections_and_actions(self):
        d = self.s.descriptor
        self.assertEqual(d["warnings"], [])
        self.assertEqual(list(d["items"])[:3], ["EGCO2", "TEGCO2", "SWMODE"])   # section order first
        self.assertEqual(d["items"]["TEGCO2"]["topic"], "CO2")
        self.assertNotIn("topic", d["items"]["MSWEEP"])                          # in no section
        act = {c["id"]: c for c in self.s.controls()}["SWEEPPID"]
        self.assertEqual(act["kind"], "ACTION")
        self.assertEqual(act["role"], "tuning")
        self.assertEqual(act["params"][0], {"id": "Kp", "label": "Kp", "min": 0, "max": 10, "step": 0.01,
                                            "hard_min": 0, "hard_max": 100})
        self.assertNotIn("hard_min", act["params"][1])

    def test_bad_section_and_action_are_warnings(self):
        s = Session("x", "tcp", "x")
        s.attach(Conn())
        s.on_line(frame("0,0,T,A,1").decode().strip())
        for i, r in enumerate(describe(["D,SEC,S,NOPE", "D,ACT,X,Bad,Kp:5:1:0.1"]), start=1):
            s.on_line(frame(f"{i},0,{r}").decode().strip())
        w = " | ".join(s.descriptor["warnings"])
        self.assertIn("unknown id NOPE", w)
        self.assertIn("min < max", w)

    def test_override_limits(self):
        c = {x["id"]: x for x in self.s.controls()}
        self.assertEqual((c["TEGCO2"]["hard_min"], c["TEGCO2"]["hard_max"]), (0, 100))
        self.assertEqual(controls.validate(c["TEGCO2"], 70, 40, True), (None, "override"))
        self.assertEqual(controls.validate(c["TEGCO2"], 70, 40, True, override=True), (70, None))
        self.assertIn("override up to 0..100", controls.validate(c["TEGCO2"], 120, 40, True, override=True)[1])
        self.assertIn("outside 0.7..20", controls.validate(c["MSWEEP"], 25, 4, True, override=True)[1])
        self.assertEqual(controls.validate(c["SWEEPPID"], {"Kp": 20, "Ki": 0}, None), (None, "override"))
        self.assertIn("Ki", controls.validate(c["SWEEPPID"], {"Kp": 1, "Ki": 0.5}, None, override=True)[1])
        self.assertEqual(controls.command_text(c["SWEEPPID"], {"Kp": 20.0, "Ki": 0.0}, True), "DO,SWEEPPID,20,0,OVERRIDE")

    def test_override_is_only_flagged_when_needed(self):
        r = self.s.apply_control("TEGCO2", 41, confirmed=True, override=True)
        self.assertTrue(r["ok"])
        self.assertEqual(self.last_cmd(), "SET,TEGCO2,41")                # inside: no OVERRIDE flag
        r = self.s.apply_control("TEGCO2", 65, confirmed=True)
        self.assertTrue(r["override"])                                     # the screen asks first
        self.assertTrue(self.s.apply_control("TEGCO2", 65, confirmed=True, override=True)["ok"])
        self.assertEqual(self.last_cmd(), "SET,TEGCO2,65,OVERRIDE")

    def test_action_fields_start_from_the_reported_values(self):
        self.send("T,SWEEPPID_Kp,0.25")
        act = {c["id"]: c for c in self.s.controls()}["SWEEPPID"]
        self.assertEqual(self.s.control_value(act), {"Kp": 0.25})

    def test_events_and_alarms(self):
        self.send("E,warn,SENSOR_CO2,CO2 sensor read failed")
        self.assertEqual(self.s.history[-1]["level"], "warn")
        self.assertEqual(self.s.history[-1]["pretty"], "⚠ SENSOR_CO2: CO2 sensor read failed")
        self.send("E,alarm,NO_FLOW,No flow")
        alarm_line = [i for i in self.s.history if i["kind"] == "E" and i["level"] == "alarm"][-1]
        self.assertEqual(alarm_line.get("pretty", alarm_line["text"]), "ALARM NO_FLOW: No flow")   # what the terminal shows: no emoji
        self.send("E,alarm,NO_FLOW,No flow")                               # repeated: not a second alarm
        self.assertEqual([(a["code"], a["active"]) for a in self.s.alarms.values()], [("NO_FLOW", True)])
        self.send("E,clear,NO_FLOW")
        a = self.s.alarms["NO_FLOW"]
        self.assertFalse(a["active"])                                      # cleared, still waiting for a person
        self.assertIsNone(a["acked_at"])
        self.assertTrue(self.s.acknowledge("NO_FLOW"))
        self.assertEqual(self.s.alarms, {})
        self.send("E,alarm,NO_FLOW,No flow")
        self.assertTrue(self.s.acknowledge("NO_FLOW"))                     # acknowledged while active: stays...
        self.assertIn("NO_FLOW", self.s.alarms)
        self.send("E,clear,NO_FLOW")                                       # ...until the device clears it
        self.assertEqual(self.s.alarms, {})
        self.assertFalse(self.s.acknowledge("NO_FLOW"))

    def test_readable_lines(self):
        self.send("T,EGCO2,41.5,SWMODE,auto")
        self.assertEqual(self.s.history[-1]["pretty"], "EGCO2 41.5 mmHg · Sweep mode auto")
        self.assertEqual(self.s.history[-1]["text"], "T,EGCO2,41.5,SWMODE,auto")   # raw kept for recordings
        self.s.send_command("SET,TEGCO2,99")
        seq = self.s.cmd_seq
        self.assertEqual(self.s.history[-1]["pretty"], "Set tEGCO2 to 99 mmHg")
        self.send(f"NAK,{seq},RANGE")
        self.assertEqual(self.s.history[-1]["pretty"], "✗ Set tEGCO2 to 99 mmHg refused: outside the allowed range")
        self.s.send_command("DO,SWEEPPID,0.2,0.00001")
        seq = self.s.cmd_seq
        self.send(f"ACK,{seq},SWEEPPID=0.2;1e-05")
        self.assertEqual(self.s.history[-1]["pretty"], "✓ Sweep PID applied: Kp 0.2, Ki 1e-05")


if __name__ == "__main__":
    unittest.main()


class DeviceClock(unittest.TestCase):
    """Sample times come from the device's clock (see session.py)."""

    def feed(self, s, seq, ms, now):
        from unittest import mock
        with mock.patch("ecls_remote.session._now_ms", return_value=now):
            s.on_line(frame(f"{seq},{ms},T,FLOW,1").decode().strip())

    def test_same_ms_same_time_and_stale_offset_resynchronised(self):
        s = Session("t", "tcp", "t")
        s.attach(Conn())
        seq = 0
        for k in range(40):                         # 10 cycles/s, 3 lines each, arriving 2-8 ms late
            for j in range(3):
                self.feed(s, seq, k * 100, 1_000_000 + k * 100 + 2 + 3 * j)
                seq += 1
        times = [t for t, _ in s.samples["FLOW"]]
        self.assertEqual(len(set(times)), 40, "the lines of one cycle share one time")
        # The PC clock jumps 30 s ahead: values look late; after 5 s of that, re-anchored.
        for k in range(40, 120):
            self.feed(s, seq, k * 100, 1_030_000 + k * 100 + 2)
            seq += 1
        self.assertLess(abs(1_030_000 + 119 * 100 + 2 - s.samples["FLOW"][-1][0]), 50)
        self.assertTrue(any("re-synchronised" in i["text"] for i in s.outbox))


class PrintfAndTelemetry(unittest.TestCase):
    """A device with a descriptor: its values come from T records only. Its printf text (the
    original code's "Flow P: 63") is Terminal text, not a second copy of every value (2.4.3)."""

    def feed(self, s, seq, ms, body, now):
        from unittest import mock
        with mock.patch("ecls_remote.session._now_ms", return_value=now):
            s.on_line(frame(f"{seq},{ms},{body}").decode().strip())

    def test_printf_numbers_ignored_once_described_and_cycles_stay_whole(self):
        s = Session("t", "tcp", "t")
        s.attach(Conn())
        self.feed(s, 0, 10, "L,Flow P: 63.0 - Flow I: 986.2", 1_000_010)      # before the descriptor
        self.assertIn("flow_p", s.channels)                                    # (could be printf-only firmware)
        s._apply_descriptor({"name": "X", "fw": "1", "crc": "ABCD", "warnings": [], "groups": [],
                             "items": {"FLOW": {"kind": "CH", "label": "Flow", "unit": "LPM"},
                                       "FLOW_P": {"kind": "CH", "label": "Flow P", "unit": ""}}})
        self.assertNotIn("flow_p", s.channels)                                 # dropped: T sends it
        seq = 1
        for k in range(1, 6):
            ms = k * 780
            self.feed(s, seq, ms - 5, "L,Flow P: 63.0 - Flow I: 986.2", 1_000_000 + ms - 3)
            self.feed(s, seq + 1, ms, "T,FLOW,0.7", 1_000_000 + ms + 2)
            # something with another time between two lines of one cycle
            self.feed(s, seq + 2, ms - 2, "L,Exhaust CO2: 0.32", 1_000_000 + ms + 4)
            self.feed(s, seq + 3, ms, "T,FLOW_P,63", 1_000_000 + ms + 9)
            seq += 4
        self.assertNotIn("flow_p", s.channels)
        self.assertNotIn("exhaust_co2", s.channels)
        self.assertEqual([t for t, _ in s.samples["FLOW"]], [t for t, _ in s.samples["FLOW_P"]])
        self.assertTrue(any(i["kind"] == "L" and "Flow P: 63.0" in i["text"] for i in s.history))
