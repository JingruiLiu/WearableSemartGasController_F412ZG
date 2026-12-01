/*
 * control.h
 *
 *  Created on: Sep 28, 2024
 *      Author: jingruil
 */

#ifndef CONTROL_H_
#define CONTROL_H_

#include "main.h"

/* ==========================================================================
 * Generic PID engine
 * --------------------------------------------------------------------------
 * One reusable controller: configuration and runtime state in a single object.
 * The engine is unit-agnostic - the caller supplies the error and the current
 * tick and receives the clamped output. The sweep and flow loops are just two
 * configured instances of this type.
 * ========================================================================== */
typedef struct {
	/* configuration - set once by PID_Init(), constant during run */
	float    Kp;
	float    Ki;
	float    Kd;
	float    out_min;     /* output clamp, lower bound */
	float    out_max;     /* output clamp, upper bound */
	float    i_band;      /* integrate only while |error| < i_band; <=0 => always */
	/* runtime state */
	float    integrator;
	float    prev_error;
	uint32_t prev_tick;   /* HAL tick [ms] at the previous update */
	/* last-computed terms, for telemetry */
	float    p_term;
	float    i_term;
	float    d_term;
	float    output;
} PID_TypeDef;

void  PID_Init(PID_TypeDef *pid, float Kp, float Ki, float Kd,
               float out_min, float out_max, float i_band);
float PID_Update(PID_TypeDef *pid, float error, uint32_t now_ms);
void  PID_Reset(PID_TypeDef *pid);
void  PID_HoldTime(PID_TypeDef *pid, uint32_t now_ms);

/* ==========================================================================
 * Sweep controller (application)
 * --------------------------------------------------------------------------
 * Cascade: Sweep_Setpoint() (outer: EGCO2 -> target sweep flow rate) feeds
 * Flow_Control() (inner: measured flow -> blower PWM).
 * ========================================================================== */
typedef enum
{
  SWEEP_AUTO    = 0x00U,   /* automatic (PID) sweep mode */
  SWEEP_MANUAL = 0x01U    /* manual sweep mode          */
} Sweep_ModeTypeDef;

/* Sweep loop (outer): EGCO2 -> sweep-flow setpoint */
#define SWEEP_KP_DEFAULT   0.1f
#define SWEEP_KI_DEFAULT   0.000002f
#define SWEEP_KD_DEFAULT   0.0f
#define SWEEP_OUT_MIN      0.7f
#define SWEEP_OUT_MAX      20.0f
#define SWEEP_I_BAND       0.0f      /* <=0 => always integrate */

/* Flow loop (inner): measured flow -> blower PWM [0..1000].
 * Kp folds in the former "20.8 * output" scale, so the PID output IS the PWM.
 * PLACEHOLDERS - tune on hardware; also settable at runtime via [PID] over UART. */
#define FLOW_KP_DEFAULT    250.0f
#define FLOW_KI_DEFAULT    0.3f
#define FLOW_KD_DEFAULT    0.04f
#define FLOW_OUT_MIN       110.0f
#define FLOW_OUT_MAX       1000.0f
#define FLOW_I_BAND        30.0f

void  PID_Sweep_Init(float Kp, float Ki, float Kd);
void  PID_Flow_Init(float Kp, float Ki, float Kd);
float Flow_Control(void);
void  Set_Manual_Sweep(float newSweep);
void  Set_PID_Sweep(void);
void  Set_tEGCO2(float newEGCO2);

#endif /* CONTROL_H_ */
