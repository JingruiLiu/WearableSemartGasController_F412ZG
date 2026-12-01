/*
 * control.c
 *
 *  Created on: Sep 28, 2024
 *      Author: jingruil
 */

#include "control.h"
#include "co2.h"
#include "flow.h"
#include "usart.h"
#include "datalog.h"
#include <stdio.h>
#include <math.h>

/* ==========================================================================
 * Generic PID engine
 * ========================================================================== */

void PID_Init(PID_TypeDef *pid, float Kp, float Ki, float Kd,
              float out_min, float out_max, float i_band)
{
	pid->Kp = Kp;
	pid->Ki = Ki;
	pid->Kd = Kd;
	pid->out_min = out_min;
	pid->out_max = out_max;
	pid->i_band = i_band;
	PID_Reset(pid);
}

void PID_Reset(PID_TypeDef *pid)
{
	pid->integrator = 0.0f;
	pid->prev_error = 0.0f;
	pid->prev_tick = HAL_GetTick();
	pid->p_term = 0.0f;
	pid->i_term = 0.0f;
	pid->d_term = 0.0f;
	pid->output = 0.0f;
}

void PID_HoldTime(PID_TypeDef *pid, uint32_t now_ms)
{
	/* Advance the timebase without changing the controller state. Call this
	 * while a loop is held/dormant (sensor fault, or manual mode leaving the
	 * sweep loop idle) so the next PID_Update sees a normal dt instead of the
	 * whole idle interval, which would otherwise spike the integral term. */
	pid->prev_tick = now_ms;
}

float PID_Update(PID_TypeDef *pid, float error, uint32_t now_ms)
{
	uint32_t dt_ms = now_ms - pid->prev_tick;
	if (dt_ms == 0U) {
		dt_ms = 1U;   /* same-tick guard: avoid divide-by-zero in the derivative */
	}
	float dt = (float)dt_ms;

	/* proportional */
	pid->p_term = pid->Kp * error;

	/* integral, with optional conditional anti-windup band */
	if ((pid->i_band <= 0.0f) || (fabsf(error) < pid->i_band)) {
		pid->integrator += pid->Ki * error * dt;
	} else {
		pid->integrator = 0.0f;
	}
	pid->i_term = pid->integrator;

	/* derivative */
	pid->d_term = pid->Kd * (error - pid->prev_error) / dt;

	/* sum and clamp to the configured output range */
	float out = pid->p_term + pid->i_term + pid->d_term;
	if (out < pid->out_min) {
		out = pid->out_min;
	}
	if (out > pid->out_max) {
		out = pid->out_max;
	}
	pid->output = out;

	pid->prev_error = error;
	pid->prev_tick = now_ms;

	return pid->output;
}

/* ==========================================================================
 * Sweep controller (application)
 * ========================================================================== */

/* Convert CO2 concentration (vol %) to partial pressure (mmHg) at standard
 * atmosphere (1 atm = 760 mmHg): pCO2 = (vol% / 100) * 760. */
#define ATM_PRESSURE_MMHG   760.0f
#define VOL_PCT_TO_MMHG     (ATM_PRESSURE_MMHG / 100.0f)   /* = 7.6 mmHg per vol% */
#define SAFETY_MIN_FLOW     0.7f   						   /* return safety value when sensor errors occur */

static PID_TypeDef sweep_pid;
static PID_TypeDef flow_pid;

static Sweep_ModeTypeDef sweep_mode = SWEEP_AUTO;    /* auto (PID) vs manual */
static float manual_sweep = 1.0f;                    /* Default setpoint used in manual mode */
static float target_egco2 = 40.0f;                   /* EGCO2 target [mmHg] for the outer loop */

void PID_Sweep_Init(float Kp, float Ki, float Kd)
{
	PID_Init(&sweep_pid, Kp, Ki, Kd, SWEEP_OUT_MIN, SWEEP_OUT_MAX, SWEEP_I_BAND);
}

void PID_Flow_Init(float Kp, float Ki, float Kd)
{
	PID_Init(&flow_pid, Kp, Ki, Kd, FLOW_OUT_MIN, FLOW_OUT_MAX, FLOW_I_BAND);
}

/* Enter manual sweep mode with the given setpoint. */
void Set_Manual_Sweep(float newSweep)
{
	manual_sweep = newSweep;
	sweep_mode = SWEEP_MANUAL;
}

/* Switch back to automatic (PID) sweep mode. */
void Set_PID_Sweep(void)
{
	sweep_mode = SWEEP_AUTO;
}

