# ECLS bench prototype: wireless link + lab data platform

Artificial lung (ECLS) bench prototype. An STM32 streams measurements and accepts
commands; the long-term goal is a universal, self-describing lab data platform
(Synex-like) usable for other lab devices too. Prototype only, not a clinical device.

## How I like to work
- I'm learning embedded C as I go. Explain *why*, not just *what*.
- For firmware: give **paste-in snippets** with where each goes (USER CODE section,
  line context) and a detailed explanation of each segment. Don't rewrite whole files
  unless I ask. Respect CubeMX `USER CODE BEGIN/END` markers.
- For the PC platform (Python/JS): you build each milestone, explain it, I test and review.
- Ask before big design changes; the descriptor protocol is hard to change later.
- In project files, don't name the lab firmware's author or use gendered pronouns for them: say
  "the lab firmware", "the original code", "the firmware author" (user request, 2026-12-01).

## Hardware
- Nucleo-F412ZG (STM32F412ZG). USART3 = ST-LINK virtual COM (debug, 115200).
  USART6 = ESP32 link: PG14 TX, PG9 RX (AF8), 115200 8N1, RX interrupt-driven.
- Adafruit ItsyBitsy ESP32 (ESP32-PICO-V3-02) running **ESP-AT v4.1.1.0, PICO-D4 build**:
  AT port on UART1, TX=GPIO22 (label MISO), RX=GPIO19 (label SCK). UART0/USB = log only.
- Wiring: PG14->SCK, PG9->MISO, PD4 (ESP_RST, open-drain, init High)->RST, GND->G,
  Nucleo 5V->BAT (never into 3V/USB pins).
- Mac dev machine; STM32CubeIDE (needed Rosetta after macOS update). Lab PC is Windows.

## Status
- Phases 1-4 DONE (see docs/LINK.md): AT bring-up, passthrough TCP client to PC:3333,
  non-blocking state machine, escape/SW reset/HW reset failure ladder. Code: firmware/tcp_ex1/main.c
- Phase 5 (framing: seq + ms + CRC-16/CCITT-FALSE, ACK/NAK, dedup, heartbeat) written and
  host-tested: firmware/phase5/phase5_snippets.c + pc/lung_logger.py. Integration into
  main.c and the 10 hardware tests in docs/LINK.md may still be pending: check with me.
- NEXT: lab data platform **ECLS-Remote**, see docs/PLATFORM_PLAN.md. Open questions resolved
  2026-10-19. Lab firmware should only gain the AT link (framed printf); the PC compat
  adapter handles its existing output.
- ECLS-Remote, committed on dev_logger: M0 skeleton, M1 links (TCP :3333 + USB serial, Phase 5
  framing, terminal, link stats, compat adapter), M3 Synex-like dashboard (tiles left, plots with
  target overlay, terminal/links in bottom drawer), M2 descriptor (docs/DESCRIPTOR.md, frozen v1;
  M2/M3 not yet user-tested), M5 controls + M6 gauges, M4 layout, M7 recording/replay.
  Released as v1.0.0 (tag ecls-remote-v1.0.0 on dev_logger, 2026-10-19), v2.0.0 on 2026-11-29 (display redesign), v2.1.0 on 2026-11-30 (v2 review changes), v2.2.0 on 2026-11-30 (polish), v2.3.0 on 2026-12-01 (protocol v2 + ported firmware), v2.4.0 on 2026-12-03 (plot navigation, settings/terminal/drawer fixes), v2.4.1 on 2026-12-03 (one timestamp per cycle, widget consistency), v2.4.2 on 2026-12-03 (startup screens, free placement, tile text fitting), v2.4.3 on 2026-12-03 (clean samples_wide); README.md = user guide
  (USB use + Wi-Fi to-do). UI review checklist: docs/UI_REVIEW.md (v1, filled in); v2.0 full-platform
  review: docs/REVIEW_V2.md (user fills it in, then says "read the v2 review"). Control "confirmed" messages clear after 3 s (user request); refusals stay.
  Lab firmware profile limits for tEGCO2 (20-60) and PID gains are PLACEHOLDERS to confirm with the firmware author; sweep
  0.7-20 is from the original control.h. Next: user's UI review (docs/UI_REVIEW.md), then M8 polish. Code: ecls_remote/
