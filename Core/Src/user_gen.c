/*
 * user_gen.c
 *
 *  Created on: Aug 31, 2024
 *      Author: jingruil
 */

#include "user_gen.h"

/**
 * KeyScan - Poll buttons until one is pressed or timeout expires.
 * @timeout: timeout in milliseconds; use KEY_WAITALWAYS (0) to block forever.
 * @return: KEY_1, KEY_2, KEY_3 if pressed (after debounce); KEY_NONE on timeout.
 *
 * Debounces each button by re-reading after a 20 ms delay to filter mechanical noise.
 * Timeout is checked only between polls.
 */
KEYS KeyScan(uint32_t timeout)
{
	uint32_t tickstart = HAL_GetTick();
	const uint32_t BtnDelay = 20;

	while (1) {
		if (HAL_GPIO_ReadPin(BUTTON1_GPIO_Port, BUTTON1_Pin) == GPIO_PIN_RESET) {
			HAL_Delay(BtnDelay);
			if (HAL_GPIO_ReadPin(BUTTON1_GPIO_Port, BUTTON1_Pin) == GPIO_PIN_RESET) {
				return KEY_1;
			}
		}

		if (HAL_GPIO_ReadPin(BUTTON2_GPIO_Port, BUTTON2_Pin) == GPIO_PIN_RESET) {
			HAL_Delay(BtnDelay);
			if (HAL_GPIO_ReadPin(BUTTON2_GPIO_Port, BUTTON2_Pin) == GPIO_PIN_RESET) {
				return KEY_2;
			}
		}

		if (HAL_GPIO_ReadPin(USER_BUTTON_GPIO_Port, USER_BUTTON_Pin) == GPIO_PIN_RESET) {
			HAL_Delay(BtnDelay);
			if (HAL_GPIO_ReadPin(USER_BUTTON_GPIO_Port, USER_BUTTON_Pin) == GPIO_PIN_RESET) {
				return KEY_3;
			}
		}

		if (timeout != KEY_WAITALWAYS) {
			if (HAL_GetTick() - tickstart > timeout) {
				break;
			}
		}
	}

	return KEY_NONE;
}

