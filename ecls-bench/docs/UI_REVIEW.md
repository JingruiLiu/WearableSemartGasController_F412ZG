# ECLS-Remote UI review checklist

Go through the screen part by part. For each item: look at it, try what it says, then write
what you'd change under **Notes** (or "fine"). Anything goes: colours, sizes, wording, order,
what's missing, what's annoying. When done, tell Claude "read the UI review".

The questions under each item are only prompts; ignore them if they don't help.

## Changes made from this review (2026-10-20)

Re-check each with the setup below; write new notes under the sections as before.

- **1 Overall:** theme switch fades smoothly; **?** Help with step-by-step instructions for any
  device (USB/Wi-Fi, making firmware show up, controls, plots, layout, recording); one type
  family (IBM Plex) everywhere, numbers in tabular figures.
- **2 Header:** "ECLS-Remote v1.0.0" instead of the device; a chip per device that says
  *receiving* / *connected, no data* / *offline* (the green dot you saw was the server, now
  labelled "Server"); **⏻ Quit** stops the program; **Controls locked / unlocked**; Record opens a
  panel that doesn't freeze the page, with name + folder (**Choose…** = a folder browser in the
  page, with shortcuts incl. Dropbox/OneDrive once their app is installed); Pause shows "Paused at …" on every plot.
- **3 Toolbar:** "Diagnostics" renamed **Control**; mouse wheel / trackpad over a plot scrolls
  back in time (also while recording), **Back to live** returns; control changes appear as blue
  markers on the plots they concern; **Undo / Redo** (Ctrl+Z, Ctrl+Shift+Z) in edit mode;
  **Add widget** can add a second copy of anything.
- **4 Controls:** dialog says "Confirm change by over 20%?"; modes and switches ask too; a
  setpoint the device never reports shows "not reported" / "last sent …"; controls more compact;
  scrollbars always visible; default layout fits the window (gauges visible without scrolling).
- **5 Tiles:** bar in the line's colour; stale shows "– –" and "no new data"; a channel shown as
  a gauge no longer also gets a tile by default (add one with Add widget).
- **6 Plots:** colour per line (⚙ in edit mode); dots on the real samples when zoomed in, hover
  dot snaps to samples; fps and point count on each plot.
- **7 Gauges:** any size/shape; target shown on the scale and under the value; ⚙ to switch to
  tile/plot and change colour.
- **8 Arranging:** dropdown arrows moved in from the edge.
- **9 Drawer:** heartbeat lines red.
- **10 Notes:** **+ Note**, then click the moment on a plot, then type; **Notes** tab.
- **11 Replay:** Notes tab lists the recording's notes with times; click to jump.

## 0. Setup (2 minutes)

Run each in its own terminal, from `ecls-bench/`:

```
.venv/bin/python -m ecls_remote
.venv/bin/python -m ecls_remote.sim --style ecls --rate 30
.venv/bin/python -m ecls_remote.sim --style lab --unframed --pty --rate 40
```

The second is a bench with a descriptor (like your Synex screen). The third pretends to be the original
firmware on USB: open its `/dev/ttys…` port in the drawer's **Links** tab to have both at once.

---

## 1. Overall look

- [ ] **First impression.** Does it feel like a tool you'd want at the bench? Busy or calm?
  Compared with Synex, what feels better or worse?
- [ ] **Dark and light theme** (moon/sun button, top right). Colours, contrast, readability from a distance.
- [ ] **Text size and density.** Too small, too big, too much white space, too cramped?

**Notes:**
Dark and light theme overall seems nice. I do want the animation for the button to be a bit more fluid. It doesn't feel too busy, but it could be more calm. This is better than Synex. I just want to make sure that this could be applied for a universal application and NOT JUST the wearable device that the lab firmware encodes for. We would need clear directions on this platform. Maybe we could include a help page or button of some sort with step-by-step instructions? Text size and density is not bad - I like it. 

## 2. Header bar (top)

- [ ] **Name and device** ("ECLS-Remote", "ECLS bench 0.3.0 (WiFi)").
- [ ] **Server connected** dot. Stop the server (Ctrl+C) and start it again to see it change.
- [ ] **Record** button (red dot) and its running timer while recording.
- [ ] **Locked / Armed 0:59** button. Colour, wording, is it obvious enough when armed?
- [ ] **Theme** button.

Should anything else live here (e.g. clock, link health)? Anything that shouldn't?

**Notes:**

Make the "ECLS bench 0.3.0 (Wifi)" instead indicate what version of the software we are running at. Can there be a way to close the server directly from the webpage itself? When I click record, a popup shows up, but the screen behind freezes. I don't like that. Also, the recording should be saved somewhere, and we should be able to choose that from the UI itself. Maybe if there's a way to connect it to Dropbox as well? Just a potential, the main priority would be just file explorer. I like the arm feature. Could we have the help/info/instructions button too like I mentioned earlier? If I pause, then the graph should indicate that there was a pause. Name "Lock" to "Controls Lock" The server connection actually didn't work - when it wasn't connected (as in I ctrl+c the ecls_remote.sim) it still showed up as green

## 3. Toolbar (under the header)

- [ ] **Workspace tabs** (Main, Diagnostics).
- [ ] **Window** (5 s ... 10 min) and **Time** (seconds since connect / clock time).
- [ ] **Pause** / Resume, and the zoom hint text.
- [ ] **Edit layout** button (and, in edit mode, Add widget / Reset layout / Done).

**Notes:**

