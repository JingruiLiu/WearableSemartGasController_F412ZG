# ECLS wearable firmware: ECLS-Remote protocol v2 port

A copy of the lab firmware (WearableSemartGasController_F412ZG, `master` at `1f45f13`,
2026-12-01) with SD card logging removed, then made to speak the ECLS-Remote protocol v2
(`docs/PROTOCOL.md`). **The original control system is unchanged**: the PIDs, the sweep modes, the
sensor fault holding and the blower drive work exactly as in the original version. This copy is
built with STM32CubeIDE's compiler, but has **not been flashed or run on the board yet**.

## 1. SD card logging removed

| What | Where |
|---|---|
| `datalog.c/.h`, `sd_spi.c/.h`, `spi.c/.h`, `FATFS/`, `Middlewares/Third_Party/FatFs/` | deleted |
| `MX_SPI1_Init()`, `MX_FATFS_Init()`, `SD_Probe()`, `Log_Start()`, `Log_Task()` | `main.c` |
| `Log_Sample(...)` and its flags | `control.c` |
| SD chip select PA4 (`SD_CS`) | `main.h`, `gpio.c` |
| `HAL_SPI_MODULE_ENABLED` | `stm32f4xx_hal_conf.h` (commented out) |
| FatFs, SPI1, PA4–PA7 | `.ioc` (matches the version before the SD commit, keeps USART1 at 115200), `.cproject`, `.mxproject` |
| `MX_RTC_Init()` | `main.c`, commented out again: only the SD log timestamps used it |

## 2. Two build fixes (bugs already in master)

STM32CubeIDE's current compiler (GCC 14) refuses calls to undeclared functions:

- `stm32f4xx_it.c`: `#include "usart.h"` (it calls `Uart_RxAgain`).
- `main.h`: `delay_us()` prototype put back, inside `USER CODE BEGIN EFP` so CubeMX keeps it
  (regenerating the code in the SD commit dropped it; `sensirion_i2c.c` needs it).

## 3. Protocol v2

New files (nothing to change in them for normal use except the table):

| File | What |
|---|---|
| `Core/Src/ecls_link.c`, `Core/Inc/ecls_link.h` | the protocol library, an exact copy of `firmware/ecls_link/` |
| `Core/Src/ecls_device.c`, `Core/Inc/ecls_device.h` | this device: the table of channels, settings and actions, what each command calls, events, alarms, USART3 port functions |

Changes to the original files:

| File | Change | Why |
|---|---|---|
| `main.c` | `__io_putchar` sends to `ecls_putchar()` instead of one byte at a time | every printf line goes out as one framed `L` line on USART3 (decision D1: always framed) |
| `main.c` | `Uart_RxAgain(&huart3)` instead of arming USART1 | commands now arrive on USART3 (the ST-LINK USB cable) |
| `main.c` | `ecls_device_init()` after `Blowers_Setup()`, `ecls_device_poll()` instead of `Uart_ProcessCommand()` in the loop | once per loop pass: commands answered within one pass (~0.6 s; the PC waits 2 s and resends) |
| `main.c` | `ecls_cycle_done()` right after `Act_Blower(BLOWER_M1)` (2026-12-03) | sends that cycle's values with ONE timestamp (one clock read) on all of its 3–4 `T` lines, so a cycle is one moment on the PC and one row in `samples_wide.csv`; the values are sent the moment they are computed instead of ~0.5 s later, and the loop takes no longer (the same lines were sent by `ecls_device_poll()` before) |
| `usart.c/.h` | the firmware's `[SetSweep]/[SetEGCO2]/[PID]/[AutoSweep]` parser, `Plot_Send` (Synex JustFloat), `FireWater_Send3` removed; the RX callback hands USART3 bytes to `ecls_rx_bytes()` | option C: everything goes through the protocol |
| `erictool_protocol_sender.c/.h` | deleted | never called |
| `control.c` | `Plot_Send(...)` removed; lines marked `/* ECLS-Remote: report */` copy the original values into `ECLS` | the values ECLS-Remote shows; they don't change what the original code does |
| `co2.c` | three `ECLS-Remote: report` lines (CO2 vol%, sensor humidity, sensor temperature) | as above (humidity added by the lab, 2026-12-03) |

