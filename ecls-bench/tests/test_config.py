"""Device configs: a JSON file on the PC instead of a descriptor in the firmware."""

import json
import shutil
import tempfile
import unittest
from pathlib import Path

from ecls_remote import config
from ecls_remote.descriptor import describe
from ecls_remote.hub import Hub
from ecls_remote.protocol import frame
from ecls_remote.session import Session

WEARABLE = config.BUILTIN_DIR / "ecls_wearable.json"

# What the firmware's main loop prints (firmware/lab_reference: co2.c, control.c, blowers.c).
LAB_LINES = [
    "Exhaust CO2: 5.200000 - Temperature: 25.100000",
    "[sweep_P = 0.120][sweep_I = 0.010][sweep_D = 0.000][sweep_E = 1.520] ",
    "[pidSweep = 4.000000] ",
    "------------------------Blower_Report------------------------",
    "[Flow Setpoint: 4.000] ",
    "[flow_P = 0.400][flow_I = 0.000][flow_D = 0.000] ",
    "[pidFlow = 512.000000] ",
    "[Plot][Current Flow: 3.900] [Flow Setpoint: 4.000] ",
    "[Blower M2 Sweep is 512] ",
]


def minimal(**extra) -> dict:
    return {"name": "Test rig", "channels": [{"id": "flow", "unit": "LPM", "min": 0, "max": 10}], **extra}


def problems(data) -> list:
    """The problems a refused config is reported with."""
    try:
        config.parse(data if isinstance(data, str) else json.dumps(data))
    except config.ConfigError as e:
        return e.problems
    raise AssertionError("expected the config to be refused")


class Parse(unittest.TestCase):
    def test_lab_default_is_valid(self):
        cfg = config.parse(WEARABLE.read_text(), WEARABLE.name, "built-in")
        self.assertEqual(cfg["name"], "ECLS wearable")
        ids = {c["id"] for c in cfg["channels"]}
        self.assertTrue({"current_flow", "flow_setpoint", "egco2", "target_egco2", "blower_m2_sweep"} <= ids)
        self.assertEqual([c["id"] for c in cfg["controls"]], ["TEGCO2", "MSWEEP", "AUTOSWEEP", "FLOWPID"])
        self.assertEqual(cfg["desc"]["items"]["flow_setpoint"]["kind"], "SP")
        self.assertTrue(cfg["match_re"].search(LAB_LINES[7]))

    def test_minimal_and_printed(self):
        cfg = config.parse(json.dumps({"name": "x", "channels": [{"printed": "Current Flow", "unit": "LPM"}]}))
        self.assertEqual(cfg["channels"][0]["id"], "current_flow")      # the compat adapter's id
        self.assertEqual(cfg["channels"][0]["label"], "Current Flow")
        self.assertIsNone(cfg["match_re"])                              # only used when chosen

    def test_checksum_follows_content(self):
        a = config.parse(json.dumps(minimal()))["desc"]["crc"]
        b = config.parse(json.dumps(minimal(about="a comment")))["desc"]["crc"]
        c = config.parse(json.dumps({**minimal(), "channels": [{"id": "flow", "unit": "L/min"}]}))["desc"]["crc"]
        self.assertEqual(a, b)
        self.assertNotEqual(a, c)

    def test_every_problem_is_listed(self):
        found = problems({
            "name": "",
            "match": "[unclosed",
            "channels": [{"id": "a", "min": 5, "max": 1}, {"id": "a"}, {"id": "g", "hint": "gauge"},
                         {"id": "d", "from": "e"}, {"id": "e", "from": "a"}],
            "groups": [{"name": "G", "ids": ["a", "nope"]}],
            "controls": [
                {"id": "S", "kind": "SP", "label": "S", "command": "[Set]{value}"},           # no limits
                {"id": "T", "kind": "SP", "min": 0, "max": 1, "command": "[Set]{vaule}"},     # typo
                {"id": "P", "kind": "ACTION", "command": "[PID]{Kp}",
                 "params": [{"id": "Kp", "min": 0, "max": 9}, {"id": "Ki", "min": 0, "max": 1}]},
                {"id": "Q", "kind": "MODE", "command": "x"},
                {"id": "R", "kind": "WAT"},
            ],
        })
        text = "\n".join(found)
        for want in ["needs a 'name'", "match: not a valid pattern", "min must be less than max",
                     "id a is used twice", "a gauge needs min and max", "not another calculated one",
                     "unknown channel id(s) nope", "controls[0] (S): needs min and max",
                     "{vaule}", "doesn't use param(s) Ki", "MODE needs 'options'", "kind must be SP"]:
            self.assertIn(want, text)

    def test_not_json(self):
        self.assertIn("not valid JSON", problems("{name: 1")[0])
        self.assertIn("one JSON object", problems("[1, 2]")[0])
        self.assertIn("describes nothing", problems({"name": "x"})[-1])
        self.assertIn("format 2", problems(minimal(ecls_remote_config=2))[0])


