# ECLS-Remote UI review checklist

Go through the screen part by part. For each item: look at it, try what it says, then write
what you'd change under **Notes** (or "fine"). Anything goes: colours, sizes, wording, order,
what's missing, what's annoying. When done, tell Claude "read the UI review".

The questions under each item are only prompts; ignore them if they don't help.

## 0. Setup (2 minutes)

Run each in its own terminal, from `ecls-bench/`:

```
.venv/bin/python -m ecls_remote
.venv/bin/python -m ecls_remote.sim --style ecls --rate 30
.venv/bin/python -m ecls_remote.sim --style lab --unframed --pty --rate 40
```

The second is a bench with a descriptor (like your Synex screen). The third pretends to be Rui's
firmware on USB: open its `/dev/ttys…` port in the drawer's **Links** tab to have both at once.

---

## 1. Overall look

- [ ] **First impression.** Does it feel like a tool you'd want at the bench? Busy or calm?
  Compared with Synex, what feels better or worse?
- [ ] **Dark and light theme** (moon/sun button, top right). Colours, contrast, readability from a distance.
- [ ] **Text size and density.** Too small, too big, too much white space, too cramped?

**Notes:**


## 2. Header bar (top)

- [ ] **Name and device** ("ECLS-Remote", "ECLS bench 0.3.0 (WiFi)").
- [ ] **Server connected** dot. Stop the server (Ctrl+C) and start it again to see it change.
- [ ] **Record** button (red dot) and its running timer while recording.
- [ ] **Locked / Armed 0:59** button. Colour, wording, is it obvious enough when armed?
- [ ] **Theme** button.

Should anything else live here (e.g. clock, link health)? Anything that shouldn't?

**Notes:**


## 3. Toolbar (under the header)

- [ ] **Workspace tabs** (Main, Diagnostics).
- [ ] **Window** (5 s ... 10 min) and **Time** (seconds since connect / clock time).
- [ ] **Pause** / Resume, and the zoom hint text.
- [ ] **Edit layout** button (and, in edit mode, Add widget / Reset layout / Done).

**Notes:**


## 4. Controls (left column)

Press **Arm** first.

- [ ] **Setpoint** (tEGCO2, tSweep): slider + number box + **Set**, the device value at the top
  right, the range line underneath. Try `Set` with a small change, and with a big one (40 -> 70).
- [ ] **Status line** under a control ("sending…", green "confirmed" that fades after 3 s,
  red refusals). Try a value outside the range (e.g. tSweep 50).
- [ ] **Big-change dialog** ("Change tEGCO2 from 40 mmHg to 70 mmHg?"). Wording, buttons.
- [ ] **Modes** (Blower #1/#2: idle / ready / run) and **switch** (MotorInit OFF/ON).
  Click to change. Should modes or switches ask for confirmation too?
- [ ] **Locked look**: press Arm again to lock. Is it clear the controls can't be used?
- [ ] **Two devices**: with the USB "Rui" device connected too, each control names its device.
  Rui's controls say "Limits not yet confirmed". Clear enough?
- [ ] **Actions** (Rui's device: "Sweep back to AUTO (PID)", "Flow PID gains" with Kp/Ki/Kd),
  on its Diagnostics workspace.

Synex has sliders with a spin box; is anything missing or different that you want?

**Notes:**


## 5. Value tiles (left column, under the controls)

- [ ] **Big value, unit, colour swatch** (the swatch matches the plot line).
- [ ] **"target 40 mmHg"** line and the **range bar** with the target mark.
- [ ] **Stale look**: stop a simulator; after 3 s the numbers grey out.
- [ ] Synex shows these as filled bars with the value inside. Prefer that style?

**Notes:**


## 6. Plots (middle)

- [ ] **Lines**: colours, thickness, the dashed **target** line.
- [ ] **Axes**: tick labels, units in the title, grid lines.
- [ ] **Hover**: move the mouse over a plot (crosshair + values in the title row).
- [ ] **Zoom**: drag across a plot; double-click to reset. **Pause** / Resume.
- [ ] **Diagnostics** workspace plots (sweep P/I).
- [ ] **Note markers** (dashed amber line, "N1"): see section 10.
- [ ] Synex shows FPS / point count on each plot. Want something like it?

**Notes:**


## 7. Gauges (under the plots)

- [ ] **Dial**: scale numbers, coloured arc, needle, value underneath, name.
- [ ] Size relative to the rest. Should gauges also show a target?

**Notes:**


## 8. Arranging the screen

Press **Edit layout**.

- [ ] **Edit mode look**: dashed outlines, the round x on each widget.
- [ ] **Drag** a widget somewhere else, **resize** one (bottom-right corner).
- [ ] **Remove** one (x), then bring it back with **Add widget**.
- [ ] **+ Workspace**, rename it (double-click the tab), delete it (x next to the tab).
- [ ] Press **Done**, reload the page: everything as you left it? Then **Reset layout**.

**Notes:**


## 9. Drawer (bottom: Terminal, Links, Commands, Recordings)

- [ ] **Open / close** (arrow on the right) and the one-line link summary next to the tabs.
- [ ] **Terminal**: line colours, the telemetry / heartbeat / auto-scroll switches, the
  link filter, the command box (and "raw"). Try `GET` and `SET,TSWEEP,3`.
- [ ] **Links**: the link cards (stats, descriptor, board id), USB serial connect.
- [ ] **Commands**: the list of every control change and its result.

**Notes:**


## 10. Recording and notes

- [ ] Press **Record**: the naming question, the red button with the timer.
- [ ] **Note box** (appears in the toolbar while recording): type a note, Enter.
  See the N1 marker on the plots.
- [ ] Press **Stop**. Look at the folder in `recordings/` (samples.csv, samples_wide.csv in
  Excel, events.csv, session.json). Anything you'd want in the files, or named differently?

**Notes:**


## 11. Replay

- [ ] **Recordings** tab: the list. Press **Replay**.
- [ ] **Replay bar**: Play / Pause, Speed, the slider, the time, "Back to live".
- [ ] During replay: values, gauges and controls show the recorded moment; controls disabled.
- [ ] Anything you'd expect (e.g. jump to a note, export a time range)?

**Notes:**


## 12. Messages and empty states

- [ ] **No device yet**: stop both simulators and reload ("Waiting for data").
- [ ] **Device offline**: stop a simulator while the page is open.
- [ ] Wording of warnings and errors in general (terminal, controls, dialogs).

**Notes:**


## 13. Small screens

- [ ] Make the browser window narrow (or open it on a phone on the same network, if allowed):
  everything stacks into one column, editing is off.

**Notes:**


## 14. Anything else

What's missing compared with Synex? What would you change first if you could only change one thing?

**Notes:**

