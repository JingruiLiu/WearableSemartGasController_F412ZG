/* Host harness: stands in for the HAL so descriptor_snippets.c can run on the Mac. */
#include <stdio.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include <stdlib.h>
#define LINE_MAX 128
static uint32_t HAL_GetTick(void) { return 123456; }
static uint32_t HAL_GetUIDw0(void) { return 0x0E513334; }
static uint32_t HAL_GetUIDw1(void) { return 0x3F004200; }
static uint32_t HAL_GetUIDw2(void) { return 0x35353530; }
static void debug(const char *s) { fprintf(stderr, "%s", s); }
static uint32_t tx_seq = 0;
static void frame_send(const char *fields);
#include SNIPPETS   /* the snippet file minus segment M2-H, prepared by the test */
/* Phase 5's frame_send, unchanged except that it prints instead of sending to the ESP32. */
static void frame_send(const char *fields) {
	char out[LINE_MAX];
	int n = snprintf(out, sizeof out, "%lu,%lu,%s", (unsigned long)tx_seq, (unsigned long)HAL_GetTick(), fields);
	tx_seq++;
	if (n < 0 || (size_t)n > sizeof out - 6) { debug("-- frame too long, dropped --\n"); return; }
	snprintf(out + n, sizeof out - (size_t)n, "*%04X", crc16(out, (size_t)n));
	printf("%s\n", out);
}
static void cmd(const char *c) {
	char buf[96], detail[64];
	strcpy(buf, c);
	const char *err = run_command(buf, detail, sizeof detail);
	printf("# %-22s -> %s %s\n", c, err ? "NAK" : "ACK", err ? err : detail);
	if (desc_requested) { desc_requested = false; send_descriptor(); }
}
int main(void) {
	egco2_mmhg = 39.871f; sweep_lpm = 4.02f; flow_lpm = 2.384f; sweep_p = -0.0123f; sweep_i = 0.02f;
	if (crc16("123456789", 9) != 0x29B1) { printf("CRC SELF-TEST FAILED\n"); return 1; }
	cmd("DESC");
	send_telemetry();
	cmd("SET,TEGCO2,42.153"); cmd("SET,TEGCO2,99"); cmd("SET,TEGCO2,abc"); cmd("SET,TEGCO2,nan");
	cmd("SET,BLOWER1,run"); cmd("SET,BLOWER1,fast"); cmd("SET,MOTOR,1"); cmd("SET,MOTOR,2");
	cmd("SET,NOPE,1"); cmd("SET,KP"); cmd("GET"); cmd("FOO");
	send_telemetry();
	printf("# param_value(TSWEEP) = %g\n", (double)param_value("TSWEEP"));
	return 0;
}
