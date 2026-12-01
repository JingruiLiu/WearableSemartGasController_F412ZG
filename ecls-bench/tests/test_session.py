import unittest

from ecls_remote import session as session_mod
from ecls_remote.descriptor import describe
from ecls_remote.protocol import crc16, frame
from ecls_remote.session import Session


class FakeConn:
    def __init__(self):
        self.sent = []
        self.closed = False

    def write(self, data):
        self.sent.append(data.decode().strip())

    def close(self):
        self.closed = True


def rec(seq, body):
    return frame(f"{seq},{seq * 50},{body}")


class SessionTest(unittest.TestCase):
    def setUp(self):
        self.s = Session("tcp", "tcp", "Wi-Fi")
        self.conn = FakeConn()
        self.s.attach(self.conn, "1.2.3.4")
        self.s.desc_state = "none"   # these tests model Phase 5 firmware (no descriptor)

    def latest(self):
        return {cid: pts[-1][1] for cid, pts in self.s.fresh.items()}

    def kinds(self):
        return [(i["kind"], i["text"]) for i in self.s.history]

    def test_telemetry_makes_channels_and_values(self):
        self.s.feed(rec(0, "T,FLOW,4500,SWEEP,1.5"))
        self.assertEqual(self.latest(), {"FLOW": 4500.0, "SWEEP": 1.5})
        self.assertEqual(self.s.channels["FLOW"]["source"], "T")
        self.assertTrue(self.s.framed)

    def test_gap_and_restart(self):
        for seq in (0, 1, 4, 5, 0):
            self.s.feed(rec(seq, "T,A,1"))
        self.assertEqual(self.s.stats["lost"], 2)
        self.assertEqual(self.s.stats["restarts"], 1)

    def test_seq_survives_reconnect(self):
        self.s.feed(rec(7, "T,A,1"))
        self.s.detach(self.conn)
        self.s.attach(FakeConn())
        self.s.desc_state = "none"
        self.s.feed(rec(10, "T,A,1"))
        self.assertEqual(self.s.stats["lost"], 2)

    def test_corrupt_and_text(self):
        good = rec(0, "T,A,1").decode().strip()
        self.s.on_line(good[:-1] + ("0" if good[-1] != "0" else "1"))
        self.s.on_line("[Plot][Current Flow: 1.5]")
        self.s.on_line("CO2 Error: 3")
        self.assertEqual(self.s.stats["corrupt"], 1)
        self.assertEqual(self.s.stats["text"], 2)
        self.assertEqual(self.latest(), {"current_flow": 1.5})
        self.assertEqual(self.s.history[-1]["level"], "err")
        self.assertFalse(self.s.framed)

    def test_L_records_go_through_compat(self):
        self.s.feed(rec(0, "L,Gas: 4.2 - Temperature: 25.0"))
        self.assertEqual(self.latest(), {"gas": 4.2, "temperature": 25.0})
        self.assertEqual(self.s.stats["records"], 1)

    def test_command_ack_and_nak(self):
        self.s.send_command("SET,FLOW,4500")
        body, crc = self.conn.sent[-1].rsplit("*", 1)  # PC->device: seq,VERB,args*CRC (no ms)
        self.assertEqual(int(crc, 16), crc16(body.encode()))
        self.assertTrue(body.endswith(",SET,FLOW,4500"))
        seq = self.s.cmd_seq
        self.s.feed(rec(0, f"ACK,{seq},FLOW=4500"))
        self.assertEqual(self.s.pending, {})
        self.s.send_command("SET,FLOW,99999")
        self.s.feed(rec(1, f"NAK,{self.s.cmd_seq},RANGE"))
        self.assertEqual((self.s.stats["acks"], self.s.stats["naks"]), (1, 1))
        self.assertIn(("NAK", f"NAK #{self.s.cmd_seq} (SET,FLOW,99999) RANGE"), self.kinds())

    def test_resend_then_timeout(self):
        self.s.send_command("GET")
        seq = self.s.cmd_seq
        for _ in range(session_mod.MAX_RESENDS + 1):
            self.s.pending[seq]["sent"] = -1e9         # pretend ACK_TIMEOUT_S has passed
            self.s.tick()
        resends = [m for m in self.conn.sent if m.startswith(f"{seq},GET")]
        self.assertEqual(len(resends), 1 + session_mod.MAX_RESENDS)   # same seq every time
        self.assertEqual(self.s.stats["timeouts"], 1)

    def test_ping_only_for_framed_devices(self):
        self.s.tick()
        self.assertEqual(self.conn.sent, [])           # plain-text device: no heartbeat
        self.s.feed(rec(0, "T,A,1"))
        self.s.tick()
        self.assertTrue(self.conn.sent[-1].split("*")[0].endswith(",PING"))
        self.s.feed(rec(1, f"ACK,{self.s.cmd_seq},PONG"))
        self.assertIsNotNone(self.s.stats["rtt_ms"])
        self.assertEqual(self.s.stats["acks"], 0)      # heartbeats aren't counted as commands

    def test_device_clock_smooths_bursty_arrival(self):
        # One on-time record sets the clock; later records 100 ms apart on the device clock
        # arrive late in one burst (Wi-Fi). Plot times keep the device spacing.
        pc = {"now": 50_000}
        real = session_mod._now_ms
        session_mod._now_ms = lambda: pc["now"]
        try:
            self.s.on_line(frame("0,1000,T,A,0").decode().strip())
            pc["now"] += 900                                 # burst arrives 900 ms later
            for seq in range(1, 5):
                self.s.on_line(frame(f"{seq},{1000 + seq * 100},T,A,{seq}").decode().strip())
        finally:
            session_mod._now_ms = real
        times = [t for t, _ in self.s.samples["A"]]
        for a, b in zip(times, times[1:]):
            self.assertAlmostEqual(b - a, 100, delta=1)

    def test_restart_resets_device_clock(self):
        self.s.feed(rec(5, "T,A,1"))
        self.s.feed(rec(0, "T,A,2"))       # seq and ms both start over
        self.assertIsNotNone(self.s.clock)
        t1, t2 = (t for t, _ in self.s.samples["A"])
        self.assertLessEqual(t1, t2)

    def test_old_connection_detach_is_ignored(self):
        new = FakeConn()
        self.s.attach(new)
        self.assertTrue(self.conn.closed)              # the half-dead one is closed
        self.s.detach(self.conn, "late close of the old socket")
        self.assertTrue(self.s.connected)

    def test_send_when_disconnected(self):
        self.s.detach(self.conn)
        self.assertFalse(self.s.send_command("GET"))
        self.assertEqual(self.s.history[-1]["level"], "err")


