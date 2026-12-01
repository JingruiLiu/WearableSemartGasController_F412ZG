/* Stand-in for the STM32 usart.h (see main.h here). */
#ifndef USART_H
#define USART_H
#include <stdint.h>
typedef struct { int unused; } UART_HandleTypeDef;
extern UART_HandleTypeDef huart3;
int HAL_UART_Transmit(UART_HandleTypeDef *h, const uint8_t *data, uint16_t len, uint32_t timeout);
#endif
