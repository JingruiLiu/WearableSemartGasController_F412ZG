/* M2: device descriptor for ECLS-Remote (docs/DESCRIPTOR.md), on top of Phase 5.
 *
 * Paste-in segments, like firmware/phase5/phase5_snippets.c. Each says where it goes;
 * the integration map is in docs/DESCRIPTOR.md section 7. Segments marked REPLACES swap
 * out a Phase 5 segment; everything else is new.
 *
 * The one idea to keep in mind: every limit lives in ONE table (params[] below). The
 * descriptor reports it, SET checks against it, and your control code clamps with it.
 * Change a limit there and all three agree, so the PC can never show a range the
 * firmware doesn't actually enforce.
 */

/* ===== Segment M2-A: Includes (USER CODE BEGIN Includes) ===== */
#include <stdarg.h>     /* va_list, for desc_record()'s printf-style arguments */
#include <math.h>       /* NAN, isnan(), isfinite() */


/* ===== Segment M2-B: Private typedefs (USER CODE BEGIN PTD) =====
 * REPLACES Phase 5 segment B's setpoint_t (integers) with float parameters,
 * and adds the other kinds of things a device can describe.
 */
typedef struct {            /* a measured value the PC plots: D,CH */
	const char *id;         /* name in T and SET: letters, digits, _; max 12 chars */
	const char *label;      /* what the screen shows; no , | * */
	const char *unit;       /* "" if none */
	float min, max;         /* display range (tile bar, gauge); NAN = none */
	const char *role;       /* "main" or "diag" */
	const char *hint;       /* "" (plot), "gauge", "tile" or "hidden" */
	const volatile float *value;  /* where your code keeps the live value */
} channel_t;

typedef struct {            /* a value the PC may change: D,SP */
	const char *id;
	const char *label;
	const char *unit;
	float min, max;         /* THE limits: SET rejects outside them, your clamps use them */
	float step;             /* smallest useful change (slider step on the PC) */
	const char *role;       /* "main" or "tuning" */
	float value;            /* current value; your control code reads it from here */
} param_t;

typedef struct {            /* one of several named options: D,MODE */
	const char *id;
	const char *label;
	const char *const *options;   /* e.g. {"idle", "ready", "run"} */
	uint8_t n_options;
	uint8_t value;          /* index into options[] */
} choice_t;                 /* (not "mode_t": newlib already uses that name) */

typedef struct {            /* on/off: D,SW */
	const char *id;
	const char *label;
	uint8_t on;
} switch_t;

typedef struct {            /* ids plotted together on one axis: D,GRP */
	const char *name;
	const char *ids;        /* "EGCO2|TEGCO2": a CH + an SP = value with its target */
} group_t;


/* ===== Segment M2-C: Private defines (USER CODE BEGIN PD) =====
 * CHANGES Phase 5 segment C's TELEM_PERIOD_MS: plots want more than one point a second.
 * 100 ms = 10 Hz. Each T line blocks the CPU ~8 ms while HAL_UART_Transmit sends it
 * (115200 baud), so 10 Hz with two lines costs ~16% of the time. Faster wants an
 * interrupt/DMA transmit buffer first; ask before going above ~20 Hz.
 */
#define DEVICE_NAME      "ECLS bench"
#define FW_VERSION       "0.3.0"     /* bump it whenever the tables below change */
#define TELEM_PERIOD_MS  100
/* frame_send() adds "seq,ms," (up to 22 chars) and "*XXXX" + '\0' (6) to every record,
 * and the whole line must fit LINE_MAX (128): this is what's left for the record itself. */
#define RECORD_MAX       (LINE_MAX - 28)


/* ===== Segment M2-D: Private variables (USER CODE BEGIN PV) =====
 * REPLACES Phase 5 segment D's setpoints[] (keep tx_seq, stat_badrx, have_cmd,
 * last_cmd_seq, last_reply from segment D).
 * Example tables for the bench; edit them to match your device. Order = screen order.
 */
static volatile float egco2_mmhg;      /* your sensor code writes these... */
static volatile float sweep_lpm;
static volatile float flow_lpm;
static volatile float sweep_p, sweep_i;  /* ...and your PID writes these */

