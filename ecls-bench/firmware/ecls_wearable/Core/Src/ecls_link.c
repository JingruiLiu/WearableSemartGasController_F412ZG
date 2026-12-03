/* ecls_link.c - ECLS-Remote device protocol v2. See ecls_link.h for what it does and
 * docs/PROTOCOL.md for the protocol itself. You shouldn't need to change this file: everything
 * device-specific lives in ecls_device.c and ecls_port_stm32.c.
 *
 * tests/test_ecls_link.py compiles this file on the PC and runs ECLS-Remote's checker against
 * it, so the firmware and the PC can't drift apart.
 */
#include "ecls_link.h"

#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* The longest record body that still fits a framed line: "seq,ms," can take up to 22
 * characters (two 10-digit numbers + commas), and "*XXXX\r\n\0" takes 8. */
#define BODY_MAX (ECLS_LINE_MAX - 22 - 8)
#define SLOW_MS  1000u            /* settable values are reported at least this often */

static const ecls_device_t *D;

/* ------------------------------------------------------------------ CRC + framing ----- */

/* CRC-16/CCITT-FALSE: poly 0x1021, start 0xFFFF. crc16("123456789") == 0x29B1. */
static uint16_t crc16_update(uint16_t crc, const char *s, size_t n)
{
    while (n--) {
        crc ^= (uint16_t)((uint8_t)*s++) << 8;
        for (int i = 0; i < 8; i++)
            crc = (crc & 0x8000u) ? (uint16_t)((crc << 1) ^ 0x1021u) : (uint16_t)(crc << 1);
    }
    return crc;
}

uint16_t ecls_crc16(const char *s, size_t n) { return crc16_update(0xFFFFu, s, n); }

static uint32_t tx_seq;           /* counts every line we produce: the PC sees gaps as losses */
static char     tx[ECLS_LINE_MAX];

/* Sends "seq,ms,<body>*CRC\r\n" with ms = the given time. A body that wouldn't fit is not sent,
 * but its seq is still used up, so the PC notices something is missing instead of silently
 * getting less. */
static int send_body_at(const char *body, uint32_t ms)
{
    int n = snprintf(tx, sizeof tx, "%lu,%lu,", (unsigned long)tx_seq, (unsigned long)ms);
    size_t len = strlen(body);
    tx_seq++;
    if (n < 0 || (size_t)n + len + 8 > sizeof tx)
        return -1;
    memcpy(tx + n, body, len);
    n += (int)len;
    n += snprintf(tx + n, sizeof tx - (size_t)n, "*%04X\r\n", ecls_crc16(tx, (size_t)n));
    ecls_port_write(tx, (size_t)n);
    return 0;
}

/* Same, stamped with the time it is sent. */
static int send_body(const char *body)
{
    return send_body_at(body, ecls_port_millis());
}

static char body_buf[ECLS_LINE_MAX];

int ecls_frame_send(const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    int m = vsnprintf(body_buf, sizeof body_buf, fmt, ap);
    va_end(ap);
    if (m < 0 || m >= (int)sizeof body_buf) {
        tx_seq++;
        return -1;
    }
    return send_body(body_buf);
}

/* A number as the PC expects it: "" for NAN (= no limit), else the shortest form. Float printf
 * must be on (STM32CubeIDE: MCU Settings > "Use float with printf from newlib-nano"). */
static const char *num(char *out, size_t size, float v)
{
    if (isnan(v))
        out[0] = '\0';
    else
        snprintf(out, size, "%.6g", (double)v);
    return out;
}

/* Option number idx of "auto|manual" into out. Returns 0 if there is no such option. */
static int option_text(const char *options, int idx, char *out, size_t size)
{
    const char *p = options;
    for (int i = 0; i < idx; i++) {
        p = strchr(p, '|');
        if (!p)
            return 0;
        p++;
    }
    size_t len = strcspn(p, "|");
    if (len == 0 || len >= size)
        return 0;
    memcpy(out, p, len);
    out[len] = '\0';
    return 1;
}

static int option_index(const char *options, const char *want)
{
    char opt[32];
    for (int i = 0; option_text(options, i, opt, sizeof opt); i++)
        if (strcmp(opt, want) == 0)
            return i;
    return -1;
}

/* Limits: inside min..max (NAN = no limit on that side) is always fine; outside it only with
 * OVERRIDE and inside the hard limits (if there are any). Returns 1 if v may be applied. */