void Set_tEGCO2(float newEGCO2)
{
	target_egco2 = newEGCO2;
}

/* Outer loop: produce the target sweep flow rate from measured EGCO2
 * (auto mode) or from the operator-set value (manual mode). Outputs:
 *  - *sensor_error : CO2 read status (0 = ok), carried up to Flow_Control;
 *  - *currCO2      : measured CO2 partial pressure [mmHg] (0 in manual mode or on
 *                    fault), handed back for telemetry so it needn't be a global. */
static float Sweep_Setpoint(uint16_t *sensor_error, float *currCO2)
{
	float setpoint = manual_sweep;   /* also the value returned on a CO2 fault */

	*sensor_error = 0U;
	*currCO2 = 0.0f;

	float raw_co2 = Get_CO2(CO2_AFT_LUNG, sensor_error);

	*currCO2 = raw_co2 * VOL_PCT_TO_MMHG;   /* CO2 vol% -> partial pressure [mmHg] */

	if (sweep_mode == SWEEP_MANUAL) {
		setpoint = manual_sweep;
		PID_HoldTime(&sweep_pid, HAL_GetTick());   /* sweep loop is idle in manual mode */
	} else {
		if (*sensor_error != 0U) {
			/* bad CO2 read: skip the PID update so its state is not corrupted;
			 * Flow_Control will hold the last PWM on this fault. */
			return setpoint;
		}

		float error = *currCO2 - target_egco2;
		setpoint = PID_Update(&sweep_pid, error, HAL_GetTick());

		printf("[sweep_P = %.3f]", sweep_pid.p_term);
		printf("[sweep_I = %.3f]", sweep_pid.i_term);
		printf("[sweep_D = %.3f]", sweep_pid.d_term);
		printf("[sweep_E = %.3f] \r\n", error);
		printf("[pidSweep = %f] \r\n", sweep_pid.output);
	}

	printf("[Target EGCO2: %.f] \r\n", target_egco2);
	printf("[Flow Setpoint: %.3f] \r\n", setpoint);

	return setpoint;
}

/* Inner loop: drive measured flow toward the sweep setpoint; the returned
 * value is the blower PWM [0..1000].
 *
 * Risk mitigation: if either sensor read (CO2 or flow) reports an error, the
 * PID is not updated and the last valid PWM is held, so a bad reading cannot
 * drive the blower to an unsafe command. */
float Flow_Control(void)
{
	static float last_pwm = 0.0f;    /* last valid command; held on sensor fault */
	uint16_t co2_error = 0U;
	uint16_t flow_error = 0U;
	float currCO2 = 0.0f;

	float setpoint = Sweep_Setpoint(&co2_error, &currCO2);

	HAL_Delay(50);

	float currFlow = Get_Flow(&flow_error);

	uint16_t log_flags = (sweep_mode == SWEEP_MANUAL) ? LOG_FLAG_MANUAL_MODE : 0U;

	if ((co2_error != 0U) || (flow_error != 0U)) {
		uint32_t now = HAL_GetTick();
		PID_HoldTime(&sweep_pid, now);   /* keep both timebases current so recovery */
		PID_HoldTime(&flow_pid, now);    /* sees a normal dt, not the fault duration */

		/* Log the fault cycle too - "the blower held last value because the CO2
		 * read failed at t=..." is exactly the record a reviewer will ask for. */
		if (co2_error != 0U)  { log_flags |= LOG_FLAG_CO2_FAULT; }
		if (flow_error != 0U) { log_flags |= LOG_FLAG_FLOW_FAULT; }
		log_flags |= LOG_FLAG_PWM_HELD;
		Log_Sample(setpoint, currFlow, target_egco2, currCO2, last_pwm, 0.0f, log_flags);

		printf("[Sensor fault - holding last blower PWM: %f & Set point: %f L/min]\r\n", last_pwm, setpoint);
		return last_pwm;
	}

	float error = setpoint - currFlow;
	last_pwm = PID_Update(&flow_pid, error, HAL_GetTick());

	printf("[flow_P = %.3f]", flow_pid.p_term);
	printf("[flow_I = %.3f]", flow_pid.i_term);
	printf("[flow_D = %.3f] \r\n", flow_pid.d_term);
	printf("[pidFlow = %f] \r\n", flow_pid.output);
	Plot_Send(setpoint, currFlow, target_egco2, currCO2);   /* setpoint, flow, EGCO2 target, CO2 */
	Log_Sample(setpoint, currFlow, target_egco2, currCO2, last_pwm, 0.0f, log_flags);

	return last_pwm;
}