Change diagnostics to control. Window is okay. Take a look at the resume note I mentioned earlier. What if I want to scroll back in the recording as we are doing the recording? That should be available as well. If I make a command, then the graph should indicate what command was just done in some way. I feel like if I edit the layout, I should be able to undo or reset (either through a button or through Ctrl+Z). I can't add another workspace cuz all the widgets are used up, i should be able to duplicate widgets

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
- [ ] **Two devices**: with the USB lab device connected too, each control names its device.
  The original controls say "Limits not yet confirmed". Clear enough?
- [ ] **Actions** (the lab device: "Sweep back to AUTO (PID)", "Flow PID gains" with Kp/Ki/Kd),
  on its Diagnostics workspace.

Synex has sliders with a spin box; is anything missing or different that you want?

**Notes:**

Change this message "That is a big step (more than 20% of its range)." to just "Confirm change by over 20%?" The values for tEGCO2 and similar control values should show up somewhereif that's possible. Modes or switches should ask for confirmation. Make the scroll bar in this area visible. The default visualization should be a bit more compact, as in it should fit compactly into a rectangle, and we shouldn't have to scroll to get to the gauges. 

## 5. Value tiles (left column, under the controls)

- [ ] **Big value, unit, colour swatch** (the swatch matches the plot line).
- [ ] **"target 40 mmHg"** line and the **range bar** with the target mark.
- [ ] **Stale look**: stop a simulator; after 3 s the numbers grey out.
- [ ] Synex shows these as filled bars with the value inside. Prefer that style?

**Notes:**
Well the color swatch matches the plot line, but the actual bars don't match the plot line color. For the stale look, there should be a more clear indication that there is a stale connection or whatever, like maybe dashes for the numbers instead. Maybe we should be able to change whether we have the value tiles of the gauges for something? And while we should be able to create duplicate value tiles, the default has two flow rate and QWE things, for each there's a gauge and a value tile. Maybe just start out with one and have the ability to change the tile or add another tile. 

## 6. Plots (middle)

- [ ] **Lines**: colours, thickness, the dashed **target** line.
- [ ] **Axes**: tick labels, units in the title, grid lines.
- [ ] **Hover**: move the mouse over a plot (crosshair + values in the title row).
- [ ] **Zoom**: drag across a plot; double-click to reset. **Pause** / Resume.
- [ ] **Diagnostics** workspace plots (sweep P/I).
- [ ] **Note markers** (dashed amber line, "N1"): see section 10.
- [ ] Synex shows FPS / point count on each plot. Want something like it?

**Notes:**
Lines, colors, thickness are good. Add an option to choose the color! The aces are fine. When I zoom in onto a plot, and I'm moving across the plot, the mouse should sort of stick onto the plot points so it shows that the data isn;'t continuous, in a sense. Check earlier notes for the zoom feature. Yes, show the FPS and point count on each plot/

## 7. Gauges (under the plots)

- [ ] **Dial**: scale numbers, coloured arc, needle, value underneath, name.
- [ ] Size relative to the rest. Should gauges also show a target?

**Notes:**
It is nice, but when editing gaugues the size shouldn't only be square. Gauges should show target when necessary. I feel like I should be able to switch between gauges and the other display type. I feel like I should be able to change the color as well.

## 8. Arranging the screen

Press **Edit layout**.

- [ ] **Edit mode look**: dashed outlines, the round x on each widget.
- [ ] **Drag** a widget somewhere else, **resize** one (bottom-right corner).
- [ ] **Remove** one (x), then bring it back with **Add widget**.
- [ ] **+ Workspace**, rename it (double-click the tab), delete it (x next to the tab).
- [ ] Press **Done**, reload the page: everything as you left it? Then **Reset layout**.

**Notes:**
The arrow in the dropdown for Window and Time is placed too far to the right in the box, it is too close to the edge. Reset stuff and reload page works fine.

## 9. Drawer (bottom: Terminal, Links, Commands, Recordings)

- [ ] **Open / close** (arrow on the right) and the one-line link summary next to the tabs.
- [ ] **Terminal**: line colours, the telemetry / heartbeat / auto-scroll switches, the
  link filter, the command box (and "raw"). Try `GET` and `SET,TSWEEP,3`.
- [ ] **Links**: the link cards (stats, descriptor, board id), USB serial connect.
- [ ] **Commands**: the list of every control change and its result.

**Notes:**
I'd say that heartbeat should be red instead of blue. take a look at previous notes for recordings

## 10. Recording and notes

- [ ] Press **Record**: the naming question, the red button with the timer.
- [ ] **Note box** (appears in the toolbar while recording): type a note, Enter.
  See the N1 marker on the plots.
- [ ] Press **Stop**. Look at the folder in `recordings/` (samples.csv, samples_wide.csv in
  Excel, events.csv, session.json). Anything you'd want in the files, or named differently?

**Notes:**
I feel like the note thingneeds to be more explicit. maybe we can use the mouse to choose a time and then take the note? I feel like its not very clear, and we can't really place accurate notes.Check earlier notes about recordings

## 11. Replay

- [ ] **Recordings** tab: the list. Press **Replay**.
- [ ] **Replay bar**: Play / Pause, Speed, the slider, the time, "Back to live".
- [ ] During replay: values, gauges and controls show the recorded moment; controls disabled.
- [ ] Anything you'd expect (e.g. jump to a note, export a time range)?

**Notes:**
I feel like i'd want the ability to see notes on the side with their specific timestamps and jump to them. 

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
Make sure fonts are consistent - it shouldn't look "too AI" if that makes sense.