static int in(float v, float lo, float hi)
{
    return !((!isnan(lo) && v < lo) || (!isnan(hi) && v > hi));
}

static int allowed(float v, float lo, float hi, float hard_lo, float hard_hi, int override)
{
    if (in(v, lo, hi))
        return 1;
    return override && hard_lo < hard_hi && in(v, hard_lo, hard_hi);
}

/* Strips a trailing ",OVERRIDE" from a command's arguments. Returns 1 if it was there. */
static int take_override(char *args)
{
    size_t n = strlen(args);
    if (n >= 9 && strcmp(args + n - 9, ",OVERRIDE") == 0) {
        args[n - 9] = '\0';
        return 1;
    }
    return 0;
}

/* A whole text is one finite number (what strtof alone doesn't check). */
static int parse_float(const char *s, float *out)
{
    char *end;
    if (!*s)
        return 0;
    float v = strtof(s, &end);
    if (end == s || *end != '\0' || !isfinite(v))
        return 0;
    *out = v;
    return 1;
}

/* ------------------------------------------------------------------- descriptor ------- */

static uint16_t desc_crc;
static int      desc_count;

/* One D record: framed and sent, and added to the END count and checksum. A record too long
 * for a line is skipped (with a note), so the PC still gets a consistent, shorter descriptor. */
static void drec(const char *fmt, ...)
{
    static char rec[ECLS_LINE_MAX];
    va_list ap;
    va_start(ap, fmt);
    int m = vsnprintf(rec, sizeof rec, fmt, ap);
    va_end(ap);
    if (m < 0 || m > BODY_MAX) {
        ecls_frame_send("L,descriptor record too long, skipped: %.40s", rec);
        return;
    }
    if (send_body(rec) != 0)
        return;
    if (desc_count > 0)
        desc_crc = crc16_update(desc_crc, "\n", 1);
    desc_crc = crc16_update(desc_crc, rec, (size_t)m);
    desc_count++;
}

static void send_descriptor(void)
{
    char uid[25], a[16], b[16], c[16];
    int i;
    desc_crc = 0xFFFFu;
    desc_count = 0;
    ecls_port_uid(uid);
    drec("D,DEV,%s,%s,%d,%s", D->name, D->fw, ECLS_PROTO, uid);
    for (i = 0; i < D->n_info; i++)
        drec("D,INFO,%s,%s", D->info[i].label, D->info[i].value);
    for (i = 0; i < D->n_sections; i++)
        drec("D,SEC,%s,%s", D->sections[i].name, D->sections[i].ids);
    for (i = 0; i < D->n_ch; i++) {
        const ecls_ch_t *x = &D->ch[i];
        drec("D,CH,%s,%s,%s,%s,%s,%s%s%s", x->id, x->label, x->unit, num(a, sizeof a, x->min),
             num(b, sizeof b, x->max), x->role, (x->hint && *x->hint) ? "," : "", x->hint ? x->hint : "");
    }
    for (i = 0; i < D->n_sp; i++) {
        const ecls_sp_t *x = &D->sp[i];
        char st[16], hard[40] = "";
        if (x->hard_min < x->hard_max)            /* ",<hint>,<hard min>,<hard max>" */
            snprintf(hard, sizeof hard, ",%s,%s", num(a, sizeof a, x->hard_min), num(b, sizeof b, x->hard_max));
        drec("D,SP,%s,%s,%s,%s,%s,%s,%s%s%s%s", x->id, x->label, x->unit, num(a, sizeof a, x->min),
             num(b, sizeof b, x->max), num(st, sizeof st, x->step), x->role,
             ((x->hint && *x->hint) || *hard) ? "," : "", x->hint ? x->hint : "", hard);
    }
    for (i = 0; i < D->n_modes; i++)
        drec("D,MODE,%s,%s,%s", D->modes[i].id, D->modes[i].label, D->modes[i].options);
    for (i = 0; i < D->n_sw; i++)
        drec("D,SW,%s,%s", D->sw[i].id, D->sw[i].label);
    for (i = 0; i < D->n_acts; i++) {
        const ecls_act_t *x = &D->acts[i];
        char params[80] = "";
        size_t len = 0;
        for (int p = 0; p < x->n_params && len < sizeof params; p++) {
            const ecls_param_t *q = &x->params[p];
            len += (size_t)snprintf(params + len, sizeof params - len, "%s%s:%s:%s:%s", p ? ";" : "",
                                    q->id, num(a, sizeof a, q->min), num(b, sizeof b, q->max),
                                    num(c, sizeof c, q->step));
            if (q->hard_min < q->hard_max && len < sizeof params)     /* ":<hard min>:<hard max>" */
                len += (size_t)snprintf(params + len, sizeof params - len, ":%s:%s",
                                        num(a, sizeof a, q->hard_min), num(b, sizeof b, q->hard_max));
        }
        drec("D,ACT,%s,%s,%s,%s", x->id, x->label, params, x->role ? x->role : "main");
    }
    for (i = 0; i < D->n_groups; i++)
        drec("D,GRP,%s,%s", D->groups[i].name, D->groups[i].ids);
    ecls_frame_send("D,END,%d,%04X", desc_count, desc_crc);
}

