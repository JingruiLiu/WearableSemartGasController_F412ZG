/*
 * blowers.c
 *
 *  Created on: Sep 19, 2024
 *      Author: jingruil
 */

#include "blowers.h"
#include "tim.h"
#include "control.h"
#include "gas.h"
#include <stdio.h>





void Blower_Init(TIM_HandleTypeDef *htim, uint32_t channel, Blower_NumTypeDef BlowerNum)
{
	HAL_TIM_PWM_Start(htim, channel);
	HAL_Delay(100);
	__HAL_TIM_SET_COMPARE(htim, channel, 0);
	printf("Blower M%d is set \r\n", BlowerNum);
	//TODO: Detect FG value to justify blower status
}

/**TIM1 GPIO Configuration
    PE9     ------> TIM1_CH1
    PE11     ------> TIM1_CH2
    */
void Blowers_Setup(void)
{
	HAL_TIM_Base_Start(&htim1);
	Blower_Init(&htim1, TIM_CHANNEL_1, Blower_M1);
	Blower_Init(&htim1, TIM_CHANNEL_2, Blower_M2);
}



void Act_Blower(Blower_NumTypeDef BlowerNum, float BlowerRate)
{
	//TODO: Understand how the set value decides pwm signal

	uint32_t Channel;
	switch (BlowerNum) {
		        case Blower_M1:
		        	Channel = TIM_CHANNEL_1;
		        	break;

		        case Blower_M2:
		        	Channel = TIM_CHANNEL_2;
		        	break;

		        default:
		        	Channel = TIM_CHANNEL_1;
		        	break;
		    }

	__HAL_TIM_SET_COMPARE(&htim1, Channel, BlowerRate);

	printf("------------------------Blower_Report------------------------\r\n");
	printf("[Blower M%d Sweep is %.3f] \r\n", BlowerNum, BlowerRate);
}

HAL_StatusTypeDef Loop_Blower(uint32_t channel)
{
	float BlowerRate = 0;
	BlowerRate = Sweep_Flow();

	//spin blower based on the output of Flow Loop

	Act_Blower(channel, BlowerRate);


	//TODO: Detect FG value to justify blower status


	return HAL_OK;
}
