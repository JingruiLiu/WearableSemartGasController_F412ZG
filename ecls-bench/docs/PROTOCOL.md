# ECLS-Remote device protocol, v2

**Status (2026-12-01):** built, not yet tried on hardware. PC side in ECLS-Remote; C library
`firmware/ecls_link/` (ecls_link.c/.h); first port: `firmware/ecls_wearable/` (the original ECLS
firmware, `Core/Src/ecls_device.c`); checker `python -m ecls_remote.check`; simulator
`python -m ecls_remote.sim --style wearable`. Decisions D1–D6 at the end. Once it has run on
the board it is frozen like v1: things are only ever added, never changed.

The lab's decision: **the platform defines one protocol, and every lab device conforms to it.**
A conforming device needs no setup on the PC: it says what it measures, how values group
into sections, what can be changed and which actions it offers, and the screen builds itself.

This consolidates what already exists and is tested (Phase 5 framing in docs/LINK.md, the
descriptor v1 in docs/DESCRIPTOR.md) and adds what's missing: **sections**, **actions** instead
of free-form text commands, and **events** instead of guessing from printf text.

---

## 1. Lines

Every message is one line of text ending in `\r\n`, both directions, over USB serial or Wi-Fi.

**Always framed**, USB and Wi-Fi alike (D1): `<body>*<CRC>\r\n`, where CRC is CRC-16/CCITT-FALSE
of the body as 4 hex digits (check value: "123456789" → `29B1`).

- Device → PC body: `<seq>,<ms>,<TYPE>,...` where `seq` counts every line the device produces
  (gaps = lost lines) and `ms` is its uptime in milliseconds: when the line was sent, except that
  all `T` lines of one snapshot carry the same `ms`. A device with a control loop calls
  `ecls_cycle_done()` right after each cycle: that reads the clock once and sends the cycle's
  values (as many `T` lines as they need) all with that `ms`. The PC gives records with the same
  `ms` exactly the same time, so one cycle is one moment (one row in `samples_wide.csv`).
- PC → device body: `<seq>,<VERB>,...` and the device answers every command with `ACK` or `NAK`
  carrying the same `seq` (a repeated `seq` is answered again, not applied twice).

## 2. What a device sends

| Type | Form | Meaning |
|---|---|---|
| `T` | `T,<id>,<value>,<id>,<value>,…` | live values, any subset, any rate |
| `D` | `D,<record>,…` | the descriptor (section 3), sent when asked with `DESC` |
| `E` | `E,<level>,<code>,<text>` | **new.** an event: `level` = `info`, `warn`, `err` or `alarm`; `code` a short id (`SENSOR_CO2`, `SD_MISSING`); text for people |
| `E` | `E,clear,<code>` | **new.** the condition behind an earlier `alarm` (or `err`) with this code is over |
| `L` | `L,<text>` | free text for the terminal (start-up messages, debug); never parsed for values |
| `ACK` | `ACK,<seq>[,<detail>]` | a command was accepted (`detail` e.g. `TEGCO2=42` = what was applied) |
| `NAK` | `NAK,<seq>,<reason>` | refused, see the reasons below |