- Firmware: the repo copy firmware/tcp_ex1/main.c does NOT contain Phase 5 yet; the M2 snippets
  (firmware/descriptor/) build on Phase 5. Integrating both on the board is still to do, with me.
- The lab firmware + Wi-Fi (2026-10-19): firmware/lab_link/lab_link_snippets.c, guide
  docs/LAB_FIRMWARE_WIFI.md. Decided: paste into the firmware's main.c (USER CODE sections), keep the link
  alive by overriding the weak HAL_Delay, printf -> framed L records, Wi-Fi commands "[...]"
  injected into the firmware's usart.c parser, no descriptor. Host-tested (tests/test_lab_link.py), not on
  hardware yet. Duplicate fix: firmware keeps the last 4 replies, PING not cached, older seq ->
  NAK STALE (applied to phase5_snippets.c and the simulator too).
- Device configs (2026-10-29, not committed yet): JSON file on the PC instead of a descriptor in
  firmware (docs/CONFIG.md, ecls_remote/config.py). Replaced the old profiles/ dir: built-ins in
  ecls_remote/configs/ (ecls_wearable.json = default: channels/units/groups/gauge + the 4 controls, EGCO2
  mmHg calculated from Exhaust CO2 vol% x 7.6), uploads saved in configs/. Links > Device config:
  Automatic / by name (beats a descriptor) / None, Upload, Download, Delete (uploaded only; links
  fall back to the same-name built-in, else Automatic); choice remembered per link in settings. Simulator --style lab now prints the lab firmware's real printf lines.
- 2026-11-19 (not committed): first USB test on the real board works (link OK; the newer SD-logging lab
  firmware hung after "Blower M2 is set"; board reflashed with origin/master build, newer source not on
  GitHub). UI fixes: narrow plots drop legend/stats (container queries); compat ignores id/serial/version
  labels; kp/ki/kd hidden in the default config; "Forget" button for offline links (hub._forget, tcp gets a
  fresh session); default layout: no tile for a value already in a plot, Control tab plots only
  multi-line groups. tEGCO2 control stays on Main (user decision). Tests use make_app(data_dir=tmp).
- 2026-11-23 (not committed): display redesign (user decisions: Synex-style channel panel that
  closes; double-click ALWAYS cycles plot->tile->gauge, zoom-out moved to the "Zoomed" badge /
  Reset zoom; edit behind button; click empty space in edit mode opens the panel and places the
  next widget there; multiple graph tabs, time only (no X-Y), any units with one axis each, eye =
  temporary hide; ONE setup file per device: config gains channel "topic" + "screen"). Layout
  format v2 in static/js/layoutmodel.js (refs = channel ids, "n:id" for 2nd+ device; saved layout
  key for configs = "config:<name>", no checksum). Download merges the saved screen into the file;
  uploading a file with a screen deletes the saved one. Mockup artifact:
  https://claude.ai/artifact/HXRDx7Zi4vkb6yuopFC3B2. Checked in headless Chrome (puppeteer-core in
  scratchpad, sim over TCP).
- 2026-11-23 round 2 (user feedback): grid rows 40 px, layout/screen format v3 (config refuses
  other screen versions), fixed widget sizes (no size-to-content; double-click never moves others,
  gauge skipped under 4 rows), resize all sides; click empty space -> snapped suggested space
  (suggestSpot), click it -> "Add here" popup; edit mode adds empty rows below. Clock time only;
  zoom −/+ buttons + Ctrl/⌘/pinch wheel, pan while zoomed; one banner (paused/zoomed), no plot
  badges, no toasts on double-click. Colours: every channel one of 8 by device order, distinct
  within a plot, click any swatch to change. One device at a time (hub refuses 2nd link, notice
  msg; forgets offline leftovers; idle Wi-Fi listener = a line, not a card). Recording needs a name.
