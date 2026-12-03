/* ecls_device.c - this firmware as ECLS-Remote sees it: the protocol v2 tables, the setters
 * the PC may call, events and alarms, and the three port functions for ecls_link.c.
 *
 * Rule for this file: it never changes how the original control works. Commands from the PC call
 * the firmware's own setters (Set_tEGCO2, Set_Manual_Sweep, Set_PID_Sweep, PID_Sweep_Init, PID_Flow_Init) exactly as
 * the old [..] commands did; the values shown come from ECLS, filled in by the original code.
 *
 * The firmware's settings live in control.c as static variables, so this file keeps a copy of each one
 * it sets (tegco2, manual_sweep, ...) and reports that. Nothing else changes them any more:
 * the old [..] commands on USART1 are gone (option C), so the copies can't go stale.
 *
 * LIMITS: tEGCO2 20-60 mmHg and the sweep and flow PID gain limits are PLACEHOLDERS to confirm with
 * The firmware author. Manual sweep 0.7-20 LPM is SWEEP_OUT_MIN/MAX in control.h. The hard limits are how far
 * an operator may override after confirming on the PC; nothing ever goes past them.
 */
#include "ecls_device.h"

#include <math.h>
#include <string.h>

#include "control.h"
#include "ecls_link.h"
#include "main.h"
#include "usart.h"

ecls_values_t ECLS;

/* ---- copies of the settings this file changes (the firmware's start-up values) ------------------- */
static float tegco2       = 40.0f;   /* control.c target_egco2 */
static float manual_sweep = 1.0f;    /* control.c manual_sweep */
static int   sweep_mode   = 0;       /* 0 = auto, 1 = manual: control.c sweep_mode = SWEEP_AUTO */
static float sweep_kp = SWEEP_KP_DEFAULT, sweep_ki = SWEEP_KI_DEFAULT, sweep_kd = SWEEP_KD_DEFAULT;
static float flow_kp  = FLOW_KP_DEFAULT,  flow_ki  = FLOW_KI_DEFAULT,  flow_kd  = FLOW_KD_DEFAULT;

/* ---- what the PC may do: each calls the original setter, like the old [..] command did ---------- */
static int set_tegco2(float v)            /* the firmware's [SetEGCO2] also switched the sweep to auto */
{
    Set_PID_Sweep();
    Set_tEGCO2(v);
    tegco2 = v;
    sweep_mode = 0;
    return 0;
}

static int set_manual_sweep(float v)      /* Set_Manual_Sweep also switches to manual */
{
    Set_Manual_Sweep(v);
    manual_sweep = v;
    sweep_mode = 1;
    return 0;
}

static int set_sweep_mode(int index)      /* auto|manual */
{
    if (index == 0)
        Set_PID_Sweep();                  /* the firmware's [AutoSweep] */
    else
        Set_Manual_Sweep(manual_sweep);   /* back to manual at the last manual sweep */
    sweep_mode = index;
    return 0;
}

static int set_sweep_pid(const float *k)  /* the firmware's [PID]: PID_Sweep_Init, integrator reset as in the original */
{
    PID_Sweep_Init(k[0], k[1], k[2]);
    sweep_kp = k[0];
    sweep_ki = k[1];
    sweep_kd = k[2];
    return 0;
}

static int set_flow_pid(const float *k)  /* the original [PID] command: PID_Flow_Init, integrator reset as in the original */
{
    PID_Flow_Init(k[0], k[1], k[2]);
    flow_kp = k[0];
    flow_ki = k[1];
    flow_kd = k[2];
    return 0;
}

/* ---- the tables (what DESC sends) --------------------------------------------------------- */
#define DEG_C "\xC2\xB0" "C"

static const ecls_info_t info[] = {
    {"Firmware base", "WSGC master 1f45f13, no SD logging"},
};

static const ecls_list_t sections[] = {   /* the channel list's sections, in this order */
    {"Sweep flow", "FLOW|FLOW_SP|MSWEEP|SWMODE|PWM"},
    {"CO2", "EGCO2|TEGCO2|CO2|TEMP|HUMI"},
    {"Flow PID", "FLOW_OUT|FLOW_E|FLOW_P|FLOW_I|FLOW_D|FLOWPID_Kp|FLOWPID_Ki|FLOWPID_Kd"},
    {"Sweep PID", "SWEEP_OUT|SWEEP_E|SWEEP_P|SWEEP_I|SWEEP_D|SWEEPPID_Kp|SWEEPPID_Ki|SWEEPPID_Kd"},
};