static const channel_t channels[] = {
	/* id       label              unit    min  max   role    hint     value */
	{ "EGCO2",  "EGCO2",           "mmHg", 0,   100,  "main", "",      &egco2_mmhg },
	{ "SWEEP",  "Sweep Flow Rate", "LPM",  0,   20,   "main", "",      &sweep_lpm },
	{ "FLOW",   "Flow Rate",       "LPM",  0,   8,    "main", "gauge", &flow_lpm },
	{ "SW_P",   "sweep P",         "",     NAN, NAN,  "diag", "",      &sweep_p },
	{ "SW_I",   "sweep I",         "",     NAN, NAN,  "diag", "",      &sweep_i },
};

static param_t params[] = {
	/* id        label     unit    min   max    step   role      start value */
	{ "TEGCO2",  "tEGCO2", "mmHg", 10,   80,    0.1f,  "main",   40.0f },
	{ "TSWEEP",  "tSweep", "LPM",  0.7f, 20,    0.1f,  "main",   4.0f },  /* = Clamp_Sweep 0.7..20 */
	{ "KP",      "Kp",     "",     0,    10,    0.01f, "tuning", 1.2f },
};

static const char *const blower_options[] = { "idle", "ready", "run" };
static choice_t choices[] = {
	{ "BLOWER1", "Blower #1", blower_options, 3, 0 },
	{ "BLOWER2", "Blower #2", blower_options, 3, 0 },
};

static switch_t switches[] = {
	{ "MOTOR", "MotorInit", 0 },
};

static const group_t groups[] = {
	{ "CO2",   "EGCO2|TEGCO2" },
	{ "Sweep", "SWEEP|TSWEEP" },
};

#define COUNT(a) ((int)(sizeof (a) / sizeof (a)[0]))

static bool desc_requested = false;   /* set by DESC, sent right after its ACK */


/* ===== Segment M2-E: crc16 (after esp_telem(), where Phase 5 segment C's crc16 was) =====
 * REPLACES Phase 5's crc16(). Same CRC, but it can now continue from an earlier value,
 * because the descriptor checksum runs over many records. crc16(s, n) still works as before.
 */
static uint16_t crc16_update(uint16_t crc, const char *s, size_t n) {
	for (size_t i = 0; i < n; i++) {
		crc ^= (uint16_t)((uint8_t)s[i] << 8);
		for (int b = 0; b < 8; b++) {
			crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021)
			                     : (uint16_t)(crc << 1);
		}
	}
	return crc;
}

static uint16_t crc16(const char *s, size_t n) {
	return crc16_update(0xFFFF, s, n);
}


/* ===== Segment M2-F: lookups + descriptor (after frame_send(), before run_command()) ===== */
static param_t *find_param(const char *id) {
	for (int i = 0; i < COUNT(params); i++) {
		if (strcmp(params[i].id, id) == 0) return &params[i];
	}
	return NULL;
}

/* Your control code reads a target like this, so it always obeys the table:
 *     float target = param_value("TSWEEP");                                          */
static float param_value(const char *id) {
	param_t *p = find_param(id);
	return p ? p->value : NAN;
}

static choice_t *find_choice(const char *id) {
	for (int i = 0; i < COUNT(choices); i++) {
		if (strcmp(choices[i].id, id) == 0) return &choices[i];
	}
	return NULL;
}

static switch_t *find_switch(const char *id) {
	for (int i = 0; i < COUNT(switches); i++) {
		if (strcmp(switches[i].id, id) == 0) return &switches[i];
	}
	return NULL;
}

/* A number field for the descriptor: "" for NAN (= no limit), else the shortest form. */
static const char *num_field(char *buf, size_t n, float v) {
	if (isnan(v)) {
		buf[0] = '\0';
	} else {
		snprintf(buf, n, "%g", (double)v);   /* needs float printf, see section 7 */
	}
	return buf;
}

/* Send one D record and fold it into the running count + checksum (spec section 4:
 * CRC over the record texts joined with '\n'). A record that doesn't fit is skipped
 * entirely, so the count and CRC still match what the PC actually receives. */