/* -------------------------------------------------------------------- telemetry ------- */

static char     tl[ECLS_LINE_MAX];
static size_t   tl_len;
static uint32_t tl_ms;                 /* every T line of one send_values() carries this time */

static void t_flush(void)
{
    if (tl_len > 1)
        send_body_at(tl, tl_ms);
    strcpy(tl, "T");
    tl_len = 1;
}

/* Adds ",id,value" to the T line being built; starts a new line if it wouldn't fit. */
static void t_add(const char *id, const char *val)
{
    size_t need = 2 + strlen(id) + strlen(val);
    if (tl_len + need > BODY_MAX)
        t_flush();
    tl_len += (size_t)snprintf(tl + tl_len, sizeof tl - tl_len, ",%s,%s", id, val);
}

/* All values, as one snapshot: however many T lines it takes, they all carry the same ms
 * (one clock read), so the PC files them under one moment. */
static void send_values(int settables_too, uint32_t ms)
{
    char v[24];
    int i;
    t_flush();
    tl_ms = ms;
    for (i = 0; i < D->n_ch; i++)
        if (D->ch[i].value)
            t_add(D->ch[i].id, num(v, sizeof v, *D->ch[i].value));
    if (settables_too) {
        for (i = 0; i < D->n_sp; i++)
            if (D->sp[i].value)
                t_add(D->sp[i].id, num(v, sizeof v, *D->sp[i].value));
        for (i = 0; i < D->n_modes; i++)
            if (D->modes[i].index && option_text(D->modes[i].options, *D->modes[i].index, v, sizeof v))
                t_add(D->modes[i].id, v);
        for (i = 0; i < D->n_sw; i++)
            if (D->sw[i].on)
                t_add(D->sw[i].id, *D->sw[i].on ? "1" : "0");
    }
    t_flush();
}

void ecls_send_telemetry(void) { send_values(1, ecls_port_millis()); }

/* ------------------------------------------------------------------- commands --------- */

static struct {
    int      used;
    uint32_t seq;
    char     reply[ECLS_LINE_MAX];
} cache[ECLS_REPLY_CACHE];
static int      cache_next;
static int      have_newest;
static uint32_t newest_seq;

static void remember(uint32_t seq, const char *reply)
{
    cache[cache_next].used = 1;
    cache[cache_next].seq = seq;
    memcpy(cache[cache_next].reply, reply, sizeof cache[0].reply);   /* same size, NUL-terminated */
    cache_next = (cache_next + 1) % ECLS_REPLY_CACHE;
    have_newest = 1;
    newest_seq = seq;
}

static char reply[ECLS_LINE_MAX];

#define NAK(reason) snprintf(reply, sizeof reply, "NAK,%lu,%s", (unsigned long)seq, reason)

