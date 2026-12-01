/*
 * pressure.h
 *
 *  ABP2 absolute-pressure sensor, read as an analog voltage via ADC1.
 *
 *  Created on: Sep 1, 2024
 *      Author: jingruil
 */

#ifndef PRESSURE_H_
#define PRESSURE_H_

#include "main.h"
#include "adc.h"
#include <stdio.h>

float Get_Pressure(void);

#endif /* PRESSURE_H_ */
