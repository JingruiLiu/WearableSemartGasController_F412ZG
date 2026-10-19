# Lab data platform: plan (agreed decisions + open questions)

Goal: a Synex-like live dashboard for STM32-based lab devices that is universal and
modular: any device that describes itself gets a working screen with no PC-side setup.

## Decisions (agreed)
| Topic | Decision |
|---|---|
| Form | Local Python server + browser UI (no Node build step) |
| Config | Device **self-describes** on connect (PC sends `DESC`) |
| Layout | Auto-generated from description, then drag/resize/swap, saved per device |
| Transports | Wi-Fi TCP via ESP32 (PC is server), USB serial, CSV replay |
| v1 widgets | Plots (with setpoint overlay) + value tiles, gauges, controls, terminal/log |
| Later | Alarms/limit bands, binary high-rate mode, multi-device, packaged app |
| Safety | Arm-to-edit (auto-disarm), confirm big changes, every command + ACK/NAK logged; controls show *device-reported* value, "pending" until ACK, revert on NAK |
| Recording | Record button; CSV + description sidecar + timestamped notes; replay rebuilds same screen |
| Theme | Dark and light, switchable |
| Users | One user, one PC; one device now, structure allows several later |
| Rate | Design for ~50 Hz text frames; keep room for binary mode |
| OS | macOS + Windows; start with `python -m ecls_remote` |
| Who builds | Claude builds each milestone and explains it; I test/review |
| Name | **ECLS-Remote** (package `ecls_remote`: `python -m ecls_remote`; hyphens are not allowed in Python module names) |
| Lab firmware | Must need minimal changes: only add the AT/ESP32 link (Phase 1-5 state machine + framing) and route `printf` through it. Existing printf lines stay as they are |
| Screen | Synex-like: controls + bar tiles left, plots centre (target + measured in one plot), terminal/links in a bottom drawer, gauges later. Plot x axis switchable: seconds since connect / clock time |
| Rate (update) | Real rate unknown: plots built for up to ~500 Hz (min/max decimation per pixel); binary mode is the next step if more is needed |
| Order | M3 (plots + tiles) -> M2 (descriptor) -> M5 (controls) -> M6 gauges / M4 layout |
| Compat | Compat adapter in M1: auto-detects `Label: number` pairs (e.g. `[Plot][Current Flow: %.3f]`) as channels, no PC-side config; all other lines go to the terminal. Descriptor is optional and can be adopted gradually |

## Stack (proposed defaults)
Python: aiohttp (HTTP + WebSocket), pyserial. Reuse CRC/seq/ACK logic from pc/lung_logger.py.
Browser: plain ES modules + web components; uPlot (plots), GridStack (layout), SVG gauges.
Plugins: a transport = one Python file; a widget = one JS file that registers itself.

## Descriptor protocol (v1 draft, freezes at M2)
Framed like Phase 5 (`seq,ms,<record>*CRC`). One record per line.
```
D,DEV,<name>,<fw version>,<proto>,<uid>         proto = 1; uid = STM32 96-bit UID as hex
D,INFO,<label>,<value>                          serials, self-test results
D,CH,<id>,<label>,<unit>,<min>,<max>,main|diag  measured channel
D,SP,<id>,<label>,<unit>,<min>,<max>,<step>,main|tuning   setpoint / tuning parameter (e.g. Kp)
D,MODE,<id>,<label>,<opt1|opt2|...>             choice (PID|MANUAL, idle|ready|run)
D,SW,<id>,<label>                               on/off
D,GRP,<name>,<id1|id2>                          plot together
D,END,<record count>,<CRC-16 of all D bodies>   PC checks completeness; CRC = layout key
T,<id>,<value>,<id>,<value>...                  ANY subset of ids, any rate
E,<INFO|WARN|ERROR>,<message>                   events
L,<text>                                        free-form text line (framed printf); read by the
                                                compat adapter, shown in the terminal
```
PC -> device: `DESC` (send descriptor), `SET,<id>,<value>`, `PING`. Device answers ACK/NAK as in Phase 5.