SCREEN = {"v": 3, "workspaces": [
    {"id": "main", "name": "Main", "kind": "dash", "items": {
        "p1": {"show": "plot", "lines": ["flow"], "x": 0, "y": 0, "w": 6, "h": 6},
        "c1": {"show": "control", "control": "F"}}},
    {"id": "g1", "name": "Graph 1", "kind": "graph", "lines": ["flow"]}]}
FLOW_CTL = [{"id": "F", "kind": "SP", "label": "Flow", "min": 0, "max": 10, "command": "F={value}", "report": "flow"}]


class Screen(unittest.TestCase):
    """The setup file's 'screen' (how the device is shown) and channel topics."""

    def test_lab_has_topics_and_a_screen(self):
        cfg = config.parse(WEARABLE.read_text(), WEARABLE.name, "built-in")
        self.assertEqual(cfg["desc"]["items"]["egco2"]["topic"], "CO2")
        self.assertEqual([w["kind"] for w in cfg["screen"]["workspaces"]], ["dash", "dash", "graph"])
        self.assertIs(cfg["desc"]["screen"], cfg["screen"])          # the page gets it with the config

    def test_valid_screen(self):
        cfg = config.parse(json.dumps(minimal(controls=FLOW_CTL, screen=SCREEN)))
        self.assertEqual(cfg["screen"]["workspaces"][1]["lines"], ["flow"])
        self.assertIsNone(config.parse(json.dumps(minimal()))["screen"])     # optional

    def test_screen_problems_are_listed(self):
        bad = {"v": 3, "workspaces": [
            {"id": "m", "name": "Main", "items": {
                "a": {"show": "pie", "lines": ["flow"]},
                "b": {"show": "plot", "lines": ["nope"]},
                "c": {"show": "control", "control": "NOPE"},
                "d": {"show": "tile", "lines": ["flow"], "w": -1}}},
            {"id": "g", "name": "G", "kind": "graph", "lines": ["ghost"]},
            {"id": "x", "name": "X", "kind": "bubbles"}]}
        p = "\n".join(problems(minimal(controls=FLOW_CTL, screen=bad)))
        for want in ["'show' must be one of", "unknown channel id(s) nope", "'control' must name a control",
                     "w must be a whole number", "unknown: ['ghost']", "kind must be dash"]:
            self.assertIn(want, p)
        self.assertIn("needs a 'workspaces' list", problems(minimal(screen={"tabs": []}))[0])
        self.assertIn("screen format 2", problems(minimal(screen={"v": 2, "workspaces": [{"id": "m", "name": "M"}]}))[0])

    def test_topic_must_be_text(self):
        self.assertIn("topic must be text", problems({"name": "x", "channels": [{"id": "a", "topic": 3}]})[0])