static void cmd_set(uint32_t seq, char *args)
{
    int override = take_override(args);
    char *val = strchr(args, ',');
    char v[24];
    int i;
    if (!val) { NAK("NOVALUE"); return; }
    *val++ = '\0';
    for (i = 0; i < D->n_sp; i++) {
        const ecls_sp_t *x = &D->sp[i];
        float f;
        if (strcmp(x->id, args) != 0)
            continue;
        if (!parse_float(val, &f))                                   { NAK("BADNUM"); return; }
        if (!allowed(f, x->min, x->max, x->hard_min, x->hard_max, override)) { NAK("RANGE"); return; }
        if (x->apply ? x->apply(f) != 0 : 0)                         { NAK("REFUSED"); return; }
        if (!x->apply && x->value)
            *x->value = f;
        snprintf(reply, sizeof reply, "ACK,%lu,%s=%s", (unsigned long)seq, x->id,
                 num(v, sizeof v, x->value ? *x->value : f));
        return;
    }
    for (i = 0; i < D->n_modes; i++) {
        const ecls_mode_t *x = &D->modes[i];
        if (strcmp(x->id, args) != 0)
            continue;
        int idx = option_index(x->options, val);
        if (idx < 0)                                  { NAK("BADOPT"); return; }
        if (x->apply ? x->apply(idx) != 0 : 0)        { NAK("REFUSED"); return; }
        if (!x->apply && x->index)
            *x->index = idx;
        option_text(x->options, x->index ? *x->index : idx, v, sizeof v);
        snprintf(reply, sizeof reply, "ACK,%lu,%s=%s", (unsigned long)seq, x->id, v);
        return;
    }
    for (i = 0; i < D->n_sw; i++) {
        const ecls_sw_t *x = &D->sw[i];
        if (strcmp(x->id, args) != 0)
            continue;
        if (strcmp(val, "0") != 0 && strcmp(val, "1") != 0) { NAK("BADNUM"); return; }
        int on = val[0] == '1';
        if (x->apply ? x->apply(on) != 0 : 0)         { NAK("REFUSED"); return; }
        if (!x->apply && x->on)
            *x->on = on;
        snprintf(reply, sizeof reply, "ACK,%lu,%s=%d", (unsigned long)seq, x->id, x->on ? *x->on : on);
        return;
    }
    NAK("UNKNOWN_PARAM");
}

static void cmd_do(uint32_t seq, char *args)
{
    int override = take_override(args);
    char *rest = strchr(args, ',');
    float vals[ECLS_MAX_PARAMS];
    int n = 0;
    if (rest)
        *rest++ = '\0';
    for (int i = 0; i < D->n_acts; i++) {
        const ecls_act_t *x = &D->acts[i];
        if (strcmp(x->id, args) != 0)
            continue;
        while (rest && *rest) {                       /* split "v1,v2,v3" */
            char *next = strchr(rest, ',');
            if (next)
                *next++ = '\0';
            if (n >= ECLS_MAX_PARAMS || n >= x->n_params) { NAK("BADARGS"); return; }
            if (!parse_float(rest, &vals[n]))         { NAK("BADNUM"); return; }
            n++;
            rest = next;
        }
        if (n != x->n_params)                          { NAK("BADARGS"); return; }
        for (int p = 0; p < n; p++) {
            const ecls_param_t *q = &x->params[p];
            if (!allowed(vals[p], q->min, q->max, q->hard_min, q->hard_max, override)) { NAK("RANGE"); return; }
        }
        if (x->run && x->run(vals) != 0)              { NAK("REFUSED"); return; }
        int len = snprintf(reply, sizeof reply, "ACK,%lu,%s=", (unsigned long)seq, x->id);
        for (int p = 0; p < n && len < (int)sizeof reply; p++) {
            char v[24];
            len += snprintf(reply + len, sizeof reply - (size_t)len, "%s%s", p ? ";" : "", num(v, sizeof v, vals[p]));
        }
        if (n == 0)
            reply[len - 1] = '\0';                    /* "ACK,seq,ID" without the '=' */
        return;
    }
    NAK("UNKNOWN_PARAM");
}

/* GET: "id=value;id=value" for every settable value, or just the one asked for. */
static void cmd_get(uint32_t seq, const char *only)
{
    char v[24];
    int len = snprintf(reply, sizeof reply, "ACK,%lu,", (unsigned long)seq), start = len, i;
#define ADD(id, val)                                                                        \
    do {                                                                                    \
        if (!*only || strcmp(only, id) == 0)                                                \
            len += snprintf(reply + len, sizeof reply - (size_t)len, "%s%s=%s",             \
                            len > start ? ";" : "", id, val);                               \
    } while (0)
    for (i = 0; i < D->n_sp && len < (int)sizeof reply; i++)
        if (D->sp[i].value)
            ADD(D->sp[i].id, num(v, sizeof v, *D->sp[i].value));
    for (i = 0; i < D->n_modes && len < (int)sizeof reply; i++)
        if (D->modes[i].index && option_text(D->modes[i].options, *D->modes[i].index, v, sizeof v))
            ADD(D->modes[i].id, v);
    for (i = 0; i < D->n_sw && len < (int)sizeof reply; i++)
        if (D->sw[i].on)
            ADD(D->sw[i].id, *D->sw[i].on ? "1" : "0");
#undef ADD
    if (len >= (int)sizeof reply)
        NAK("TOOLONG");                               /* ask for the values one at a time */
    else if (*only && len == start)
        NAK("UNKNOWN_PARAM");
}

