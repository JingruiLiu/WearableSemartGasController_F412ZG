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
  Released as v1.0.0 (tag ecls-remote-v1.0.0 on dev_logger, 2026-10-19), v2.0.0 on 2026-11-29 (display redesign), v2.1.0 on 2026-11-30 (v2 review changes), v2.2.0 on 2026-11-30 (polish); README.md = user guide
  (USB use + Wi-Fi to-do). UI review checklist: docs/UI_REVIEW.md (v1, filled in); v2.0 full-platform
  review: docs/REVIEW_V2.md (user fills it in, then says "read the v2 review"). Control "confirmed" messages clear after 3 s (user request); refusals stay.
  Rui profile limits for tEGCO2 (20-60) and PID gains are PLACEHOLDERS to confirm with Rui; sweep
  0.7-20 is from her control.h. Next: user's UI review (docs/UI_REVIEW.md), then M8 polish. Code: ecls_remote/
- Firmware: the repo copy firmware/tcp_ex1/main.c does NOT contain Phase 5 yet; the M2 snippets
  (firmware/descriptor/) build on Phase 5. Integrating both on the board is still to do, with me.
- Rui's firmware + Wi-Fi (2026-10-19): firmware/rui_link/rui_link_snippets.c, guide
  docs/RUI_INTEGRATION.md. Decided: paste into her main.c (USER CODE sections), keep the link
  alive by overriding the weak HAL_Delay, printf -> framed L records, Wi-Fi commands "[...]"
  injected into her usart.c parser, no descriptor. Host-tested (tests/test_rui_link.py), not on
  hardware yet. Duplicate fix: firmware keeps the last 4 replies, PING not cached, older seq ->
  NAK STALE (applied to phase5_snippets.c and the simulator too).
- Device configs (2026-10-29, not committed yet): JSON file on the PC instead of a descriptor in
  firmware (docs/CONFIG.md, ecls_remote/config.py). Replaced the old profiles/ dir: built-ins in
  ecls_remote/configs/ (rui_ecls.json = default: channels/units/groups/gauge + the 4 controls, EGCO2
  mmHg calculated from Exhaust CO2 vol% x 7.6), uploads saved in configs/. Links > Device config:
  Automatic / by name (beats a descriptor) / None, Upload, Download, Delete (uploaded only; links
  fall back to the same-name built-in, else Automatic); choice remembered per link in settings. Simulator --style lab now prints Rui's real printf lines.
- 2026-11-19 (not committed): first USB test on the real board works (link OK; Rui's newer SD-logging
  firmware hung after "Blower M2 is set"; board reflashed with origin/master build, newer source not on
  GitHub). UI fixes: narrow plots drop legend/stats (container queries); compat ignores id/serial/version
  labels; kp/ki/kd hidden in rui_ecls.json; "Forget" button for offline links (hub._forget, tcp gets a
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
  banner), C reference snippets, conformance checker, port Rui's firmware.
- Run ECLS-Remote: `python -m venv .venv`, `.venv/bin/pip install -r requirements.txt`, `.venv/bin/python -m ecls_remote`
  No hardware: `.venv/bin/python -m ecls_remote.sim [--style ecls|lab] [--unframed] [--pty] [--loss 0.05]`
  Tests: `.venv/bin/python -m unittest discover -s tests -t .` (C tests need cc, JS tests need node)
- Protocol addition (M1): `L,<text>` = framed printf line. Lab firmware integration plan: route its
  printf through frame_send("L,...") once the AT link is added; its main loop blocks ~1.1 s
  (HAL_Delay), so the link state machine likely needs a timer/SysTick tick (discuss first).

## Reference
- firmware/lab_reference/: the lab's ECLS firmware (author: Rui / jingruil, a teammate; Rui is she/her), source
  copied 2026-10-19 from origin/master (Core/Inc, Core/Src, STC_DEVICE, .ioc; build output and ST
  drivers left out). Read-only reference. Commands arrive on USART3 (ReceiveToIdle interrupt,
  parsed in usart.c Uart_ProcessCommand): `[SetSweep]<f>`, `[SetEGCO2]<f>`, `[PID]<Kp> <Ki> <Kd>`,
  `[AutoSweep]`; replies are printf text. Main loop still blocks (HAL_Delay(500)).