static const ecls_ch_t channels[] = {     /* id, label, unit, min, max, role, hint, value */
    {"FLOW",      "Sweep flow",       "LPM",  0.0f, 20.0f,   "main", "",      &ECLS.flow},
    {"FLOW_SP",   "Sweep setpoint",   "LPM",  0.0f, 20.0f,   "main", "",      &ECLS.flow_sp},
    {"PWM",       "Blower PWM",       "",     0.0f, 1000.0f, "main", "gauge", &ECLS.pwm},
    {"EGCO2",     "EGCO2",            "mmHg", 0.0f, 80.0f,   "main", "",      &ECLS.egco2},
    {"CO2",       "EGCO2 (%)",        "vol%", 0.0f, 10.0f,   "main", "tile",  &ECLS.co2},
    {"TEMP",      "CO2 sensor temp",  DEG_C,  0.0f, 60.0f,   "diag", "",      &ECLS.temp},
    {"HUMI",      "CO2 sensor humidity", "%",  0.0f, 100.0f,  "diag", "",     &ECLS.humi},
    {"FLOW_OUT",  "Flow PID output",  "",     0.0f, 1000.0f, "diag", "",      &ECLS.flow_out},
    {"FLOW_E",    "Flow error",       "LPM",  NAN,  NAN,     "diag", "",      &ECLS.flow_e},
    {"FLOW_P",    "Flow P",           "",     NAN,  NAN,     "diag", "",      &ECLS.flow_p},
    {"FLOW_I",    "Flow I",           "",     NAN,  NAN,     "diag", "",      &ECLS.flow_i},
    {"FLOW_D",    "Flow D",           "",     NAN,  NAN,     "diag", "",      &ECLS.flow_d},
    /* "<action id>_<param id>": the PC fills the Flow PID fields with these */
    {"FLOWPID_Kp", "Flow Kp",         "",     NAN,  NAN,     "diag", "",      &flow_kp},
    {"FLOWPID_Ki", "Flow Ki",         "",     NAN,  NAN,     "diag", "",      &flow_ki},
    {"FLOWPID_Kd", "Flow Kd",         "",     NAN,  NAN,     "diag", "",      &flow_kd},
    {"SWEEP_OUT", "Sweep PID output", "LPM",  0.7f, 20.0f,   "diag", "",      &ECLS.sweep_out},
    {"SWEEP_E",   "Sweep error",      "mmHg", NAN,  NAN,     "diag", "",      &ECLS.sweep_e},
    {"SWEEP_P",   "Sweep P",          "",     NAN,  NAN,     "diag", "",      &ECLS.sweep_p},
    {"SWEEP_I",   "Sweep I",          "",     NAN,  NAN,     "diag", "",      &ECLS.sweep_i},
    {"SWEEP_D",   "Sweep D",          "",     NAN,  NAN,     "diag", "",      &ECLS.sweep_d},
    /* "<action id>_<param id>": the PC fills the Sweep PID fields with these */
    {"SWEEPPID_Kp", "Sweep Kp",       "",     NAN,  NAN,     "diag", "",      &sweep_kp},
    {"SWEEPPID_Ki", "Sweep Ki",       "",     NAN,  NAN,     "diag", "",      &sweep_ki},
    {"SWEEPPID_Kd", "Sweep Kd",       "",     NAN,  NAN,     "diag", "",      &sweep_kd},
};

static const ecls_sp_t setpoints[] = {
    {.id = "TEGCO2", .label = "tEGCO2", .unit = "mmHg", .min = 20.0f, .max = 60.0f, .step = 0.1f,
     .role = "main", .hint = "", .value = &tegco2, .apply = set_tegco2,
     .hard_min = 0.0f, .hard_max = 100.0f},
    {.id = "MSWEEP", .label = "Manual sweep", .unit = "LPM", .min = SWEEP_OUT_MIN, .max = SWEEP_OUT_MAX,
     .step = 0.1f, .role = "main", .hint = "", .value = &manual_sweep, .apply = set_manual_sweep},
     /* no override: the blower can't deliver more, and the original code clamps auto sweep the same */
};

static const ecls_mode_t modes[] = {
    {"SWMODE", "Sweep mode", "auto|manual", &sweep_mode, set_sweep_mode},
};

static const ecls_param_t sweep_pid_params[] = {   /* id, min, max, step, hard min, hard max */
    {"Kp", 0.0f, 10.0f,   0.01f,     0.0f, 100.0f},
    {"Ki", 0.0f, 0.001f,  0.000001f, 0.0f, 0.1f},
    {"Kd", 0.0f, 10.0f,   0.01f,     0.0f, 100.0f},
};

/* Flow PID: error in LPM, output = blower PWM 110-1000. Start-up gains Kp 250, Ki 0.3, Kd 0.04
 * (FLOW_K*_DEFAULT); the normal ranges leave room around them. PLACEHOLDERS to confirm. */
