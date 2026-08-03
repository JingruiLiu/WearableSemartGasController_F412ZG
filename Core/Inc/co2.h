/*
 * co2.h
 *
 *  STC3x CO2 sensor together with its SHT4x temperature/humidity compensation.
 *  The SHT4x is soldered next to the STC3x and its reading compensates the CO2
 *  measurement, so the two sensors are handled as one module.
 *
 *  Created on: Sep 1, 2024
 *      Author: jingruil
 */

#ifndef CO2_H_
#define CO2_H_

#include "main.h"
#include "i2c.h"
#include <stdio.h>
#include "stc3x_i2c.h"
#include "sht4x_i2c.h"

//CO2, flow and temp/humi sensors share I2C bus 2 (hi2c2), addressed individually
#define CO2_I2C_HANDLE		hi2c2

// CO2 sensor address codes
typedef enum
{
  CO2_AFT_LUNG       	= 0x29,					//Exhaust module
  CO2_BFR_LUNG	    	= 0x28					//Blower module
} STC_AddrTypeDef;

void EGCO2_init(STC_AddrTypeDef location);
float Get_CO2(STC_AddrTypeDef location, uint16_t *sensor_error);

void HumiTemp_Init(void);
void Get_TempHumi(float *temperature, float *humidity);

#endif /* CO2_H_ */
