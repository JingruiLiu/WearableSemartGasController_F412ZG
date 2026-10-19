# Device descriptor protocol, v1 (frozen 2026-10-19)

A device that sends a descriptor gets a complete ECLS-Remote screen with no PC-side setup:
names, units, ranges, plots with target overlays, gauges, and (from M5) controls.
A device that doesn't still works: its `T` names and printf text are shown as they are.

Everything here rides on the Phase 5 framing (docs/LINK.md): every line is
`<body>*<CRC-16/CCITT-FALSE, 4 hex>\r\n`, device -> PC bodies start with `seq,ms,`.

## 1. Asking for it

The PC sends the command `DESC` (framed, like any command: `seq,DESC*CRC`):
- after the first framed record on a new connection,
- after it sees the device restart (seq went backwards),
- again if what arrived was incomplete: up to 3 times quickly, then every 10 s.

The device answers `ACK,<seq>` and then sends the records below, in order.
A device without descriptor support answers `NAK,<seq>,UNKNOWN_CMD` (Phase 5 firmware already
does): the PC then keeps using names from `T` records.

## 2. Records

One record per line. Fields are comma-separated; `[...]` = optional trailing field.

```
D,DEV,<name>,<fw version>,<proto>,<uid>
D,INFO,<label>,<value>
D,CH,<id>,<label>,<unit>,<min>,<max>,<role>[,<hint>]
D,SP,<id>,<label>,<unit>,<min>,<max>,<step>,<role>[,<hint>]
D,MODE,<id>,<label>,<opt1|opt2|...>
D,SW,<id>,<label>
D,GRP,<name>,<id1|id2|...>
D,END,<count>,<crc>
```

| Record | Meaning |
|---|---|
| `DEV` | Always first. `proto` = `1`. `uid` = STM32 96-bit unique ID as 24 hex digits (tells two boards apart). |
| `INFO` | Fixed facts shown on the link card: serial numbers, sensor IDs, self-test results. |
| `CH` | A measured channel. `role`: `main` (dashboard) or `diag` (diagnostics section). |
| `SP` | A setpoint or tuning parameter the PC may change. `step` = smallest change (slider step). `role`: `main` or `tuning`. |
| `MODE` | A choice between named options, e.g. `idle|ready|run`, `PID|MANUAL`. |
| `SW` | An on/off switch. |
| `GRP` | Ids plotted together on one axis. A group of one `CH` + one `SP` = measured value with its target drawn over it. Ids in a group must share a unit. |
| `END` | Always last. `count` = number of records before it, `DEV` included. `crc` = 4 hex digits, see 4. |

`min` / `max` may be empty (unbounded). For a `CH` they are the display range (tile bar, gauge
scale); for an `SP` they are the limits the firmware enforces, and **must come from the same
constants the firmware clamps with**.

