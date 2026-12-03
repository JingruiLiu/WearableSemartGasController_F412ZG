/* ecls_link.h - ECLS-Remote device protocol v2 (docs/PROTOCOL.md) for any lab firmware.
 *
 * What this library does for you:
 *   - frames every line it sends: "seq,ms,TYPE,...*CRC\r\n" (CRC-16/CCITT-FALSE)
 *   - receives framed commands, checks their CRC, answers each with ACK or NAK, and never
 *     applies the same command twice (a resent command gets the same reply again)
 *   - answers PING, DESC, GET, SET and DO; NAK,UNKNOWN_CMD for anything else
 *   - limit overrides: a value outside its normal limits is accepted only when the command
 *     ends in ",OVERRIDE" (the operator confirmed it on the PC) AND it is inside the hard
 *     limits; nothing ever passes the hard limits
 *   - sends the descriptor (what the device is) built from YOUR tables in ecls_device.c
 *   - sends live values (T lines) every telem_ms, split so no line is longer than 128 bytes;
 *     or, if you call ecls_cycle_done() after each control cycle, once per cycle with ONE
 *     timestamp for all of that cycle's lines (the PC then files them under one moment)
 *   - events (E lines) and alarms that repeat every 10 s until you clear them
 *   - turns printf text into framed L lines, so debug output never confuses the PC
 *
 * What you provide:
 *   - the tables (ecls_device.c): channels, settable values, modes, actions, sections, groups
 *   - three small port functions (ecls_port_stm32.c): write bytes, milliseconds, unique id
 *   - calls: ecls_init() once, ecls_rx_bytes() when bytes arrive, ecls_poll() often
 *
 * Nothing here blocks except ecls_port_write(). Nothing allocates memory.
 */
#ifndef ECLS_LINK_H
#define ECLS_LINK_H

#include <stddef.h>
#include <stdint.h>

#define ECLS_PROTO           2
#define ECLS_LINE_MAX        128    /* longest framed line, "\r\n" and '\0' included */
#define ECLS_RX_RING         256    /* bytes buffered between the UART interrupt and ecls_poll() */
#define ECLS_REPLY_CACHE     4      /* replies remembered, to answer resent commands identically */
#define ECLS_MAX_ALARMS      8      /* alarms active at the same time */
#define ECLS_ALARM_REPEAT_MS 10000  /* an active alarm is sent again this often */
#define ECLS_MAX_PARAMS      6      /* parameters per action */

/* A measured value: shown, plotted, recorded. *value is read every time T lines are sent. */
typedef struct {
    const char  *id;        /* [A-Za-z0-9_], up to 12 characters, unique */
    const char  *label;     /* what the screen calls it */
    const char  *unit;      /* "" if none */
    float        min, max;  /* display range; NAN = none */
    const char  *role;      /* "main" or "diag" */
    const char  *hint;      /* "", "gauge", "tile" or "hidden" */
    const float *value;
} ecls_ch_t;

/* A value the PC may set (a target, a gain). min/max are checked HERE before apply() runs.
 * hard_min/hard_max (optional): how far an operator may OVERRIDE min/max after confirming on
 * the PC. Leave them out (both 0) and the value can never go past min/max. */
typedef struct {
    const char *id, *label, *unit;
    float       min, max, step;
    const char *role;       /* "main" or "tuning" */
    const char *hint;       /* "" or "number" */
    float      *value;      /* the current value: reported to the PC once a second */
    int       (*apply)(float v);   /* NULL: just store v. Else do it and return 0 (also update
                                      *value), or return nonzero to refuse (NAK,REFUSED). */
    float       hard_min, hard_max;   /* override bounds; both 0 = no override */
} ecls_sp_t;

/* A choice between named options, e.g. "auto|manual". *index = the current option (0-based). */
typedef struct {
    const char *id, *label;
    const char *options;    /* "auto|manual" */
    int        *index;
    int       (*apply)(int index);   /* NULL: just store. Same rules as ecls_sp_t.apply */
} ecls_mode_t;

/* An on/off switch. */
typedef struct {
    const char *id, *label;
    int        *on;
    int       (*apply)(int on);
} ecls_sw_t;

/* An action button, run by "DO,<id>,<v1>,<v2>...". Each parameter is range-checked here. */
typedef struct {
    const char *id;
    float       min, max, step;
    float       hard_min, hard_max;   /* override bounds, as for ecls_sp_t; both 0 = none */
} ecls_param_t;

typedef struct {
    const char         *id, *label;
    const char         *role;       /* "main" or "tuning" */
    const ecls_param_t *params;
    int                 n_params;
    int               (*run)(const float *args);   /* return 0 = done, nonzero = refused */
} ecls_act_t;

/* Sections (SEC) and plot groups (GRP): a name and ids joined with '|'. */
typedef struct {
    const char *name, *ids;
} ecls_list_t;

/* Fixed facts shown on the link card (sensor ids, self-test result). */
typedef struct {
    const char *label, *value;
} ecls_info_t;

typedef struct {
    const char        *name, *fw;
    const ecls_info_t *info;      int n_info;
    const ecls_list_t *sections;  int n_sections;
    const ecls_ch_t   *ch;        int n_ch;
    const ecls_sp_t   *sp;        int n_sp;
    const ecls_mode_t *modes;     int n_modes;
    const ecls_sw_t   *sw;        int n_sw;
    const ecls_act_t  *acts;      int n_acts;
    const ecls_list_t *groups;    int n_groups;
    uint32_t           telem_ms;  /* measured values every telem_ms; settables at least 1/s
                                     (not used once ecls_cycle_done() is called) */
} ecls_device_t;

#define ECLS_COUNT(a) ((int)(sizeof(a) / sizeof((a)[0])))

/* ---- port: you write these three (see ecls_port_stm32.c) ---------------------------- */
void     ecls_port_write(const char *data, size_t len);  /* send bytes to the PC link */
uint32_t ecls_port_millis(void);                         /* ms since boot (HAL_GetTick) */
void     ecls_port_uid(char out[25]);                    /* chip id as 24 hex digits + '\0' */

/* ---- calls ---------------------------------------------------------------------------- */
void ecls_init(const ecls_device_t *dev);
void ecls_rx_bytes(const uint8_t *buf, size_t n);  /* safe to call from the UART interrupt */
void ecls_poll(void);                              /* main loop (and HAL_Delay): commands, T, alarms */
void ecls_send_telemetry(void);                    /* send all values now */
/* Call once right after each control cycle (all values computed): sends all of them now, every
 * T line stamped with this one moment. From the first call on, ecls_poll() stops sending values
 * on its telem_ms timer, so each cycle goes out exactly once. Settables are included at least
 * once a second. */
void ecls_cycle_done(void);

/* Events: level "info", "warn" or "err"; code = short id like "SENSOR_CO2"; text for people. */
void ecls_event(const char *level, const char *code, const char *fmt, ...);
/* Alarms: a red banner on the PC until acknowledged. Call ecls_alarm() whenever the condition
 * is true (repeats are free: it is sent at once, then every 10 s), ecls_alarm_clear() when over. */
void ecls_alarm(const char *code, const char *fmt, ...);
void ecls_alarm_clear(const char *code);

/* printf -> framed L lines: call ecls_putchar() from __io_putchar / _write. */
void ecls_putchar(char c);
void ecls_log(const char *fmt, ...);

/* Lower level, also used by the tests. */
int      ecls_frame_send(const char *fmt, ...);
uint16_t ecls_crc16(const char *s, size_t n);

#endif /* ECLS_LINK_H */