static void desc_record(uint16_t *crc, uint16_t *count, const char *fmt, ...) {
	char rec[RECORD_MAX];
	va_list ap;
	va_start(ap, fmt);
	int n = vsnprintf(rec, sizeof rec, fmt, ap);
	va_end(ap);
	if (n < 0 || (size_t)n >= sizeof rec) {
		debug("-- descriptor record too long, skipped: shorten its label --\r\n");
		return;
	}
	if (*count > 0) {
		*crc = crc16_update(*crc, "\n", 1);
	}
	*crc = crc16_update(*crc, rec, (size_t)n);
	(*count)++;
	frame_send(rec);
}

static void send_descriptor(void) {
	uint16_t crc = 0xFFFF;
	uint16_t count = 0;
	char a[16], b[16], c[16];

	/* DEV: the 96-bit unique ID tells two identical boards apart. */
	desc_record(&crc, &count, "D,DEV,%s,%s,1,%08lX%08lX%08lX", DEVICE_NAME, FW_VERSION,
	            (unsigned long)HAL_GetUIDw2(), (unsigned long)HAL_GetUIDw1(),
	            (unsigned long)HAL_GetUIDw0());
	/* INFO lines are free text; add sensor IDs or self-test results here, e.g.:
	 * desc_record(&crc, &count, "D,INFO,Self test,%s", co2_ok ? "OK" : "FAILED");  */

	for (int i = 0; i < COUNT(channels); i++) {
		const channel_t *ch = &channels[i];
		desc_record(&crc, &count, "D,CH,%s,%s,%s,%s,%s,%s%s%s", ch->id, ch->label, ch->unit,
		            num_field(a, sizeof a, ch->min), num_field(b, sizeof b, ch->max), ch->role,
		            ch->hint[0] ? "," : "", ch->hint);
	}
	for (int i = 0; i < COUNT(params); i++) {
		const param_t *p = &params[i];
		desc_record(&crc, &count, "D,SP,%s,%s,%s,%s,%s,%s,%s", p->id, p->label, p->unit,
		            num_field(a, sizeof a, p->min), num_field(b, sizeof b, p->max),
		            num_field(c, sizeof c, p->step), p->role);
	}
	for (int i = 0; i < COUNT(choices); i++) {
		const choice_t *m = &choices[i];
		char opts[64];
		size_t used = 0;
		opts[0] = '\0';
		for (int k = 0; k < m->n_options; k++) {
			int w = snprintf(opts + used, sizeof opts - used, "%s%s", k ? "|" : "", m->options[k]);
			if (w < 0 || (size_t)w >= sizeof opts - used) break;
			used += (size_t)w;
		}
		desc_record(&crc, &count, "D,MODE,%s,%s,%s", m->id, m->label, opts);
	}
	for (int i = 0; i < COUNT(switches); i++) {
		desc_record(&crc, &count, "D,SW,%s,%s", switches[i].id, switches[i].label);
	}
	for (int i = 0; i < COUNT(groups); i++) {
		desc_record(&crc, &count, "D,GRP,%s,%s", groups[i].name, groups[i].ids);
	}

	/* END is not part of its own count or checksum. */
	char end[32];
	snprintf(end, sizeof end, "D,END,%u,%04X", (unsigned)count, (unsigned)crc);
	frame_send(end);
}


/* ===== Segment M2-G: run_command() =====
 * REPLACES Phase 5's run_command() (inside Phase 5 segment E). Adds DESC, decimal SET,
 * modes and switches. The NAK reasons are the ones the PC knows.
 */
