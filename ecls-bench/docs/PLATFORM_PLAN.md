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

## Descriptor protocol: frozen as v1, see docs/DESCRIPTOR.md
Decided 2026-10-19 when freezing: SET takes decimals (firmware uses strtof); CH/SP records
may carry one optional display hint (gauge, tile, hidden, slider, number). Compat adapter and
`L,<text>` (framed printf) remain for devices without a descriptor.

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
1. Missing lab files: resolved 2026-10-19, full source pulled from origin/master. The command
   parser is in usart.c (not user_gen.c, which is LEDs/buttons): `[SetSweep]<f>`, `[SetEGCO2]<f>`,
   `[PID]<Kp> <Ki> <Kd>`, `[AutoSweep]` over USART3, plain-text replies. ECLS-Remote can send
   these today in raw mode.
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
   Built 2026-10-19: spec frozen (docs/DESCRIPTOR.md), PC assembly/verify/retry, sim
   --style ecls, read-only mode/switch buttons, units + tile bars, firmware/descriptor/ snippets
   compiled and checked against the PC by tests/test_firmware.py.
M3 auto dashboard: value tiles + live plots with setpoint overlay.
   Built 2026-10-19: uPlot (vendored), min/max decimation, device-clock timestamps, 10 min
   history replay, name-based target pairing (Setpoint/target/SP, t-prefix) and diagnostics
   split (PID terms, PWM, ADC) until the descriptor replaces these guesses.
M4 layout editing, saved per device.
   Built 2026-10-19: GridStack 10.3.1 (vendored). Every control/tile/plot/gauge is a widget;
   workspaces as tabs (auto: Main + Diagnostics); "Edit layout" mode (frozen otherwise): drag,
   resize, remove, add back, new/rename/delete workspace, reset. Saved in layouts/ keyed by
   descriptor name+CRC, profile, or link. Only user drags/resizes/edits are saved; one-column
   (narrow) positions are never saved and editing is off there.
M5 controls + safety (Arm, sliders/number boxes, modes, toggles, pending/ACK/NAK, command log) + STM32 side.
   Built 2026-10-19 (PC side): controls from the descriptor, or from a PC-side profile for
   firmware without one (ecls_remote/configs/ecls_wearable.json). Server enforces Arm (60 s), range,
   and confirmation of changes > 20% of range or from an unknown current value. "Confirmed"
   = device reported the value (descriptor ACK id=value, or the firmware's printf reply). Every attempt
   logged in the Commands tab and logs/commands-<date>.csv, incl. ones blocked before sending.
M6 gauges. Built 2026-10-19: dial (240 deg scale, needle, value as text) for CH with hint
   "gauge" and a real min/max, in a row under the plots; without a range it stays a plot.
M7 recording + replay. Built 2026-10-19: server-side recorder (recordings/<time name>/ with
   samples.csv long format, samples_wide.csv for Excel, events.csv = notes/commands/warnings,
   session.json = devices + layout). Notes during recording, drawn as N1.. markers on plots.
   Replay from the Recordings tab rebuilds the same screen, play/pause/speed/seek; all controls
   disabled during replay (regression test tests/js/controlpanel_replay.test.mjs).  M8 polish, Mac+Windows pass, "add a device / widget" guide.
