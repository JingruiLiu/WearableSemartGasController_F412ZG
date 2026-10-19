/*
 * blowers.h
 *
 *  Created on: Sep 19, 2024
 *      Author: jingruil
 */

#ifndef BLOWERS_H_
#define BLOWERS_H_

#include "main.h"


typedef enum
{
  BLOWER_M1       	= 0x01U,
  BLOWER_M2	    	= 0x02U
} Blower_NumTypeDef;


void Blowers_Setup(void);

void Act_Blower(Blower_NumTypeDef BlowerNum);

#endif /* BLOWERS_H_ */
