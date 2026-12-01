# Device configs

A **device config** is a JSON file on the PC that describes a device: its channels' names,
units and ranges, which values share a plot, which ones get a gauge, and its controls. It
says what a [descriptor](DESCRIPTOR.md) would say, **without changing the firmware**.

| | Descriptor | Device config |
|---|---|---|
| Lives in | the firmware | a file on the PC |
| Change it | edit C, rebuild, flash | edit JSON, upload |
| Needs | framed link (Phase 5) | any link, plain printf is fine |
| Controls send | `SET,<id>,<value>` | the device's own command text (`[SetEGCO2]42`) |

The default is **`ecls_remote/configs/ecls_wearable.json`**, for the ECLS lab firmware.

## Using one

In the drawer, open **Links**, then the **Device config** panel:

- **Device**: which link (Wi-Fi, or a USB port).
- **Config**:
  - **Automatic** (the default): the device's own descriptor if it has one, otherwise the first
    config whose `match` pattern fits a line it prints. The lab firmware is recognised this way.
  - **A config by name**: always that one for this link, even over a descriptor.
  - **None**: names and groups are guessed from the printed text.
- **Download**: the config in use (or the default), to start a new one from.
- **Delete**: removes the uploaded config picked in the **Config** menu, after asking. Built-in
  configs ship with the program and can't be deleted. Links that used it go back to the built-in
  config of the same name if there is one, otherwise to Automatic.
- **Upload…**: a `.json` file. It is checked first. If anything is wrong, nothing changes and
  the panel lists every problem. If it's fine, it is saved in `configs/` (next to `logs/`) and
  used for that link straight away.

The choice is remembered per link (in `ecls-remote-settings.json`). An uploaded config with the
same `name` as a built-in one replaces it until it is deleted.

Changing the config gives the screen a new automatic layout (layouts are saved per config), the
same as new firmware with a different descriptor would.

## Format

```json
{
  "ecls_remote_config": 1,
  "name": "ECLS wearable",
  "about": ["Free text, ignored. Say where the limits come from."],
  "match": "\\[Plot\\]\\[Current Flow:",
  "channels": [ ... ],
  "groups":   [ ... ],
  "controls": [ ... ],
  "screen":   { ... }
}
```

One file per device: what it sends (`channels`), what it accepts (`controls`) and how it is
shown (`screen`). **Download** in Links > Device config gives the file with the screen as you
arranged it, ready to share or upload on another PC.

