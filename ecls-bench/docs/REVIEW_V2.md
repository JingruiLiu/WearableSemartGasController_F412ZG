# ECLS-Remote v2.0 review checklist

A full pass over the platform, from installing it to recording a run. For each section: try
what it says, tick the boxes you checked, then write what should change under **Notes** (or
"fine"). Anything goes: looks, wording, what's missing, what's annoying, what's broken.

Mark each note with a priority if you can: **[must]** (blocks bench use), **[should]**, **[nice]**.
When done, tell Claude "read the v2 review". (The v1 review with your earlier notes is
`docs/UI_REVIEW.md`.)

The questions under each item are prompts only; skip any that don't help.

---

## 0. Setup for the review

From `ecls-bench/`, each in its own terminal:

```
.venv/bin/python -m ecls_remote
.venv/bin/python -m ecls_remote.sim --style lab --unframed --pty --rate 20
```

The second pretends to be the lab firmware on USB: open its `/dev/ttys…` port in **Links**.
On the Windows lab PC use `--serial COM11` with a com0com pair instead of `--pty`
(docs/USB_SETUP.md, section 7). Where it says "real board", use the Nucleo over USB.

**Reviewed on:** (date, Mac / Windows, simulator / real board)

---

## 1. Installing and starting

- [ ] **README** and **docs/USB_SETUP.md**: could a lab member follow them alone, start to finish?
- [ ] **Install** on a fresh PC (Python, venv, `pip install`). Any step that failed or confused?
- [ ] **Windows lab PC**: install, start, the COM port shows up, firewall prompt.
- [ ] **Start**: the browser opens by itself; **⏻** (top right) stops the program.

**Notes:**

I feel like I want to create almost like an app extension that I can just click and the stuff will just show up. 

## 2. Overall look and the header

- [ ] **First impression** of v2.0: calm or busy? Does it feel like one consistent tool?
- [ ] **Header**: version, device chip (receiving / quiet / offline), Server dot, Record,
  Controls locked, Help, theme, Quit.
- [ ] **Dark and light theme**: readable from a distance? Colours of plots in both themes.
- [ ] **Universal use**: would this work for a lab device other than the lab firmware? What's missing?

**Notes:**
It looks nice. It does look like one consistent tool. Let's remove the "the ECLS lab firmware" label from around the platform wherever possible, it should not be the original platform. If there's any way to make the dark/light mode transition feel a bit more smooth, then plaease do that. I feel like it should be a bit simpler to change the config from the platform itself. Like, changing the ranges of the plots/gauges and things. 

## 3. Connecting a device (drawer > Links)

- [ ] **USB serial**: pick the port, Connect, data appears. Disconnect.
- [ ] **One device at a time**: with one connected, try a second (another port, or the simulator
  over Wi-Fi). Is the "disconnect it first" message clear? Is this the right rule for now?
- [ ] **Unplug** the board (or stop the simulator): what stays on screen, and is it clear it's offline?
- [ ] **Forget** an offline link: everything of it leaves the screen.
- [ ] **Wi-Fi line** ("waiting for the ESP32 on port 3333"): clear enough, or in the way?
- [ ] **Link card stats** (records/s, lost, corrupt…): useful, or noise for USB?

**Notes:**
I don't like the interface for choosing the port. It looks like a google autofill thing and that's weird, it should align with the rest of the GUI. The disconnect button does not work properly as in when i click on it nothing happens until i click on it a lot. 

## 4. Channel panel

- [ ] **Channels** button opens and closes it; × closes it; it's remembered after a reload.
- [ ] **Sections** (Sweep flow, CO2, Blowers, Flow PID, Sweep PID, Controls): right grouping and order?
- [ ] **Search** (try "mmHg", "PID", "flow") and the filters **All / On this tab / Not shown**.
- [ ] **Rows**: colour, name, "target" mark, live value, blue edge for "on this tab". Easy to spot what you need?
- [ ] **Narrow window** (under ~1200 px): the panel floats over the screen. OK?

**Notes:**