class InSession(unittest.TestCase):
    def setUp(self):
        self.cfgs = config.load_all()[0]
        self.s = Session("serial:x", "serial", "USB", self.cfgs)
        self.s.attach(Conn())

    def feed_lab(self):
        for line in LAB_LINES:
            self.s.on_line(line)

    def test_lab_output_gets_names_units_and_egco2(self):
        self.feed_lab()
        s = self.s
        self.assertEqual(s.profile["name"], "ECLS wearable")
        self.assertEqual(s.channels["current_flow"]["label"], "Sweep flow")
        self.assertEqual(s.channels["current_flow"]["unit"], "LPM")
        self.assertEqual(s.channels["blower_m2_sweep"]["hint"], "gauge")
        s.on_line("Exhaust CO2: 5.000000 - Temperature: 25.000000")
        self.assertAlmostEqual(s.samples["egco2"][-1][1], 38.0)          # 5 vol% x 7.6 mmHg
        summary = s.summary()
        self.assertEqual(summary["config"]["name"], "ECLS wearable")
        self.assertEqual([g["name"] for g in summary["config"]["groups"]][:2], ["Sweep flow", "EGCO2"])
        self.assertEqual(len(summary["controls"]), 4)

    def test_none_and_back(self):
        self.feed_lab()
        self.s.choose_config("none")
        self.assertIsNone(self.s.profile)
        self.assertEqual(self.s.controls(), [])
        self.assertEqual(self.s.channels["current_flow"]["label"], "Current Flow")   # its printed name again
        self.assertNotIn("egco2", self.s.channels)                                  # calculated: gone
        self.feed_lab()
        self.assertIsNone(self.s.profile)                                           # "none" sticks
        self.s.choose_config("ECLS wearable")
        self.assertEqual(self.s.channels["current_flow"]["label"], "Sweep flow")
        self.s.choose_config("auto")
        self.feed_lab()
        self.assertEqual(self.s.profile["name"], "ECLS wearable")

    def test_chosen_config_beats_descriptor_auto_does_not(self):
        s = Session("tcp", "tcp", "Wi-Fi", self.cfgs)
        s.attach(Conn())
        seq = 0

        def send(body):
            nonlocal seq
            s.on_line(frame(f"{seq},{seq * 10},{body}").decode().strip())
            seq += 1
        send("L,[Plot][Current Flow: 1.0] [Flow Setpoint: 1.0]")            # auto: recognised...
        self.assertIsNotNone(s.profile)
        send(f"ACK,{s.desc_seq},")
        for r in describe(["D,CH,current_flow,Flow,LPM,0,5,main"]):
            send(r)
        self.assertIsNone(s.profile)                                         # ...until it describes itself
        self.assertEqual(s.channels["current_flow"]["label"], "Flow")
        s.choose_config("ECLS wearable")                                 # the operator insists
        self.assertEqual(s.channels["current_flow"]["label"], "Sweep flow")
        self.assertEqual(s.controls()[0]["source"], "profile")
        s.choose_config("auto")
        self.assertEqual(s.channels["current_flow"]["label"], "Flow")        # descriptor again


class Conn:
    def __init__(self):
        self.sent = []

    def write(self, data):
        self.sent.append(data.decode().strip())

    def close(self):
        pass


