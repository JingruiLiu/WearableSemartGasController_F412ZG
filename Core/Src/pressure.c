/*
 * pressure.c
 *
 *  ABP2 absolute-pressure sensor, read as an analog voltage via ADC1.
 *
 *  Created on: Sep 1, 2024
 *      Author: jingruil
 */
#include "pressure.h"

//== Defines ============================================================================

#define VSS 			5		// Supply voltage of ABP2
//// Factors from data sheet (ABP2MANT010BAAA5XX)
//#define P_MIN			0		// minimum value of pressure range [bar]
//#define P_MAX			10		// maximum value of pressure range [bar]
//#define VOUT_MIN        0.1 * VSS	// Output min. = output at minimum pressure [VDDA]
//#define VOUT_MAX        0.9 * VSS   // Output max. = output at maximum pressure [VDDA]

// Factors from data sheet (ABP2LANT030PGAA5XX)
#define P_MIN			0		// minimum value of pressure range [psi]
#define P_MAX			30		// maximum value of pressure range [psi]
#define VOUT_MIN        (0.1f * VSS)	// Output min. = output at minimum pressure [VDDA]
#define VOUT_MAX        (0.9f * VSS)   // Output max. = output at maximum pressure [VDDA]

//-- Expected reading range (values outside are reported, not silently used) ---
#define PRES_MIN_BAR   0.5f
#define PRES_MAX_BAR   1.5f


//== Helpers ============================================================================

/* Report (over UART) a sensor reading that falls outside its expected range.
 * Pressure should never be negative or very large, so an out-of-range value
 * flags a sensor/wiring fault rather than a real reading. */
static void report_if_abnormal(const char *name, float value, float lo, float hi)
{
	if ((value < lo) || (value > hi)) {
		printf("[Sensor Warning: %s = %.3f out of [%.1f, %.1f]]\r\n", name, value, lo, hi);
	}
}


//== ABP2 Code ===================================================================

float Get_Pressure(void)
{
	uint16_t ADC_Value;			// digital pressure reading [VDDA]
	float vout;					// true voltage output from ABP2
	float p_mmHg;
	float abs_pressure = 1.01325f;		//in bar  1.01325 (default: standard atmosphere)

	if (HAL_ADC_Start(&hadc1) != HAL_OK) {
		printf("[Pressure Error: ADC start failed]\r\n");
		return abs_pressure;
	}
	if (HAL_ADC_PollForConversion(&hadc1, 50) != HAL_OK) {   // Wait for conversion, 50ms
		printf("[Pressure Error: ADC conversion timeout]\r\n");
		return abs_pressure;
	}

	if(HAL_IS_BIT_SET(HAL_ADC_GetState(&hadc1), HAL_ADC_STATE_REG_EOC)){
		ADC_Value = HAL_ADC_GetValue(&hadc1);   // Get digital value
		vout = ADC_Value * 3.3f / 4095.0f;			// Get true voltage value from ABP2

//		printf("ADC1 Reading : %d \r\n", ADC_Value);
//		printf("PA3 True Voltage value : %.4f \r\n", vout);

		abs_pressure = ((vout - VOUT_MIN) * (P_MAX - P_MIN)) / (VOUT_MAX - VOUT_MIN)+ P_MIN;
		report_if_abnormal("pressure", abs_pressure, PRES_MIN_BAR, PRES_MAX_BAR);
//		p_mmHg = abs_pressure * 750.062;		// 1 bar = 750.1 mmHg
		p_mmHg = abs_pressure * 51.7149f - 3.9f;		// 1 psi = 51.7149 mmHg
		printf("[%.4f \r\n", p_mmHg);
	}

	HAL_Delay(10);			// wait 10ms

	return abs_pressure;
}
