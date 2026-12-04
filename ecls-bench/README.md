# ECLS-Remote v2.4.3

A live dashboard for the ECLS bench (and other STM32 lab devices): plots, value tiles, gauges,
controls, alarms, a terminal, recording and replay, in a web browser. It runs on the lab PC.

**Today it works over USB** in two ways:
- **Protocol v2 firmware** (`firmware/ecls_wearable`, flashed on the bench board 2026-12-01): the
  device describes itself (names, units, ranges, sections, controls, actions), so the screen
  builds itself, every command is checked and confirmed by the device, and problems arrive as
  events and alarms. See [section 3](#3-use-it-with-the-board-over-usb).
- **Older printf firmware** as it is: its text output becomes plots and tiles, and a setup file
  supplies units, ranges and controls. See [section 4](#4-older-firmware-printf-only).

The Wi-Fi link (ESP32) is designed and tested on the PC, not yet on the board: see
[Wi-Fi: what's left](#wi-fi-whats-left).

Prototype for bench work only. Not a medical device.

---

## 1. Install (once per PC)

Needs Python 3.10 or newer ([python.org](https://www.python.org/downloads/); on Windows tick
"Add python.exe to PATH" in the installer). In a terminal, in this folder (`ecls-bench`):

**macOS**
```
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

**Windows** (PowerShell or cmd)
```
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
```

## 2. Start it

**Easiest:** double-click **`Start ECLS-Remote.command`** (macOS) or **`Start ECLS-Remote.bat`**
(Windows) in the `ecls-bench` folder. The first time it sets itself up (about a minute, needs
Python from step 1); after that it starts straight away. ECLS-Remote opens in its own window
(Chrome or Edge app window; otherwise a browser tab). Leave the small terminal window open
while you use it. Tip: make a shortcut to the launcher on your desktop or Dock.

In the window, Chrome/Edge also offer **Install ECLS-Remote** (address bar or ⋮ menu): it then
gets its own app icon. The launcher still has to be running for it to show data.

From a terminal instead: **macOS** `.venv/bin/python -m ecls_remote`, **Windows**
`.venv\Scripts\python -m ecls_remote`. Options: `--tab` (a normal browser tab), `--port 8751`
(if 8750 is taken), `--no-browser`, `--tcp-port 0` (no Wi-Fi listener). Starting it again while it
runs just opens the window. To stop: **⏻** (top right) or close the terminal window.

## 3. Use it with the board over USB

The board runs the **protocol v2 firmware** in `firmware/ecls_wearable` (the lab firmware with
SD logging removed and the ECLS-Remote protocol added; the original control code is unchanged;
every change is listed in [firmware/ecls_wearable/ECLS_REMOTE_CHANGES.md](firmware/ecls_wearable/ECLS_REMOTE_CHANGES.md)).

1. **Flash it** (once, or after changing the firmware): open `firmware/ecls_wearable` in
   STM32CubeIDE and press **Run**, or from a terminal with ST's flasher (part of CubeIDE):
   `STM32_Programmer_CLI -c port=SWD -w <built .elf> -v -rst`.
2. Connect the Nucleo's **ST-LINK USB** port to the PC and close anything else using that port
   (CubeIDE's serial console, PuTTY...): a port can only be open in one program at a time.
3. In ECLS-Remote, open the drawer at the bottom (arrow on the right) > **Links** > **USB serial**,
   pick the port (macOS `/dev/cu.usbmodem…`, Windows `COM3`, `COM4`…; baud **115200**) and **Connect**.
4. The screen **builds itself** from the device's description: sections in the Channels list
   (Sweep flow, CO2, Flow PID, Sweep PID), plots, tiles, a gauge, and the controls:
   **tEGCO2**, **Manual sweep**, **Sweep mode** (auto/manual) and **Sweep PID** (Kp, Ki, Kd, on the
   Control tab, filled with the gains the device reports). No setup file is needed.
5. **Changing a value:** press **Controls locked** (top right) to unlock (locks again after 60 s
   without use), set it, **Set**. *confirmed* means the device applied it and reported it back.
   The device checks every value against its limits; big changes, modes and actions ask first.
   Setting tEGCO2 also switches the sweep to auto; setting the manual sweep switches to manual
   (as the original firmware's commands did).
6. **Past the normal limits** (a range marked ⚑): ECLS-Remote asks **Override**; confirmed, it is
   sent as an override, logged and recorded. The device still refuses anything past its hard
   limits (tEGCO2 0–100 mmHg; Sweep PID Kp 0–100, Ki 0–0.1, Kd 0–100; manual sweep: no override).
   > ⚠️ The normal limits for tEGCO2 (20–60 mmHg) and the Sweep PID gains are **placeholders to
   > confirm with the firmware author**. Manual sweep 0.7–20 LPM comes from the firmware's `control.h`.
7. **Alarms** come as a red bar across the top (e.g. `NO_FLOW`: blower at ≥ 99 % but no sweep flow
   for 10 s). **Acknowledge** takes it off the bar; while the device still reports it, a red chip
   by the device name says so. Sensor read failures show as amber events in the Terminal.
8. **Terminal:** readable by default (names, units, ✓/✗ with reasons); **show raw** shows the
   protocol lines. Commands can be typed there (`GET`, `SET,TEGCO2,42`, `DO,SWEEPPID,0.1,0.000002,0`;
   Help > 7 lists them). Typed changes need the controls unlocked too.
9. **Check a board** against the protocol (close ECLS-Remote first):
   `.venv/bin/python -m ecls_remote.check --port /dev/cu.usbmodem1103` (Windows `--port COM4`).
   It only reads by default; `--write` adds refusal tests (bench only).

**Adding values** (a new measurement, a setting, an action, an alarm): one file,
`firmware/ecls_wearable/Core/Src/ecls_device.c`; step-by-step in
[firmware/ecls_wearable/ADDING_VALUES.md](firmware/ecls_wearable/ADDING_VALUES.md). The protocol
itself: [docs/PROTOCOL.md](docs/PROTOCOL.md); the C library: `firmware/ecls_link/`.

## 4. Older firmware (printf only)

Firmware that just prints text works too (full guide: [docs/USB_SETUP.md](docs/USB_SETUP.md)):
every `Label: number` it prints becomes a channel, warning/error lines show amber/red in the
Terminal. What it can't say about itself (names, units, ranges, which values share a plot, its
`[..]` commands as controls) comes from a **setup file** (device config, JSON):
`ecls_remote/configs/ecls_wearable.json` is picked automatically when the original lab firmware
is recognised. If a device isn't recognised, a blue banner offers to choose its setup file.
**Links > Device config**: **Download**, edit, **Upload…** (format: [docs/CONFIG.md](docs/CONFIG.md)).
Such firmware doesn't range-check its inputs, so the setup file's limits are the only guard.
Its commands can be typed with **raw** ticked: `[SetEGCO2]40`, `[SetSweep]4`, `[AutoSweep]`.

### Recording and replay

- **Record** (top right): a name, the folder (**Choose…** opens a folder browser), **Start recording**.
- **A recording keeps going until Stop:** closing or reloading the page doesn't stop it, nor does
  unplugging the device (a gap, then it continues). Data is written through to the disk every
  second, so a crash or power cut loses at most the last second; such a recording is finished the
  next time ECLS-Remote starts (marked *recovered*). While recording, the computer doesn't go to
  sleep by itself; closing a laptop's lid or a flat battery still stops it. You're warned when
  the disk is nearly full.
- **Backing up to Dropbox:** install the Dropbox desktop app and sign in, then choose a folder
  inside it (the folder browser shows a **Dropbox** shortcut). OneDrive and Google Drive work the same.
- **+ Note**, click the moment on any plot, type: N1, N2… markers; the **Notes** tab lists them.
  Control changes appear as blue markers.
- Each recording is a folder: `samples.csv` (every value), `samples_wide.csv` (one column per
  channel, one row per control cycle, for Excel), `events.csv` (notes, commands and outcomes, events, alarms, connects),
  `terminal.csv` (every line in and out, raw), `session.json`.
- **Recordings** tab > **Replay**: the same screen with play, speed and a time slider. Controls are
  off. **Edit layout** works in replay for viewing that recording only (never saved).

### Arranging the screen

- **Channels** (toolbar, left): every channel by section, with live values and a search box.
- **Double-click** any widget to change its style: plot → value tile → gauge.
- **Ranges** (plot y axis, gauge scale) are **Automatic** at first: they follow the last minute of
  values, steadily. **⚙ → Range → Manual** to type min and max (starts at the device's range).
- **Edit layout**: point at empty space for a suggested space, click it to add a channel or
  control; or drag channels from the list. Drag to move, edges to resize, × to remove, **⚙** for
  style, lines, target, range, colours and title. **Undo** / Ctrl+Z, **+ Tab**, **+ Graph** (any
  channels on one time plot, each unit on its own axis). **Done** saves it for this device.
- **Plots:** click one to select it (blue outline), then **scroll** on it to zoom the time scale and
  **drag** it, or the **scrollbar** under it, to move through time (that pauses on the past). Zooming
  changes the Window size; **Back to live** returns to the Window you had before scrolling back. Unselected
  plots leave the wheel alone, so the page scrolls normally. Click elsewhere or Esc to release.
  Dragging a selected plot up or down moves its scale and stays live; only a sideways drag moves
  in time (the first pixels decide which). Drag (or scroll) its y-axis numbers to stretch or shrink the scale, or use the scrollbar on its
  right; only that plot changes, **Auto Y** goes back. Every plot's title row shows each line's
  value (latest when live, the value at the right edge of the view when scrolled back).
- **Drawer:** drag its top edge to make the Terminal/Links area taller or shorter (it never gets
  smaller than its own controls). The terminal follows new lines only while **auto-scroll** is ticked.
- **One device at a time;** **Forget** an offline link in Links (also forgets its setup file).
- **Reset layout** goes back to the device's default screen.

### Without hardware

Simulators, in a second terminal:
```
.venv/bin/python -m ecls_remote.sim --style wearable                 # protocol v2 board, over "Wi-Fi"
.venv/bin/python -m ecls_remote.sim --style wearable --fault noflow  # ... with the NO_FLOW alarm now and then
.venv/bin/python -m ecls_remote.sim --style lab --unframed --pty     # the older printf firmware on a fake USB port (macOS)
.venv\Scripts\python -m ecls_remote.sim --style lab --unframed --serial COM11   # Windows, with a com0com pair
.venv/bin/python -m ecls_remote.check --sim wearable --write         # the protocol checker, on the simulator
```
The `wearable` simulator has exactly the table of `firmware/ecls_wearable` (a test checks it).
(`--pty` is macOS/Linux only; on Windows `--serial` uses one end of a virtual COM-port pair, see
[docs/USB_SETUP.md](docs/USB_SETUP.md#7-simulate-it-without-a-board).)

---

## Wi-Fi: what's left

- **Protocol v2 firmware over Wi-Fi:** not built yet. `ecls_link` only needs a different
  `ecls_port_write()` (to the ESP32 on USART6 in passthrough mode) and the ESP32 bring-up from
  `firmware/lab_link`; ECLS-Remote's Wi-Fi side (TCP port 3333) is ready.
- **Older firmware over Wi-Fi:** written and tested on the PC (simulated ESP32,
  `tests/test_lab_link.py`), not on the board: [docs/LAB_FIRMWARE_WIFI.md](docs/LAB_FIRMWARE_WIFI.md)
  (CubeMX: USART6 PG14/PG9 + PD4 `ESP_RST`; paste `firmware/lab_link/lab_link_snippets.c`; 7-point
  bench checklist).
- On Windows, allow ECLS-Remote through the firewall (private networks) for port 3333.
- The link carries ~10–20 lines/s at 115200 baud with blocking sends; faster needs DMA sending.

---

## Where things are

| Path | What |
|---|---|
| `ecls_remote/` | the app (Python server + browser page); `check.py` = protocol checker, `sim.py` = simulators |
| `ecls_remote/configs/` | built-in setup files for printf firmware; uploaded ones go in `configs/` |
| `ecls_remote/screens/` | built-in startup screens (one per device); ones saved from the page go in `screens/` |
| `firmware/ecls_wearable/` | **the board's firmware**: lab firmware + protocol v2 (CubeIDE project) |
| `firmware/ecls_link/` | the protocol v2 C library (copied into `ecls_wearable/Core`; a test keeps them identical) |
| `firmware/lab_link/` | Wi-Fi link snippets for the older printf firmware |
| `firmware/descriptor/`, `firmware/phase5/`, `firmware/tcp_ex1/` | earlier link and descriptor work |
| `firmware/lab_reference/` | the original lab firmware (read-only copy) |
| `docs/` | PROTOCOL.md (protocol v2), USB_SETUP.md, CONFIG.md (setup files), LINK.md, DESCRIPTOR.md (v1), LAB_FIRMWARE_WIFI.md, PLATFORM_PLAN.md, reviews |
| `tests/` | `.venv/bin/python -m unittest discover -s tests -t .` (the firmware tests need a C compiler) |
| `logs/`, `recordings/`, `layouts/`, `screens/`, `configs/`, `ecls-remote-settings.json`, `firmware/backups/` | created when used; not in git |

## Version history

- **2.4.3** (2026-12-03): clean `samples_wide.csv`.
  - A device that sends a descriptor: its printf text goes to the Terminal only. Before, the
    numbers in it were also read as extra lower-case channels (`flow_p`, `egco2`, …), copies of
    the real ones, each on its own row (about 7 rows per cycle).
  - The PC time for a device time is remembered for the last 16 device times, so a line with
    another time arriving in the middle of a cycle no longer splits the cycle into two rows.
  - `samples_wide.csv` leaves those printf copies out and joins a cycle split 1–2 ms apart.
  - Rebuild an older recording: `python -m ecls_remote.recorder <recording folder>`
    (rewrites `samples_wide.csv` only).
- **2.4.2** (2026-12-03): startup screen, free placement, tiles that scale.
  - **Startup screen**: the ECLS wearable opens with three tabs (*WSR#1 In-Vitro LabView*, *Control*,
    *Tab 3*) until something is arranged for it on the PC; Reset layout goes back to it. Built-in
    screens are in `ecls_remote/screens/`; Edit layout > Screen ▾ > *Make this the startup screen*
    saves one in `screens/` next to `logs/`.
  - Edit layout > **Screen ▾**: *Load screen file…* (undoable) and *Download screen file*, for the
    whole arrangement.
  - **Free placement**: a dropped widget stays where it lands on the grid; empty space can be left.
  - **Value tiles** fit their number and unit to the tile's width and height (they used to follow the
    height only, up to 64 px).
  - Firmware: the exhaust CO2 channel (`CO2`, vol%) is now labelled **EGCO2 (%)** (`ecls_device.c`;
    sim and setup file match). Rebuild and reflash to see it on the board.
- **2.4.1** (2026-12-03): one timestamp per control cycle, one look for every widget.
  - Firmware: `ecls_cycle_done()` (protocol library), called in `main.c` right after `Act_Blower()`,
    sends the cycle's values with one clock read on all of its `T` lines; ECLS-Remote gives lines with
    the same device time exactly the same time, so a cycle is one row in `samples_wide.csv`.
    ECLS-Remote re-synchronises if values look seconds late for seconds on end.
  - Dragging a plot is either sideways (time, pauses) or up/down (scale, stays live) again.
  - Every widget has the same header (colour + name, top left; the gauge's name moved up). Units on
    every value, on every plot's y axis and in its title row; control ranges show their unit and say
    "override up to …" instead of ⚑; PID gains show their ranges and use the same Set button.
  - Fixed: after switching tabs, the Main tab could show widgets from the Control tab (the automatic
    layout repeated widget ids across tabs; saved layouts are repaired). "Wi-Fi" spelled one way.
  - The simulator has the CO2 sensor humidity channel the firmware now sends.
- **2.4.0** (2026-12-03): plot navigation and screen fixes.
  - Plots: click one to select it; then scroll zooms the time scale and dragging moves it freely in
    time and up/down on its own scale. A timeline scrollbar under it and a vertical scrollbar on its
    right (for a plain mouse); drag the y axis to stretch or shrink the scale; **Auto Y** goes back.
    Unselected plots leave the wheel to the page. Zooming while scrolled back changes the Window,
    and **Back to live** restores it.
  - Every plot shows each line's value in its title row (the value at the right edge of the view
    when scrolled back).
  - Widget settings: Range is Automatic / Manual (Manual starts at the device's range); the
    Line/Target switch no longer adds duplicate lines, and layouts saved with that bug are repaired.
  - Value tiles: no bar. Double-clicking a widget no longer scrolls the screen back to the top.
  - Terminal: auto-scroll changes only when you scroll up or tick it; alarms without emoji. The
    drawer can be resized from its top edge and never covers the status bar.
  - Help: section 9 explains the link (line numbers, checksums, resends, heartbeat, Links counters).
  - Tests read the flow PID defaults from control.h.
- **2.3.0** (2026-12-01): universal device protocol v2, and the board's firmware ported to it.
  - Protocol v2 (docs/PROTOCOL.md): sections, actions (`DO`), events and alarms (`E`), hard limits
    with confirmed overrides (`,OVERRIDE`). C library `firmware/ecls_link/`; protocol checker
    `python -m ecls_remote.check`; simulator `--style wearable` (`--fault noflow`).
  - `firmware/ecls_wearable`: the latest lab firmware without SD logging, speaking protocol v2 on
    USB (its USART1 plot stream and `[..]` commands removed, control code unchanged, sensor-fault
    events, NO_FLOW alarm). Flashed and checked on the bench board. Guide for adding values:
    `firmware/ecls_wearable/ADDING_VALUES.md`.
  - Alarm bar with Acknowledge (acknowledged alarms move to a chip by the device name).
  - Override confirmation for values past the normal limits; action fields filled with the
    values the device reports.
  - Readable terminal (names, units, sentences; **show raw** for the protocol text); typed
    changes need the controls unlocked; Help > 7 lists terminal commands.
  - Ranges Automatic by default for plots, tiles and gauges (⚙ → Range: Device or Fixed).
  - Recordings: written through to disk every second, recovered after a crash, the computer kept
    awake while recording, low-disk warnings.
  - Edit layout in replay (that viewing only); the suggested space hides over widgets; full-width
    automatic screen; drag-zoom stops at the limit; a banner when a device isn't recognised.
  - Fixed: a Wi-Fi link with a remembered setup file was forgotten and recreated every 0.1 s;
    Forget now also forgets the link's setup file.
- **2.2.0** (2026-11-30): polish.
  - Tabs (+ Tab, + Graph, rename, delete) only in Edit layout; settings and colour popups have
    a close button, stay in place after a change, and the ⚙ sits on the widget's corner.
  - Clicking a locked control says "Controls must be unlocked to proceed" (fades after 3 s).
  - Graph tabs: "Choose channels" always shows the list; the list only offers what can be graphed.
  - Event labels on plots sit on tags beside their line, never across a dashed line.
  - Gauges: the target sits right under the reading.
  - Recording folder browser: one shortcut per Dropbox account (team Dropbox showed twice).
- **2.1.0** (2026-11-30): changes from the v2 review (docs/REVIEW_V2.md).
  - Double-click launchers (`Start ECLS-Remote.command` / `.bat`), own app window, installable app.
  - ⚙ settings any time: add a line, Line/Target buttons, fixed range for plots/tiles/gauges;
    eye in plot legends to hide a line; graph tabs redraw without hidden lines.
  - Edit layout: hover shows the suggested space; controls can be on several tabs; remove asks;
    rename tabs in place; no browser popups anywhere.
  - Port dropdown; Disconnect works on the first click; control icons in lists.
  - Zoom stops at 5 s and is gentler; smoother theme crossfade.
  - Recordings add `terminal.csv` (every line) and log every command sent.
  - Default setup renamed "ECLS wearable"; universal device protocol v2 drafted (docs/PROTOCOL.md).
- **2.0.0** (2026-11-29): display redesign and USB tested on the real board.
  - Channel panel (sections, search, live values); double-click a widget to change its style;
    add widgets by clicking empty space (snapped suggested space + "Add here" popup) or dragging
    channels; several lines per plot; resize from any side; widgets on a 40 px grid that keep
    their size.
  - Graph tabs: any channels on one time plot, each unit on its own axis, hide lines.
  - Clock time only; zoom −/+ and Ctrl/⌘ + scroll; scroll through time while zoomed; one
    paused/zoomed banner. Click a colour square to recolour; every channel gets a colour.
  - One setup file per device: device configs (docs/CONFIG.md) with channel `topic`s and the
    `screen`; Download includes your arranged screen.
  - One device at a time; **Forget** for offline links; recordings need a name.
  - Simulator `--serial PORT` (Windows, com0com); USB guide docs/USB_SETUP.md.

- **1.0.0** (2026-10-19): first version. USB serial and Wi-Fi (TCP) links with Phase 5 framing;
  compat adapter for printf firmware; device descriptor v1; live plots with targets, tiles,
  gauges; controls with Arm, range checks and confirmation; lab firmware profile; layout
  editing with workspaces; recording, notes and replay. Wi-Fi not yet tested on hardware.