Hints (optional, the PC ignores ones it doesn't know, and the user can override them):

| On | Hint | Effect |
|---|---|---|
| `CH` | `plot` | default: tile + plot |
| `CH` | `gauge` | tile + dial gauge (needs min and max) |
| `CH` | `tile` | tile only, no plot |
| `CH` | `hidden` | not shown by default (still recorded) |
| `SP` | `slider` | default: slider + number box |
| `SP` | `number` | number box only |

## 3. Live values

`T,<id>,<value>,<id>,<value>,...` carries any subset of ids, at any rate:
- `CH` and `SP`: plain decimal numbers (`42.153`, `-3.5`, `1e-3`).
- `MODE`: the option text (`ready`).
- `SW`: `0` or `1`.

`SP`, `MODE` and `SW` ids should be included regularly (e.g. once a second): that is the
device-reported value the PC shows, never what it last sent.

Changing a value: `SET,<id>,<value>`, the same value formats as in `T`. The device answers
`ACK,<seq>,<id>=<value it applied>` or `NAK,<seq>,<reason>`
(`RANGE`, `BADNUM`, `UNKNOWN_PARAM`, `BADOPT`, ...).

## 4. The END checksum

`crc` = CRC-16/CCITT-FALSE (same function as the framing) computed over the record texts
from `D,DEV` up to, not including, `D,END`, each one exactly as sent between `seq,ms,` and
`*CRC`, joined with `\n`. Example for two records: crc16(`"D,DEV,bench,1.0,1,ABC\nD,SW,M,Motor"`).

It serves two purposes:
- the PC checks it (with `count`) to know nothing went missing, else asks again;
- it identifies this exact descriptor, so a saved screen layout (M4) is only reused for
  firmware that describes itself identically.

## 5. Rules

- **ids**: `[A-Za-z0-9_]`, 1 to 12 characters, unique across CH/SP/MODE/SW.
- **labels, units, options, INFO values**: UTF-8, no `,` `|` `*`, no line breaks.
- **line length**: a whole framed line (`seq,ms,` + record + `*XXXX`) must fit the firmware's
  buffer (`LINE_MAX` = 128 bytes incl. `\0`); keep labels to ~24 characters.
- **forward compatibility**: the PC ignores record types it doesn't know and extra trailing
  fields. New things are added that way; nothing existing changes meaning.
- **static**: the descriptor doesn't change while the device runs. Changing it = new firmware.
- Records may be interleaved with `T` and other records; the PC sorts them out by type.

## 6. Example (the ECLS bench, as in the simulator `--style ecls`)

```
D,DEV,ECLS bench,0.3.0,1,3F0042000E51333435353530
D,INFO,CO2 sensor,STC31 #8812
D,INFO,Self test,OK
D,CH,EGCO2,EGCO2,mmHg,0,100,main
D,SP,TEGCO2,tEGCO2,mmHg,10,80,0.1,main
D,CH,SWEEP,Sweep Flow Rate,LPM,0,10,main
D,SP,TSWEEP,tSweep,LPM,0.7,10,0.1,main
D,CH,FLOW,Flow Rate,LPM,0,8,main,gauge
D,CH,QWE,QWE,V,-1,1,main,gauge
D,MODE,BLOWER1,Blower #1,idle|ready|run
D,MODE,BLOWER2,Blower #2,idle|ready|run
D,SW,MOTOR,MotorInit
D,CH,SW_P,sweep P,,,,diag
D,CH,SW_I,sweep I,,,,diag
D,SP,KP,Kp,,0,10,0.01,tuning
D,GRP,CO2,EGCO2|TEGCO2
D,GRP,Sweep,SWEEP|TSWEEP
D,END,17,<crc>
```

## 7. Firmware integration (firmware/descriptor/descriptor_snippets.c)

Builds on Phase 5 (firmware/phase5/phase5_snippets.c + the map in docs/LINK.md): do Phase 5
first, check its tests pass, then add these. `tests/test_firmware.py` compiles this file on
the PC and checks ECLS-Remote accepts its output, so the C and the PC side can't drift apart.

| Segment | Where | What |
|---|---|---|
| M2-A | `USER CODE BEGIN Includes` | `<stdarg.h>`, `<math.h>` |
| M2-B | `USER CODE BEGIN PTD` | **replaces** Phase 5 `setpoint_t` with `channel_t`, `param_t`, `choice_t`, `switch_t`, `group_t` |
| M2-C | `USER CODE BEGIN PD` | `DEVICE_NAME`, `FW_VERSION`, `TELEM_PERIOD_MS` 100 (was 1000), `RECORD_MAX` |
| M2-D | `USER CODE BEGIN PV` | **replaces** Phase 5 `setpoints[]` with the tables (edit them for your device) |
| M2-E | where Phase 5 `crc16()` was | **replaces** it: `crc16_update()` + `crc16()` |
| M2-F | after `frame_send()` | lookups, `param_value()`, `send_descriptor()` |
| M2-G | inside Phase 5 segment E | **replaces** `run_command()`: DESC, decimal SET, modes, switches |
| M2-H | end of `handle_frame()` | 4 lines: send the descriptor after the DESC ACK |
| M2-I | after `send_descriptor()`; timer in the while loop | `send_telemetry()` replaces the old T line |

Things to know:
- **Float printf.** `%g` needs it: Project Properties > C/C++ Build > Settings > MCU Settings >
  tick "Use float with printf from newlib-nano (-u _printf_float)". Without it, numbers print
  as empty strings and the PC rejects the descriptor (checksum still matches, ranges don't).
- **Control code reads the tables**: `param_value("TSWEEP")` for targets, `choices[0].value`
  for Blower #1, `switches[0].on` for MotorInit. Your clamps use `find_param("TSWEEP")->min/max`,
  so the PC's ranges are always the real ones.
- **Sensor code writes the channel variables** (`egco2_mmhg`, `sweep_lpm`, ...).
- **Blocking transmit.** `esp_telem()` uses `HAL_UART_Transmit(..., HAL_MAX_DELAY)`: each T line
  holds the CPU ~8 ms, the descriptor ~120 ms once per connect. Fine at 10 Hz; above ~20 Hz
  move to an interrupt/DMA transmit buffer first.
- **Labels** must keep each record under `RECORD_MAX` (100 chars); a record that doesn't fit is
  skipped with a debug message, and the PC still gets a consistent (shorter) descriptor.
