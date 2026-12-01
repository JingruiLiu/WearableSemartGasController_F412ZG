# Adding values to the firmware: a quick reference

How to make a new number show up in ECLS-Remote, or let ECLS-Remote change one, in
`firmware/ecls_wearable`. You never touch the PC side: the firmware describes itself and the
screen builds itself from that description.

**Almost everything happens in one file: `Core/Src/ecls_device.c`.** the original code only gets a
one-line "report" copy where a value is already calculated.

---

## 1. Which kind do you need?

| You want to… | Kind | Example on screen | Recipe |
|---|---|---|---|
| **see** a value (a measurement, a calculated number) | channel (`CH`) | Sweep flow, EGCO2, Flow P | [A](#a-show-a-new-value) |
| **set** a number from the PC (a target, a limit) | setting (`SP`) | tEGCO2, Manual sweep | [B](#b-let-the-pc-set-a-number) |
| pick **one of a few options** | mode (`MODE`) | Sweep mode: auto / manual | [C](#c-a-choice-between-options) |
| switch something **on/off** | switch (`SW`) | – | [C](#c-a-choice-between-options) |
| send **several numbers at once**, or press a **button** | action (`ACT`) | Sweep PID (Kp, Ki, Kd) | [D](#d-several-numbers-at-once-or-a-button) |
| tell the operator about a **problem** | event / alarm (`E`) | SENSOR_CO2, NO_FLOW | [E](#e-events-and-alarms) |

Settings, modes and switches are **reported back automatically** once a second, so the screen
always shows what the device really has.

---

## A. Show a new value

Example: show the **humidity** the CO2 sensor's compensation reads (`humidity` in `Get_CO2()`
in `co2.c`).

**Step 1: give it a place.** In `Core/Inc/ecls_device.h`, add a field to `ecls_values_t`:

```c
    float    temp;        /* CO2 sensor temperature [degC] (co2.c, Get_CO2) */
    float    humidity;    /* humidity used for the CO2 compensation [%RH] (co2.c, Get_CO2) */   // NEW
```

**Step 2: copy the value there**, right after the original code calculates it: in `co2.c`, inside
`Get_CO2()`, after `Get_TempHumi(&temperature, &humidity);` (around line 142; the call near
line 73 is in a different function):

```c
  Get_TempHumi(&temperature, &humidity);
  ECLS.humidity = humidity;                /* ECLS-Remote: report */        // NEW
```

This only *copies* the number, so it changes nothing about how the original code works. `co2.c`
already has `#include "ecls_device.h"`; another file needs that include added once.

**Step 3: describe it.** In `ecls_device.c`, add a row to `channels[]`:

```c
    /*  id         label            unit    min    max      role    hint  value          */
    {"HUMIDITY", "CO2 sensor RH",   "%RH",  0.0f,  100.0f,  "diag", "",   &ECLS.humidity},
```

**Step 4: put it in a section** (the headings in the Channels list), in `sections[]`:

```c
    {"CO2", "EGCO2|TEGCO2|CO2|TEMP|HUMIDITY"},
```

That's it. Build, flash, and it appears.

### What each column means

| Column | Meaning | Choices |
|---|---|---|
| `id` | the short name the protocol uses | letters, digits, `_`; up to **12** characters; unique |
| `label` | what the screen calls it | anything except `,` `\|` `*` `;`; keep it short |
| `unit` | shown after the number | `"LPM"`, `"mmHg"`, `"%RH"`; `""` for none |
| `min`, `max` | the range the **Device** option uses (⚙ → Range) | numbers, or `NAN` for "no range" |
| `role` | where it goes | `"main"` (the main screen) or `"diag"` (diagnostics: Control tab, collapsed in the list) |
| `hint` | how it starts | `""` (plot), `"gauge"`, `"tile"`, `"hidden"` (recorded, not shown) |
| `value` | the variable to read | `&ECLS.something` or `&a_variable` (a `float`) |

To **draw two values on one plot** (same unit), add them to `groups[]`, e.g.
`{"Humidity", "HUMIDITY|..."}`.

---

## B. Let the PC set a number

Example: the firmware author adds a setter `void Set_Max_Blower(float pwm);` to `control.c` and you want it on
the screen. (The rule is the same for any setting: **call the original setter, never write the original variables
directly.**)

**Step 1: a copy of the current value**, near the top of `ecls_device.c` with the others:

```c
static float max_blower = 1000.0f;    /* control.c: the value the original code starts with */
```

**Step 2: a small function that applies it.** It calls the original setter, updates the copy, and
returns `0` for "done":

```c
static int set_max_blower(float v)
{
    Set_Max_Blower(v);        /* the original function, unchanged */
    max_blower = v;           /* what ECLS-Remote will be told */
    return 0;                 /* nonzero = refuse (the PC is told "refused") */
}
```

**Step 3: a row in `setpoints[]`:**

```c
    {.id = "MAXPWM", .label = "Blower max", .unit = "", .min = 200.0f, .max = 1000.0f, .step = 10.0f,
     .role = "tuning", .hint = "", .value = &max_blower, .apply = set_max_blower},
```

**Step 4:** add `MAXPWM` to a section.

Now ECLS-Remote shows a slider and a number box. Typed, it's `SET,MAXPWM,800`.

### The limits matter

- **`min`/`max` are checked in the firmware** before `apply` runs: an out-of-range value never
  reaches the original code (the PC gets `NAK,RANGE`). Use the same constants the original code is safe with
  (e.g. `SWEEP_OUT_MIN`), not new guesses.
- **Overrides (optional):** add `.hard_min` / `.hard_max` to let an operator go *past*
  `min`/`max` after confirming on the screen, but never past the hard limits:
  ```c
       .hard_min = 100.0f, .hard_max = 1000.0f},
  ```
  Leave them out and the value can never go past `min`/`max`.
- `role`: `"main"` puts the control on the main screen; `"tuning"` puts it on the Control tab.
- `step` is the smallest change; the slider moves in these steps.

---

## C. A choice between options

The existing **Sweep mode** is the model:

```c
static int sweep_mode = 0;                     /* index into the options: 0 = auto, 1 = manual */

static int set_sweep_mode(int index)
{
    if (index == 0) Set_PID_Sweep();           /* the original functions */
    else            Set_Manual_Sweep(manual_sweep);
    sweep_mode = index;
    return 0;
}

static const ecls_mode_t modes[] = {
    {"SWMODE", "Sweep mode", "auto|manual", &sweep_mode, set_sweep_mode},
};
```

- Options are written `"first|second|third"`; the value is the **position** (0, 1, 2…).
- Typed: `SET,SWMODE,manual`.
- **On/off** works the same way with `ecls_sw_t` (`int` that is 0 or 1) in a `switches[]` table.
  Add it to the device with `.sw = switches, .n_sw = ECLS_COUNT(switches)` in `device`.

ECLS-Remote always asks before changing a mode or switch.

---

## D. Several numbers at once, or a button

Use an **action** when values must change **together** (three PID gains applied in one call),
or for a button that *does* something. The existing **Sweep PID** is the model:

```c
static int set_sweep_pid(const float *k)       /* k[0], k[1], k[2] = the values, in order */
{
    PID_Sweep_Init(k[0], k[1], k[2]);          /* the original function */
    sweep_kp = k[0]; sweep_ki = k[1]; sweep_kd = k[2];
    return 0;
}

static const ecls_param_t sweep_pid_params[] = {   /* id, min, max, step, hard min, hard max */
    {"Kp", 0.0f, 10.0f,  0.01f,     0.0f, 100.0f},
    {"Ki", 0.0f, 0.001f, 0.000001f, 0.0f, 0.1f},
    {"Kd", 0.0f, 10.0f,  0.01f,     0.0f, 100.0f},
};

static const ecls_act_t actions[] = {
    {"SWEEPPID", "Sweep PID", "tuning", sweep_pid_params, ECLS_COUNT(sweep_pid_params), set_sweep_pid},
};
```

- Typed: `DO,SWEEPPID,0.1,0.000002,0` (all values, in the order of the table).
- **A button with no values:** an empty parameter list, e.g.
  `{"ZEROFLOW", "Zero flow sensor", "tuning", NULL, 0, zero_flow}` where
  `static int zero_flow(const float *unused) { ...; return 0; }`. Typed: `DO,ZEROFLOW`.
- **Show the current values in the fields:** also report each one as a channel named
  `<action id>_<value id>`, e.g. `SWEEPPID_Kp`. ECLS-Remote fills the fields from them.

---

## E. Events and alarms

Call these from `ecls_device_poll()` in `ecls_device.c` (it runs once per main-loop pass), using
values from `ECLS`:

```c
ecls_event("warn", "PRESSURE_HIGH", "Gas pressure %.0f mmHg", (double)ECLS.pressure);  /* amber line, logged */
ecls_alarm("PRESSURE_HIGH", "Gas pressure %.0f mmHg", (double)ECLS.pressure);          /* red bar, must be acknowledged */
ecls_alarm_clear("PRESSURE_HIGH");                                                     /* the condition is over */
```

- Levels for events: `"info"`, `"warn"`, `"err"`.
- Send an event **when something changes** (use a `static` "before" value, like
  `sensor_event()` does), not every pass, or the screen fills up.
- An alarm can be called **every pass while the condition is true**: it is sent once, then
  repeated every 10 s by itself. Call `ecls_alarm_clear()` when it's over. The `NO_FLOW` alarm in
  `ecls_device_poll()` is the model (with a 10 s delay so a short dip doesn't alarm).
- `code`: short, capitals, no spaces (`SENSOR_CO2`). Text: one line for people.
- `printf` with `%f` needs a `(double)` cast in this code, as above.

---

## 2. After any change

1. **Build** in STM32CubeIDE (or ask Claude to build and flash it).
2. **PC test, optional but quick:** `.venv/bin/python -m unittest tests.test_ecls_link`. If you
   added a call to a **new** function of the original (like `Set_Max_Blower`), the test needs a
   stand-in for it: add its prototype in `tests/test_ecls_link.py` (the `control.h` text) and a
   one-line version in `tests/fw_host/harness.c`. The test also checks that the simulator
   (`ecls_remote/sim.py`, class `Wearable`) has the same table: copy your new row there too.
3. **Flash**, close ECLS-Remote, and check the device:
   `.venv/bin/python -m ecls_remote.check --port <the board's port>`
4. **Open ECLS-Remote.** The new value is in the Channels list. Because the device now
   describes itself differently, the screen starts from the automatic layout. Arrange it
   again and it's saved for this version.

---

## 3. Checklist and limits

- ☐ `id`: letters, digits, `_`; **≤ 12 characters**; not used anywhere else (channels, settings,
  modes, switches and actions share one list).
- ☐ No `,` `|` `*` `;` in labels, units or option names.
- ☐ **Each description line must fit 98 characters.** Watch long `sections[]` entries and actions
  with many parameters: split a long section into two (e.g. "Sweep PID" and "Sweep gains").
  A line that is too long is left out of the description, and the Terminal shows
  *descriptor record too long, skipped*.
- ☐ Settings: `min`/`max` from the constants the original code is safe with; overrides only if they're
  really needed.
- ☐ Setters call **the original** functions and update the copy; they never write the original variables directly.
- ☐ New value added to a section.
- ☐ Values are `float` (channels and settings) or `int` (modes and switches).

## 4. When something goes wrong

| What you see | Likely cause |
|---|---|
| The value never appears | Not in `channels[]`, or the device didn't restart after flashing |
| It appears but stays at 0 | The `ECLS.x = ...;` copy line is missing, or in code that never runs |
| `NAK,RANGE` when setting it | Outside `min`/`max` (check the limits in the row) |
| `NAK,UNKNOWN_PARAM` | Typo in the id, or the row isn't in the table |
| `NAK,BADARGS` on an action | Wrong number of values: a `DO` needs all of them |
| Descriptor warning about a section | A section names an id that doesn't exist (typo) |
| A line is missing from the description | It is longer than 98 characters: shorten the label or split the section |
| Build error "implicit declaration" | A function is used in a file without its `#include` |

More: `docs/PROTOCOL.md` (the protocol), `ECLS_REMOTE_CHANGES.md` (what was changed in the original
firmware and why), `Core/Inc/ecls_link.h` (every library function, with comments).