`MX_USART1_UART_Init()` still runs (it is CubeMX code); nothing uses USART1 any more.

### What ECLS-Remote can change, and what each one calls

| On screen | Protocol | Calls (the original functions, unchanged) | Normal limits | Override up to |
|---|---|---|---|---|
| tEGCO2 | `SET,TEGCO2,<v>` | `Set_PID_Sweep(); Set_tEGCO2(v)`, like `[SetEGCO2]` | 20–60 mmHg * | 0–100 mmHg |
| Manual sweep | `SET,MSWEEP,<v>` | `Set_Manual_Sweep(v)`, like `[SetSweep]` | 0.7–20 LPM (`SWEEP_OUT_MIN/MAX`) | no override |
| Sweep mode | `SET,SWMODE,auto` / `manual` | `Set_PID_Sweep()`, like `[AutoSweep]` / `Set_Manual_Sweep(last manual sweep)` | – | – |
| Sweep PID (Control tab) | `DO,SWEEPPID,Kp,Ki,Kd` | `PID_Sweep_Init(Kp, Ki, Kd)` (resets the integrator) | Kp 0–10, Ki 0–0.001, Kd 0–10 * | Kp 0–100, Ki 0–0.1, Kd 0–100 |
| Flow PID (Control tab) | `DO,FLOWPID,Kp,Ki,Kd` | `PID_Flow_Init(Kp, Ki, Kd)`, like `[PID]` (resets the integrator, as the original did) | Kp 0–500, Ki 0–1, Kd 0–1 * | Kp 0–2000, Ki 0–10, Kd 0–10 |

\* placeholders: **to confirm with the firmware author**. The flow PID start-up gains are
`FLOW_KP/KI/KD_DEFAULT` (250, 0.3, 0.04). The flow error (`FLOW_E`, setpoint − measured flow, LPM) is
reported with one more `ECLS-Remote: report` line in `Flow_Control()`.

The firmware's settings are `static` in `control.c`, so `ecls_device.c` keeps a copy of each one it sets
and reports that. Nothing else changes them (the firmware's `[..]` commands are gone), so they can't
disagree.

### Events and alarms

- `SENSOR_CO2` / `SENSOR_FLOW` (warn): when the firmware's `Flow_Control()` sees a sensor read error
  and holds the blower PWM; `info` when the readings are back.
- `NO_FLOW` (alarm): blower PWM ≥ 990 (99 %) while the measured flow stays below 0.2 LPM for
  10 s. Repeated every 10 s while true, cleared when not. A red bar on ECLS-Remote that stays
  until someone acknowledges it.

## 4. Found while porting (not changed: for the firmware author)

- **Flow integrator wind-up**: when the flow sensor reads 0 without an error (sensor
  unplugged/blocked, blower not moving air), `flow_I` keeps growing (465 000 and rising in a
  real recording), so the blower stays at 1000 and takes a long time to recover. The fault hold
  only covers read *errors*.
- **`Get_Flow(0)` in the main loop** passes a null pointer: `Get_Flow()` writes the error code
  to address 0. It also prints the bare flow with no label or newline, which is why the next
  line starts with a number (`0.000000Exhaust CO2: ...`).
- `[PID]` with fewer than three numbers set the missing gains to 0 silently, and the original setters
  had no range checks (`[SetEGCO2]9999` was accepted). The protocol checks both now.

## 5. Checking it

- On the PC, no board: `.venv/bin/python -m unittest tests.test_ecls_link` compiles
  `ecls_device.c` + `ecls_link.c` with stand-ins for the HAL and the original setters, and runs
  ECLS-Remote's checker and screen code against them (also checks that each command calls
  exactly the original setter, and that refused commands call nothing).
- On the board: flash, close ECLS-Remote, then
  `.venv/bin/python -m ecls_remote.check --port <the ST-LINK port>` (add `--write` on the
  bench for the refusal tests). Then open ECLS-Remote: the screen builds itself from the
  device's description; no setup file needed.