| Field | | |
|---|---|---|
| `ecls_remote_config` | optional | format version, `1` |
| `name` | **required** | up to 60 characters; shown in the header and the device chip |
| `match` | optional | a regular expression. Without it, the config is only used when chosen by name |
| `channels`, `groups`, `controls` | at least one channel or control | below |
| `screen` | optional | the default screen ([below](#screen)); without it the screen is built automatically |

### Channels

```json
{"id": "current_flow", "label": "Sweep flow", "unit": "LPM", "min": 0, "max": 20}
```

**The `id` must be what the device's output becomes**, or nothing will match:

- **Printed text** (`[Plot][Current Flow: 1.23]`): the label in lower case, every run of other
  characters turned into `_`. `Current Flow` → `current_flow`, `pidSweep` → `pidsweep`,
  `Blower M2 Sweep` → `blower_m2_sweep`. You can also write `"printed": "Current Flow"` instead
  of `id`, and the id is worked out for you. The Terminal shows the exact lines it prints.
- **Framed telemetry** (`T,FLOW,4500`): the id as sent (`FLOW`).

| Field | Default | |
|---|---|---|
| `id` or `printed` | **required** | see above |
| `label` | the printed name | what the screen calls it |
| `unit` | `""` | |
| `min`, `max` | none | the range: tile bar, gauge scale |
| `kind` | `"CH"` | `"SP"` for a target or setpoint (drawn dashed with its group) |
| `role` | `"main"` | `"diag"` puts it on the Diagnostics tab |
| `hint` | none | `"tile"` (no plot), `"gauge"` (dial, needs min and max), `"hidden"` (automatic screen only) |
| `topic` | none | the section it is listed under in the Channels panel, e.g. `"CO2"` (sections in file order; without one: "Values" or "Diagnostics") |
| `from`, `scale`, `offset` | | a **calculated** channel: `value = from × scale + offset` |

A calculated channel is how a printed vol% becomes mmHg:

```json
{"id": "egco2", "label": "EGCO2", "unit": "mmHg", "from": "exhaust_co2", "scale": 7.6}
```

`from` must be a channel the device actually sends, not another calculated one.

Channels the config doesn't mention still appear, with guessed names, the same as without a
config.

### Groups

One plot per group. Its first `CH` is the main value, and an `SP` in it is drawn as the dashed
target:

```json
{"name": "EGCO2", "ids": ["egco2", "target_egco2"]}
```

### Screen

The default screen: tabs of widgets, and graph tabs. You don't need to write it by hand:
arrange the screen on the page (Edit layout, + Graph) and press **Download**. Uploading a file
with a screen replaces the arrangement saved on that PC; **Reset layout** goes back to it.

```json
"screen": {"v": 3, "workspaces": [
  {"id": "main", "name": "Main", "kind": "dash", "items": {
    "c1": {"show": "control", "control": "TEGCO2", "x": 0, "y": 0, "w": 3, "h": 4},
    "p1": {"show": "plot", "lines": ["current_flow"], "target": "flow_setpoint", "x": 3, "y": 0, "w": 6, "h": 6},
    "t1": {"show": "tile", "lines": ["exhaust_co2"], "x": 9, "y": 0, "w": 3, "h": 3},
    "g1": {"show": "gauge", "lines": ["blower_m2_sweep"], "title": "Blower", "x": 9, "y": 3, "w": 3, "h": 6}}},
  {"id": "graph1", "name": "Flow & CO2", "kind": "graph", "lines": ["current_flow", "egco2"]}]}
```

| Widget field | | |
|---|---|---|
| `show` | **required** | `"plot"`, `"tile"`, `"gauge"` or `"control"` |
| `lines` | required (not for controls) | channel ids; a tile or gauge shows the first |
| `target` | optional | a channel drawn as the dashed target |
| `control` | for `"control"` | a control id from `controls` |
| `title`, `colors` | optional | own title; `{"channel id": "#rrggbb"}` |
| `x`, `y`, `w`, `h` | optional | place and size: 12 columns wide, rows of 40 px (a plot is 6×6, a tile 3×3). Left out: placed automatically |

`"v": 3` is the screen format (rows of 40 px); a file with an older screen is refused with a note to
arrange the screen and Download again. A graph tab (`"kind": "graph"`) has `lines` (and `colors`) only: one plot against time, each unit on its own axis.
Channels are named by id, so changing a label or unit keeps the screen.

### Controls

The same safety rules apply as for descriptor controls. They are locked until **Controls
locked** is pressed. Values outside `min`..`max` are refused on the PC. Big changes, and changes
while the current value is unknown, ask first. "Confirmed" means the device reported the new
value back.

```json
{"id": "TEGCO2", "kind": "SP", "label": "tEGCO2", "unit": "mmHg", "min": 20, "max": 60, "step": 0.1,
 "command": "[SetEGCO2]{value}", "report": "target_egco2", "limits_confirmed": false}
```

| Field | | |
|---|---|---|
| `id`, `kind` | **required** | `kind`: `SP` (number), `MODE` (one of `options`), `SW` (0/1), `ACTION` (a button, optionally with numbers) |
| `command` | **required** | the text sent. `{value}` is replaced by the number or option. For an ACTION, `{<param id>}` is replaced by each param |
| `min`, `max` | **required for SP** and each ACTION param | the only guard if the firmware doesn't range-check |
| `label`, `unit`, `step` | optional | |
| `role` | `"main"` | `"tuning"` puts it on the Diagnostics tab |
| `options` | MODE only | e.g. `["idle", "run"]` |
| `params` | ACTION only | `[{"id": "Kp", "label": "Kp", "min": 0, "max": 100, "step": 0.1, "default": 20.8}]` |
| `report` | optional | the channel the device's reply creates (`Target EGCO2 = 42.000 mmHg` → `target_egco2`). The change counts as confirmed when that channel shows the new value |
| `confirm` | optional | for an ACTION: a pattern its reply text matches (`"Sweep mode: AUTO"`) |
| `limits_confirmed` | `false` | `false` shows "Limits not yet confirmed with the firmware author" on the control |

Without `report` or `confirm`, a change ends up "unconfirmed" after 5 s, because the PC can't
tell whether it worked.

Over a framed link (Wi-Fi), the command text is sent as a framed command. The firmware answers
`ACK` (queued), then its own printed reply confirms it. Over plain USB it is sent exactly as
written, followed by CR LF.

## What gets checked on upload

The file has to be valid JSON, 64 KB at most. The following are all refused with a message:

- a missing name;
- a bad `match` or `confirm` pattern;
- duplicate ids;
- `min` not below `max`;
- a gauge without a range;
- a setpoint control without limits;
- a `{placeholder}` in a command that isn't `{value}` or one of its params (this catches typos
  like `{vaule}`);
- an ACTION param its command never uses;
- a group naming a channel that isn't listed;
- a screen widget with an unknown type, an unknown channel or control id, or a negative size.

Every problem is listed at once, so one upload shows everything to fix.