class Upload(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.hub = Hub(None, log_dir=self.tmp / "logs")
        self.s = self.hub._session("serial:x", "serial", "USB")
        self.s.attach(Conn())

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_upload_saves_uses_and_remembers(self):
        text = json.dumps(minimal(controls=[{"id": "F", "kind": "SP", "label": "Flow", "min": 0, "max": 10,
                                            "command": "F={value}", "report": "flow"}]))
        r = self.hub.config_upload("serial:x", "rig.json", text)
        self.assertTrue(r["ok"], r)
        self.assertTrue((self.tmp / "configs" / "test_rig.json").is_file())
        self.assertEqual(self.s.profile["name"], "Test rig")
        self.assertEqual(self.s.apply_control("F", 2, confirmed=True)["text"], "F=2")
        self.assertEqual(self.hub.config_text("test_rig.json"), text)                # Download
        # Remembered: a new run of the program gives this link the same config again.
        hub2 = Hub(None, log_dir=self.tmp / "logs")
        self.assertEqual(hub2._session("serial:x", "serial", "USB").profile["name"], "Test rig")
        self.assertIsNone(hub2._session("serial:y", "serial", "USB").profile)

    def test_download_includes_the_arranged_screen(self):
        text = json.dumps(minimal(controls=FLOW_CTL))
        self.assertTrue(self.hub.config_upload("serial:x", "rig.json", text)["ok"])
        self.assertEqual(self.hub.config_text("test_rig.json"), text)                # nothing arranged yet
        self.hub.layouts.save(config.layout_key("Test rig"), {**SCREEN, "active": "g1"})
        data = json.loads(self.hub.config_text("test_rig.json"))
        self.assertEqual(data["screen"], SCREEN)                                     # without "active"
        self.assertEqual(data["channels"], minimal()["channels"])
        config.parse(json.dumps(data))                                               # and it uploads again

    def test_upload_with_screen_replaces_the_saved_one(self):
        key = config.layout_key("Test rig")
        self.hub.layouts.save(key, SCREEN)
        r = self.hub.config_upload("serial:x", "rig.json", json.dumps(minimal(controls=FLOW_CTL)))
        self.assertIsNone(r["screen_key"])                                           # no screen in the file:
        self.assertIsNotNone(self.hub.layouts.load(key))                             # the arranged one stays
        r = self.hub.config_upload("serial:x", "rig.json", json.dumps(minimal(controls=FLOW_CTL, screen=SCREEN)))
        self.assertEqual(r["screen_key"], key)
        self.assertIsNone(self.hub.layouts.load(key))                                # the file's screen wins

    def test_bad_upload_changes_nothing(self):
        r = self.hub.config_upload("serial:x", "bad.json", json.dumps({"name": "x", "channels": [{"min": 1}]}))
        self.assertFalse(r["ok"])
        self.assertIn("needs an id", r["errors"][0])
        self.assertFalse((self.tmp / "configs").exists())
        self.assertEqual(self.s.config_choice, "auto")

    def test_delete_uploaded_falls_back_to_auto(self):
        self.hub.config_upload("serial:x", "rig.json", json.dumps(minimal()))
        r = self.hub.config_delete("Test rig")
        self.assertTrue(r["ok"], r)
        self.assertFalse((self.tmp / "configs" / "test_rig.json").exists())
        self.assertEqual(self.s.config_choice, "auto")
        self.assertIsNone(self.s.profile)
        self.assertNotIn("serial:x", self.hub.settings.get("device_configs"))     # not remembered either
        self.assertEqual([c["name"] for c in self.hub.profiles], ["ECLS wearable"])

    def test_builtin_cannot_be_deleted(self):
        r = self.hub.config_delete("ECLS wearable")
        self.assertFalse(r["ok"])
        self.assertTrue((config.BUILTIN_DIR / "ecls_wearable.json").is_file())
        self.assertFalse(self.hub.config_delete("nonexistent")["ok"])

    def test_delete_override_goes_back_to_builtin(self):
        edited = json.loads(WEARABLE.read_text())
        edited["channels"][0]["label"] = "Flow (mine)"
        self.hub.config_upload("serial:x", "mine.json", json.dumps(edited))
        self.assertEqual(self.s.channels["current_flow"]["label"], "Flow (mine)")
        self.assertTrue(self.hub.config_delete("ECLS wearable")["ok"])          # the uploaded copy
        self.assertEqual(self.s.profile["source"], "built-in")
        self.assertEqual(self.s.config_choice, "ECLS wearable")
        self.assertEqual(self.s.channels["current_flow"]["label"], "Sweep flow")

    def test_broken_file_on_disk_is_reported_not_fatal(self):
        (self.tmp / "configs").mkdir()
        (self.tmp / "configs" / "broken.json").write_text("{")
        hub = Hub(None, log_dir=self.tmp / "logs")
        s = hub._session("serial:z", "serial", "USB")
        self.assertTrue(any("broken.json" in i["text"] for i in s.history))
        self.assertEqual([c["name"] for c in hub.profiles], ["ECLS wearable"])
        self.assertIsNone(hub.config_text("../ecls-remote-settings.json"))


if __name__ == "__main__":
    unittest.main()
