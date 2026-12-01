# Adding the ESP32 Wi-Fi link to the lab firmware

Goal: the ECLS lab firmware (firmware/lab_reference = origin/master) streams to ECLS-Remote over
Wi-Fi, with the original code almost untouched. Code: firmware/lab_link/lab_link_snippets.c.
Tested on the PC by tests/test_lab_link.py (the snippets run against a fake ESP32 inside a
copy of the firmware's main loop: bring-up, commands, resends, heartbeat loss and recovery).

## What changes in the firmware project

| # | Where | Change | Size |
|---|---|---|---|
| 1 | CubeMX (.ioc) | USART6 + ESP_RST pin, as in tcp_ex1 (below) | generated |
| 2 | main.c `USER CODE Includes` | segment R-A | 3 lines |
| 3 | main.c `USER CODE PTD` / `PD` / `PV` | segments R-B, R-C, R-D | definitions only |
| 4 | main.c `USER CODE PFP` | **one prototype + one line** in the firmware's `__io_putchar` (R-E) | 2 lines |
| 5 | main.c `USER CODE 0` | segments R-F to R-I: the link (from tcp_ex1 + Phase 5) | new functions |
| 6 | main.c `USER CODE 4` | segment R-J: `HAL_Delay` that services the link | 1 function |
| 7 | main.c `USER CODE 2` | **one line** first: `link_init();` (R-K) | 1 line |
| 8 | usart.h + usart.c `USER CODE` | `Uart_InjectCommand()` (R-L) | ~15 lines |

Nothing in the firmware's loop, sensors, PID or command handlers changes.

## 1. CubeMX: the same settings as tcp_ex1

Open `WSR_NUCLEO144-F412ZG.ioc`:
1. **Connectivity > USART6**: Mode = Asynchronous. Parameter Settings: 115200, 8 bits, None, 1 stop.
   Check the pins are **PG14 = USART6_TX, PG9 = USART6_RX** (click the pin in the chip view to
   pick the alternative if CubeMX chose PC6/PC7).
2. USART6 > **NVIC Settings**: tick "USART6 global interrupt".
3. Click **PD4** > GPIO_Output. System Core > GPIO > PD4: Output level **High**, Mode **Open Drain**,
   No pull, User Label **ESP_RST**.
4. Save / Generate Code. CubeMX adds `MX_USART6_UART_Init()` to main(), `huart6` to usart.c/h,
   `USART6_IRQHandler` to stm32f4xx_it.c and `ESP_RST_Pin` to main.h. Everything of the original firmware inside
   USER CODE markers survives.

Also tick **Use float with printf** (Project Properties > C/C++ Build > Settings > MCU Settings)
if it isn't already: the firmware's `%f` printfs already need it.

## 2. Paste the segments

Follow the headers in lab_link_snippets.c. Put your Wi-Fi name, password and PC address in
segment R-C (`PC_HOST` = the address in ECLS-Remote's footer).

## 3. Why it works without touching the firmware's loop

The firmware's main loop spends most of its time in `HAL_Delay(500)`, and the link needs attention every
few milliseconds. ST's `HAL_Delay` is "weak": defining our own (segment R-J) replaces it
everywhere, and ours runs the link while it waits. So all the firmware's existing delays keep Wi-Fi
alive. A wait can run a few ms long while a line goes out (~8 ms per line at 115200 baud);
the firmware's waits are all "at least" waits, so that is harmless. The PC test measured 11 ms for
`HAL_Delay(10)` while the link was busy.

## 4. What travels over Wi-Fi

- **Board to PC**: every printf line, unchanged, as a framed record `seq,ms,L,<text>*CRC`.
  ECLS-Remote plots `[Plot][Current Flow: ...]`, `[Blower M2 Sweep is ...]` etc. by itself, and
  shows warning/error lines in amber/red. USB (ST-LINK) output is exactly as before.
- **PC to board**: type the firmware's commands in ECLS-Remote's terminal (raw unticked):
  `[SetEGCO2]40`, `[SetSweep]4`, `[PID]1.2 0.1 0`, `[AutoSweep]`. The board answers
  `ACK ... QUEUED` at once, the firmware's main loop runs it, and the firmware's reply (`Target EGCO2 = 40.000 mmHg`)
  comes back as a line.
- **Heartbeat**: ECLS-Remote pings every 5 s; 15 s without any valid frame and the board
  restarts the link through the tcp_ex1 failure ladder.
- **Safety of resends**: the board remembers its last 4 replies, so a command resent by the PC
  (lost ACK) is answered again but run only once; a resend older than those is refused
  (`NAK STALE`) so it can never undo a newer command. (Same fix applied to
  phase5_snippets.c and the simulator, 2026-10-19.)

## 5. Bench test checklist

1. USB serial still shows the firmware's normal output at boot (link messages `>> AT...` are mixed in).
2. ST-LINK log ends with `-- All steps DONE, online --`; ECLS-Remote's Wi-Fi card goes green.
3. Plots for Current Flow (with Flow Setpoint as its target) and Blower M2 Sweep appear.
4. `[SetEGCO2]42` from ECLS-Remote: ACK QUEUED, then `Target EGCO2 = 42.000 mmHg` in the terminal.
5. Close ECLS-Remote for 20 s: ST-LINK shows `no heartbeat from PC`, then the link re-establishes
   by itself when ECLS-Remote is back.
6. Turn the hotspot off for 10 s: GAP warnings in ECLS-Remote, link recovers.
7. Reset the Nucleo: "device restarted" in ECLS-Remote, data resumes.
