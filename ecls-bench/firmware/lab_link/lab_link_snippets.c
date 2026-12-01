/* ESP32 Wi-Fi link for the ECLS lab firmware (firmware/lab_reference = origin/master).
 *
 * Paste-in segments for the firmware's Core/Src/main.c (plus one small one for usart.c). Each says
 * which USER CODE section it goes in; docs/LAB_FIRMWARE_WIFI.md has the CubeMX steps and the
 * full map. The original code is not edited except where a segment says ADD ONE LINE.
 *
 * What it does:
 *   - Brings the ESP32 up and keeps it up: the tcp_ex1 state machine and failure ladder,
 *     unchanged in behaviour (Phases 1-4, docs/LINK.md).
 *   - Every printf still goes to the ST-LINK USB port exactly as before, AND each finished
 *     line also goes over Wi-Fi as a framed record:  seq,ms,L,<the printf text>*CRC
 *     ECLS-Remote's compat adapter turns "[Plot][Current Flow: 1.234]" etc. into plots.
 *   - Commands from ECLS-Remote arrive framed (Phase 5): PING is answered here (heartbeat);
 *     The firmware's own commands ("[SetEGCO2]40", "[PID]1 0.1 0", ...) are handed to the firmware's own parser,
 *     exactly as if typed over USB, and the firmware's printf reply comes back as an L line.
 *   - The link is serviced inside HAL_Delay (see segment R-J), so the firmware's main loop, which
 *     spends most of its time in HAL_Delay(500), keeps Wi-Fi alive without being changed.
 */

/* ===== Segment R-A: USER CODE BEGIN Includes (main.c) ===== */
#include <stdbool.h>
#include <string.h>
#include <stdlib.h>


/* ===== Segment R-B: USER CODE BEGIN PTD (main.c) =====
 * Same as tcp_ex1.
 */
typedef struct {
	const char *cmd;        /* what we send */
	const char *expect;     /* the reply that means success */
	uint32_t    timeout_ms;
} at_step_t;

typedef enum { AT_IDLE, AT_WAITING, AT_OK, AT_ERROR, AT_TIMEOUT } at_status_t;
typedef enum { PH_ESCAPE, PH_HW_RESET, PH_BRING_UP, PH_ONLINE, PH_BACKOFF } phase_t;


/* ===== Segment R-C: USER CODE BEGIN PD (main.c) =====
 * tcp_ex1's settings. Put your network in the first four lines (PC_HOST = the PC running
 * ECLS-Remote; its footer shows the right address). The heartbeat is ON here (Phase 5):
 * ECLS-Remote pings every 5 s, so 15 s of silence means the link is dead.
 */
#define WIFI_SSID  "testing"
#define WIFI_PASS  "12345678"
#define PC_HOST    "172.20.10.3"
#define PC_PORT    "3333"            /* a string on purpose: it is glued into AT+CIPSTART */

#define STEP_RST             0       /* restart points in steps[] */
#define RESTART_WIFI         1
#define RESTART_TCP          6

#define BACKOFF_MS           5000
#define LONG_BACKOFF_MS      30000
#define ESC_GUARD_MS         1100    /* silence before and after "+++" */
#define ESC_FLUSH_MS         300
#define HW_RESET_PULSE_MS    100
#define READY_TIMEOUT_MS     5000
#define SW_RESET_POINT       3
#define HW_RESET_POINT       4
#define HEARTBEAT_TIMEOUT_MS 15000

#define ESP_RX_BUF_SIZE      1024    /* bytes from the ESP32, filled by the RX interrupt */
#define LINK_LINE_MAX        128     /* longest line in either direction, incl. '\0' */
/* frame_send() adds "seq,ms," (<= 22 chars) and "*XXXX" + '\0' (6): what's left for text. */
#define LINK_TEXT_MAX        (LINK_LINE_MAX - 28 - 2)   /* - 2 for the "L," */


/* ===== Segment R-D: USER CODE BEGIN PV (main.c) ===== */
static uint8_t esp_rx_byte;                         /* one byte, filled by HAL_UART_Receive_IT */
static volatile uint8_t esp_rx_buf[ESP_RX_BUF_SIZE];
static volatile uint16_t esp_rx_head = 0;           /* written by the interrupt */
static volatile uint16_t esp_rx_tail = 0;           /* read by the main code */
static volatile uint32_t esp_rx_dropped = 0;

