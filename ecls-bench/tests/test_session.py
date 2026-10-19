import unittest

from ecls_remote import session as session_mod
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


if __name__ == "__main__":
    unittest.main()
