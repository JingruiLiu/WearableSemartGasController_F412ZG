/*
 * gas.c
 *
 *  Created on: Sep 1, 2024
 *      Author: jingruil
 */
#include "gas.h"

//== Defines ============================================================================

#define STC_TIMEOUT			200

//-- Flow Module Define --------------------------------------------------
// Offset and scale factors from data sheet (SFM3400)
#define OFFSET_FLOW   32768.0F   // offset flow
#define SCALE_FLOW    800.0F     // scale factor flow

//-- Pressure Module Define --------------------------------------------------
#define VSS 			5		// Supply voltage of ABP2
//// Factors from data sheet (ABP2MANT010BAAA5XX)
//#define P_MIN			0		// minimum value of pressure range [bar]
//#define P_MAX			10		// maximum value of pressure range [bar]
//#define VOUT_MIN        0.1 * VSS	// Output min. = output at minimum pressure [VDDA]
//#define VOUT_MAX        0.9 * VSS   // Output max. = output at maximum pressure [VDDA]

// Factors from data sheet (ABP2LANT030PGAA5XX)
#define P_MIN			0		// minimum value of pressure range [psi]
#define P_MAX			30		// maximum value of pressure range [psi]
#define VOUT_MIN        0.1 * VSS	// Output min. = output at minimum pressure [VDDA]
#define VOUT_MAX        0.9 * VSS   // Output max. = output at maximum pressure [VDDA]
//-- Temperature & Humidity Module Define --------------------------------------------------


//== Variables ============================================================================

float    temperature; // temperature
float    humidity;    // relative humidity
float    absolue_pressure = 1.01325;		//in bar  1.01325


//== ABP2 Code ===================================================================

void Get_Pressure(void)
{
	uint16_t ADC_Value;			// digital pressure reading [VDDA]
	float vout;					// true voltage output from ABP2
	float p_mmHg;

	HAL_ADC_Start(&hadc1);     // Start ADC
	HAL_ADC_PollForConversion(&hadc1, 50);   // Wait for conversion accomplished, 50ms


	if(HAL_IS_BIT_SET(HAL_ADC_GetState(&hadc1), HAL_ADC_STATE_REG_EOC)){
		ADC_Value = HAL_ADC_GetValue(&hadc1);   // Get digital value
		vout = ADC_Value * 3.3f / 4095;			// Get true voltage value from ABP2

//		printf("ADC1 Reading : %d \r\n", ADC_Value);
//		printf("PA3 True Voltage value : %.4f \r\n", vout);

		absolue_pressure = ((vout - VOUT_MIN) * (P_MAX - P_MIN)) / (VOUT_MAX - VOUT_MIN)+ P_MIN;
//		p_mmHg = absolue_pressure * 750.062;		// 1 bar = 750.1 mmHg
		p_mmHg = absolue_pressure * 51.7149 - 3.9;		// 1 psi = 51.7149 mmHg
		printf("[%.4f \r\n", p_mmHg);
	}

	HAL_Delay(10);			// wait 10ms

}


//== STC HAL_I2C Code ===================================================================

HAL_StatusTypeDef STC_IsDeviceReady(I2C_HandleTypeDef *hi2c, STC_AddrTypeDef STC_address)
{
	uint32_t Trials = 10;
	return HAL_I2C_IsDeviceReady(&hi2c2, STC_address, Trials, STC_TIMEOUT);
}
//-----------------------STC3X TEST--------------------------------//

void CO2_Setup(void)
{
	STC_Init(CO2_AFT_LUNG);
//	STC_Init(CO2_BFR_LUNG);

}


//TODO: somehow if it's set to 0x0011, it can't measure anything
void STC_Init(STC_AddrTypeDef location)
{
  int16_t error = 0;

  stc3x_select(location);

  error = stc3x_prepare_product_identifier();
  if (error) {
	  printf("Error executing stc3x_prepare_product_identifier(): %i\r\n", error);
  }

  uint32_t product_number;
  uint32_t  serial[8];
  error = stc3x_read_product_identifier(&product_number, serial, (uint32_t)8);
  if (error) {
	  printf("Error executing stc3x_read_product_identifier(): %i\r\n", error);
  } else {
	  printf("Product Number: 0x%08x\r\n", product_number);
  }

  // set temperature compensation
  Get_TempHumi();
  uint16_t temp = temperature * 200;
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
	  printf("Self Test: 0x%04x (OK = 0x0000)\r\n", self_test_output);
  }