static char char_storage[LINK_LINE_MAX];
static uint16_t char_count = 0;
static bool cipsend_detected = false;
static bool esp_loss_passthrough = false;

static at_status_t at_status = AT_IDLE;
static phase_t phase_status = PH_ESCAPE;
static const char *at_expect;
static uint32_t at_deadline;

static int step_num = STEP_RST;
static uint32_t phase_deadline = 0;
static uint8_t sub_stage = 0;
static phase_t after_backoff = PH_BRING_UP;
static int fail_count = 0;
static uint32_t last_rx_ms = 0;

/* Phase 5 framing state */
static uint32_t tx_seq = 0;            /* seq of the next record we send */

/* The last few command replies, so a resend gets its original answer instead of running
 * twice. Several, not one: a PING or another command may arrive between a command and its
 * resend (Phase 5 kept only one, which let such a resend run again). */
#define REPLY_CACHE   4
#define NEW_PC_GAP    1000             /* seq this far below the newest = ECLS-Remote restarted */
static struct { uint32_t seq; char reply[48]; } replies[REPLY_CACHE];
static uint8_t n_replies = 0;          /* how many slots are filled */
static uint8_t next_slot = 0;          /* where the next reply goes (oldest is overwritten) */
static bool have_cmd = false;
static uint32_t newest_cmd_seq = 0;

/* printf -> Wi-Fi: the line being collected, sent as one L record at '\n' */
static char text_line[LINK_TEXT_MAX + 1];
static uint16_t text_len = 0;

static bool link_started = false;      /* link_init() has run */
static bool link_busy = false;         /* inside link_poll(): don't re-enter it */

static const at_step_t steps[] = {
	/*  cmd                                                           expect   timeout */
	{ "AT+RST",                                                      "ready", 5000 },
	{ "AT",                                                          "OK",    1000 },
	{ "ATE0",                                                        "OK",    1000 },
	{ "AT+CWMODE=1",                                                 "OK",    1000 },
	{ "AT+CWRECONNCFG=1,0",                                          "OK",    1000 },
	{ "AT+CWJAP=\"" WIFI_SSID "\",\"" WIFI_PASS "\"",                "OK",    20000 },
	{ "AT+CIPMUX=0",                                                 "OK",    1000 },
	{ "AT+CIPMODE=1",                                                "OK",    1000 },
	{ "AT+CIPSTART=\"TCP\",\"" PC_HOST "\"," PC_PORT,                "OK",    10000 },
	{ "AT+CIPSEND",                                                  ">",     2000 },
};
#define N_STEPS ((int)(sizeof steps / sizeof steps[0]))


/* ===== Segment R-E: USER CODE BEGIN PFP (main.c) =====
 * ADD ONE LINE to the firmware's __io_putchar, and one prototype above it. The block then reads:
 *
 *	static void link_putchar(int ch);          <-- ADD (prototype; the function is in R-I)
 *	#ifdef __GNUC__
 *	#define PUTCHAR_PROTOTYPE int __io_putchar(int ch)
 *	...
 *	PUTCHAR_PROTOTYPE
 *	{
 *	    (void)HAL_UART_Transmit(&huart3, (uint8_t *)&ch, 1, PRINTF_UART_TIMEOUT_MS);
 *	    link_putchar(ch);                      <-- ADD: the same character, to Wi-Fi
 *	    return ch;
 *	}
 */


/* ===== Segment R-F: USER CODE BEGIN 0 (main.c), part 1: ESP32 UART plumbing =====
 * From tcp_ex1. The receive interrupt only stores bytes in a ring buffer; all the
 * work happens later, outside the interrupt.
 */
void HAL_UART_RxCpltCallback(UART_HandleTypeDef *huart) {
	if (huart->Instance == USART6) {
		uint16_t next = (esp_rx_head + 1) % ESP_RX_BUF_SIZE;
		if (next != esp_rx_tail) {
			esp_rx_buf[esp_rx_head] = esp_rx_byte;
			esp_rx_head = next;
		} else {
			esp_rx_dropped++;
		}
		HAL_UART_Receive_IT(&huart6, &esp_rx_byte, 1);
	}
}

void HAL_UART_ErrorCallback(UART_HandleTypeDef *huart) {
	if (huart->Instance == USART6) {
		__HAL_UART_CLEAR_OREFLAG(&huart6);
		HAL_UART_Receive_IT(&huart6, &esp_rx_byte, 1);
	}
	/* USART3 (the firmware's own commands) re-arms itself in USART3_IRQHandler, nothing to do here. */
}

