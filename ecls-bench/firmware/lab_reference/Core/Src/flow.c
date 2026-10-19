/*
 * flow.c
 *
 *  SFM (SF05) gas-flow sensor.
 *
 *  Created on: Sep 1, 2024
 *      Author: jingruil
 */
#include "flow.h"

//== Defines ============================================================================

// Offset and scale factors from data sheet (SFM3400)
#define OFFSET_FLOW   32768.0F   // offset flow
#define SCALE_FLOW    800.0F     // scale factor flow


//== SFM Code ===================================================================

void Flow_Init(void)
{
  uint16_t error = NO_ERROR;
  uint32_t serialNumber; // sensor serial number

  // read serial number from sensor
  error = SF05_GetSerialNumber(&serialNumber);

  if (error) {
	  printf("Error executing sfm3400_prepare %i\r\n", error);
  }else{
	  printf("[SFM id: %lx]\r\n", serialNumber);
  }
}


float Get_Flow(uint16_t *sensor_error)
{
	etError  error = NO_ERROR;        // error code
	float    flow = 0.0f;             // measured flow value; safe default on error (see A2)

	// read flow from sensor
	error = SF05_GetFlow(OFFSET_FLOW, SCALE_FLOW, &flow);

	if(!error){
		printf("%f", flow);
	}else{
		printf("[Flow Error: %i]\r\n", error);
	}

	*sensor_error = (uint16_t)error;   // report to the caller so the loop can hold-last on fault

	HAL_Delay(10);			// wait 10ms

	return flow;
}
