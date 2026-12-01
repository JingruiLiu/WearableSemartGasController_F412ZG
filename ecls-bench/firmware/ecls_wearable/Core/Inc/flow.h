/*
 * flow.h
 *
 *  SFM (SF05) gas-flow sensor.
 *
 *  Created on: Sep 1, 2024
 *      Author: jingruil
 */

#ifndef FLOW_H_
#define FLOW_H_

#include "main.h"
#include <stdio.h>
#include "sf05.h"

void Flow_Init(void);
float Get_Flow(uint16_t *sensor_error);

#endif /* FLOW_H_ */
