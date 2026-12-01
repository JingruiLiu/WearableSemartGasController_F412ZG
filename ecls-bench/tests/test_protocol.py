import unittest

from ecls_remote.compat import parse_text, slug
from ecls_remote.protocol import LINE_MAX, LineSplitter, crc16, frame, parse_line


class Framing(unittest.TestCase):
    def test_crc_check_value(self):
        # The standard CRC-16/CCITT-FALSE check value; the STM32 self-test uses the same one.
        self.assertEqual(crc16(b"123456789"), 0x29B1)

    def test_roundtrip(self):
        line = parse_line(frame("12,3400,T,FLOW,4500,SWEEP,0").decode().strip())
        self.assertEqual(line.status, "framed")
        self.assertEqual((line.seq, line.ms, line.kind), (12, 3400, "T"))
        self.assertEqual(line.fields, ["FLOW", "4500", "SWEEP", "0"])

    def test_bad_crc_is_corrupt(self):
        good = frame("1,2,T,A,1").decode().strip()
        bad = good[:-1] + ("0" if good[-1] != "0" else "1")
        self.assertEqual(parse_line(bad).status, "corrupt")

    def test_bad_header_is_corrupt(self):
        self.assertEqual(parse_line(frame("x,2,T").decode().strip()).status, "corrupt")
        self.assertEqual(parse_line(frame("1,2").decode().strip()).status, "corrupt")

    def test_unframed_is_text(self):
        for s in ["Gas: 1.0 - Temperature: 2.0", "hello *world", "a*12345", "50% *ok*"]:
            self.assertEqual(parse_line(s).status, "text", s)


class Splitter(unittest.TestCase):
    def test_partial_and_crlf(self):
        sp = LineSplitter()
        self.assertEqual(sp.feed(b"ab"), [])
        self.assertEqual(sp.feed(b"c\r\nde\n\r\n"), ["abc", "de"])
        self.assertEqual(sp.feed(b"f"), [])

    def test_overflow_is_dropped(self):
        sp = LineSplitter()
        sp.feed(b"x" * (LINE_MAX + 1))
        self.assertEqual(sp.overflows, 1)
        self.assertEqual(sp.feed(b"ok\n"), ["ok"])


class Compat(unittest.TestCase):
    """Every printf format from firmware/lab_reference that carries a value."""

    def values(self, line):
        return {cid: v for cid, _, v in parse_text(line)[0]}

    def test_lab_formats(self):
        cases = {
            "[Plot][Current Flow: 1.234] [Flow Setpoint: 2.000] ": {"current_flow": 1.234, "flow_setpoint": 2.0},
            "Gas: 0.512000 - Temperature: 24.800000": {"gas": 0.512, "temperature": 24.8},
            "[Current temperature: 23.5][Current relative humidity: 41.2]":
                {"current_temperature": 23.5, "current_relative_humidity": 41.2},
            "[sweep_P = 0.120][sweep_I = -0.003]": {"sweep_p": 0.12, "sweep_i": -0.003},
            "[PWMout = 512.000000] ": {"pwmout": 512.0},
            "ADC1 Reading : 2048 ": {"adc1_reading": 2048.0},
            "PA3 True Voltage value : 1.6500 ": {"pa3_true_voltage_value": 1.65},
            "Local offset: -12": {"local_offset": -12.0},
            "x = 1e-3, y: 2.5e+2": {"x": 0.001, "y": 250.0},
        }
        for line, want in cases.items():
            self.assertEqual(self.values(line), want, line)

    def test_not_values(self):
        for line in ["Self Test: 0x0000 (OK = 0x0000)", "Product Number: 0x08010301", "0.512000",
                     "[0.5120 ", "Blower M1 is set ", "[SFM id: 3a]", "Set humidity to 50",
                     "----Report_Before_Lung----", "[SHT4 id: 333599720]", "[SFM id: 1228]",
                     "Serial number: 12345", "FW version: 2.1"]:
            self.assertEqual(self.values(line), {}, line)

    def test_errors_and_warnings(self):
        for line in ["CO2 Error: 3", "[Flow Error: 2]", "Error executing sfm3400_prepare 5",
                     "error executing forced calibration: 7", "[Pressure Error: ADC start failed]",
                     "[Sensor fault - holding last blower PWM: 512.000000]",
                     "[Cmd Error: SetSweep expects a number]"]:
            self.assertEqual(parse_text(line), ([], "err"), line)
        self.assertEqual(parse_text("[Sensor Warning: Flow = 12.300 out of [0.0, 10.0]]"), ([], "warn"))
        self.assertEqual(parse_text("[sweep_E = 0.1]")[1], "")   # PID error term is data, not an error

    def test_newer_lab_firmware_replies(self):
        # Replies to the firmware's [SetEGCO2] / [SetSweep] / [PID] commands (usart.c on origin/master).
        self.assertEqual(self.values("Target EGCO2 = 40.000 mmHg"), {"target_egco2": 40.0})
        self.assertEqual(self.values("Manual sweep = 4.000"), {"manual_sweep": 4.0})
        self.assertEqual(self.values("[Blower M2 Sweep is 512] "), {"blower_m2_sweep": 512.0})
        self.assertEqual(self.values("Blower M1 is set "), {})
        self.assertEqual(self.values("Flow PID updated: Kp=1.200 Ki=0.100 Kd=0.000"),
                         {"kp": 1.2, "ki": 0.1, "kd": 0.0})

    def test_id_word_only_as_a_word(self):
        # "id" inside a word (PID, humidity) is not an identity label.
        self.assertEqual(self.values("[pidFlow = 12.5]"), {"pidflow": 12.5})
        self.assertEqual(self.values("Humidity: 45.2"), {"humidity": 45.2})

    def test_slug(self):
        self.assertEqual(slug("Current Flow"), "current_flow")
        self.assertEqual(slug("PA3 (V)"), "pa3_v")
        self.assertEqual(slug("%%"), "value")


if __name__ == "__main__":
    unittest.main()