class DescriptorTest(unittest.TestCase):
    ITEMS = ["D,INFO,Self test,OK",
             "D,CH,EGCO2,EGCO2,mmHg,0,100,main",
             "D,SP,TEGCO2,tEGCO2,mmHg,10,80,0.1,main",
             "D,CH,FLOW,Flow Rate,LPM,0,8,main,gauge",
             "D,MODE,BLOWER1,Blower #1,idle|ready|run",
             "D,SW,MOTOR,MotorInit",
             "D,FUTURE,something new",          # unknown type: must be ignored
             "D,GRP,CO2,EGCO2|TEGCO2"]

    def setUp(self):
        self.s = Session("tcp", "tcp", "Wi-Fi")
        self.conn = FakeConn()
        self.s.attach(self.conn)
        self.seq = 0

    def send(self, body):
        self.s.feed(rec(self.seq, body))
        self.seq += 1

    def desc_cmd(self):
        return [m for m in self.conn.sent if ",DESC*" in m]

    def test_asks_after_first_framed_record_and_applies(self):
        self.send("T,EGCO2,40")
        self.assertEqual(len(self.desc_cmd()), 1)
        self.send(f"ACK,{self.s.desc_seq},")
        for r in describe(self.ITEMS, name="ECLS bench", fw="0.3.0", uid="ABC", proto=1):   # v1 still accepted
            self.send(r)
        d = self.s.descriptor
        self.assertEqual(self.s.desc_state, "ok")
        self.assertEqual((d["name"], d["fw"], d["proto"], d["uid"]), ("ECLS bench", "0.3.0", 1, "ABC"))
        self.assertEqual(d["items"]["TEGCO2"]["step"], 0.1)
        self.assertEqual(d["items"]["FLOW"]["hint"], "gauge")
        self.assertEqual(d["items"]["BLOWER1"]["options"], ["idle", "ready", "run"])
        self.assertEqual(d["groups"], [{"name": "CO2", "ids": ["EGCO2", "TEGCO2"]}])
        self.assertEqual(self.s.channels["EGCO2"]["unit"], "mmHg")   # replaces the T-name guess
        self.send("T,EGCO2,41,BLOWER1,ready,MOTOR,1")
        self.assertEqual(self.s.states, {"BLOWER1": "ready", "MOTOR": "1"})
        self.assertNotIn("BLOWER1", self.s.channels)                   # states aren't plotted

    def test_records_before_ack_are_fine(self):
        self.send("T,A,1")
        seq = self.s.desc_seq
        for r in describe(self.ITEMS):
            self.send(r)
        self.send(f"ACK,{seq},")
        self.assertEqual(self.s.desc_state, "ok")

    def test_missing_record_is_detected_and_retried(self):
        self.send("T,A,1")
        self.send(f"ACK,{self.s.desc_seq},")
        recs = describe(self.ITEMS)
        for r in recs[:3] + recs[4:]:                                  # one record lost
            self.send(r)
        self.assertIsNone(self.s.descriptor)
        self.assertEqual(len(self.desc_cmd()), 2)                      # asked again

    def test_corrupted_content_fails_checksum(self):
        self.send("T,A,1")
        self.send(f"ACK,{self.s.desc_seq},")
        recs = describe(self.ITEMS)
        recs[2] = recs[2].replace("100", "200")                        # same count, different text
        for r in recs:
            self.send(r)
        self.assertIsNone(self.s.descriptor)
        self.assertIn("checksum", [i["text"] for i in self.s.history if i["kind"] == "sys"][-1])

    def test_three_quick_tries_then_slow_retry(self):
        self.send("T,A,1")
        for _ in range(3):
            self.send(f"ACK,{self.s.desc_seq},")
            self.send("D,DEV,x,1,1,")
            self.send("D,END,5,0000")
        self.assertEqual(self.s.desc_state, "failed")
        self.assertEqual(len(self.desc_cmd()), 3)
        self.s.tick()
        self.assertEqual(len(self.desc_cmd()), 3)                      # not immediately...
        self.s.desc_deadline = 0                                       # ...but once DESC_RETRY_S passed
        self.s.tick()
        self.assertEqual(len(self.desc_cmd()), 4)

    def test_firmware_without_descriptor(self):
        self.send("T,FLOW,4500")
        self.send(f"NAK,{self.s.desc_seq},UNKNOWN_CMD")
        self.assertEqual(self.s.desc_state, "none")
        self.send("T,FLOW,4400")
        self.assertEqual(len(self.desc_cmd()), 1)                      # not asked again

    def test_restart_asks_again(self):
        self.send("T,A,1")
        self.send(f"NAK,{self.s.desc_seq},UNKNOWN_CMD")
        self.seq = 0                                                   # device rebooted
        self.send("T,A,1")
        self.assertEqual(len(self.desc_cmd()), 2)


if __name__ == "__main__":
    unittest.main()
