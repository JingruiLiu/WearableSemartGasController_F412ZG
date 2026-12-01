/* USER CODE BEGIN Header */
/**
  ******************************************************************************
  * @file    usart.c
  * @brief   This file provides code for the configuration
  *          of the USART instances.
  ******************************************************************************
  * @attention
  *
  * Copyright (c) 2024 STMicroelectronics.
  * All rights reserved.
  *
  * This software is licensed under terms that can be found in the LICENSE file
  * in the root directory of this software component.
  * If no LICENSE file comes with this software, it is provided AS-IS.
  *
  ******************************************************************************
  */
/* USER CODE END Header */
/* Includes ------------------------------------------------------------------*/
#include "usart.h"

/* USER CODE BEGIN 0 */
#include <string.h>
#include <stdlib.h>
#include <stdio.h>
#include "control.h"

#ifndef ARRAY_SIZE
#define ARRAY_SIZE(a)  (sizeof(a) / sizeof((a)[0]))
#endif

#define RX_BUF_LEN			128U
#define UART_TX_TIMEOUT_MS	100U
#define PLOT_MAX_CH			8U     /* max plotted channels, excluding the timestamp */

static uint8_t rx_buf[RX_BUF_LEN];        /* HAL idle-reception target (ISR-filled) */
static char cmd_line[RX_BUF_LEN];         /* null-terminated copy handed to the main loop */
static volatile uint8_t cmd_ready = 0U;   /* set by the RX ISR, cleared by the main loop */
/* USER CODE END 0 */

UART_HandleTypeDef huart1;
UART_HandleTypeDef huart3;

/* USART1 init function */

void MX_USART1_UART_Init(void)
{

  /* USER CODE BEGIN USART1_Init 0 */

  /* USER CODE END USART1_Init 0 */

  /* USER CODE BEGIN USART1_Init 1 */

  /* USER CODE END USART1_Init 1 */
  huart1.Instance = USART1;
  huart1.Init.BaudRate = 115200;
  huart1.Init.WordLength = UART_WORDLENGTH_8B;
  huart1.Init.StopBits = UART_STOPBITS_1;
  huart1.Init.Parity = UART_PARITY_NONE;
  huart1.Init.Mode = UART_MODE_TX_RX;
  huart1.Init.HwFlowCtl = UART_HWCONTROL_NONE;
  huart1.Init.OverSampling = UART_OVERSAMPLING_16;
  if (HAL_UART_Init(&huart1) != HAL_OK)
  {
    Error_Handler();
  }
  /* USER CODE BEGIN USART1_Init 2 */

  /* USER CODE END USART1_Init 2 */

}
/* USART3 init function */

void MX_USART3_UART_Init(void)
{

  /* USER CODE BEGIN USART3_Init 0 */

  /* USER CODE END USART3_Init 0 */

  /* USER CODE BEGIN USART3_Init 1 */

  /* USER CODE END USART3_Init 1 */
  huart3.Instance = USART3;
  huart3.Init.BaudRate = 115200;
  huart3.Init.WordLength = UART_WORDLENGTH_8B;
  huart3.Init.StopBits = UART_STOPBITS_1;
  huart3.Init.Parity = UART_PARITY_NONE;
  huart3.Init.Mode = UART_MODE_TX_RX;
  huart3.Init.HwFlowCtl = UART_HWCONTROL_NONE;
  huart3.Init.OverSampling = UART_OVERSAMPLING_16;
  if (HAL_UART_Init(&huart3) != HAL_OK)
  {
    Error_Handler();
  }
  /* USER CODE BEGIN USART3_Init 2 */

  /* USER CODE END USART3_Init 2 */

}