The sections are fine, but since this is a universal device, we need to establish some sort of a universal communication protocol. In addition to the changes to the platform, lets work to establish some sort of a universal communication protocol for this platform. For example, one element of the communication protocol can include sections that we want to include. Also, the control channels are not assigned a color or whatever, and the square box next to them looks weird. Please change how that scheming is done.

## 5. Dashboard widgets

- [ ] **Default Main tab** from the setup file: the right things, the right sizes? What would you put there?
- [ ] **Control tab**: PID gains control, PID-term plots, tiles.
- [ ] **Plots**: lines, dashed target, legend values, hover readout, dots on samples when zoomed in,
  fps / points counter.
- [ ] **Value tiles**: number size at different tile sizes, target line, range bar, stale look ("– –").
- [ ] **Gauges**: scale, needle, value text, target mark; readable at the sizes you use?
- [ ] **Alignment**: do widgets line up on the grid? Any size that looks off?

**Notes:**

Why can control stuff be only shown on one screen? What if I want it on multiple screens? I feel like that needs to be changed. The dashed target vs solid lines looks nice, but when I try to adjust between dashed line and target it change when I click the other option in the drop down. When I'm creating the widgets, I should be able to just hover over a space and the suggested boundary area should pop up.

## 6. Changing how something is shown

- [ ] **Double-click** a widget: plot → tile → gauge. Nothing else moves. No message pops up.
- [ ] Double-click a **multi-line plot**: what happens to the other lines, and is that OK?
- [ ] **Colour**: click a colour square (plot title, tile, gauge, graph chip) and pick one.
  Is it easy to find? Are the 8 colours distinct enough? Are the default colours good?
- [ ] **Hide a line for now**: click its name in a plot's legend.

**Notes:**

It should be easier to add channels to a single plot, maybe have that as part of the settings? To hide a line, put the eye thing. The click its name is not good as its not intuitive.

## 7. Editing the layout (Edit layout)

- [ ] **Edit layout / Done**: obvious when you're editing? Is the toolbar hint helpful?
- [ ] **Click empty space** → suggested space (snapped to the grid) → click it → **Add here** popup:
  search, pick a channel or control. Is the suggested size right?
- [ ] **Room below** the widgets for adding: enough, too much?
- [ ] **Drag a channel** from the panel onto empty space, and onto a plot (same unit = green,
  other unit = amber with a reason).
- [ ] **Move** widgets; **resize from every side and corner**. Snapping feel.
- [ ] **⚙ settings**: style, title, lines (line / dashed target / remove), colours, remove widget.
- [ ] **×** removes a widget; **Undo / Redo** (Ctrl/⌘+Z); **Reset layout** goes back to the file's screen.
- [ ] **Tabs**: + Tab, rename (double-click), delete.

**Notes:**
I feel like the edit layout should only apply to just changing around sizes and deleting widgets. I feel like we should be able to access settings even not in the edit layout mode. The "remove widget" button should ask for confirmation. I feel like renaming tabs shouldnt pop up on a browser popup, but the rename feature should show up in the same style. 

## 8. Graph tabs

- [ ] **+ Graph** → the empty card → **Choose channels**.
- [ ] Add channels with **+** or by dragging; several units, each on its own axis (numbers in the
  line's colour, unit label). Readable with 3+ units?
- [ ] **Chips**: live value, axis side, **eye** (hide for now, its axis goes too), **×** (remove).
- [ ] **Rename** (double-click the tab) and **close** (×) a graph tab.
- [ ] Is a graph tab what you wanted for comparing quantities? What's missing (e.g. cursors,
  statistics, export)?

**Notes:**
When I hide, the graph should change so that the axis disappears and the rest of the graphs reprortions itself to match.

## 9. Time, zoom, pause

- [ ] **Clock time** on every axis. **Window** choices (5 s … 1 h).
- [ ] **Zoom in**: drag across a plot, **+**, Ctrl/⌘ + scroll, trackpad pinch.
- [ ] **Zoom out**: **−**, Ctrl/⌘ + scroll, banner **Zoom out**.
- [ ] **Move through time**: scroll / swipe over a plot, live and zoomed. Smooth enough?
- [ ] **Pause**, and the **one banner** at the top (paused / zoomed) with **Back to live**.
- [ ] All plots and graph tabs stay in step.

