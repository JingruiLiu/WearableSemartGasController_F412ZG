/* Runs the firmware's protocol code (firmware/ecls_wearable: ecls_device.c + ecls_link.c) on
 * the PC: stdin/stdout are the UART, the HAL and the original setters are stand-ins. Every call to one
 * of the original setters is logged on stderr ("CALL ..."), so the tests can check that a PC command
 * calls exactly what the old [..] command did.
 *
 *   harness [normal|noflow|sensorfault]
 */
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/select.h>
#include <time.h>
#include <unistd.h>

#include "control.h"
#include "ecls_device.h"
#include "ecls_link.h"
#include "main.h"
#include "usart.h"

UART_HandleTypeDef huart3;

static struct timespec t0;
uint32_t HAL_GetTick(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint32_t)((t.tv_sec - t0.tv_sec) * 1000 + (t.tv_nsec - t0.tv_nsec) / 1000000);
}
uint32_t HAL_GetUIDw0(void) { return 0x00420033u; }
uint32_t HAL_GetUIDw1(void) { return 0x3133470Du; }
uint32_t HAL_GetUIDw2(void) { return 0x37383039u; }

int HAL_UART_Transmit(UART_HandleTypeDef *h, const uint8_t *data, uint16_t len, uint32_t timeout)
{
    (void)h; (void)timeout;
    fwrite(data, 1, len, stdout);
    fflush(stdout);
    return 0;
}

/* The original setters: logged, and they drive the pretend plant a little. */
static float target = 40.0f, manual = 1.0f;
static int manual_mode = 0;
void PID_Sweep_Init(float Kp, float Ki, float Kd) { fprintf(stderr, "CALL PID_Sweep_Init(%g,%g,%g)\n", Kp, Ki, Kd); }
void PID_Flow_Init(float Kp, float Ki, float Kd)  { fprintf(stderr, "CALL PID_Flow_Init(%g,%g,%g)\n", Kp, Ki, Kd); }
void Set_Manual_Sweep(float v) { manual = v; manual_mode = 1; fprintf(stderr, "CALL Set_Manual_Sweep(%g)\n", v); }
void Set_PID_Sweep(void)       { manual_mode = 0; fprintf(stderr, "CALL Set_PID_Sweep()\n"); }
void Set_tEGCO2(float v)       { target = v; fprintf(stderr, "CALL Set_tEGCO2(%g)\n", v); }

/* What the firmware's main loop would compute: just plausible numbers. */
static void plant(const char *scenario, uint32_t now)
{
    ECLS.flow_sp = manual_mode ? manual : 1.5f;
    ECLS.egco2 = target + 1.0f;
    ECLS.co2 = ECLS.egco2 / 7.6f;
    ECLS.temp = 23.0f;
    ECLS.humi = 40.0f;
    ECLS.sweep_out = 1.5f;
    ECLS.sweep_e = 1.0f;
    ECLS.flow_out = 400.0f;
    ECLS.pwm = 400.0f;
    ECLS.flow = ECLS.flow_sp;
    ECLS.co2_error = ECLS.flow_error = 0;
    if (strcmp(scenario, "noflow") == 0) {          /* blower flat out, no flow: NO_FLOW */
        ECLS.pwm = ECLS.flow_out = 1000.0f;
        ECLS.flow = 0.0f;
    } else if (strcmp(scenario, "sensorfault") == 0 && now > 600 && now < 1600) {
        ECLS.co2_error = 3;                         /* a CO2 read fails for a second */
    }
}

int main(int argc, char **argv)
{
    const char *scenario = argc > 1 ? argv[1] : "normal";
    clock_gettime(CLOCK_MONOTONIC, &t0);
    const char *boot = "Product Number: 0x08010301\n";   /* a printf before init, as at boot */
    for (const char *c = boot; *c; c++)
        ecls_putchar(*c);
    ecls_device_init();
    uint32_t last = 0;
    for (;;) {
        fd_set fds;
        struct timeval tv = {0, 5000};
        FD_ZERO(&fds);
        FD_SET(0, &fds);
        if (select(1, &fds, NULL, NULL, &tv) > 0) {
            uint8_t buf[256];
            ssize_t n = read(0, buf, sizeof buf);
            if (n <= 0)
                return 0;                           /* the test closed stdin */
            ecls_rx_bytes(buf, (size_t)n);
        }
        uint32_t now = HAL_GetTick();
        if (now - last >= 50) {                     /* the firmware's loop is ~600 ms; faster keeps tests short */
            last = now;
            ecls_device_poll();                     /* the order of main.c's loop */
            plant(scenario, now);                   /* Act_Blower() */
            ecls_cycle_done();
        }
    }
}