void HAL_UART_MspInit(UART_HandleTypeDef* uartHandle)
{

  GPIO_InitTypeDef GPIO_InitStruct = {0};
  if(uartHandle->Instance==USART1)
  {
  /* USER CODE BEGIN USART1_MspInit 0 */

  /* USER CODE END USART1_MspInit 0 */
    /* USART1 clock enable */
    __HAL_RCC_USART1_CLK_ENABLE();

    __HAL_RCC_GPIOA_CLK_ENABLE();
    /**USART1 GPIO Configuration
    PA9     ------> USART1_TX
    PA10     ------> USART1_RX
    */
    GPIO_InitStruct.Pin = GPIO_PIN_9|GPIO_PIN_10;
    GPIO_InitStruct.Mode = GPIO_MODE_AF_PP;
    GPIO_InitStruct.Pull = GPIO_NOPULL;
    GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
    GPIO_InitStruct.Alternate = GPIO_AF7_USART1;
    HAL_GPIO_Init(GPIOA, &GPIO_InitStruct);

    /* USART1 interrupt Init */
    HAL_NVIC_SetPriority(USART1_IRQn, 1, 0);
    HAL_NVIC_EnableIRQ(USART1_IRQn);
  /* USER CODE BEGIN USART1_MspInit 1 */

  /* USER CODE END USART1_MspInit 1 */
  }
  else if(uartHandle->Instance==USART3)
  {
  /* USER CODE BEGIN USART3_MspInit 0 */

  /* USER CODE END USART3_MspInit 0 */
    /* USART3 clock enable */
    __HAL_RCC_USART3_CLK_ENABLE();

    __HAL_RCC_GPIOD_CLK_ENABLE();
    /**USART3 GPIO Configuration
    PD8     ------> USART3_TX
    PD9     ------> USART3_RX
    */
    GPIO_InitStruct.Pin = GPIO_PIN_8|GPIO_PIN_9;
    GPIO_InitStruct.Mode = GPIO_MODE_AF_PP;
    GPIO_InitStruct.Pull = GPIO_NOPULL;
    GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
    GPIO_InitStruct.Alternate = GPIO_AF7_USART3;
    HAL_GPIO_Init(GPIOD, &GPIO_InitStruct);

    /* USART3 interrupt Init */
    HAL_NVIC_SetPriority(USART3_IRQn, 1, 0);
    HAL_NVIC_EnableIRQ(USART3_IRQn);
  /* USER CODE BEGIN USART3_MspInit 1 */

  /* USER CODE END USART3_MspInit 1 */
  }
}

void HAL_UART_MspDeInit(UART_HandleTypeDef* uartHandle)
{

  if(uartHandle->Instance==USART1)
  {
  /* USER CODE BEGIN USART1_MspDeInit 0 */

  /* USER CODE END USART1_MspDeInit 0 */
    /* Peripheral clock disable */
    __HAL_RCC_USART1_CLK_DISABLE();

    /**USART1 GPIO Configuration
    PA9     ------> USART1_TX
    PA10     ------> USART1_RX
    */
    HAL_GPIO_DeInit(GPIOA, GPIO_PIN_9|GPIO_PIN_10);

    /* USART1 interrupt Deinit */
    HAL_NVIC_DisableIRQ(USART1_IRQn);
  /* USER CODE BEGIN USART1_MspDeInit 1 */

  /* USER CODE END USART1_MspDeInit 1 */
  }
  else if(uartHandle->Instance==USART3)
  {
  /* USER CODE BEGIN USART3_MspDeInit 0 */

  /* USER CODE END USART3_MspDeInit 0 */
    /* Peripheral clock disable */
    __HAL_RCC_USART3_CLK_DISABLE();

    /**USART3 GPIO Configuration
    PD8     ------> USART3_TX
    PD9     ------> USART3_RX
    */
    HAL_GPIO_DeInit(GPIOD, GPIO_PIN_8|GPIO_PIN_9);

    /* USART3 interrupt Deinit */
    HAL_NVIC_DisableIRQ(USART3_IRQn);
  /* USER CODE BEGIN USART3_MspDeInit 1 */

  /* USER CODE END USART3_MspDeInit 1 */
  }
}

/* USER CODE BEGIN 1 */

/* Re-arm idle-terminated reception into rx_buf. */
void Uart_RxAgain(UART_HandleTypeDef *huart)
{
	HAL_UARTEx_ReceiveToIdle_IT(huart, rx_buf, RX_BUF_LEN);
}

/*
 * UART idle-line callback - runs in interrupt context. Keep it minimal: copy the
 * received bytes into a null-terminated buffer, flag the main loop, and re-arm.
 * Parsing and printf are deferred to Uart_ProcessCommand() so no heavy or
 * blocking work runs in the ISR.
 */
void HAL_UARTEx_RxEventCallback(UART_HandleTypeDef *huart, uint16_t Size)
{
	if (huart->Instance == USART1) {   /* commands arrive on USART1 (the GUI/adapter port) */
		if (cmd_ready == 0U) {   /* don't clobber a command the main loop hasn't read yet */
			uint16_t n = (Size < RX_BUF_LEN) ? Size : (uint16_t)(RX_BUF_LEN - 1U);
			memcpy(cmd_line, rx_buf, n);
			cmd_line[n] = '\0';
			cmd_ready = 1U;
		}
	}

	Uart_RxAgain(huart);
}

/* ---- Command handlers ------------------------------------------------------ */

