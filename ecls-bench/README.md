# ECLS-Remote v2.2.0

A live dashboard for the ECLS bench (and other STM32 lab devices): plots, value tiles, gauges,
controls, a terminal, recording and replay, in a web browser. It runs on the lab PC; nothing
is installed on the board beyond what it already does.

**Today it works over USB** with Rui's ECLS firmware exactly as it is: plug in the Nucleo,
pick the port, and its printf output becomes plots and tiles; its commands
(`[SetEGCO2]40`, ...) become controls. The Wi-Fi link (ESP32) is designed and tested on the PC,
but not yet on the board: see [Wi-Fi: what's left](#wi-fi-whats-left).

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

## 3. Use it with Rui's firmware over USB

Full step-by-step guide (flashing, sensor wiring, what you should see, simulating it on macOS and
Windows, troubleshooting): **[docs/USB_SETUP.md](docs/USB_SETUP.md)**. The short version:

1. Flash Rui's firmware as usual (no changes needed) and connect the Nucleo's **ST-LINK USB**
   port (the one CubeIDE uses) to the PC.
2. Close anything else using that port (CubeIDE's serial console, PuTTY, screen...): a port can
   only be open in one program at a time.
3. In ECLS-Remote, open the drawer at the bottom (arrow on the right) and go to **Links**.
   Under **USB serial**, pick the port and press **Connect** (baud **115200**):
   - macOS: `/dev/cu.usbmodem…`
   - Windows: `COM3`, `COM4`... (Device Manager > Ports shows "STMicroelectronics STLink Virtual COM Port")
4. Within a second the screen fills by itself:
   - **Plots and tiles** for every `Label: number` it prints (`[Plot][Current Flow: 1.23]`,
     `Gas: … - Temperature: …`, `[Blower M2 Sweep is 512]`, ...). Current Flow is drawn with
     Flow Setpoint as its dashed target. PID terms, PWM etc. go to the **Diagnostics** tab.
   - Warning/error lines (`[Sensor Warning: …]`, `CO2 Error: 3`) appear amber/red in the
     **Terminal**, never as plot data.
   - **Controls** for her commands (it recognises her firmware from its output):
     tEGCO2, Manual sweep, Sweep back to AUTO, Flow PID gains.
5. To change something: press **Controls locked** (top right) to unlock (they lock again after
   60 s without use), set the value, press **Set**. It says "confirmed" only when her firmware
   prints its reply (`Target EGCO2 = 42.000 mmHg`). Big changes, mode/switch changes, and changes
   while the current value is unknown ask first. Her firmware never reports its targets by
   itself, so a control shows "not reported" (or "last sent …") until it replies. Every attempt is listed in the **Commands** tab and in `logs/commands-<date>.csv`.

   > ⚠️ Her firmware doesn't range-check its inputs, so the limits in
   > `ecls_remote/configs/ecls_wearable.json` are the only guard. Sweep (0.7–20 LPM) comes from her
   > `control.h`; **tEGCO2 (20–60 mmHg) and the PID gain limits are placeholders: confirm them
   > with Rui** before relying on them. Those controls say "Limits not yet confirmed".

6. You can also type her commands directly in the **Terminal** tab (tick **raw**):
   `[SetEGCO2]40`, `[SetSweep]4`, `[PID]1.2 0.1 0`, `[AutoSweep]`. The terminal does not
   ask for Arm or check ranges: it is an engineering tool.

### Device configs (names, units, plots, controls without changing firmware)

What the screen shows for her firmware (names, units, ranges, which values share a plot, the
gauge, the controls) comes from a **device config**, a JSON file on the PC. The default is
`ecls_remote/configs/ecls_wearable.json` and is picked automatically when her output is recognised.
To change it: **Links > Device config**, **Download**, edit, **Upload…**. A file with mistakes
is refused with a list of what to fix. The same works for any other device. Format:
[docs/CONFIG.md](docs/CONFIG.md).

### Recording and replay

- **Record** (top right) opens a small panel: a name, and the folder to save in (**Choose…** opens
  a folder browser: click through folders, **+ New folder**, **Use this folder**). **Start recording**.
- **Backing up to Dropbox:** install the Dropbox desktop app and sign in; it creates a Dropbox
  folder on the PC and uploads whatever is put in it. Choose a folder inside it as the recordings
  folder (the folder browser shows a **Dropbox** shortcut once the app is installed). ECLS-Remote
  needs no Dropbox account or login itself. OneDrive and Google Drive work the same way.
- While recording, press **+ Note** and click the moment on any plot, then type. Notes show as
  N1, N2… markers; the **Notes** tab lists them with their times (click one to jump there).
  Control changes appear as blue markers on the plots they concern.
- Each recording is a folder: `samples.csv` (every value of every channel, shown or not),
  `samples_wide.csv` (one column per channel, for Excel), `events.csv` (notes, every command
  sent, typed ones too, and its outcome, warnings, errors, connects), `terminal.csv` (every line
  in and out), `session.json`.
- Scroll with the mouse wheel over a plot to look back in time while it keeps recording;
  **Back to live** returns.
- **Recordings** tab (drawer) > **Replay** shows it again on the same screen, with play, speed
  and a time slider. Controls are disabled during replay.

### Arranging the screen

- **Channels** (toolbar, left) opens a list of every channel by section (from the setup file's
  `topic`s), with live values, a search box and a mark on what's on the current tab.
- **Double-click** any widget to change its style: plot → value tile → gauge.
- **Edit layout**: click empty space (the channel list opens; the next widget goes there) and
  press + next to a channel, or drag a channel onto empty space or onto a plot (another line,
  same unit). Drag to move, drag edges to resize, × to remove, **⚙** for style, lines, target,
  colours and title. **Undo** / Ctrl+Z. **+ Tab** adds a dashboard tab. **Done** freezes it again.
- **+ Graph** (in Edit layout) adds a graph tab: any channels on one plot against time, each
  unit on its own axis. Lines can be added any time (+ in the channel list); the eye on a line
  hides it for now, × takes it off. On dashboard plots, the eye in the legend hides a line.
- Widgets snap to a grid (12 columns, 40 px rows) and keep their size: changing a widget's style
  never moves the others. Resize from any edge or corner. Click a colour square to recolour.
- **Zoom:** drag across a plot, − / + next to Window, or Ctrl/⌘ + scroll; scroll moves through
  time, also zoomed. One banner at the top says when the view is paused or zoomed. Time is
  always clock time.
- **One device at a time:** while one is connected, another is refused (disconnect it first);
  connecting a new one forgets the old one's widgets.
- Saved for that device in `layouts/`. **Reset layout** goes back to the setup file's `screen`
  (or the automatic one). **Download** in Links > Device config writes your screen into the file.

### Without hardware

Simulators, in a second terminal:
```
.venv/bin/python -m ecls_remote.sim --style ecls              # bench with a descriptor, over "Wi-Fi"
.venv/bin/python -m ecls_remote.sim --style lab --unframed --pty   # Rui's firmware on a fake USB port (macOS)
.venv\Scripts\python -m ecls_remote.sim --style lab --unframed --serial COM11   # Windows, with a com0com pair
```
(`--pty` is macOS/Linux only; on Windows `--serial` uses one end of a virtual COM-port pair, see
[docs/USB_SETUP.md](docs/USB_SETUP.md#7-simulate-it-without-a-board).)

---

## Wi-Fi: what's left

The ESP32 Wi-Fi link is written and tested on the PC (against a simulated ESP32 and a copy of
Rui's main loop, `tests/test_rui_link.py`), but has **not run on the board yet**. Steps, in order:

1. **Add the link to Rui's firmware**, following [docs/RUI_INTEGRATION.md](docs/RUI_INTEGRATION.md):
   - CubeMX: enable USART6 (PG14 TX / PG9 RX, 115200, global interrupt) and PD4 as `ESP_RST`
     (output, open drain, high), the same as `firmware/tcp_ex1`.
   - Paste the segments from `firmware/rui_link/rui_link_snippets.c` into her `main.c` and
     `usart.c` (marked USER CODE sections; her own code changes in 4 small places).
   - Put the Wi-Fi name, password and the PC's address (shown in ECLS-Remote's footer as
     `PC_HOST = …`) in segment R-C.
2. **Run the 7-point bench checklist** at the end of RUI_INTEGRATION.md: link comes up, plots
   appear on the **Wi-Fi** card, `[SetEGCO2]42` round trip, heartbeat recovery when ECLS-Remote
   is closed, hotspot off/on, Nucleo reset.
3. **On Windows**, allow ECLS-Remote through the firewall the first time (private networks),
   or the ESP32 can't connect to port 3333.
4. **Confirm the control limits with Rui** (tEGCO2, PID gains) in `ecls_remote/configs/ecls_wearable.json`.
5. **Check the data rate** you actually need. The link carries ~10–20 lines/s comfortably at
   115200 baud with blocking UART sends; faster needs interrupt/DMA sending (and possibly a
   binary mode).

Optional after that:
- **Descriptor for Rui's firmware** (docs/DESCRIPTOR.md), only if the description should
  travel with the firmware; the device config already gives units, ranges and gauges.
  `firmware/descriptor/descriptor_snippets.c` shows how.
- **Phase 5 + descriptor on `firmware/tcp_ex1`**: the repo copy of `main.c` doesn't contain
  Phase 5 yet (`firmware/phase5/phase5_snippets.c`).

---

## Where things are

| Path | What |
|---|---|
| `ecls_remote/` | the app (Python server + browser page) |
| `ecls_remote/configs/` | built-in device configs (Rui's firmware); uploaded ones go in `configs/` |
| `firmware/rui_link/` | Wi-Fi link snippets for Rui's firmware |
| `firmware/descriptor/` | descriptor snippets (self-describing firmware) |
| `firmware/phase5/`, `firmware/tcp_ex1/` | the ESP32 link work (Phases 1–5) |
| `firmware/lab_reference/` | Rui's firmware (copy of origin/master, read-only) |
| `docs/` | USB_SETUP.md (USB guide + simulation), LINK.md (link), DESCRIPTOR.md (protocol), CONFIG.md (device configs), RUI_INTEGRATION.md, PLATFORM_PLAN.md, UI_REVIEW.md |
| `tests/` | `.venv/bin/python -m unittest discover -s tests -t .` |
| `logs/`, `recordings/`, `layouts/`, `configs/`, `ecls-remote-settings.json` | created when used; not in git |

## Version history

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
  gauges; controls with Arm, range checks and confirmation; Rui firmware profile; layout
  editing with workspaces; recording, notes and replay. Wi-Fi not yet tested on hardware.
