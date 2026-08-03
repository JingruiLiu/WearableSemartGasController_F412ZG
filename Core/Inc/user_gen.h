/*
 * user_gen.h
 *
 *  Created on: Aug 31, 2024
 *      Author: jingruil
 */

#ifndef INC_USER_GEN_H_
#define INC_USER_GEN_H_

#include "main.h"

typedef enum {
	KEY_NONE = 0,
	KEY_1,
	KEY_2,
	KEY_3,
} KEYS;

#define KEY_WAITALWAYS 0

#ifdef LED1_Pin
	#define LED1_Toggle()  HAL_GPIO_TogglePin(LED1_GPIO_Port, LED1_Pin)
	#define LED1_ON()      HAL_GPIO_WritePin(LED1_GPIO_Port, LED1_Pin, GPIO_PIN_SET)
	#define LED1_OFF()     HAL_GPIO_WritePin(LED1_GPIO_Port, LED1_Pin, GPIO_PIN_RESET)
#endif

#ifdef LED2_Pin
	#define LED2_Toggle()  HAL_GPIO_TogglePin(LED2_GPIO_Port, LED2_Pin)
	#define LED2_ON()      HAL_GPIO_WritePin(LED2_GPIO_Port, LED2_Pin, GPIO_PIN_SET)
	#define LED2_OFF()     HAL_GPIO_WritePin(LED2_GPIO_Port, LED2_Pin, GPIO_PIN_RESET)
#endif

/**
 * KeyScan - Poll buttons until one is pressed or timeout expires.
 * @timeout: timeout in milliseconds; use KEY_WAITALWAYS (0) to block forever.
 * @return: KEY_1, KEY_2, KEY_3 if pressed (after debounce); KEY_NONE on timeout.
 */
KEYS KeyScan(uint32_t timeout);

#endif /* INC_USER_GEN_H_ */
