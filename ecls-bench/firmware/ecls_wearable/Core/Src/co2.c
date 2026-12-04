/*
 * co2.c
 *
 *  STC3x CO2 sensor together with its SHT4x temperature/humidity compensation.
 *
 *  Created on: Sep 1, 2024
 *      Author: jingruil
 */
#include "co2.h"
#include "ecls_device.h"   /* ECLS-Remote: report values (no effect on control) */

//== Defines ============================================================================

//-- Expected compensation ranges (values outside are reported, not silently used) ---
#define TEMP_MIN_C     0.0f
#define TEMP_MAX_C     65.0f
#define HUMI_MIN_RH    0.0f
#define HUMI_MAX_RH    80.0f


//== Helpers ============================================================================

/* Report (over UART) a sensor reading that falls outside its expected range.
 * Temperature and humidity should never be negative or very large, so an
 * out-of-range value flags a sensor/wiring fault rather than a real reading. */
static void report_if_abnormal(const char *name, float value, float lo, float hi)
{
	if ((value < lo) || (value > hi)) {
		printf("[Sensor Warning: %s = %.3f out of [%.1f, %.1f]]\r\n", name, value, lo, hi);
	}
}

/* Human-readable name for a CO2 sensor location (extensible for more sensors). */
static const char *CO2_SensorName(STC_AddrTypeDef location)
{
	switch (location) {
		case CO2_AFT_LUNG:
			return "Exhaust CO2";
		case CO2_BFR_LUNG:
			return "Before_lung CO2";
		default:
			return "Exhaust CO2";
	}
}


//== STC3X Code ===================================================================

void EGCO2_init(STC_AddrTypeDef location)
{
  int16_t error = 0;
  float temperature = 25.0f;   // default compensation values, overwritten on a good read
  float humidity = 50.0f;

  stc3x_select(location);

  error = stc3x_prepare_product_identifier();
  if (error) {
	  printf("Error executing stc3x_prepare_product_identifier(): %i\r\n", error);
  }

  uint32_t product_number;
  uint32_t serial_high = 0;
  uint32_t serial_low = 0;
  error = stc3x_read_product_identifier(&product_number, &serial_high, &serial_low);
  if (error) {
	  printf("Error executing stc3x_read_product_identifier(): %i\r\n", error);
  } else {
	  printf("Product Number: 0x%08lx\r\n", product_number);
  }

  // set temperature compensation
  Get_TempHumi(&temperature, &humidity);
  uint16_t temp = (uint16_t)(temperature * 200.0f);
  error = stc3x_set_temperature_raw(temp);
  if (error) {
    printf("set temperature error: %i\r\n", error);
  } else {
    printf("Set temperature to %i\r\n", temp);
  }


  stc3x_test_result_t self_test_output;
  error = stc3x_self_test(&self_test_output);
  if (error) {
	  printf("Error executing stc3x_self_test(): %i\r\n", error);
  } else {
	  printf("Self Test: 0x%04x (OK = 0x0000)\r\n", (unsigned int)self_test_output.value);
  }
/**
  * STC31-C:
   *   * 0x0010: CO₂ in N₂ for range in 0 to 100 vol%
   *   * 0x0011: CO₂ in air for range in 0 to 100 vol%
   *   * 0x0012: CO₂ in N₂ for range in 0 to 40 vol%
   *   * 0x0013: CO₂ in air for range in 0 to 40 vol%
 */
  error = stc3x_set_binary_gas(0x0013);
  if (error) {
	  printf("set gas binary error: %i\r\n", error);
  } else {
	  printf("Set binary gas to CO₂ in air for range in 0 to 40 vol%\r\n");
  }

  error = stc3x_enable_weak_filter();
  if (error != NO_ERROR) {
	  printf("error executing enable_weak_filter(): %i\n", error);
  }

  error = stc3x_enable_strong_filter();
   if (error != NO_ERROR) {
 	  printf("error executing enable_strong_filter(): %i\n", error);
   }

//  error = stc3x_forced_recalibration(0);
//  if (error != NO_ERROR) {
//	  printf("error executing forced calibration: %i\n", error);
//  }
}