- 2026-11-30 v2 review round (docs/REVIEW_V2.md): config renamed "ECLS wearable" (ecls_wearable.json;
  user settings updated); theme crossfade (View Transitions); port picker = select + "Other port…";
  link cards rebuilt only on structural change (Disconnect needed many clicks); in-app dialogs only
  (confirmDialog/promptDialog, no browser prompt/confirm); controls on several tabs (ControlPanel
  widgets = Map<key, Set>); control icons in lists; ⚙ any time (hover), edit mode = arrange/add/remove;
  hover shows suggested space; Line/Target buttons; + Add a line; widget range (entry.range: plot y
  fixed, tile/gauge min/max); own plot legend with eye; graph hide = rebuilt from visible lines;
  zoom min span 5 s, gentle wheel, live steps accumulate; inline tab rename; remove widget asks;
  recordings add terminal.csv (every line) + "sent" events; launchers "Start ECLS-Remote.command/.bat",
  app window (Chrome/Edge --app, --tab for a tab), already-running -> just opens; PWA manifest + icons.
  Universal protocol: docs/PROTOCOL.md v2 DRAFT, decisions D1 always framed, D2 SEC record, D3 keep
  compat fallback, D4 add alarm level (+ E,clear). NOT BUILT YET: next = PC side (SEC/ACT/DO/E/alarm
  banner), C reference snippets, conformance checker, port the lab firmware.
- 2026-12-01 (not committed): PROTOCOL V2 BUILT (docs/PROTOCOL.md, decisions D1-D6). Not yet on hardware.
  PC: D,SEC (-> topic/order), D,ACT + DO (role field), hard limits + OVERRIDE (SP fields after hint,
  ACT param :hmin:hmax; PC asks "Override" confirm, sends ,OVERRIDE), "<act>_<param>" CH prefills
  action fields, E events + alarm bar w/ Acknowledge (session.alarms, hub ack_alarm), readable
  terminal (item["pretty"], "show raw" switch; terminal.csv stays raw), checker
  `python -m ecls_remote.check --port/--tcp/--sim/--exec [--write]`, sim --style wearable [--fault noflow]
  (same table as the firmware; a test enforces it). Tests: tests/test_protocol_v2.py,
  tests/test_ecls_link.py (compiles firmware ecls_device.c + ecls_link.c with tests/fw_host stand-ins,
  runs checker + Session, checks each command calls the original setter like the old command).
  C library: firmware/ecls_link/ (reference; copied into firmware/ecls_wearable/Core, a test checks
  the copies are identical).
  Firmware: firmware/ecls_wearable/ = the lab firmware's master 1f45f13 minus SD logging, + protocol v2 on USART3,
  the firmware's USART1 tools removed (option C), ecls_poll once per loop, the original control code unchanged (only
  "ECLS-Remote: report" lines in control.c/co2.c). All changes listed in
  firmware/ecls_wearable/ECLS_REMOTE_CHANGES.md (for the firmware author). Builds with CubeIDE's arm-none-eabi-gcc
  (63.6 KB); NOT flashed yet. User decisions: tEGCO2 SET also switches to auto; flow PID gains
  settable since 2026-12-01 (user asked: DO,FLOWPID -> PID_Flow_Init, limits Kp 0-500/Ki 0-1/Kd 0-1,
  hard 0-2000/0-10/0-10 = my placeholders; gain channels renamed FLOWPID_Kp/Ki/Kd; FLOW_E reported);
  overrides need a confirm; sanity hard limits
  (tEGCO2 0-100, gains Kp 0-100 / Ki 0-0.1 / Kd 0-100, manual sweep none) = my choice, user didn't
  answer that question. Placeholders for the firmware author: tEGCO2 20-60, sweep gain limits.
  Tell the firmware author: flow_I winds up when flow reads 0 without an error; Get_Flow(0) in main loop writes to
  address 0 and prints the unlabelled flow that glues onto the next line.
  FLASHED 2026-12-01 (STM32_Programmer_CLI from CubeIDE; backup of the old flash in
  firmware/backups/board-before-v2-2026-12-01.bin, not in git); checker on the board: CONFORMS (read-only
  checks). Board shows NO_FLOW alarm (PWM 1000, flow 0) = the bench flow problem.