static const char *run_command(char *cmd, char *detail, size_t n) {
	detail[0] = '\0';

	char *args = strchr(cmd, ',');
	if (args != NULL) {
		*args++ = '\0';              /* cmd is now just the verb */
	}

	if (strcmp(cmd, "PING") == 0) {
		snprintf(detail, n, "PONG");
		return NULL;
	}

	if (strcmp(cmd, "DESC") == 0) {
		/* Don't send it here: handle_frame() sends our ACK after we return, and the spec
		 * says ACK first. So just remember, and handle_frame() sends it after the ACK. */
		desc_requested = true;
		return NULL;
	}

	if (strcmp(cmd, "GET") == 0) {   /* kept for lung_logger.py; the PC uses T records */
		size_t used = 0;
		for (int i = 0; i < COUNT(params); i++) {
			int w = snprintf(detail + used, n - used, "%s%s=%g",
			                 (i > 0) ? ";" : "", params[i].id, (double)params[i].value);
			if (w < 0 || (size_t)w >= n - used) break;
			used += (size_t)w;
		}
		return NULL;
	}

	if (strcmp(cmd, "SET") == 0) {
		if (args == NULL) return "NOARGS";
		char *val = strchr(args, ',');
		if (val == NULL) return "NOVALUE";
		*val++ = '\0';               /* args is now the id, val the value text */

		param_t *p = find_param(args);
		if (p != NULL) {
			char *end;
			float v = strtof(val, &end);         /* decimals: "42.153", "-3", "1e-3" */
			if (end == val || *end != '\0' || !isfinite(v)) return "BADNUM";
			if (v < p->min || v > p->max) return "RANGE";
			p->value = v;
			snprintf(detail, n, "%s=%g", p->id, (double)v);   /* report what we applied */
			return NULL;
		}

		choice_t *m = find_choice(args);
		if (m != NULL) {
			for (int k = 0; k < m->n_options; k++) {
				if (strcmp(m->options[k], val) == 0) {
					m->value = (uint8_t)k;
					snprintf(detail, n, "%s=%s", m->id, val);
					return NULL;
				}
			}
			return "BADOPT";
		}

		switch_t *sw = find_switch(args);
		if (sw != NULL) {
			if (strcmp(val, "0") != 0 && strcmp(val, "1") != 0) return "BADNUM";
			sw->on = (uint8_t)(val[0] == '1');
			snprintf(detail, n, "%s=%c", sw->id, val[0]);
			return NULL;
		}
		return "UNKNOWN_PARAM";
	}

	return "UNKNOWN_CMD";
}


/* ===== Segment M2-H: end of handle_frame() =====
 * ADD after the final frame_send(last_reply); line of Phase 5's handle_frame().
 */
	if (desc_requested) {             /* our ACK just went out: now the descriptor */
		desc_requested = false;
		send_descriptor();
	}


/* ===== Segment M2-I: telemetry (after send_descriptor()) =====
 * Packs every live value into as few T lines as fit RECORD_MAX: channels and parameters as
 * numbers, modes as their option text, switches as 0/1 (spec section 3). Sending the
 * parameters/modes/switches every time is how the PC shows what the device ACTUALLY has,
 * not what someone last asked for.
 */
static void telem_add(char *line, size_t *used, const char *id, const char *value) {
	size_t need = strlen(id) + strlen(value) + 2;     /* ",id,value" minus the leading T */
	if (*used + need >= RECORD_MAX) {                 /* full: send it, start the next one */
		frame_send(line);
		*used = (size_t)snprintf(line, RECORD_MAX, "T");
	}
	*used += (size_t)snprintf(line + *used, RECORD_MAX - *used, ",%s,%s", id, value);
}

static void send_telemetry(void) {
	char line[RECORD_MAX];
	char v[16];
	size_t used = (size_t)snprintf(line, sizeof line, "T");

	for (int i = 0; i < COUNT(channels); i++) {
		snprintf(v, sizeof v, "%.4g", (double)*channels[i].value);
		telem_add(line, &used, channels[i].id, v);
	}
	for (int i = 0; i < COUNT(params); i++) {
		snprintf(v, sizeof v, "%g", (double)params[i].value);
		telem_add(line, &used, params[i].id, v);
	}
	for (int i = 0; i < COUNT(choices); i++) {
		telem_add(line, &used, choices[i].id, choices[i].options[choices[i].value]);
	}
	for (int i = 0; i < COUNT(switches); i++) {
		telem_add(line, &used, switches[i].id, switches[i].on ? "1" : "0");
	}
	if (used > 1) {
		frame_send(line);
	}
}

/* REPLACES the body of Phase 5 segment I's telemetry timer (inside the while loop):
 *
 *	if ((int32_t)(HAL_GetTick() - next_telem) >= 0) {
 *		next_telem += TELEM_PERIOD_MS;
 *		send_telemetry();
 *	}
 */