static int rx_get(uint8_t *b) {
	if (esp_rx_head == esp_rx_tail) {
		return 0;
	}
	*b = esp_rx_buf[esp_rx_tail];
	esp_rx_tail = (esp_rx_tail + 1) % ESP_RX_BUF_SIZE;
	return 1;
}

/* Link messages go straight to USART3, NOT through printf: printf now also feeds the
 * Wi-Fi link, and the link must never talk to itself. */
static void debug(const char *s) {
	HAL_UART_Transmit(&huart3, (uint8_t *)s, strlen(s), HAL_MAX_DELAY);
}

static void esp_telem(const char *s) {
	HAL_UART_Transmit(&huart6, (uint8_t *)s, strlen(s), HAL_MAX_DELAY);
	HAL_UART_Transmit(&huart6, (uint8_t *)"\r\n", 2, HAL_MAX_DELAY);
}

static int rx_get_line(char *out, size_t maxlen) {
	uint8_t b;
	while (rx_get(&b)) {
		if (b == '\r') {
			continue;
		}
		if (b == '\n') {
			if (char_count == 0) {
				continue;
			}
			char_storage[char_count] = '\0';
			strncpy(out, char_storage, maxlen - 1);
			out[maxlen - 1] = '\0';
			char_count = 0;
			return 1;
		}
		if (char_count >= LINK_LINE_MAX - 1) {
			continue;
		}
		if (char_count == 0 && b == '>') {
			cipsend_detected = true;
			continue;
		}
		char_storage[char_count++] = (char)b;
	}
	return 0;
}

static void rx_flush(void) {
	esp_rx_tail = esp_rx_head;
	char_count = 0;
	cipsend_detected = false;
}


/* ===== Segment R-G: USER CODE BEGIN 0 (main.c), part 2: Phase 5 framing =====
 * From firmware/phase5/phase5_snippets.c, adapted: no setpoints here, because the original
 * firmware has its own commands. PING is answered here (the heartbeat); anything that
 * looks like one of the firmware's own commands ("[...]") is handed to the firmware's own parser.
 */
static uint16_t crc16(const char *s, size_t n) {
	uint16_t crc = 0xFFFF;
	for (size_t i = 0; i < n; i++) {
		crc ^= (uint16_t)((uint8_t)s[i] << 8);
		for (int b = 0; b < 8; b++) {
			crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
		}
	}
	return crc;
}

