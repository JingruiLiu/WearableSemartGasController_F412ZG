/* ecls_device.h - this firmware as ECLS-Remote sees it (protocol v2, docs/PROTOCOL.md).
 *
 * The original control code is unchanged. It only copies values it has already computed into
 * ECLS (one line each, marked "ECLS-Remote: report"), and ecls_device.c sends them, answers
 * the PC's commands by calling the firmware's own setters, and raises events/alarms.
 */
#ifndef ECLS_DEVICE_H
#define ECLS_DEVICE_H

#include <stdint.h>

/* What the original code reports. Written by control.c / co2.c, read by ecls_device.c. */
typedef struct {
    float    flow;        /* measured sweep flow [LPM] (control.c, Flow_Control) */
    float    flow_sp;     /* sweep flow setpoint [LPM]: sweep PID output in auto, manual sweep in manual */
    float    pwm;         /* blower PWM command [0..1000] returned by Flow_Control */
    float    egco2;       /* EGCO2 [mmHg] as the sweep PID uses it (control.c, Sweep_Setpoint) */
    float    co2;         /* exhaust CO2 [vol%] (co2.c, Get_CO2) */
    float    humi;        /* CO2 sensor humidity [%] (co2.c, Get_CO2) */
    float    temp;        /* CO2 sensor temperature [degC] (co2.c, Get_CO2) */
    float    flow_out, flow_e, flow_p, flow_i, flow_d;       /* flow PID (flow_e = setpoint - flow [LPM]) */
    float    sweep_out, sweep_e, sweep_p, sweep_i, sweep_d;  /* sweep PID (auto mode only) */
    uint16_t co2_error;   /* last CO2 read status, 0 = ok (Flow_Control) */
    uint16_t flow_error;  /* last flow read status, 0 = ok (Flow_Control) */
} ecls_values_t;

extern ecls_values_t ECLS;

void ecls_device_init(void);   /* once, after the PIDs are initialised (main.c USER CODE 2) */
void ecls_device_poll(void);   /* every main-loop pass: commands, events, alarms (values: ecls_cycle_done) */

#endif /* ECLS_DEVICE_H */