NAK reasons: `RANGE` (outside the limits), `BADNUM` (not a finite number), `BADOPT` (not one of
a MODE's options), `BADARGS` (DO with the wrong number of values), `NOVALUE` (SET without a
value), `UNKNOWN_PARAM` (no such id, for SET/GET/DO), `UNKNOWN_CMD`, `REFUSED` (the device's
own code said no), `STALE` (an older command after a newer one), `TOOLONG` (GET answer
doesn't fit a line: ask one value at a time), and for broken frames `NAK,?,NOFRAME|BADHEX|
BADCRC|NOVERB|BADSEQ`.

Events are what the screen colours amber/red and what recordings log in `events.csv`. They
replace guessing from words like "Error" in printf text.

**Alarms** (D4): `E,alarm,<code>,<text>` puts a red banner across the screen that stays until
someone presses **Acknowledge** (it says who/when on this PC and goes in the recording). The
device sends `E,clear,<code>` when the condition is over; the banner then says "cleared" but
still waits to be acknowledged, so nobody misses an alarm that came and went. The same code
sent again while active doesn't stack. A device should repeat an active alarm every ~10 s so
a PC that connects later still sees it.

## 3. Descriptor (what the device is)

Asked with `DESC`; the device answers `ACK` then these records, in order.

```
D,DEV,<name>,<fw version>,2,<uid>          always first; protocol 2
D,INFO,<label>,<value>                       fixed facts: sensor ids, self-test result
D,SEC,<section name>,<id1|id2|…>             NEW: a section of the channel list, in this order
D,CH,<id>,<label>,<unit>,<min>,<max>,<role>[,<hint>]          a measured value
D,SP,<id>,<label>,<unit>,<min>,<max>,<step>,<role>[,<hint>[,<hard min>,<hard max>]]   a value the PC may set
D,MODE,<id>,<label>,<opt1|opt2|…>            a choice between named options
D,SW,<id>,<label>                            an on/off switch
D,ACT,<id>,<label>[,<param>;<param>…[,<role>]]   NEW: an action button, see below
D,GRP,<name>,<id1|id2|…>                     values drawn on one plot (one unit)
D,END,<count>,<crc>                          always last (count + CRC of the records)
```

New in v2:

- **`SEC`**: the channel list's sections ("Sweep flow", "CO2", "Flow PID"…), in the order sent.
  An id may be in one section; ids in none go under "Other".
- **`ACT`**: a named action with optional parameters, e.g.
  `D,ACT,SWEEPPID,Sweep PID,Kp:0:10:0.01:0:100;Ki:0:0.001:1e-06:0:0.1;Kd:0:10:0.01:0:100,tuning`
  (each param: `id:min:max:step`, optionally `:<hard min>:<hard max>`; `role` = `main` or
  `tuning`, default `main`). The device range-checks every parameter itself. An action is for
  values that must change together (three PID gains in one call), or for a button.
- **Current parameter values:** a `CH` with id `<action id>_<param id>` (e.g. `SWEEPPID_Kp`)
  reports that parameter's current value; the PC starts the action's fields from it.
- **Hard limits / overrides (D5):** `min`/`max` are the normal limits. Optional hard limits on
  an `SP` (two fields after the hint, which may be empty: `…,main,,0,100`) or an `ACT` param
  say how far an operator may go past them. The PC asks the operator to confirm, then sends the
  command with `,OVERRIDE` at the end (`SET,TEGCO2,70,OVERRIDE`, `DO,SWEEPPID,20,0,0,OVERRIDE`);
  the device accepts a value past `min`/`max` only with that flag and only inside the hard
  limits. Without hard limits nothing can go past `min`/`max`. Overrides are logged and recorded.

Rules as in v1: ids `[A-Za-z0-9_]` up to 12 characters, unique; labels without `,` `|` `*` `;`;
a whole line fits 128 bytes; the PC ignores record types and trailing fields it doesn't know.

## 4. What the PC sends

| Verb | Form | Device does |
|---|---|---|
| `PING` | `PING` | `ACK,<seq>,PONG` (heartbeat, every 5 s) |
| `DESC` | `DESC` | sends the descriptor |
| `GET` | `GET[,<id>]` | `ACK,<seq>,<id>=<value>;…` (all settable values, or one) |
| `SET` | `SET,<id>,<value>[,OVERRIDE]` | sets an `SP` / `MODE` / `SW` within its limits; `ACK,<seq>,<id>=<applied>` or `NAK` |
| `DO` | `DO,<id>[,<v1>,<v2>…][,OVERRIDE]` | **new.** runs an `ACT` with its parameters in order; `ACK,<seq>,<id>=<v1>;<v2>…` when done (or `NAK`) |

**There are no other commands.** Device-specific text commands (`[SetEGCO2]40`, `[PID]1 0.1 0`)
become `SET,TEGCO2,40` and `DO,FLOWPID,1,0.1,0`. The Terminal still lets you type any line, for
debugging.

Settable values (`SP`, `MODE`, `SW`) must be reported in `T` regularly (once a second is
enough): the screen always shows what the device reports, never what the PC last sent.

## 5. Minimum for a conforming device

1. Frame every line.
2. Answer `PING`, `DESC`, `SET` (and `DO` if it has actions); `NAK,UNKNOWN_CMD` for anything else.
3. Send `D,DEV` … `D,END` on `DESC`, with a `CH` for every value it sends in `T`.
4. Send `T` lines with its values; report settable values at least once a second.
5. Report problems as `E` lines, not only as text.

**C library** (`firmware/ecls_link/`): framing, commands, descriptor, telemetry, events,
alarms and printf → `L` lines; a device only adds its tables and three port functions (write
bytes, milliseconds, chip id). See `firmware/ecls_wearable/ECLS_REMOTE_CHANGES.md` for a
complete port.

**Checker:** `python -m ecls_remote.check --port COM3` (close ECLS-Remote first; `--tcp 3333`
for Wi-Fi, `--sim wearable` without hardware). It only reads by default; `--write` adds the
refusal tests (bad numbers, wrong argument counts, values past the limits and the hard
limits, override without the flag), which a conforming device refuses, so nothing changes;
run it on the bench, not on a circuit in use. `tests/test_ecls_link.py` compiles the firmware's
protocol code on the PC and runs the checker against it.

## 6. Existing devices

- **Descriptor v1 devices** keep working (no `SEC`/`ACT`/`E`; sections come from `GRP`/roles).
- **The lab firmware before the port** (plain printf, `[...]` commands) keeps working through
  the device config and the compat adapter. The ported copy is `firmware/ecls_wearable/`.

---

## Decisions (2026-11-30)

- **D1 Framing:** always framed, on USB and Wi-Fi. One format, loss and corruption always visible.
- **D2 Sections:** a `D,SEC,<name>,<ids>` record; the order of `SEC` records is the order on screen.
- **D3 Legacy devices:** the compat adapter and device configs stay as a fallback for devices
  that don't conform (the current lab firmware, third-party instruments). New lab devices conform.
- **D4 Events:** `info`, `warn`, `err`, plus `alarm` (banner, must be acknowledged, logged) and
  `clear`.

## Decisions (2026-12-01)

- **D5 Overrides:** past the normal limits only after a confirmation on the PC, sent with
  `,OVERRIDE`, and only inside the device's hard limits (none = no override).
- **D6 Port of the lab firmware:** protocol on USART3 (ST-LINK USB); the firmware's USART1 tools (Synex plot
  stream, `[..]` commands) removed; `ecls_poll()` once per main-loop pass; the original control code
  unchanged (only "report" lines that copy the original values); setting tEGCO2 also switches the sweep
  to auto, like the firmware's `[SetEGCO2]`; flow PID gains are reported but not settable.
