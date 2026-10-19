# STM32 <-> ESP32 <-> PC link (Phases 1-5)

## Topology
STM32 --UART6--> ESP32 (ESP-AT, passthrough) --Wi-Fi TCP--> PC listening on port 3333.
Passthrough needs CIPMUX=0, so the ESP32 is the TCP *client* and the PC is the *server*
(`nc -l 3333` or `python3 pc/lung_logger.py`). PC_HOST in main.c = Mac IP
(`ipconfig getifaddr en0`); hotspot "testing".

## Bring-up table (steps[] in main.c)
AT+RST(ready) | AT | ATE0 | AT+CWMODE=1 | AT+CWRECONNCFG=1,0 | AT+CWJAP | AT+CIPMUX=0 |
AT+CIPMODE=1 | AT+CIPSTART TCP | AT+CIPSEND (">" prompt, no line ending).
Restart points: STEP_RST=0, RESTART_WIFI=1, RESTART_TCP=6.

## Facts learned the hard way
- `+++` (exactly 3 chars, ~1 s silence each side) exits passthrough WITHOUT closing TCP.
- In passthrough ESP-AT silently auto-reconnects TCP: no CLOSED message. Data sent meanwhile is lost
  (Phase 5 sequence numbers make this visible).
- Seeing `ready` or `ERROR` while ONLINE means the ESP32 left passthrough (e.g. it rebooted).
- Nucleo reset puts junk bytes on the line; first AT may return ERROR. Optional: 10k pull-up
  PG14->3V3, pull-up on PG9, 100uF on BAT.

## State machine (main loop, non-blocking)
Phases: PH_ESCAPE -> PH_BRING_UP -> PH_ONLINE; PH_BACKOFF; PH_HW_RESET.
sub_stage = bookmark inside multi-step phases. Deadlines: (int32_t)(HAL_GetTick()-deadline) >= 0.
Failure ladder (on_failure): 1-2 retry part after 5 s; 3 (SW_RESET_POINT) +++ then AT+RST;
4 (HW_RESET_POINT) immediate Rst pulse (100 ms low on ESP_RST); 5+ HW reset every LONG_BACKOFF_MS.
fail_count resets on reaching ONLINE. Heartbeat failure jumps straight to rung 2.

## Phase 5 framing
Every line, both directions: `<body>*<CRC16 4 hex>\r\n`, CRC-16/CCITT-FALSE over body
(check: "123456789" -> 0x29B1).
- STM32 -> PC: `seq,ms,TYPE,...` TYPE = T (telemetry name,value pairs) | ACK | NAK.
  seq increments for every record produced, even when offline, so gaps = real loss.
- PC -> STM32: `seq,VERB,args`. Verbs: PING (-> ACK,seq,PONG), GET, SET,<name>,<int>.
  Validation against setpoints[] {name,min,max,value}. NAK reasons: NOFRAME BADHEX BADCRC
  NOVERB BADSEQ NOARGS NOVALUE BADNUM UNKNOWN_PARAM RANGE UNKNOWN_CMD.
- Duplicate cmd seq -> replay last_reply, don't re-apply. PC cmd seq starts at unix time.
- last_rx_ms updated only on CRC-valid frames; HEARTBEAT_TIMEOUT_MS 15000, PC pings every 5 s.

### Integration map for phase5_snippets.c (paste-in segments A-I)
A `#include <stdlib.h>` | B setpoint_t typedef (PTD) | C HEARTBEAT_TIMEOUT_MS 15000,
TELEM_PERIOD_MS 1000 (PD) | D vars + setpoints[] (PV) | E crc16/frame_send/find_setpoint/
run_command/handle_frame after esp_telem() | F at_poll ONLINE branch: print then
handle_frame(), remove last_rx_ms update there | G CRC self-test in USER CODE 2 |
H PH_ONLINE: only loss + heartbeat checks | I telemetry timer after the switch, inside while.

### Phase 5 tests (lung_logger.py commands)
1 boot: CRC self-test OK, T records | 2 SET,FLOW,4500 -> ACK | 3 out of range/bogus/abc -> NAK |
4 GET | 5 corrupt ... -> NAK BADCRC | 6 raw hello -> NAK NOFRAME | 7 dup ... applied once |
8 hotspot off 10 s -> GAP | 9 --no-ping -> heartbeat failure + recovery | 10 Nucleo reset -> restart detected