static void frame_send(const char *fields) {
	char out[LINK_LINE_MAX];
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

static const char *run_command(char *cmd, char *detail, size_t n) {
	detail[0] = '\0';
	if (cmd[0] == '[') {                 /* one of the original: [SetSweep]4 [SetEGCO2]40 [PID]1 0 0 */
		if (!Uart_InjectCommand(cmd)) {
			return "BUSY";               /* the previous command hasn't run yet */
		}
		snprintf(detail, n, "QUEUED");   /* the main loop runs it; the printf reply follows */
		return NULL;
	}
	return "UNKNOWN_CMD";                /* incl. DESC: ECLS-Remote then reads the printf text */
}

static void handle_frame(char *line) {
	char *star = strrchr(line, '*');
	if (star == NULL || strlen(star + 1) != 4) {
		frame_send("NAK,?,NOFRAME");
		return;
	}
	char *end;
	unsigned long want = strtoul(star + 1, &end, 16);
	if (end != star + 5) {
		frame_send("NAK,?,BADHEX");
		return;
	}
	*star = '\0';
	if (crc16(line, (size_t)(star - line)) != want) {
		frame_send("NAK,?,BADCRC");
		return;
	}

	last_rx_ms = HAL_GetTick();          /* a valid frame: the PC is alive */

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

	char *verb = comma + 1;
	char reply[48];

	/* Heartbeat: always answered, never remembered (it isn't a command). */
	if (strcmp(verb, "PING") == 0) {
		snprintf(reply, sizeof reply, "ACK,%lu,PONG", (unsigned long)seq);
		frame_send(reply);
		return;
	}

	/* A resend of a command we already ran: repeat its answer, don't run it again. */
	for (uint8_t i = 0; i < n_replies; i++) {
		if (replies[i].seq == seq) {
			frame_send(replies[i].reply);
			return;
		}
	}

	if (have_cmd && seq < newest_cmd_seq) {
		if (newest_cmd_seq - seq > NEW_PC_GAP) {
			n_replies = 0;                    /* ECLS-Remote restarted: start over */
			next_slot = 0;
		} else {
			/* Older than everything we remember: running it now could undo a newer
			 * command (e.g. a late resend of "set 42" arriving after "set 45"). */
			snprintf(reply, sizeof reply, "NAK,%lu,STALE", (unsigned long)seq);
			frame_send(reply);
			return;
		}
	}

	char detail[24];
	const char *err = run_command(verb, detail, sizeof detail);
	if (err != NULL) {
		snprintf(reply, sizeof reply, "NAK,%lu,%s", (unsigned long)seq, err);
	} else if (detail[0] != '\0') {
		snprintf(reply, sizeof reply, "ACK,%lu,%s", (unsigned long)seq, detail);
	} else {
		snprintf(reply, sizeof reply, "ACK,%lu", (unsigned long)seq);
	}
	replies[next_slot].seq = seq;
	strcpy(replies[next_slot].reply, reply);
	next_slot = (uint8_t)((next_slot + 1) % REPLY_CACHE);
	if (n_replies < REPLY_CACHE) {
		n_replies++;
	}
	have_cmd = true;
	newest_cmd_seq = seq;
	frame_send(reply);
}


/* ===== Segment R-H: USER CODE BEGIN 0 (main.c), part 3: the AT engine and failure ladder =====
 * From tcp_ex1, unchanged except at_poll(): when ONLINE, every line from the ESP32 is
 * now a frame from the PC and goes to handle_frame().
 */
static void at_send(const char *cmd, const char *expect, uint32_t timeout_ms) {
	cipsend_detected = false;
	debug(">> ");
	debug(cmd);
	debug("\r\n");
	HAL_UART_Transmit(&huart6, (uint8_t *)cmd, strlen(cmd), HAL_MAX_DELAY);
	HAL_UART_Transmit(&huart6, (uint8_t *)"\r\n", 2, HAL_MAX_DELAY);
	at_expect = expect;
	at_deadline = HAL_GetTick() + timeout_ms;
	at_status = AT_WAITING;
}

static at_status_t at_poll(void) {
	char line[LINK_LINE_MAX];
	while (rx_get_line(line, sizeof line)) {
		if (phase_status == PH_ONLINE) {
			if (strcmp(line, "ERROR") == 0 || strcmp(line, "ready") == 0) {
				esp_loss_passthrough = true;     /* the ESP32 dropped out of passthrough */
				debug("<< ");
				debug(line);
				debug("\r\n");
			} else {
				handle_frame(line);              /* a command from ECLS-Remote */
			}
			continue;
		}
		debug("<< ");
		debug(line);
		debug("\r\n");
		if (at_status != AT_WAITING) {
			continue;
		}
		if (strcmp(line, at_expect) == 0) {
			at_status = AT_OK;
		} else if (strcmp(line, "ERROR") == 0 || strcmp(line, "FAIL") == 0) {
			at_status = AT_ERROR;
		}
	}
	if (at_status == AT_WAITING && strcmp(at_expect, ">") == 0 && cipsend_detected) {
		at_status = AT_OK;
	} else if (at_status == AT_WAITING && (int32_t)(HAL_GetTick() - at_deadline) >= 0) {
		at_status = AT_TIMEOUT;
	}
	return at_status;
}

static void at_wait_for(const char *expect, uint32_t timeout_ms) {
	at_expect = expect;
	at_deadline = HAL_GetTick() + timeout_ms;
	at_status = AT_WAITING;
}

static void start_bring_up(int from_step) {
	at_status = AT_IDLE;
	cipsend_detected = false;
	step_num = from_step;
	phase_status = PH_BRING_UP;
}

static void enter_backoff(uint32_t wait_ms, phase_t next) {
	at_status = AT_IDLE;
	after_backoff = next;
	phase_deadline = HAL_GetTick() + wait_ms;
	phase_status = PH_BACKOFF;
}

static void start_passthrough_escape(void) {
	debug("-- software reset: +++ then AT+RST --\r\n");
	at_status = AT_IDLE;
	sub_stage = 0;
	phase_deadline = HAL_GetTick() + ESC_GUARD_MS;
	phase_status = PH_ESCAPE;
}

static void start_hw_reset(void) {
	debug("-- hardware reset: sending signal to ESP32 Rst pin --\r\n");
	at_status = AT_IDLE;
	HAL_GPIO_WritePin(ESP_RST_GPIO_Port, ESP_RST_Pin, GPIO_PIN_RESET);
	sub_stage = 0;
	phase_deadline = HAL_GetTick() + HW_RESET_PULSE_MS;
	phase_status = PH_HW_RESET;
}

/* FAILURE LADDER (tcp_ex1): 1-2 retry the failed part after 5 s; 3 +++ and AT+RST;
 * 4 hardware reset now; 5+ hardware reset every 30 s. */
static void on_failure(const char *what) {
	fail_count++;
	char msg[160];
	snprintf(msg, sizeof msg, "-- failure %d: %s --\r\n", fail_count, what);
	debug(msg);
	if (fail_count < SW_RESET_POINT) {
		step_num = (step_num >= RESTART_TCP) ? RESTART_TCP : RESTART_WIFI;
		enter_backoff(BACKOFF_MS, PH_BRING_UP);
	} else if (fail_count == SW_RESET_POINT) {
		enter_backoff(BACKOFF_MS, PH_ESCAPE);
	} else {
		enter_backoff((fail_count == HW_RESET_POINT) ? 0 : LONG_BACKOFF_MS, PH_HW_RESET);
	}
}


/* ===== Segment R-I: USER CODE BEGIN 0 (main.c), part 4: link_poll, link_init, link_putchar ===== */

/* One step of the link: tcp_ex1's while(1) body, moved into a function so it can run
 * from anywhere (it's called from HAL_Delay, segment R-J). Never blocks for long. */
static void link_poll(void) {
	if (!link_started || link_busy) {
		return;                         /* not started yet, or already running (no recursion) */
	}
	link_busy = true;
	at_status_t st = at_poll();

	switch (phase_status) {
	case PH_ESCAPE:
		if ((int32_t)(HAL_GetTick() - phase_deadline) < 0) {
			break;
		}
		if (sub_stage == 0) {
			HAL_UART_Transmit(&huart6, (uint8_t *)"+++", 3, HAL_MAX_DELAY);
			phase_deadline = HAL_GetTick() + ESC_GUARD_MS;
			sub_stage = 1;
		} else if (sub_stage == 1) {
			HAL_UART_Transmit(&huart6, (uint8_t *)"\r\n", 2, HAL_MAX_DELAY);
			phase_deadline = HAL_GetTick() + ESC_FLUSH_MS;
			sub_stage = 2;
		} else {
			rx_flush();
			start_bring_up(STEP_RST);
		}
		break;

	case PH_BRING_UP:
		if (st == AT_IDLE && step_num < N_STEPS) {
			at_send(steps[step_num].cmd, steps[step_num].expect, steps[step_num].timeout_ms);
		} else if (st == AT_OK) {
			step_num++;
			at_status = AT_IDLE;
			cipsend_detected = false;
			if (step_num == N_STEPS) {
				debug("-- All steps DONE, online --\r\n");
				fail_count = 0;
				last_rx_ms = HAL_GetTick();
				phase_status = PH_ONLINE;
			}
		} else if (st == AT_ERROR || st == AT_TIMEOUT) {
			on_failure(steps[step_num].cmd);
		}
		break;

	case PH_HW_RESET:
		if (sub_stage == 0) {
			if ((int32_t)(HAL_GetTick() - phase_deadline) >= 0) {
				HAL_GPIO_WritePin(ESP_RST_GPIO_Port, ESP_RST_Pin, GPIO_PIN_SET);
				rx_flush();
				at_wait_for("ready", READY_TIMEOUT_MS);
				sub_stage = 1;
			}
		} else if (st == AT_OK) {
			debug("-- ESP32 REBOOT SUCCESSFUL! --\r\n");
			start_bring_up(RESTART_WIFI);
		} else if (st == AT_ERROR || st == AT_TIMEOUT) {
			on_failure("no \"ready\" after hardware reset");
		}
		break;

	case PH_ONLINE:
		if (esp_loss_passthrough) {
			esp_loss_passthrough = false;
			debug("-- ESP32 left passthrough, re-running WiFi bring-up --\r\n");
			start_bring_up(RESTART_WIFI);
			break;
		}
		if (HAL_GetTick() - last_rx_ms >= HEARTBEAT_TIMEOUT_MS) {
			if (fail_count < SW_RESET_POINT - 1) {
				fail_count = SW_RESET_POINT - 1;    /* a dead link goes straight to rung 2 */
			}
			on_failure("no heartbeat from PC");
		}
		break;

	case PH_BACKOFF:
		if ((int32_t)(HAL_GetTick() - phase_deadline) >= 0) {
			if (after_backoff == PH_ESCAPE) {
				start_passthrough_escape();
			} else if (after_backoff == PH_HW_RESET) {
				start_hw_reset();
			} else {
				debug("-- Now retrying --\r\n");
				start_bring_up(step_num);
			}
		}
		break;
	}
	link_busy = false;
}

/* Call once, after the MX_..._Init() calls (segment R-K). */
static void link_init(void) {
	HAL_UART_Receive_IT(&huart6, &esp_rx_byte, 1);
	start_passthrough_escape();          /* put the ESP32 in a known state */
	link_started = true;
}

/* Every printf character also comes here (segment R-E). Characters are collected into a
 * line; at '\n' the line goes to the PC as one L record. Lines too long for one record are
 * sent in pieces. While Wi-Fi is down, frame_send() drops them (the PC sees the gap). */
static void link_putchar(int ch) {
	if (ch == '\r') {
		return;
	}
	if (ch != '\n') {
		text_line[text_len++] = (char)ch;
		if (text_len < LINK_TEXT_MAX) {
			return;                       /* keep collecting */
		}
	}
	if (text_len == 0) {
		return;                           /* empty line: nothing to send */
	}
	char rec[LINK_TEXT_MAX + 3];
	text_line[text_len] = '\0';
	snprintf(rec, sizeof rec, "L,%s", text_line);
	text_len = 0;
	frame_send(rec);
}


/* ===== Segment R-J: USER CODE BEGIN 4 (main.c): HAL_Delay that keeps the link alive =====
 * ST's HAL_Delay is declared __weak: a function with the same name anywhere in the project
 * replaces it, with no other change needed. This one waits exactly like ST's, but runs
 * link_poll() while waiting. So every HAL_Delay in the original code (the 500 ms in the firmware's main loop,
 * the 10 ms waits in the sensor code) now services the Wi-Fi link.
 *
 * Effect on timing: a wait can run a few ms long if a line is being sent to the ESP32 at
 * that moment (~8 ms per line at 115200). The firmware's waits are all "at least N ms" waits, so
 * that is safe. Inside an interrupt handler (IPSR != 0) it never polls, it only waits.
 */
void HAL_Delay(uint32_t Delay) {
	uint32_t tickstart = HAL_GetTick();
	uint32_t wait = Delay;
	if (wait < HAL_MAX_DELAY) {
		wait += (uint32_t)uwTickFreq;     /* the same +1 tick as ST's version */
	}
	while ((HAL_GetTick() - tickstart) < wait) {
		if (__get_IPSR() == 0U) {
			link_poll();
		}
	}
}


/* ===== Segment R-K: USER CODE BEGIN 2 (main.c) =====
 * ADD ONE LINE as the first line of USER CODE 2, before the firmware's Uart_RxAgain(&huart3):
 */
	link_init();                         /* start the ESP32 link; it then runs inside HAL_Delay */


/* ===== Segment R-L: usart.h USER CODE BEGIN Prototypes, and usart.c USER CODE BEGIN 1 =====
 * Lets main.c hand a command to the firmware's parser, exactly as if it had arrived on USART3.
 * It fills the same cmd_line / cmd_ready the firmware's RX interrupt fills, so Uart_ProcessCommand()
 * runs it on its next pass through the firmware's main loop. Interrupts are paused for the few
 * instructions of the copy, so the firmware's RX interrupt can't write cmd_line at the same moment.
 *
 * In usart.h (USER CODE BEGIN Prototypes):
 *	bool Uart_InjectCommand(const char *text);      // needs #include <stdbool.h> in usart.h
 *
 * In usart.c (USER CODE BEGIN 1, e.g. after Uart_ProcessCommand):
 */
bool Uart_InjectCommand(const char *text)
{
	bool queued = false;
	uint32_t primask = __get_PRIMASK();   /* remember whether interrupts were on */
	__disable_irq();
	if (cmd_ready == 0U) {                /* same rule as the firmware's ISR: never overwrite a pending one */
		strncpy(cmd_line, text, RX_BUF_LEN - 1U);
		cmd_line[RX_BUF_LEN - 1U] = '\0';
		cmd_ready = 1U;
		queued = true;
	}
	__set_PRIMASK(primask);               /* interrupts back exactly as they were */
	return queued;
}