Rules:
- PC ignores unknown record types and extra trailing fields (forward compatibility).
- SP/MODE/SW ids also appear in `T` frames: that is the device-reported current value the
  controls display. MODE values are sent as the option text (`PID`), SW as `0`/`1`.
- ids: `[A-Za-z0-9_]{1,12}`. Labels/units: UTF-8, no `,` `|` `*`. Empty min/max = unbounded.
- Values are plain decimals (floats OK); optional scale only for integer-only devices.
- Descriptor is static while running. PC sends `DESC` on connect and after a detected restart
  (seq reset); missing records (count mismatch) -> PC re-requests.
- Firmware limits in descriptors must come from the same constants the firmware clamps with.
- Budget: 115200 baud ~ 11.5 kB/s; at 50 Hz that is ~230 B per T line (~10-12 channels).
- Without a descriptor, the compat adapter applies (see Decisions). It reads `L` records and
  unframed lines: `Label: number` / `Label = number` -> channel; hex values ignored; a label
  containing "error" -> error event. `T` names without a descriptor also become channels.

## Findings from lab firmware (firmware/lab_reference)
- Output today is free-form printf on USART3 (e.g. `[Plot][Current Flow: %.3f] [Flow Setpoint: %.3f]`,
  `Gas: %f - Temperature: %f`, bare `%f`, PID debug lines, error text). Mixed data/debug/errors.
- Commented-out binary packet: `0x00` + float32. Possibly what Synex reads (unconfirmed).
- Floats + printf %f enabled. Loop ~1.1 s due to HAL_Delay; SFM3400 flow could go 100 Hz+.
- Controls in code: tEGCO2 target, ManualSweep, ManualFlag (PID/MANUAL), flow setPoint,
  blowers M1/M2, PID gains Kp/Ki/Kd. Diagnostics: sweep/flow P/I/D terms, error, PWMout.
- Clamps: Clamp_Sweep 0.7-20, Clamp_Flow 0-1000 (PWM). Two CO2 sensors (before/after lung).
- Receives commands already: Uart_RxAgain(&huart3) + IDLE interrupt (code in user_gen.c, not seen).

## Open questions: resolved 2026-10-19
1. Missing user_gen.c/.h, control.h, gas.h, blowers.h: deferred, not blocking. Needed for M5
   only if ECLS-Remote should send commands to the lab firmware's existing parser.
2. How Synex is fed: dropped. Compat adapter reads the printf text lines. The `0x00`+float32
   packet in main.c is a hardcoded 3.14f test and never sent.
3. Lab firmware unchanged? Near-unchanged: add AT link + framed printf; compat adapter in M1.
4. Name: ECLS-Remote.
5. Descriptor format: v1 draft above, freezes at M2.
6. Agreement with lab firmware author: not needed (separate branch).

## Milestones
M0 skeleton: `python -m ecls_remote` opens browser, empty dashboard, theme switch.
M1 transports + framing (TCP server, serial), terminal panel, link stats, compat adapter.
   Built 2026-10-19 (plus device simulator `python -m ecls_remote.sim` and tests/).
M2 descriptor: spec + STM32 paste-in DESC code + channel list in UI.
M3 auto dashboard: value tiles + live plots with setpoint overlay.
   Built 2026-10-19: uPlot (vendored), min/max decimation, device-clock timestamps, 10 min
   history replay, name-based target pairing (Setpoint/target/SP, t-prefix) and diagnostics
   split (PID terms, PWM, ADC) until the descriptor replaces these guesses.
M4 layout editing, saved per device.
M5 controls + safety (Arm, sliders/number boxes, modes, toggles, pending/ACK/NAK, command log) + STM32 side.
M6 gauges.  M7 recording + replay.  M8 polish, Mac+Windows pass, "add a device / widget" guide.