- 2026-12-01 round after flashing (not committed): forget loop fixed (idle Wi-Fi session with a remembered
  setup file was forgotten+recreated every 0.1 s: _forget_leftovers only for links that ever connected;
  never-connected links show no controls/chips; Forget button also clears the remembered setup file);
  acknowledged alarms leave the bar (chip next to the device while still active); ranges Automatic by
  default for plots/tiles/gauges (entry.range absent=auto, "device", [lo,hi]=fixed; autoScale in
  layoutmodel.js, last 60 s, steady); hover suggestion hides over widgets; Edit layout in replay (this
  viewing only, never saved, Reset = recording's layout); recordings: fsync every second, session.json
  every 10 s, recover_unfinished() at start (marked recovered), keep_awake while recording (awake.py:
  caffeinate / SetThreadExecutionState), low-disk warnings; typed SET/DO/[..] need controls unlocked;
  Help section 7 = terminal commands.
- 2026-12-03 (released as v2.4.0; pulled d382a8c first: teammates added DO,FLOWPID + FLOW_E, in-vitro flow
  defaults 90/0.1/0.04, and committed firmware Debug/ build outputs): plots must be CLICKED (selected,
  blue outline) before the wheel zooms (live: windowMs changes smoothly, stays live; Window menu gets a
  custom entry) and left-drag pans in time (pauses); unselected plots leave the wheel to the page; no
  drag-to-zoom; Esc/click elsewhere deselects. Value tiles: no bar. Range settings: Automatic / Manual
  only (Manual starts at the device range; old "device" = manual with device range); no Range for tiles.
  Terminal: auto-scroll only changes by the user (scrolling up unticks; never re-ticks itself), view
  stays put when old rows are dropped. Drawer: drag the top edge to resize (height remembered,
  double-click = default). test_ecls_link reads flow PID defaults from control.h.
  Then: timeline scrollbar under a SELECTED plot (track = oldest sample..now, thumb = view; drag/click,
  for mouse users); zooming while paused changes windowMs around the pointer (no view.zoom), Back to live
  restores the window from before pausing (view.liveWindowMs; a Window menu pick while paused is kept);
  alarm lines in the terminal have no emoji ("ALARM CODE: text").
  Then: Line/Target toggle fixed (workspace.js replaceEntry: Object.assign kept the old target, so
  toggling added duplicate lines); normalize() repairs layouts saved with that bug. The tEGCO2 dashed
  target draws fine with a clean layout. Drawer: flex none + overflow hidden, open min 170 px, so the
  command row never covers the status bar. Plots: the title-row legend is on EVERY plot (also
  single-line; user rejected on-canvas value tags); without hover it shows the value at view.x1
  (narrow plots: swatch + value only). Per-plot y override (plot.yOver per scale, not saved): drag
  is direction-locked again in 2.4.1 (user: vertical scroll must not pause; freeform x+y was rejected),
  drag/wheel on a y axis
  (graph tab: that axis only), Shift+wheel, vertical scrollbar (right padding 16 px), Auto Y button /
  y-axis double-click resets. Workspace render() keeps the grid scroll position when re-rendering
  the same tab (double-click style change used to jump to the top). Help section 9 explains framing (seq, uptime ms, command numbers, ACK/NAK,
  2 s resends, applied-once/STALE, CRC, line types, heartbeat, terminal checkboxes, Links counters);
  its example CRCs are real (computed with protocol.crc16): keep them correct if edited. User asked that
  important details like this always go into the Help dialog.
- 2026-12-03 v2.4.1: ecls_cycle_done() in firmware/ecls_link (copied to ecls_wearable; main.c calls it
  after Act_Blower): one ms for all T lines of a cycle; ecls_poll stops timer telemetry once it is called.
  Session: same device ms -> same PC time (self.stamp); stale offset re-anchored after 5 s of > 3 s lag.
  UI rule: every widget header = swatch + name top-left (13px/600); every value with its unit; plot y axis
  labelled with the unit; legend values with units; no ⚑ (ranges say "override up to …"). autoLayout ids
  are unique across tabs (were repeated per tab -> wrong widgets after tab switch); normalize() renames
  duplicates. Teammate commit e395f8b added HUMI (sim updated to match). Debug/ build outputs in git are
  the teammates' and were NOT rebuilt for the main.c/library change: rebuild in STM32CubeIDE before flashing.
  Pushing over SSH works (key unlocked 2026-12-03).
- 2026-12-03 v2.4.3: samples_wide fix. Session._text drops compat.parse_text values from framed L lines
  once a descriptor exists and no profile (_text_values_wanted); _apply_descriptor purges source=="compat"
  channels. Session.stamps dict (STAMPS_KEPT=16) replaces the single stamp: same device ms -> same PC
  time even with other-ms records interleaved. recorder.write_wide skips printf duplicates (from
  session.json devices: descriptor and no profile -> compat channels) and merges rows <= MERGE_MS (2)
  apart with no overlapping columns. `python -m ecls_remote.recorder <folder>` rebuilds samples_wide.csv.
- 2026-12-03 v2.4.2: startup screens = layouts.ScreenStore: ecls_remote/screens/*.json (built-in) +
  <data>/screens/ (saved from the page, wins). File {device, match: desc|config|profile, name, layout};
  matched by the device NAME from the layout key (desc:NAME:CRC), so it survives firmware CRC changes.
  layout_get reply carries "startup"; screen_save message writes one and broadcasts "startup". Browser:
  Workspace.base() = normalize(startup) || defaults(); Reset layout -> base(). Edit layout > Screen ▾:
  Load screen file (accepts {layout}, a setup file's {screen}, or a bare layout; undoable), Download,
  Make startup. The built-in wearable screen was laid out from the user's screenshots (3 tabs); a test
  checks every id in it exists in the sim (and it matches ecls_device.c). GridStack float: true (user
  wants to leave empty space). Tiles: tiles.js fit() sizes .num (unit 0.42x, min 11px) to the tile's
  width and height via canvas measureText, on ResizeObserver and when the digit count changes; the old
  CSS clamp(…34cqh, 64px) is gone. Firmware label CO2 "Exhaust CO2" -> "EGCO2 (%)" (user's naming;
  co2.c's printf text is original code and unchanged).
- Run ECLS-Remote: `python -m venv .venv`, `.venv/bin/pip install -r requirements.txt`, `.venv/bin/python -m ecls_remote`
  No hardware: `.venv/bin/python -m ecls_remote.sim [--style ecls|lab] [--unframed] [--pty] [--loss 0.05]`
  Tests: `.venv/bin/python -m unittest discover -s tests -t .` (C tests need cc, JS tests need node)
- Protocol addition (M1): `L,<text>` = framed printf line. Lab firmware integration plan: route its
  printf through frame_send("L,...") once the AT link is added; its main loop blocks ~1.1 s
  (HAL_Delay), so the link state machine likely needs a timer/SysTick tick (discuss first).

## Reference
- firmware/lab_reference/: the lab's ECLS firmware (written by a lab teammate), source
  copied 2026-10-19 from origin/master (Core/Inc, Core/Src, STC_DEVICE, .ioc; build output and ST
  drivers left out). Read-only reference. Commands arrive on USART3 (ReceiveToIdle interrupt,
  parsed in usart.c Uart_ProcessCommand): `[SetSweep]<f>`, `[SetEGCO2]<f>`, `[PID]<Kp> <Ki> <Kd>`,
  `[AutoSweep]`; replies are printf text. Main loop still blocks (HAL_Delay(500)).