float Get_CO2(STC_AddrTypeDef location, uint16_t *sensor_error)
{
  uint16_t  error = 0;
  uint16_t  gas_ticks;
  uint16_t 	temperature_ticks;

  float gas_100 = 0.0f;
  float gas_mmHg = 0.0f;   // safe default: returned if the measurement fails (see A1)
  float STC_temp;
  uint16_t lo = 0;

  float temperature = 25.0f;   // fetched fresh below; defaults used if a read fails
  float humidity = 50.0f;
  float abs_pressure = 1.01325f;   // standard atmosphere; pressure is not read here

  const char *SensorName = CO2_SensorName(location);

  stc3x_select(location);
//  stc3x_set_binary_gas(0x0003);

  // fetch fresh temp/humidity compensation instead of relying on shared globals
  Get_TempHumi(&temperature, &humidity);

  // set humidity compensation
  uint16_t humi = (uint16_t)(humidity * (65536.0f - 1.0f) / 100.0f);		//65536 = 2^16
  error = stc3x_set_relative_humidity_raw(humi);
  if (error) {
    printf("set humidity error: %i\r\n", error);
  } else {
//    printf("Set humidity to %i\r\n", humi);
  }

  // set temperature compensation
  uint16_t temp = (uint16_t)(temperature * 200.0f);
  error = stc3x_set_temperature_raw(temp);
  if (error) {
    printf("set temperature error: %i\r\n", error);
  } else {
//    printf("Set temperature to %i\r\n", temp);
  }
//===============================================================
    uint16_t pres = (uint16_t)(abs_pressure * 1000.0f);		//1 bar = 1000 mbar
    error = stc3x_set_pressure(pres);
    if (error) {
  	printf("set abs_pressure error: %i\r\n", error);
    } else {
//      printf("Set abs_pressure to %i\r\n", pres);
    }
//=================================================================

//  printf("------------------------%s_Report------------------------\r\n", SensorName);

  // Read Measurement
  error = stc3x_measure_gas_concentration_raw(&gas_ticks, &temperature_ticks, &lo);
  if (error) {
	  printf("%s Error: %i\r\n", SensorName, error);
	  printf("Local offset: %i\r\n", lo);
  } else {
	  gas_100 = 0.3f + 100.0f * ((float)gas_ticks - 16384.0f) / 32768.0f;   /* 0.3f is the baseline */
	  STC_temp = (float)temperature_ticks / 200.0f;
	  printf("%s: %f - Temperature: %f\r\n", SensorName, gas_100, STC_temp);
	  // gas_mmHg = (gas_100) * abs_pressure * (738.0f - 47.0f) / 100.0f;
	  printf("EGCO2: %f mmHg\r\n", gas_mmHg);
	  ECLS.co2 = gas_100;                      /* ECLS-Remote: report */
	  ECLS.humi = humidity;                    /* ECLS-Remote: report */
	  ECLS.temp = STC_temp;
  }

//  printf("------------------------------------------------\r\n");

  *sensor_error = error;   // report to the caller so the control loop can hold-last on fault

  return gas_100;

}

//== SHTC Code ===================================================================

void HumiTemp_Init(void){
	uint16_t error = NO_ERROR;
	uint32_t serialNumber = 0; 			// sensor serial number
	sht4x_init(SHT40_I2C_ADDR_44);

	sht4x_soft_reset();
	HAL_Delay(10);

	error = sht4x_serial_number(&serialNumber);

	if (error != NO_ERROR) {
	  printf("Error executing sht4x_prepare %i\r\n", error);
	}else{
	  printf("[SHT4 id: %lu]\r\n", serialNumber);
	}
}


void Get_TempHumi(float *temperature, float *humidity){
	uint16_t  error = NO_ERROR;        // error code

	uint16_t temperature_ticks = 0;
	uint16_t humidity_ticks = 0;

	HAL_Delay(20);
	error = sht4x_measure_high_precision_ticks(&temperature_ticks, &humidity_ticks);

	if(error != NO_ERROR){
		printf("[TempHumi Error: %i]\r\n", error);
		return;			// leave the caller's default values untouched on error
	}

	*temperature = -45.0f + 175.0f * (float)temperature_ticks / 65535.0f;		//in degC
	*humidity = -6.0f + 125.0f * (float)humidity_ticks / 65535.0f;		//in pRH

	report_if_abnormal("temperature", *temperature, TEMP_MIN_C, TEMP_MAX_C);
	report_if_abnormal("humidity", *humidity, HUMI_MIN_RH, HUMI_MAX_RH);
//		printf("[Current temperature: %f][Current relative humidity: %f]\r\n", *temperature, *humidity);

}
