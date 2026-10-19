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
  Released as v1.0.0 (tag ecls-remote-v1.0.0 on dev_logger, 2026-10-19); README.md = user guide
  (USB use + Wi-Fi to-do). UI review checklist: docs/UI_REVIEW.md (user fills it in). Control "confirmed" messages clear after 3 s (user request); refusals stay.
  Rui profile limits for tEGCO2 (20-60) and PID gains are PLACEHOLDERS to confirm with Rui; sweep
  0.7-20 is from his control.h. Next: user's UI review (docs/UI_REVIEW.md), then M8 polish. Code: ecls_remote/
- Firmware: the repo copy firmware/tcp_ex1/main.c does NOT contain Phase 5 yet; the M2 snippets
  (firmware/descriptor/) build on Phase 5. Integrating both on the board is still to do, with me.
- Rui's firmware + Wi-Fi (2026-10-19): firmware/rui_link/rui_link_snippets.c, guide
  docs/RUI_INTEGRATION.md. Decided: paste into his main.c (USER CODE sections), keep the link
  alive by overriding the weak HAL_Delay, printf -> framed L records, Wi-Fi commands "[...]"
  injected into his usart.c parser, no descriptor. Host-tested (tests/test_rui_link.py), not on
  hardware yet. Duplicate fix: firmware keeps the last 4 replies, PING not cached, older seq ->
  NAK STALE (applied to phase5_snippets.c and the simulator too).
- Run ECLS-Remote: `python -m venv .venv`, `.venv/bin/pip install -r requirements.txt`, `.venv/bin/python -m ecls_remote`
  No hardware: `.venv/bin/python -m ecls_remote.sim [--style ecls|lab] [--unframed] [--pty] [--loss 0.05]`
  Tests: `.venv/bin/python -m unittest discover -s tests -t .` (C tests need cc, JS tests need node)
- Protocol addition (M1): `L,<text>` = framed printf line. Lab firmware integration plan: route its
  printf through frame_send("L,...") once the AT link is added; its main loop blocks ~1.1 s
  (HAL_Delay), so the link state machine likely needs a timer/SysTick tick (discuss first).

## Reference
- firmware/lab_reference/: the lab's ECLS firmware (author: Rui / jingruil, a teammate), source
  copied 2026-10-19 from origin/master (Core/Inc, Core/Src, STC_DEVICE, .ioc; build output and ST
  drivers left out). Read-only reference. Commands arrive on USART3 (ReceiveToIdle interrupt,
  parsed in usart.c Uart_ProcessCommand): `[SetSweep]<f>`, `[SetEGCO2]<f>`, `[PID]<Kp> <Ki> <Kd>`,
  `[AutoSweep]`; replies are printf text. Main loop still blocks (HAL_Delay(500)).
