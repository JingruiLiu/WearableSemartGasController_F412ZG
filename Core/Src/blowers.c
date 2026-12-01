/*
 * blowers.c
 *
 *  Created on: Sep 19, 2024
 *      Author: jingruil
 */

#include "blowers.h"
#include "tim.h"
#include "control.h"
#include <stdio.h>

#define BLOWER_PWM_SETTLE_MS 100U   /* delay after PWM start before setting duty */

/**
 * Blower_Select - Map a blower identifier to its TIM PWM channel.
 * @BlowerNum: which blower
 * @return:    TIM_CHANNEL_x for the blower (defaults to TIM_CHANNEL_1)
 */
static uint32_t Blower_Select(Blower_NumTypeDef BlowerNum)
{
	uint32_t channel;

	switch (BlowerNum) {
		case BLOWER_M1:
			channel = TIM_CHANNEL_1;
			break;

		case BLOWER_M2:
			channel = TIM_CHANNEL_2;
			break;

		default:
			channel = TIM_CHANNEL_1;
			break;
	}

	return channel;
}

/**
 * Blower_Init - Start PWM on one blower and set its duty to zero.
 * @htim:      timer handle driving the blower PWM
 * @BlowerNum: which blower to initialize
 *
 * The PWM-start return is deliberately ignored: a blower that fails to start
 * is detected downstream by the sweep-gas flow sensor (the risk-control point).
 */
static void Blower_Init(TIM_HandleTypeDef *htim, Blower_NumTypeDef BlowerNum)
{
	uint32_t channel = Blower_Select(BlowerNum);

	(void)HAL_TIM_PWM_Start(htim, channel);
	HAL_Delay(BLOWER_PWM_SETTLE_MS);
	__HAL_TIM_SET_COMPARE(htim, channel, 0);
	printf("Blower M%d is set \r\n", BlowerNum);
	//TODO: Detect FG value to justify blower status
}

/**
 * Blowers_Setup - Start the blower timer and initialize both blower channels.
 *
 * TIM1: PE9 -> CH1, PE11 -> CH2 (pin configuration in tim.c).
 * The timer-start return is deliberately ignored (see Blower_Init).
 */
void Blowers_Setup(void)
{
	(void)HAL_TIM_Base_Start(&htim1);
	Blower_Init(&htim1, BLOWER_M1);
	Blower_Init(&htim1, BLOWER_M2);
}

/**
 * Act_Blower - Run one sweep-flow control step and drive the blower.
 * @BlowerNum: which blower to drive (selects the TIM channel)
 *
 * Reads the PID sweep-flow setpoint, converts it to a PWM compare value, and
 * writes it to the blower's timer channel.
 */
void Act_Blower(Blower_NumTypeDef BlowerNum)
{
	//TODO: Understand how the set value decides pwm signal
	uint32_t BlowerRate = (uint32_t)Flow_Control();
	uint32_t channel = Blower_Select(BlowerNum);

	__HAL_TIM_SET_COMPARE(&htim1, channel, BlowerRate);

//	printf("[Blower M%d Sweep is %lu] \r\n", BlowerNum, (unsigned long)BlowerRate);
}
