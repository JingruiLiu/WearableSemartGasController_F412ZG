# ECLS-Remote over USB: setup, use and simulation

How to watch, record and control the ECLS lab firmware from a PC over the Nucleo's USB cable.
Nothing in the lab firmware has to change: ECLS-Remote reads the lines it already prints and
sends the commands it already understands. You can also try everything without a board,
with the simulator ([section 7](#7-simulate-it-without-a-board)).

Works on Windows and macOS. Prototype for bench work only. Not a medical device.

---

## 1. What you need

- A **Nucleo-F412ZG** with the lab firmware (or the parts to flash it, section 3).
- A **USB cable** to the Nucleo's **ST-LINK** port (the micro-USB at the top, the one
  STM32CubeIDE uses).
- A PC with **Python 3.10 or newer**, and **git** (or download the code as a ZIP).
- Optional: the sensors (section 4).

## 2. Get the code and install (once per PC)

The PC software is on the **`dev_logger`** branch (the lab firmware is on `master`; they are kept apart).

```
git clone -b dev_logger git@github.com:JingruiLiu/WearableSemartGasController_F412ZG.git
cd WearableSemartGasController_F412ZG/ecls-bench
```
(No git? On GitHub, switch the branch to `dev_logger`, then **Code > Download ZIP**, unzip, and
open a terminal in its `ecls-bench` folder.)

Python: [python.org/downloads](https://www.python.org/downloads/). On Windows, tick **"Add
python.exe to PATH"** in the installer. Then, in the `ecls-bench` folder:

| | macOS | Windows (PowerShell or cmd) |
|---|---|---|
| Install | `python3 -m venv .venv`<br>`.venv/bin/pip install -r requirements.txt` | `python -m venv .venv`<br>`.venv\Scripts\pip install -r requirements.txt` |
| Start | `.venv/bin/python -m ecls_remote` | `.venv\Scripts\python -m ecls_remote` |

**Or just double-click** `Start ECLS-Remote.command` (macOS) / `Start ECLS-Remote.bat` (Windows)
in the `ecls-bench` folder: it does the install the first time and then starts it. A desktop
shortcut to it is the "app" to click.

ECLS-Remote opens in its own window (Chrome or Edge app mode; otherwise a browser tab at
`http://localhost:8750/`). Leave the terminal window open while you use it. To stop: the **⏻**
button (top right), or close the terminal window.

## 3. Flash the board

Any build of the lab firmware works as it is. Two ways:

**A. From the firmware project in STM32CubeIDE:** open the project, build, then **Run** (green arrow).

**B. A ready-made build, without building anything:** the repository's `master` branch has one
at `Debug/WSR_NUCLEO144-F412ZG.elf`. Flash it with **STM32CubeProgrammer** (free from ST): connect
via **ST-LINK**, open the file, **Download**. Or from a terminal:
```
STM32_Programmer_CLI -c port=SWD mode=UR -w WSR_NUCLEO144-F412ZG.elf -v -rst
```
(`STM32_Programmer_CLI` comes with STM32CubeProgrammer, in its `bin` folder; STM32CubeIDE also
has a copy inside its install folder.) To get the file without switching branches:
`git show origin/master:Debug/WSR_NUCLEO144-F412ZG.elf > lab.elf`

> **Known issue (2026-11-19):** a newer build of the lab firmware with SD-card logging (prints
> `SD_Report` at start-up) stops after `Blower M2 is set` when no SD card is inserted: no
> data follows. The build on `master` doesn't have this problem. Its source isn't on GitHub yet.

## 4. Connect the sensors (optional)

All three of the firmware's sensors share **one I2C bus, I2C2**, wired in parallel (same two wires for every
sensor; each answers to its own address):

| Sensor pin | Nucleo pin | Header |
|---|---|---|
| SCL | **PF1** | CN9 pin 19 (D69) |
| SDA | **PF0** | CN9 pin 21 (D68) |
| VDD | **3V3** | (use 3.3 V, not 5 V: the bus then runs at the STM32's own voltage) |
| GND | GND | |

| Sensor | Address | Start-up line when it answers |
|---|---|---|
| Flow, Sensirion SFM | 0x40 | `[SFM id: …]` |
| Temperature/humidity, SHT4x | 0x44 | `[SHT4 id: …]` |
| CO2, Sensirion STC31 / STC31-C | 0x29 | `Product Number: 0x0801030…` |

Check the CN9 pin numbers against the Nucleo-144 user manual (UM1974) before powering up. Unplug
USB while wiring. A sensor that doesn't answer prints errors ending in `: 1` at start-up (e.g.
`Error executing stc3x_self_test(): 1`): that means "no reply on I2C". Check power, swapped SDA/SCL,
and the address.

⚠️ In AUTO mode (the default) the lab firmware drives the **blowers** from the CO2 reading. For a
sensor-only test, leave the blowers disconnected or unpowered.

## 5. First connection

1. Plug in the ST-LINK USB. **Close anything else using that port** (STM32CubeIDE's serial
   console, PuTTY, screen…): a port can only be open in one program at a time.
2. Start ECLS-Remote (section 2). Open the drawer at the bottom (arrow, right), tab **Links**.
3. Under **USB serial**, pick the port, keep **115200**, press **Connect**:
   - macOS: `/dev/cu.usbmodem…`
   - Windows: `COM3`, `COM4`… (Device Manager > Ports: "STMicroelectronics STLink Virtual COM Port")
4. Press the black **RESET** button on the Nucleo. Its start-up lines only print once, at boot,
   so this lets you see them in the **Terminal** tab. With all sensors connected you should see:
   ```
   [SFM id: 1228a01]
   [SHT4 id: 333599720]
   Product Number: 0x08010304
   Set temperature to 4781
   Self Test: 0x0000 (OK = 0x0000)
   Blower M1 is set
   Blower M2 is set
   ===============================================================
   Exhaust CO2: 0.041 - Temperature: 23.9
   ...
   ```
   then a `=====` block about once per second. Within a second of the first data the screen
   builds itself: plots, tiles, a gauge and controls.

## 6. Using it

**The screen.** **Main** tab: Sweep flow with its setpoint (dashed), EGCO2 with its target, the
blower PWM gauge, Exhaust CO2, and the controls. **Control** tab: PID gains and PID terms.
**Flow & CO2**: a graph tab with sweep flow, EGCO2 and blower PWM on one plot, each on its own axis.
Names, units, sections and this default screen come from the device's setup file
`ecls_remote/configs/ecls_wearable.json` (see [CONFIG.md](CONFIG.md)).

- **Channels** (left of the tabs) lists everything the board sends, by section, with live
  values and a search box. Close it with ×.
- **Double-click** a widget to change its style: plot → value tile → gauge.
- **Edit layout**: click empty space (the channel list opens) and press + next to a channel: its
  widget goes where you clicked. Or drag a channel onto empty space, or onto a plot to add a
  line with the same unit. Drag widgets to move, their edges to resize, × to remove, ⚙ for
  style, lines, target, colours and title. **Done** saves it.
- **+ Graph** (in Edit layout) adds a graph tab: any channels on one plot, each unit on its own
  axis. Add lines with + in the channel list; the eye on a line's chip hides it for now, × takes it off.
- To hide a line on a dashboard plot for now, press the eye next to its name in the legend.
- Mouse wheel over a plot moves through time (also when zoomed); drag zooms in; − / + next to
  Window or Ctrl/⌘ + scroll zoom out and in. Click a colour square to change a colour.
- One device at a time: disconnect one (Links) before connecting another.
- Links > Device config > **Download** saves the device's whole setup, including your screen,
  in one file; **Upload…** it on the lab PC to get the same screen.

**Controls.** Press **Controls locked** to unlock (locks again after 60 s unused), set a value,
**Set**. A control says "confirmed" only when the lab firmware prints its reply
(`Target EGCO2 = 42.000 mmHg`). The lab firmware doesn't range-check its inputs: the limits in
`ecls_wearable.json` are the only guard. Sweep (0.7–20 LPM) comes from the original `control.h`; the tEGCO2
(20–60 mmHg) and PID gain limits are **placeholders until the firmware author confirms them**.

**Terminal.** Everything the board prints, live. Tick **raw** to type the firmware's commands directly:
`[SetEGCO2]40`, `[SetSweep]4`, `[PID]1.2 0.1 0`, `[AutoSweep]` (no lock, no range check).

**Recording.** **Record** (top right) > name > **Start recording**. Add notes with **+ Note**,
then click the moment on a plot. Each recording is a folder in `recordings/`:

| File | Contents |
|---|---|
| `samples.csv` | every value: time, link, channel, value (one row per value) |
| `samples_wide.csv` | the same, one column per channel, for Excel (written at Stop) |
| `events.csv` | warnings/errors from the board, every command sent (typed ones too) and its outcome, notes, connects |
| `terminal.csv` | every line in and out, exactly as in the Terminal |
| `session.json` | channels, units, device config and layout, for **Replay** |

Everything the board printed is in `terminal.csv`, start-up messages included. Every command is also logged in `logs/commands-<date>.csv`.

**Unplugged or finished with a board?** Its widgets stay (a loose cable doesn't wipe the
screen). To remove them: **Links** > the link's card > **Forget**.

## 7. Simulate it without a board

The simulator prints exactly what the lab firmware prints (the firmware's real `printf` lines) and answers
the firmware's commands, so the whole setup can be tried and demonstrated without hardware. Run it in a
**second terminal**, in the `ecls-bench` folder, while ECLS-Remote runs in the first.

**macOS / Linux:** the simulator makes its own fake USB port.
```
.venv/bin/python -m ecls_remote.sim --style lab --unframed --pty
```
It prints the port, e.g. `Serial port ready: /dev/ttys012`. In ECLS-Remote: **Links** > USB serial
> choose (or type) that port > **Connect**.

**Windows:** Windows has no fake ports of its own, so install a free virtual COM-port pair:
[com0com](https://sourceforge.net/projects/com0com/) (signed 2.2.2.0 build). Its setup creates a
pair such as `CNCA0 <-> CNCB0`; in "Setup for com0com" rename them to `COM10` and `COM11` (tick
"use Ports class"). Whatever goes into one comes out of the other, like two boards wired together.
```
.venv\Scripts\python -m ecls_remote.sim --style lab --unframed --serial COM11
```
In ECLS-Remote, connect to the other end, **COM10**, at 115200.

**Options:**

| Option | What it does |
|---|---|
| `--style lab` | The lab firmware output and commands |
| `--unframed` | plain text lines, exactly as over USB today |
| `--pty` / `--serial PORT` | be a USB serial port (macOS/Linux) / use this serial port (any OS) |
| `--rate 30` | lines per second (default 10) |

Leaving out `--pty`/`--serial` makes the simulator connect over the network instead, like the
future Wi-Fi link (no port to choose; it appears on the **Wi-Fi** card by itself).

Stop the simulator with Ctrl+C. Then **Forget** its link card if you don't want its widgets any more.

## 8. Troubleshooting

| What you see | Why, and what to do |
|---|---|
| Port missing from the list | Cable in the wrong USB port (use ST-LINK), or a charge-only cable. Windows: check Device Manager > Ports. Press the rescan button (↻) next to the list. |
| "cannot open … busy / access denied" | Another program has the port: close CubeIDE's console, PuTTY, a second ECLS-Remote. |
| Connected, but nothing in the Terminal | The board printed its start-up before you connected: press **RESET**. Or the firmware isn't running (flash it, section 3). |
| Garbled characters | Wrong speed: use 115200. |
| Start-up stops after `Blower M2 is set` | The SD-logging build without an SD card (section 3). Flash the `master` build, or insert a card. |
| Sensor errors ending in `: 1` | That sensor doesn't answer on I2C: wiring, power, address (section 4). |
| `Self Test: 0x…` not `0x0000` | The CO2 sensor's self-test flagged something. Look the bits up in the STC31 datasheet. |
| Controls say "not reported" | Normal: the lab firmware only prints a target when it's changed. After the first **Set** it shows the value. |
| Old or duplicate widgets | A link from earlier (another board, the simulator): **Links** > **Forget**. **Reset layout** returns to the automatic arrangement. |
| Page says "ECLS-Remote has stopped" | The ECLS-Remote terminal was closed: start it again (section 2). |