static void cmd_set_sweep(const char *args)
{
	char *end;
	float value = strtof(args, &end);
	if (end == args) {
		printf("[Cmd Error: SetSweep expects a number]\r\n");
		return;
	}
	Set_Manual_Sweep(value);
	printf("Manual sweep = %.3f\r\n", value);
}

static void cmd_set_egco2(const char *args)
{
	char *end;
	float value = strtof(args, &end);
	if (end == args) {
		printf("[Cmd Error: SetEGCO2 expects a number]\r\n");
		return;
	}
	Set_PID_Sweep();
	Set_tEGCO2(value);
	printf("Target EGCO2 = %.3f mmHg\r\n", value);
}

static void cmd_set_pid(const char *args)
{
	char *end;
	float Kp = strtof(args, &end);
	float Ki = strtof(end, &end);
	float Kd = strtof(end, NULL);
	PID_Sweep_Init(Kp, Ki, Kd);
	printf("Sweep PID updated: Kp=%.3f Ki=%.3f Kd=%.3f\r\n", Kp, Ki, Kd);
}

static void cmd_auto_sweep(const char *args)
{
	(void)args;
	Set_PID_Sweep();
	printf("Sweep mode: AUTO (PID)\r\n");
}

/* ---- Command dispatch table ------------------------------------------------ */

typedef struct {
	const char *name;
	void (*handler)(const char *args);
} UartCommand;

static const UartCommand uart_commands[] = {
	{ "[SetSweep]",  cmd_set_sweep },
	{ "[SetEGCO2]",  cmd_set_egco2 },
	{ "[PID]",       cmd_set_pid },
	{ "[AutoSweep]", cmd_auto_sweep },
};

/*
 * Parse and execute a pending UART command. Call from the main loop. Matches a
 * command name at the start of the line and passes the remainder to its handler.
 */
void Uart_ProcessCommand(void)
{
	if (cmd_ready == 0U) {
		return;
	}

	const char *line = cmd_line;
	while ((*line == ' ') || (*line == '\t')) {   /* skip leading whitespace */
		line++;
	}

	uint8_t matched = 0U;
	for (uint32_t i = 0U; i < ARRAY_SIZE(uart_commands); i++) {
		size_t len = strlen(uart_commands[i].name);
		if (strncmp(line, uart_commands[i].name, len) == 0) {
			uart_commands[i].handler(line + len);
			matched = 1U;
			break;
		}
	}

	if (matched == 0U) {
		printf("[Cmd Error: unknown command]\r\n");
	}

	cmd_ready = 0U;   /* release the buffer for the next command */
}

void FireWater_Send3(float ch1, float ch2, float ch3)
{
	printf("%f, %f, %f\n", ch1, ch2, ch3);
}

/* ---- Real-time plot output (Synex JustFloat) -------------------------------
 * Sends one JustFloat frame on USART1 (dedicated to Synex, separate from the
 * printf() log on USART3): [ timestamp_s, ch0, ch1, ... ] as little-endian
 * float32, followed by the 4-byte tail 0x7F800000.
 *
 * Channel 0 is the timestamp in seconds (HAL_GetTick()/1000) - select it in
 * Synex as the curve's X channel source (X 通道源, X-axis unit = s) for a true
 * device-time axis immune to send jitter. Expandable: Plot_SendN() takes any
 * channel count up to PLOT_MAX_CH. */
void Plot_SendN(const float *channels, uint16_t count)
{
	if (count > PLOT_MAX_CH) {
		count = PLOT_MAX_CH;
	}

	/* frame layout: [timestamp][channels...][tail]; tail reuses one 4-byte slot */
	float frame[1U + PLOT_MAX_CH + 1U];
	const uint32_t tail = 0x7F800000u;

	frame[0] = (float)HAL_GetTick() / 1000.0f;        /* channel 0 = timestamp [s] */
	memcpy(&frame[1], channels, (size_t)count * sizeof(float));
	memcpy(&frame[1U + count], &tail, sizeof(tail));  /* JustFloat frame terminator */

	uint16_t nbytes = (uint16_t)((1U + count + 1U) * sizeof(float));
	(void)HAL_UART_Transmit(&huart1, (uint8_t *)frame, nbytes, UART_TX_TIMEOUT_MS);
}

void Plot_Send(float ch0, float ch1, float ch2, float ch3)
{
	float channels[4] = { ch0, ch1, ch2, ch3 };
	Plot_SendN(channels, 4U);
}

void ESP_Send()
{

}
/* USER CODE END 1 */
