/* Host test for firmware/lab_link/lab_link_snippets.c: runs the link code on the PC against
 * a fake ESP32 (ESP-AT bring-up + passthrough) inside a fake version of the firmware's main loop.
 *
 * Output, one per line:   PC< <frame the PC received>     (what ECLS-Remote would get)
 *                         EV  <event>                       (harness milestones)
 *                         U3  <USART3 / ST-LINK text>       (debug + the firmware's printf)
 * tests/test_lab_link.py builds this (with -DSNIPPETS="...") and checks the output.
 */
#include <stdio.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include <stdlib.h>
#include <stdarg.h>

/* ---------------------------------------------------------------- HAL stand-in */
typedef struct { int id; } USART_TypeDef;
static USART_TypeDef usart3_regs = { 3 }, usart6_regs = { 6 };
#define USART3 (&usart3_regs)
#define USART6 (&usart6_regs)
typedef struct { USART_TypeDef *Instance; } UART_HandleTypeDef;
static UART_HandleTypeDef huart3 = { USART3 }, huart6 = { USART6 };
#define HAL_MAX_DELAY 0xFFFFFFFFU
#define GPIO_PIN_RESET 0
#define GPIO_PIN_SET 1
#define ESP_RST_GPIO_Port 0
#define ESP_RST_Pin 0
#define __HAL_UART_CLEAR_OREFLAG(h) ((void)(h))
typedef enum { HAL_TICK_FREQ_1KHZ = 1 } HAL_TickFreqTypeDef;
static HAL_TickFreqTypeDef uwTickFreq = HAL_TICK_FREQ_1KHZ;
static uint32_t __get_IPSR(void) { return 0; }
static uint32_t __get_PRIMASK(void) { return 0; }
static void __disable_irq(void) {}
static void __set_PRIMASK(uint32_t m) { (void)m; }

static double sim_ms = 0;                 /* simulated time */
static void fake_esp_run(void);
static uint32_t HAL_GetTick(void) {
	sim_ms += 0.02;                       /* time passes as code runs */
	fake_esp_run();
	return (uint32_t)sim_ms;
}
static void HAL_GPIO_WritePin(int port, int pin, int v) { (void)port; (void)pin; (void)v; }
static int HAL_UART_Receive_IT(UART_HandleTypeDef *h, uint8_t *b, uint16_t n) { (void)h; (void)b; (void)n; return 0; }
static void fake_esp_from_stm32(const uint8_t *d, uint16_t n);
static int HAL_UART_Transmit(UART_HandleTypeDef *h, const uint8_t *d, uint16_t n, uint32_t t) {
	(void)t;
	sim_ms += n / 11.52;                  /* 115200 baud: blocking, like the real thing */
	if (h->Instance == USART6) {
		fake_esp_from_stm32(d, n);
	} else {
		static char u3[512]; static size_t u3n = 0;
		for (uint16_t i = 0; i < n; i++) {
			if (d[i] == '\n' || u3n >= sizeof u3 - 1) { u3[u3n] = 0; if (u3n) printf("U3  %s\n", u3); u3n = 0; }
			else if (d[i] != '\r') u3[u3n++] = (char)d[i];
		}
	}
	return 0;
}

/* ------------------------------------------------- the firmware's usart.c pieces (R-L) */
#define RX_BUF_LEN 128U
static char cmd_line[RX_BUF_LEN];
static volatile uint8_t cmd_ready = 0U;
bool Uart_InjectCommand(const char *text);

/* ----------------------------------------------------------- the code under test */
void HAL_UART_RxCpltCallback(UART_HandleTypeDef *huart);
#include SNIPPETS

/* The firmware's printf: __io_putchar sends to USART3 and (segment R-E) to link_putchar. */
static void lab_printf(const char *fmt, ...) {
	char buf[256];
	va_list ap; va_start(ap, fmt); vsnprintf(buf, sizeof buf, fmt, ap); va_end(ap);
	for (char *p = buf; *p; p++) {
		HAL_UART_Transmit(&huart3, (uint8_t *)p, 1, 10);
		link_putchar(*p);
	}
}

/* Stand-in for the firmware's Uart_ProcessCommand: a couple of the firmware's real commands and replies. */
static float t_egco2 = 40.0f;
static void Uart_ProcessCommand(void) {
	if (!cmd_ready) return;
	if (strncmp(cmd_line, "[SetEGCO2]", 10) == 0) {
		t_egco2 = strtof(cmd_line + 10, NULL);
		lab_printf("Target EGCO2 = %.3f mmHg\r\n", (double)t_egco2);
	} else {
		lab_printf("[Cmd Error: unknown command]\r\n");
	}
	cmd_ready = 0U;
}

/* ------------------------------------------------------------------- fake ESP32 */
static uint8_t to_stm[8192]; static double to_stm_at[8192]; static int to_head = 0, to_tail = 0;
static bool passthrough = false;
static bool pc_connected = true;          /* the PC end of the TCP connection */
static char esp_line[256]; static size_t esp_n = 0;
static char pc_line[256]; static size_t pc_n = 0;
static int esp_resets = 0;