**Notes:**
When I zoom in enough, the plot disappears. I get that its because the plots are discrete, but maybe we should have a limit as to how much we zoom. The zoom needs to be less responsive. 

## 10. Controls

- [ ] **Controls locked** → unlock; locks again after a minute unused.
- [ ] **tEGCO2 / Manual sweep**: slider, number box, Set; "not reported" / "last sent"; the
  "confirmed" message (clears after 3 s); a refused value.
- [ ] **Big change** confirmation ("Confirm change by over 20%?"); **Sweep back to AUTO**; **Flow PID gains**.
- [ ] **Limits**: tEGCO2 20–60 and PID gains are placeholders until the firmware author confirms. Real values?
- [ ] Command markers on plots; the **Commands** tab; `logs/commands-<date>.csv`.

**Notes:**


## 11. Terminal

- [ ] Lines, colours (warnings amber, errors red, heartbeat), telemetry / heartbeat / auto-scroll switches, filter.
- [ ] **Sending** a raw command (`[SetEGCO2]40`), command history (↑/↓).

**Notes:**

Once again, we need to establish a protocol for the raw commands. The consensus that my lab group has reached is that the platform establishes a protocol and all lab devices conform to the protocol.


## 12. Recording, notes, replay

- [ ] **Record** without a name is refused; with a name, choose the folder (folder browser, Dropbox shortcut).
- [ ] While recording: timer, **+ Note** then click the moment on a plot, scroll back in time.
- [ ] **Files** in the recording folder: `samples.csv`, `samples_wide.csv` (Excel), `events.csv`,
  `session.json`. What's missing (e.g. a full raw terminal log)?
- [ ] **Replay**: play, speed, slider, notes list (click to jump), graph tabs in replay, controls disabled.

**Notes:**

Make sure for recordings that ALL values that are tracked by the protocol/device are logged. Make sure that ALL events are logged. Idk if the events and commands are recorded so please doubl3 check that.


## 13. Setup file (one file per device)

- [ ] **Links > Device config**: Automatic / by name / None.
- [ ] **Download**: the file includes your current screen (`screen`) and sections (`topic`).
- [ ] **Upload** it on another PC (or after Reset layout): same screen. A broken file is refused
  with a list of problems.
- [ ] Is editing the JSON by hand ever needed? Is docs/CONFIG.md enough to do it?

**Notes:**

Not tested


## 14. Help, small screens, robustness

- [ ] **?** Help: up to date with v2.0? Clear step by step?
- [ ] **Narrow window / laptop screen**: what breaks or gets cramped?
- [ ] **Reload the page** mid-run, **restart the server** mid-run: what comes back, what's lost?
- [ ] Leave it running a long time (an hour+): still smooth?

**Notes:**


## 15. On the real board

- [ ] the lab firmware over USB: start-up lines (press RESET), data every ~0.5–1 s, plots fill.
- [ ] Sensors on I2C2 (flow, SHT4x, CO2): values plausible (room air CO2 ≈ 0.04 %).
- [ ] A control round trip on the board (`[SetEGCO2]40` → "confirmed").
- [ ] A short real recording, opened in Excel.

**Notes:**
Not tested yet

---

## Known open points (not part of the review, for context)

- Wi-Fi (ESP32) link: written and host-tested, not yet run on the board (README, "Wi-Fi: what's left").
- Control limits for tEGCO2 and PID gains are placeholders until the firmware author confirms them.
- The newer SD-logging lab firmware stopped after `Blower M2 is set`; its source isn't on GitHub.
  The board currently runs the `master` build.
- Not yet tried with a real mouse: resizing from the top/left edges and drag-and-drop of channels.
- Windows simulation with com0com (`--serial COM11`) is untested on Windows.

## Anything else / overall priorities

Big-picture changes, and your top 3 things to fix first:

1.
2.
3.
