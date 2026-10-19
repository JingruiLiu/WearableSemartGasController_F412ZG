/* ===== Segment B: PV additions ===== */
static uint32_t tx_seq = 0;          /* seq of the next outgoing record          */
static uint32_t stat_badrx = 0;      /* inbound lines that failed framing/CRC     */
static bool     have_cmd = false;    /* has any command been applied yet?         */
static uint32_t newest_cmd_seq = 0;  /* seq of the newest command applied         */
static char     last_reply[96];      /* the reply being sent (see handle_frame)    */

/* The last few replies, so a resend gets its original answer instead of being applied
 * twice. More than one: a PING or another command can arrive between a command and its
 * resend (fixed 2026-10-19; keeping only the last one let such a resend apply again). */
#define REPLY_CACHE 4
#define NEW_PC_GAP  1000             /* seq this far below the newest = the PC app restarted */
static struct { uint32_t seq; char reply[96]; } replies[REPLY_CACHE];
static uint8_t n_replies = 0;
static uint8_t next_slot = 0;

static setpoint_t setpoints[] = {
    /* name     min     max    value      units (example limits: use your device's spec) */
    { "FLOW",     0,   7000,       0 },  /* blood flow, mL/min */
    { "SWEEP",    0,  10000,       0 },  /* gas sweep, mL/min  */
    { "FIO2",    21,    100,      21 },  /* oxygen fraction, % */
};
#define N_SETPOINTS ((int)(sizeof setpoints / sizeof setpoints[0]))

/* ===== Segment C: framing functions ===== */
static uint16_t crc16(const char *s, size_t n) {
	uint16_t crc = 0xFFFF;
	for (size_t i = 0; i < n; i++) {
		crc ^= (uint16_t)((uint8_t)s[i] << 8);
		for (int b = 0; b < 8; b++) {
			crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021)
			                     : (uint16_t)(crc << 1);
		}
	}
	return crc;
}

static void frame_send(const char *fields) {
	char out[LINE_MAX];
	int n = snprintf(out, sizeof out, "%lu,%lu,%s",
	                 (unsigned long)tx_seq, (unsigned long)HAL_GetTick(), fields);
	tx_seq++;   /* always: a missing seq on the PC = a record that never arrived */

	if (n < 0 || (size_t)n > sizeof out - 6) {
		debug("-- frame too long, dropped --\r\n");
		return;
	}
	snprintf(out + n, sizeof out - (size_t)n, "*%04X", crc16(out, (size_t)n));

	if (phase_status == PH_ONLINE) {
		esp_telem(out);
	}
}

static setpoint_t *find_setpoint(const char *name) {
	for (int i = 0; i < N_SETPOINTS; i++) {
		if (strcmp(setpoints[i].name, name) == 0) {
			return &setpoints[i];
		}
	}
	return NULL;
}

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

	if (strcmp(cmd, "GET") == 0) {
		size_t used = 0;
		for (int i = 0; i < N_SETPOINTS; i++) {
			int w = snprintf(detail + used, n - used, "%s%s=%ld",
			                 (i > 0) ? ";" : "", setpoints[i].name, (long)setpoints[i].value);
			if (w < 0 || (size_t)w >= n - used) break;
			used += (size_t)w;
		}
		return NULL;
	}

	if (strcmp(cmd, "SET") == 0) {
		if (args == NULL) return "NOARGS";
		char *val = strchr(args, ',');
		if (val == NULL) return "NOVALUE";
		*val++ = '\0';               /* args is now the name, val the number */

		char *end;
		long v = strtol(val, &end, 10);
		if (end == val || *end != '\0') return "BADNUM";

		setpoint_t *sp = find_setpoint(args);
		if (sp == NULL) return "UNKNOWN_PARAM";
		if (v < sp->min || v > sp->max) return "RANGE";

		sp->value = (int32_t)v;
		snprintf(detail, n, "%s=%ld", sp->name, v);
		return NULL;
	}

	return "UNKNOWN_CMD";
}

static void handle_frame(char *line) {
	/* 1. Find the frame: body*XXXX */
	char *star = strrchr(line, '*');
	if (star == NULL || strlen(star + 1) != 4) {
		stat_badrx++;
		frame_send("NAK,?,NOFRAME");
		return;
	}

	/* 2. Read the 4 hex digits */
	char *end;
	unsigned long want = strtoul(star + 1, &end, 16);
	if (end != star + 5) {
		stat_badrx++;
		frame_send("NAK,?,BADHEX");
		return;
	}

	/* 3. Check the CRC over everything before the '*' */
	*star = '\0';
	if (crc16(line, (size_t)(star - line)) != want) {
		stat_badrx++;
		frame_send("NAK,?,BADCRC");
		return;
	}

	/* A valid frame: proof the PC is alive. */
	last_rx_ms = HAL_GetTick();

	/* 4. Split "seq,verb,args" */
	char *comma = strchr(line, ',');
	if (comma == NULL) {
		frame_send("NAK,?,NOVERB");
		return;
	}
	*comma = '\0';
	uint32_t seq = (uint32_t)strtoul(line, &end, 10);
	if (end == line || *end != '\0') {
		frame_send("NAK,?,BADSEQ");
		return;
	}

	/* 5. Heartbeat: answered, never remembered (it isn't a command). */
	if (strcmp(comma + 1, "PING") == 0) {
		snprintf(last_reply, sizeof last_reply, "ACK,%lu,PONG", (unsigned long)seq);
		frame_send(last_reply);
		return;
	}

	/* 6. Duplicate? Repeat the earlier answer, don't apply it twice. */
	for (uint8_t i = 0; i < n_replies; i++) {
		if (replies[i].seq == seq) {
			debug("-- duplicate command, repeating its reply --\r\n");
			frame_send(replies[i].reply);
			return;
		}
	}
	if (have_cmd && seq < newest_cmd_seq) {
		if (newest_cmd_seq - seq > NEW_PC_GAP) {
			n_replies = 0;               /* the PC app restarted: start over */
			next_slot = 0;
		} else {
			/* Older than anything remembered: applying it could undo a newer command. */
			snprintf(last_reply, sizeof last_reply, "NAK,%lu,STALE", (unsigned long)seq);
			frame_send(last_reply);
			return;
		}
	}

	/* 7. Apply it and answer */
	char detail[64];
	const char *err = run_command(comma + 1, detail, sizeof detail);
	if (err != NULL) {
		snprintf(last_reply, sizeof last_reply, "NAK,%lu,%s", (unsigned long)seq, err);
	} else if (detail[0] != '\0') {
		snprintf(last_reply, sizeof last_reply, "ACK,%lu,%s", (unsigned long)seq, detail);
	} else {
		snprintf(last_reply, sizeof last_reply, "ACK,%lu", (unsigned long)seq);
	}
	have_cmd = true;
	newest_cmd_seq = seq;
	replies[next_slot].seq = seq;
	strcpy(replies[next_slot].reply, last_reply);
	next_slot = (uint8_t)((next_slot + 1) % REPLY_CACHE);
	if (n_replies < REPLY_CACHE) {
		n_replies++;
	}

	debug("TX: ");
	debug(last_reply);
	debug("\r\n");
	frame_send(last_reply);
}