/**
  * STC31-C:
   *   * 0x0010: CO₂ in N₂ for range in 0 to 100 vol%
   *   * 0x0011: CO₂ in air for range in 0 to 100 vol%
   *   * 0x0012: CO₂ in N₂ for range in 0 to 40 vol%
   *   * 0x0013: CO₂ in air for range in 0 to 40 vol%
 */
  error = stc3x_set_binary_gas(0x0001);
  if (error) {
	  printf("set gas binary error: %i\r\n", error);
  } else {
	  printf("Set binary gas to 0x0001\r\n");
  }

  error = stc3x_enable_weak_filter();
  if (error != NO_ERROR) {
	  printf("error executing enable_weak_filter(): %i\n", error);
  }

  error = stc3x_forced_recalibration(0);
  if (error != NO_ERROR) {
	  printf("error executing forced calibration: %i\n", error);
  }
}


float Get_CO2(STC_AddrTypeDef location)
{
  uint16_t  error = 0;
  uint16_t  gas_ticks;
  uint16_t 	temperature_ticks;

  float gas;
  float STC_temp;
  uint16_t lo = 0;
  char *SensorName;

  stc3x_select(location);
//  stc3x_set_binary_gas(0x0003);

  // set humidity compensation
  uint16_t humi = (humidity) * (65536 - 1) / 100;		//65536 = 2^16
  error = stc3x_set_relative_humidity_raw(humi);
  if (error) {
    printf("set humidity error: %i\r\n", error);
  } else {
//    printf("Set humidity to %i\r\n", humi);
  }

  // set temperature compensation
  uint16_t temp = temperature * 200;
  error = stc3x_set_temperature_raw(temp);
  if (error) {
    printf("set temperature error: %i\r\n", error);
  } else {
//    printf("Set temperature to %i\r\n", temp);
  }
//===============================================================
    uint16_t pres = absolue_pressure * 1000;		//1 bar = 1000 mbar
    error = stc3x_set_pressure(pres);
    if (error) {
  	printf("set absolue_pressure error: %i\r\n", error);
    } else {
//      printf("Set absolue_pressure to %i\r\n", pres);
    }
//=================================================================

  switch (location) {
		case CO2_AFT_LUNG:
			SensorName = "Exhaust CO2";
			break;

		case CO2_BFR_LUNG:
			SensorName = "Before_lung CO2";
			break;

		default:
			SensorName = "Exhaust CO2";
			break;
	}

//  printf("------------------------%s_Report------------------------\r\n", SensorName);

  // Read Measurement
  error = stc3x_measure_gas_concentration_raw(&gas_ticks, &temperature_ticks, &lo);
  if (error) {
	  printf("CO2 Error: %i\r\n", error);
	  printf("Local offset: %i\r\n", lo);
  } else {
	  gas = 100 * ((float)gas_ticks - 16384.0) / 32768.0;
	  STC_temp = (float)temperature_ticks / 200.0;
	  printf("Gas: %f - Temperature: %f\r\n", gas, STC_temp);
//	  printf("%f\r\n", (gas - 1.1) * 740/100);
	  printf("%f\r\n", (gas) * absolue_pressure * 750.1/100);
  }

//  printf("------------------------------------------------\r\n");


  HAL_Delay(10);
  return gas;

}

//== SFM Code ===================================================================

void Flow_Init(void)
{
  uint16_t error = 0;
  uint32_t serialNumber; // sensor serial number

  // read serial number from sensor
  error = SF05_GetSerialNumber(&serialNumber);

  if (error) {
	  printf("Error executing sfm3400_prepare %i\r\n", error);
  }else{
	  printf("[SFM id: %x]\r\n", serialNumber);
  }
}


float Get_Flow(void)
{
	etError  error = NO_ERROR;        // error code
	float    flow;         // measured flow value

	// read flow from sensor
	error = SF05_GetFlow(OFFSET_FLOW, SCALE_FLOW, &flow);

	if(!error){
		printf("%f", flow);
	}else{
		printf("[Flow Error: %i]\r\n", error);
	}

	HAL_Delay(10);			// wait 10ms

	return flow;
}

//== SHTC Code ===================================================================

void HumiTemp_Init(void)
{
  uint16_t error = 0;
  uint16_t serialNumber; 			// sensor serial number

  // wake up the sensor from sleep mode
  SHTC3_Wakeup();

  error = SHTC3_SoftReset();

  delay_us(100);					// wait for sensor to reset

  error = SHTC3_GetId(&serialNumber);

  if (error) {
	  printf("Error executing shtc3_prepare %i\r\n", error);
  }else{
	  printf("[SHTC id: %i]\r\n", serialNumber);
  }

  HAL_Delay(10);			// wait 10ms

}


void Get_TempHumi(void)
{
	etError  error = NO_ERROR;        // error code

	SHTC3_Wakeup();

	// read temperature and relative humidity
	// don't use polling, will cause I2C stuck
	error = SHTC3_GetTempAndHumi(&temperature, &humidity);

	if(!error){
		printf("[Current temperature: %f][Current relative humidity: %f]\r\n", temperature, humidity);
	}else{
		printf("[TempHumi Error: %i]\r\n", error);
	}

	SHTC3_Sleep();

	HAL_Delay(10);			// wait 10ms
}