static const ecls_param_t flow_pid_params[] = {    /* id, min, max, step, hard min, hard max */
    {"Kp", 0.0f, 500.0f,  0.1f,      0.0f, 2000.0f},
    {"Ki", 0.0f, 1.0f,    0.001f,    0.0f, 10.0f},
    {"Kd", 0.0f, 1.0f,    0.001f,    0.0f, 10.0f},
};

static const ecls_act_t actions[] = {
    {"SWEEPPID", "Sweep PID", "tuning", sweep_pid_params, ECLS_COUNT(sweep_pid_params), set_sweep_pid},
    {"FLOWPID",  "Flow PID",  "tuning", flow_pid_params, ECLS_COUNT(flow_pid_params), set_flow_pid},
};

static const ecls_list_t groups[] = {     /* drawn on one plot */
    {"Sweep flow", "FLOW|FLOW_SP"},
    {"EGCO2", "EGCO2|TEGCO2"},
    {"Flow PID terms", "FLOW_P|FLOW_I|FLOW_D"},
    {"Sweep PID terms", "SWEEP_P|SWEEP_I|SWEEP_D"},
};

static const ecls_device_t device = {
    .name = "ECLS wearable", .fw = "2.0.0",
    .info = info,         .n_info = ECLS_COUNT(info),
    .sections = sections, .n_sections = ECLS_COUNT(sections),
    .ch = channels,       .n_ch = ECLS_COUNT(channels),
    .sp = setpoints,      .n_sp = ECLS_COUNT(setpoints),
    .modes = modes,       .n_modes = ECLS_COUNT(modes),
    .acts = actions,      .n_acts = ECLS_COUNT(actions),
    .groups = groups,     .n_groups = ECLS_COUNT(groups),
    .telem_ms = 200,      /* only until main.c's first ecls_cycle_done(): from then on, once per cycle */
};

/* ---- events and alarms -------------------------------------------------------------------- */
#define NO_FLOW_PWM     990.0f    /* blower at >= 99% of FLOW_OUT_MAX (1000) ... */
#define NO_FLOW_LPM     0.2f      /* ... while the measured flow stays below this ... */
#ifndef NO_FLOW_MS                /* (the PC tests shorten it) */
#define NO_FLOW_MS      10000u    /* ... for this long: NO_FLOW alarm */
#endif

static void sensor_event(const char *code, const char *what, uint16_t now, uint16_t *before)
{
    if (now != 0u && *before == 0u)
        ecls_event("warn", code, "%s read failed (error %u); blower PWM held", what, (unsigned)now);
    else if (now == 0u && *before != 0u)
        ecls_event("info", code, "%s reading again", what);
    *before = now;
}

void ecls_device_init(void)
{
    ecls_init(&device);
}

void ecls_device_poll(void)
{
    static uint16_t co2_before, flow_before;
    static uint32_t no_flow_since;
    static int no_flow_timing;

    sensor_event("SENSOR_CO2", "CO2 sensor", ECLS.co2_error, &co2_before);
    sensor_event("SENSOR_FLOW", "Flow sensor", ECLS.flow_error, &flow_before);

    uint32_t now = HAL_GetTick();
    if (ECLS.pwm >= NO_FLOW_PWM && ECLS.flow < NO_FLOW_LPM && ECLS.flow_error == 0u) {
        if (!no_flow_timing) {
            no_flow_timing = 1;
            no_flow_since = now;
        } else if (now - no_flow_since >= NO_FLOW_MS) {
            ecls_alarm("NO_FLOW", "Blower at %.0f%% but sweep flow only %.2f LPM",
                       (double)(ECLS.pwm / 10.0f), (double)ECLS.flow);
        }
    } else {
        no_flow_timing = 0;
        ecls_alarm_clear("NO_FLOW");
    }

    ecls_poll();
}

/* ---- port functions for ecls_link.c: USART3 = the ST-LINK USB cable ----------------------- */
void ecls_port_write(const char *data, size_t len)
{
    (void)HAL_UART_Transmit(&huart3, (const uint8_t *)data, (uint16_t)len, 100u);
}

uint32_t ecls_port_millis(void)
{
    return HAL_GetTick();
}

void ecls_port_uid(char out[25])
{
    static const char hex[] = "0123456789ABCDEF";
    uint32_t w[3] = {HAL_GetUIDw2(), HAL_GetUIDw1(), HAL_GetUIDw0()};
    for (int i = 0; i < 24; i++)
        out[i] = hex[(w[i / 8] >> (28 - 4 * (i % 8))) & 0xFu];
    out[24] = '\0';
}