static void handle_line(char *line)
{
    size_t n = strlen(line);
    char *star = strrchr(line, '*');
    uint32_t seq = 0;
    if (!star || (size_t)(line + n - star) != 5) {
        ecls_frame_send("NAK,?,NOFRAME");
        return;
    }
    char *end;
    unsigned long want = strtoul(star + 1, &end, 16);
    if (*end != '\0') {
        ecls_frame_send("NAK,?,BADHEX");
        return;
    }
    if (ecls_crc16(line, (size_t)(star - line)) != want) {
        ecls_frame_send("NAK,?,BADCRC");
        return;
    }
    *star = '\0';
    char *cmd = strchr(line, ',');
    if (!cmd) {
        ecls_frame_send("NAK,?,NOVERB");
        return;
    }
    *cmd++ = '\0';
    if (!*line || strspn(line, "0123456789") != strlen(line)) {
        ecls_frame_send("NAK,?,BADSEQ");
        return;
    }
    seq = (uint32_t)strtoul(line, NULL, 10);

    if (strcmp(cmd, "PING") == 0) {                   /* heartbeat: answered, never remembered */
        ecls_frame_send("ACK,%lu,PONG", (unsigned long)seq);
        return;
    }
    for (int i = 0; i < ECLS_REPLY_CACHE; i++)        /* a resent command: same answer, done once */
        if (cache[i].used && cache[i].seq == seq) {
            send_body(cache[i].reply);
            return;
        }
    if (have_newest && seq < newest_seq) {
        if (newest_seq - seq > 1000) {                /* the PC app restarted: forget the old ones */
            memset(cache, 0, sizeof cache);
        } else {
            ecls_frame_send("NAK,%lu,STALE", (unsigned long)seq);   /* could undo a newer command */
            return;
        }
    }

    int desc = 0;
    if (strcmp(cmd, "DESC") == 0) {
        snprintf(reply, sizeof reply, "ACK,%lu", (unsigned long)seq);
        desc = 1;
    } else if (strncmp(cmd, "SET,", 4) == 0) {
        cmd_set(seq, cmd + 4);
    } else if (strncmp(cmd, "DO,", 3) == 0) {
        cmd_do(seq, cmd + 3);
    } else if (strcmp(cmd, "GET") == 0 || strncmp(cmd, "GET,", 4) == 0) {
        cmd_get(seq, cmd[3] ? cmd + 4 : "");
    } else {
        NAK("UNKNOWN_CMD");
    }
    remember(seq, reply);
    send_body(reply);
    if (desc)
        send_descriptor();
}

/* ------------------------------------------------------------------- receive ---------- */

static volatile uint8_t  ring[ECLS_RX_RING];
static volatile uint16_t ring_head, ring_tail;      /* written by the ISR / by ecls_poll() */
static char   rx_line[ECLS_LINE_MAX];
static size_t rx_len;
static int    rx_overflow;

void ecls_rx_bytes(const uint8_t *buf, size_t n)
{
    while (n--) {
        uint16_t next = (uint16_t)((ring_head + 1u) % ECLS_RX_RING);
        if (next == ring_tail)
            return;                                   /* full: dropped, the PC will resend */
        ring[ring_head] = *buf++;
        ring_head = next;
    }
}

static void rx_char(char c)
{
    if (c == '\r')
        return;
    if (c == '\n') {
        if (!rx_overflow && rx_len > 0) {
            rx_line[rx_len] = '\0';
            handle_line(rx_line);
        }
        rx_len = 0;
        rx_overflow = 0;
        return;
    }
    if (rx_len + 1 >= sizeof rx_line)
        rx_overflow = 1;                              /* too long: ignore up to the next '\n' */
    else
        rx_line[rx_len++] = c;
}

/* -------------------------------------------------------------- events, alarms -------- */

static void clean(char *s)                            /* one line, nothing the frame would mind */
{
    for (; *s; s++)
        if (*s == '\r' || *s == '\n')
            *s = ' ';
}