static void esp_say_at(const char *s, double delay_ms) {   /* ESP32 -> STM32 */
	for (const char *p = s; *p; p++) { to_stm[to_head] = (uint8_t)*p; to_stm_at[to_head] = sim_ms + delay_ms; to_head = (to_head + 1) % 8192; }
}
static void esp_reply(const char *s, double delay_ms) {
	char b[300]; snprintf(b, sizeof b, "%s\r\n", s); esp_say_at(b, delay_ms);
}
static void fake_esp_run(void) {
	static bool busy = false;
	if (busy) return;
	busy = true;
	while (to_tail != to_head && to_stm_at[to_tail] <= sim_ms) {
		esp_rx_byte = to_stm[to_tail];
		to_tail = (to_tail + 1) % 8192;
		HAL_UART_RxCpltCallback(&huart6);
	}
	busy = false;
}
static void esp_at_line(const char *l) {
	if (strcmp(l, "AT+RST") == 0) { esp_resets++; esp_reply("OK", 2); esp_reply("ready", 300); }
	else if (strncmp(l, "AT+CWJAP", 8) == 0) { esp_reply("WIFI CONNECTED", 500); esp_reply("WIFI GOT IP", 900); esp_reply("OK", 950); }
	else if (strncmp(l, "AT+CIPSTART", 11) == 0) {
		if (pc_connected) { esp_reply("CONNECT", 50); esp_reply("OK", 60); } else { esp_reply("ERROR", 50); }
	}
	else if (strcmp(l, "AT+CIPSEND") == 0) { esp_reply("OK", 5); esp_say_at(">", 6); passthrough = true; }
	else if (strncmp(l, "AT", 2) == 0) { esp_reply("OK", 2); }
	/* "+++" leftovers and empty lines: ignored */
}
static void fake_esp_from_stm32(const uint8_t *d, uint16_t n) {
	if (n == 3 && memcmp(d, "+++", 3) == 0) { passthrough = false; esp_n = 0; return; }
	for (uint16_t i = 0; i < n; i++) {
		char c = (char)d[i];
		if (passthrough) {                /* bytes go over TCP to the PC */
			if (c == '\n') { pc_line[pc_n] = 0; if (pc_n && pc_connected) printf("PC< %s\n", pc_line); pc_n = 0; }
			else if (c != '\r' && pc_n < sizeof pc_line - 1) pc_line[pc_n++] = c;
		} else {
			if (c == '\n') { esp_line[esp_n] = 0; esp_at_line(esp_line); esp_n = 0; }
			else if (c != '\r' && esp_n < sizeof esp_line - 1) esp_line[esp_n++] = c;
		}
	}
}

/* PC -> STM32 through the passthrough: a framed command, like ECLS-Remote sends. */
static void pc_send(uint32_t seq, const char *cmd, bool corrupt) {
	char body[160], line[180];
	snprintf(body, sizeof body, "%lu,%s", (unsigned long)seq, cmd);
	unsigned crc = crc16(body, strlen(body)) ^ (corrupt ? 1u : 0u);
	snprintf(line, sizeof line, "%s*%04X\r\n", body, crc);
	if (passthrough) esp_say_at(line, 20);
}

/* ------------------------------------------------------------- the firmware's main loop */
static void lab_loop_for(double ms, bool pings) {
	double end = sim_ms + ms, next_ping = sim_ms;
	static uint32_t ping_seq = 2000000000u;
	while (sim_ms < end) {
		lab_printf("===============================================================\r\n");
		Uart_ProcessCommand();
		lab_printf("[Plot][Current Flow: %.3f] [Flow Setpoint: %.3f] \r\n", 1.5 + (sim_ms / 1000.0) * 0.01, 1.5);
		lab_printf("[Blower M2 Sweep is %lu] \r\n", 512ul);
		HAL_Delay(10);                    /* like the firmware's sensor code */
		HAL_Delay(500);                   /* like the firmware's main loop */
		if (pings && sim_ms >= next_ping && phase_status == PH_ONLINE) {
			pc_send(ping_seq++, "PING", false);
			next_ping = sim_ms + 5000;
		}
	}
}

int main(void) {
	link_init();
	lab_loop_for(12000, true);
	printf("EV  online=%d after %.0f ms\n", phase_status == PH_ONLINE, sim_ms);

	pc_send(1792390001u, "[SetEGCO2]42.5", false);
	lab_loop_for(1500, true);
	pc_send(1792390001u, "[SetEGCO2]42.5", false);    /* a resend: must not run twice */
	pc_send(1792390002u, "DESC", false);
	pc_send(1792390003u, "GET", false);
	pc_send(1792390004u, "[SetEGCO2]99", true);      /* bad CRC */
	pc_send(1792390005u, "[SetEGCO2]45", false);
	lab_loop_for(1500, true);
	pc_send(1792390001u, "[SetEGCO2]42.5", false);    /* very late resend: still recognised */
	pc_send(1792389990u, "[SetEGCO2]30", false);      /* older than anything remembered: STALE */
	pc_send(1792300000u, "[SetEGCO2]46", false);      /* far below: ECLS-Remote restarted, run it */
	lab_loop_for(3000, true);
	printf("EV  t_egco2=%.1f\n", (double)t_egco2);

	/* Delay accuracy while the link is busy */
	double t0 = sim_ms; HAL_Delay(10);
	printf("EV  HAL_Delay(10) took %.1f ms\n", sim_ms - t0);

	/* The PC stops pinging (ECLS-Remote closed): heartbeat must trip and the ladder recover */
	int resets_before = esp_resets;
	lab_loop_for(20000, false);
	printf("EV  heartbeat_recovery_resets=%d\n", esp_resets - resets_before);
	lab_loop_for(8000, true);
	printf("EV  online_again=%d dropped=%lu\n", phase_status == PH_ONLINE, (unsigned long)esp_rx_dropped);
	return 0;
}