void ecls_event(const char *level, const char *code, const char *fmt, ...)
{
    char text[64];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(text, sizeof text, fmt, ap);
    va_end(ap);
    clean(text);
    ecls_frame_send("E,%s,%s,%s", level, code, text);
}

static struct {
    char     code[16];
    char     text[56];
    uint32_t last;
    int      active;
} alarms[ECLS_MAX_ALARMS];

void ecls_alarm(const char *code, const char *fmt, ...)
{
    int i, free_slot = -1;
    for (i = 0; i < ECLS_MAX_ALARMS; i++) {
        if (alarms[i].active && strcmp(alarms[i].code, code) == 0)
            break;
        if (!alarms[i].active && free_slot < 0)
            free_slot = i;
    }
    int is_new = i == ECLS_MAX_ALARMS;
    if (is_new) {
        if (free_slot < 0)
            return;                                   /* more than ECLS_MAX_ALARMS at once */
        i = free_slot;
        strncpy(alarms[i].code, code, sizeof alarms[i].code - 1);
        alarms[i].code[sizeof alarms[i].code - 1] = '\0';
        alarms[i].active = 1;
    }
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(alarms[i].text, sizeof alarms[i].text, fmt, ap);
    va_end(ap);
    clean(alarms[i].text);
    if (is_new) {                                     /* repeats are sent by ecls_poll() */
        alarms[i].last = ecls_port_millis();
        ecls_frame_send("E,alarm,%s,%s", alarms[i].code, alarms[i].text);
    }
}

void ecls_alarm_clear(const char *code)
{
    for (int i = 0; i < ECLS_MAX_ALARMS; i++)
        if (alarms[i].active && strcmp(alarms[i].code, code) == 0) {
            alarms[i].active = 0;
            ecls_frame_send("E,clear,%s", alarms[i].code);
        }
}

/* ------------------------------------------------------------------ printf -> L ------- */

static char   log_buf[BODY_MAX - 2];
static size_t log_len;

static void log_flush(void)
{
    if (log_len == 0)
        return;
    log_buf[log_len] = '\0';
    ecls_frame_send("L,%s", log_buf);
    log_len = 0;
}

void ecls_putchar(char c)
{
    if (c == '\n') {
        log_flush();
        return;
    }
    if (c == '\r')
        return;
    log_buf[log_len++] = c;
    if (log_len >= sizeof log_buf - 1)
        log_flush();                                  /* a very long line comes out in pieces */
}

void ecls_log(const char *fmt, ...)
{
    char text[BODY_MAX - 2];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(text, sizeof text, fmt, ap);
    va_end(ap);
    clean(text);
    ecls_frame_send("L,%s", text);
}

/* ------------------------------------------------------------------ init, poll -------- */

static uint32_t last_fast, last_slow;
static int      cycle_mode;            /* ecls_cycle_done() has been called: it sends the values */

void ecls_init(const ecls_device_t *dev)
{
    D = dev;
    strcpy(tl, "T");
    tl_len = 1;
    last_fast = last_slow = ecls_port_millis();
    ecls_frame_send("E,info,BOOT,%s %s started", D->name, D->fw);
}

void ecls_poll(void)
{
    static int busy;                                  /* an apply()/run() that calls HAL_Delay */
    if (!D || busy)                                   /* would come back here: don't nest */
        return;
    busy = 1;
    while (ring_tail != ring_head) {
        char c = (char)ring[ring_tail];
        ring_tail = (uint16_t)((ring_tail + 1u) % ECLS_RX_RING);
        rx_char(c);
    }
    uint32_t now = ecls_port_millis();
    if (!cycle_mode && now - last_fast >= D->telem_ms) {
        int slow = now - last_slow >= SLOW_MS;
        last_fast = now;
        if (slow)
            last_slow = now;
        send_values(slow, now);
    }
    for (int i = 0; i < ECLS_MAX_ALARMS; i++)
        if (alarms[i].active && now - alarms[i].last >= ECLS_ALARM_REPEAT_MS) {
            alarms[i].last = now;
            ecls_frame_send("E,alarm,%s,%s", alarms[i].code, alarms[i].text);
        }
    busy = 0;
}

void ecls_cycle_done(void)
{
    if (!D)
        return;
    uint32_t now = ecls_port_millis();               /* the one clock read for this cycle */
    int slow = now - last_slow >= SLOW_MS;
    cycle_mode = 1;
    last_fast = now;
    if (slow)
        last_slow = now;
    send_values(slow, now);
}
