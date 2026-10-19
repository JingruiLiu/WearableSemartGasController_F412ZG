/* USER CODE BEGIN Header */
/**
  ******************************************************************************
  * @file           : main.c
  * @brief          : Main program body
  ******************************************************************************
  * @attention
  *
  * Copyright (c) 2026 STMicroelectronics.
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
#include "main.h"

/* Private includes ----------------------------------------------------------*/
/* USER CODE BEGIN Includes */
#include <string.h>
#include <stdbool.h>
#include <stdio.h>

/* USER CODE END Includes */

/* Private typedef -----------------------------------------------------------*/
/* USER CODE BEGIN PTD */

typedef struct {
	const char *cmd;
	const char *expect;
	uint32_t timeout_ms;
} at_step_t;

typedef enum { AT_IDLE, AT_WAITING, AT_OK, AT_ERROR, AT_TIMEOUT } at_status_t;
typedef enum { PH_ESCAPE, PH_HW_RESET, PH_BRING_UP, PH_ONLINE, PH_BACKOFF } phase_t;

/* USER CODE END PTD */

/* Private define ------------------------------------------------------------*/
/* USER CODE BEGIN PD */

#define WIFI_SSID  "testing"
#define WIFI_PASS  "12345678"
#define PC_HOST    "172.20.10.3"     /* your Mac: ipconfig getifaddr en0 */
#define PC_PORT    "3333"            /* a string on purpose, see below  */

#define STEP_RST			0 // Reset back to a full software reset
#define RESTART_WIFI 		1 // Redo from wifi connection
#define RESTART_TCP			6 // Redo TCP steps

#define BACKOFF_MS			5000 //How long to wait before a retry
#define LONG_BACKOFF_MS		30000 //How long to wait before a retry
#define ESC_GUARD_MS		1100 // Silence before and after "+++"
#define ESC_FLUSH_MS		300 // Time for ESP32 to answer "\r\n"
#define HW_RESET_PULSE_MS	100 // How long Rst is held low
#define READY_TIMEOUT_MS	5000 //How long to wait for "ready"

#define SW_RESET_POINT		3 // How many failures till a software reset
#define HW_RESET_POINT		4 // How many failures till a hardware reset

#define HEARTBEAT_TIMEOUT_MS 0

/* USER CODE END PD */

/* Private macro -------------------------------------------------------------*/
/* USER CODE BEGIN PM */

/* USER CODE END PM */

/* Private variables ---------------------------------------------------------*/
UART_HandleTypeDef huart3;
UART_HandleTypeDef huart6;

PCD_HandleTypeDef hpcd_USB_OTG_FS;

/* USER CODE BEGIN PV */
#define RX_BUF_SIZE 1024
#define LINE_MAX 128

static uint8_t rx_byte;
static volatile uint8_t rx_buf[RX_BUF_SIZE];
static volatile uint16_t rx_head = 0;
static volatile uint16_t rx_tail = 0;
static volatile uint32_t rx_dropped = 0;

static char char_storage[LINE_MAX];
static uint16_t char_count = 0;
static bool cipsend_detected = false;
static bool esp_loss_passthrough = false;

static at_status_t at_status = AT_IDLE;
static phase_t phase_status = PH_ESCAPE;
static const char *at_expect;          /* the reply that means success */
static uint32_t    at_deadline;        /* give up after this tick      */

static int step_num = STEP_RST; //Which row of steps is up next
static uint32_t phase_deadline = 0; //Timer for BACKOFF, ESCAPE, HW_RESET
static uint8_t sub_stage = 0; //Timer inside ESCAPE and HW_RESET
static phase_t after_backoff = PH_BRING_UP; //Where we go after PH_BACKOFF ends
static int fail_count = 0; //Consecutive Failure count
static uint32_t last_rx_ms = 0; //When PC last sent data

static const at_step_t steps[] = {
    { "AT+RST",                                         "ready", 5000 },   //STEP_RST
    { "AT",                                             "OK",    2000 },   //RESTART_WIFI
    { "ATE0",                                           "OK",    2000 },
    { "AT+CWMODE=1",                                    "OK",    2000 },
    { "AT+CWRECONNCFG=1,0",                             "OK",    2000 },
    { "AT+CWJAP=\"" WIFI_SSID "\",\"" WIFI_PASS "\"",   "OK",   20000 },
    { "AT+CIPMUX=0",                                    "OK",    2000 },   //RESTART_TCP
    { "AT+CIPMODE=1",                                   "OK",    2000 },
    { "AT+CIPSTART=\"TCP\",\"" PC_HOST "\"," PC_PORT,   "OK",   10000 },
    { "AT+CIPSEND",                                     ">",     3000 },
};
#define N_STEPS ((int)(sizeof steps / sizeof steps[0]))


/* USER CODE END PV */

/* Private function prototypes -----------------------------------------------*/
void SystemClock_Config(void);
static void MX_GPIO_Init(void);
static void MX_USART3_UART_Init(void);
static void MX_USB_OTG_FS_PCD_Init(void);
static void MX_USART6_UART_Init(void);
/* USER CODE BEGIN PFP */

/* USER CODE END PFP */

/* Private user code ---------------------------------------------------------*/
/* USER CODE BEGIN 0 */
void HAL_UART_RxCpltCallback(UART_HandleTypeDef *huart) {
	if (huart->Instance == USART6) {
		uint16_t next = (rx_head + 1) % RX_BUF_SIZE;
		if (next != rx_tail) {
			rx_buf[rx_head] = rx_byte;
			rx_head = next;
		}
		else {
			rx_dropped++;
		}
		HAL_UART_Receive_IT(&huart6, &rx_byte, 1);
	}
}

void HAL_UART_ErrorCallback(UART_HandleTypeDef *huart) {
	if (huart->Instance == USART6) {
		__HAL_UART_CLEAR_OREFLAG(&huart6);
		HAL_UART_Receive_IT(&huart6, &rx_byte, 1);
	}
}

static int rx_get(uint8_t *b) {
	if (rx_head == rx_tail) {
		return 0;
	}
	*b = rx_buf[rx_tail];
	rx_tail = (rx_tail + 1) % RX_BUF_SIZE;
	return 1;
}

static void debug(const char *s) {
	HAL_UART_Transmit(&huart3, (uint8_t *) s, strlen(s), HAL_MAX_DELAY);
}

static void esp_telem(const char *s) {
    HAL_UART_Transmit(&huart6, (uint8_t *) s, strlen(s), HAL_MAX_DELAY);
    HAL_UART_Transmit(&huart6, (uint8_t *) "\r\n", 2, HAL_MAX_DELAY);
}

static int rx_get_line(char *out, size_t maxlen) {
	uint8_t b;
	while (rx_get(&b)) {
		if (b == '\r') {
		}
		else if (b == '\n') {
			if (char_count == 0) {
				continue;
			}
			char_storage[char_count] = '\0';
			strncpy(out, char_storage, maxlen-1);
			out[maxlen-1] = '\0';
			char_count = 0;
			return 1;
		}
		else if (char_count >= LINE_MAX-1) {
			continue;
		}
		else {
			if (char_count == 0 && b == '>') {
				cipsend_detected = true;
				continue;
			}
			else {
				char_storage[char_count] = b;
				char_count++;
			}
		}
	}
	return 0;

}

static void	at_send(const char *cmd, const char *expect, uint32_t timeout_ms) {
	cipsend_detected = false;
	debug(">> ");
	debug(cmd);
	debug("\r\n");

	HAL_UART_Transmit(&huart6, (uint8_t *)cmd, strlen(cmd), HAL_MAX_DELAY);
	HAL_UART_Transmit(&huart6, (uint8_t *)"\r\n", 2, HAL_MAX_DELAY);

	at_expect   = expect;
	at_deadline = HAL_GetTick() + timeout_ms;
	at_status   = AT_WAITING;
}

static at_status_t at_poll(void){
	char line_received[LINE_MAX];
	while (rx_get_line(line_received, sizeof line_received)) {
		if (phase_status == PH_ONLINE) {
			if (strcmp(line_received, "ERROR") == 0 || strcmp(line_received, "ready") == 0) {
				esp_loss_passthrough = true;
				debug("<< ");
			}
			else {
				last_rx_ms = HAL_GetTick();
				debug("DATA: ");
			}
			debug(line_received);
			debug("\r\n");
			continue;
		}
		debug("<< ");
		debug(line_received);
		debug("\r\n");

		if (at_status != AT_WAITING) {
			continue;
		}

		if (strcmp(line_received, at_expect) == 0) {
			at_status = AT_OK;
		}
		else if (strcmp(line_received, "ERROR") == 0 || strcmp(line_received, "FAIL") == 0) {
			at_status = AT_ERROR;
		}

	}
	if (at_status == AT_WAITING && strcmp(at_expect, ">") == 0 && cipsend_detected) {
			at_status = AT_OK;
		}
	else if (at_status == AT_WAITING && (int32_t)(HAL_GetTick() - at_deadline) >= 0) {
		at_status = AT_TIMEOUT;
	}
	return at_status;
}

static void rx_flush(void) {
	rx_tail = rx_head;
	char_count = 0;
	cipsend_detected = false;
} //Flush everything received so far

static void at_wait_for(const char *expect, uint32_t timeout_ms) {
	at_expect = expect;
	at_deadline = HAL_GetTick() + timeout_ms;
	at_status = AT_WAITING;
} //Set up for waiting for a response from the ESP32 after a hardware

static void start_bring_up(int from_step) {
	at_status = AT_IDLE;
	cipsend_detected = false;
	step_num = from_step;
	phase_status = PH_BRING_UP;
} // Move back to a given row of steps (for PH_BRING_UP)

static void enter_backoff(uint32_t wait_ms, phase_t next) {
	at_status = AT_IDLE;
	after_backoff = next;
	phase_deadline = HAL_GetTick() + wait_ms;
	phase_status = PH_BACKOFF;
} // Set amount of time to wait for in backoff, set state to move to after backoff

static void start_passthrough_escape(void) {
	debug("-- software reset: +++ then AT+RST --\r\n");
	at_status = AT_IDLE;
	sub_stage = 0;
	phase_deadline = HAL_GetTick() + ESC_GUARD_MS;
	phase_status = PH_ESCAPE;
} // Get ESP32 out of passthrough, then reboot software

static void start_hw_reset(void) {
	debug("-- hardware reset: sending signal to ESP32 Rst pin --\r\n");
	at_status = AT_IDLE;
	HAL_GPIO_WritePin(ESP_RST_GPIO_Port, ESP_RST_Pin, GPIO_PIN_RESET);
	sub_stage = 0;
	phase_deadline = HAL_GetTick() + HW_RESET_PULSE_MS;
	phase_status = PH_HW_RESET;
}

/**
 * FAILURE LADDER ESCALATION:
 * 1 or 2 --> Wait 5s, retry the failed part
 * 3 	  --> Wait 5s, then +++ and AT+RST
 * 4	  --> Hardware reset
 * 5      --> Hardware reset every 30s
 */
static void on_failure(const char *what) {
	fail_count++;

	char msg[160];
	snprintf(msg, sizeof msg, "-- failure %d: %s --\r\n", fail_count, what);
	debug(msg);

	if (fail_count < SW_RESET_POINT) {
		/* Rung 1: wait, then redo only the part that failed. */
		step_num = (step_num >= RESTART_TCP) ? RESTART_TCP : RESTART_WIFI;
		enter_backoff(BACKOFF_MS, PH_BRING_UP);
	}
	else if (fail_count == SW_RESET_POINT) {
		/* Rung 2: plain retries aren't working, so reset the ESP32 in software. */
		enter_backoff(BACKOFF_MS, PH_ESCAPE);
	}
	else {
		/* Rung 3: the ESP32 may be hung. Reset it in hardware: straight away
		   the first time, then every LONG_BACKOFF_MS so we don't hammer it. */
		enter_backoff((fail_count == HW_RESET_POINT) ? 0 : LONG_BACKOFF_MS, PH_HW_RESET);
	}
}



/* USER CODE END 0 */

/**
  * @brief  The application entry point.
  * @retval int
  */
int main(void)
{

  /* USER CODE BEGIN 1 */

  /* USER CODE END 1 */

  /* MCU Configuration--------------------------------------------------------*/

  /* Reset of all peripherals, Initializes the Flash interface and the Systick. */
  HAL_Init();

  /* USER CODE BEGIN Init */

  /* USER CODE END Init */

  /* Configure the system clock */
  SystemClock_Config();

  /* USER CODE BEGIN SysInit */

  /* USER CODE END SysInit */

  /* Initialize all configured peripherals */
  MX_GPIO_Init();
  MX_USART3_UART_Init();
  MX_USB_OTG_FS_PCD_Init();
  MX_USART6_UART_Init();
  /* USER CODE BEGIN 2 */
  const char *start_up = "ECLS TCP Server!\r\n";
  HAL_UART_Transmit(&huart3, (uint8_t *)start_up, strlen(start_up), HAL_MAX_DELAY);
  HAL_UART_Receive_IT(&huart6, &rx_byte, 1);

  start_passthrough_escape(); //Reset ESP32 to a known state

  /* USER CODE END 2 */

  /* Infinite loop */
  /* USER CODE BEGIN WHILE */
  while (1)
  {
    /* USER CODE END WHILE */
    /* USER CODE BEGIN 3 */
	  at_status_t st = at_poll();

	  switch (phase_status) {

	  case PH_ESCAPE:
		  if ((int32_t)(HAL_GetTick() - phase_deadline) < 0) {
			  break;
		  }
		  if (sub_stage == 0) {
			  HAL_UART_Transmit(&huart6, (uint8_t *)"+++", 3, HAL_MAX_DELAY); //Cycle 1: send "+++"
			  phase_deadline = HAL_GetTick() + ESC_GUARD_MS;
			  sub_stage = 1;
		  }
		  else if (sub_stage == 1) {
			  HAL_UART_Transmit(&huart6, (uint8_t *)"\r\n", 2, HAL_MAX_DELAY); //Cycle 2: send "\r\n" to indicate line ending
			  phase_deadline = HAL_GetTick() + ESC_FLUSH_MS;
			  sub_stage = 2;
		  }
		  else {
			  rx_flush();
			  start_bring_up(STEP_RST); // Cycle 3: Start bring-up
		  }
		  break;

	  case PH_BRING_UP:
		  if (st == AT_IDLE && step_num < N_STEPS) {
			  /* Engine is free: send the next row of the table. */
			  at_send(steps[step_num].cmd, steps[step_num].expect, steps[step_num].timeout_ms);
		  }
		  else if (st == AT_OK) {
			  /* Row succeeded: move to the next one. */
			  step_num++;
			  at_status = AT_IDLE;
			  cipsend_detected = false;
			  if (step_num == N_STEPS) {
				  debug("-- All steps DONE, online --\r\n");
				  fail_count   = 0;              /* success: back to the bottom of the ladder */
				  last_rx_ms   = HAL_GetTick();  /* heartbeat clock starts now */
				  phase_status = PH_ONLINE;
			  }
		  }
		  else if (st == AT_ERROR || st == AT_TIMEOUT) {
			  /* Row failed: the ladder decides what happens next. */
			  on_failure(steps[step_num].cmd);
		  }
		  break;


	  case PH_HW_RESET:
		  if (sub_stage == 0) {
			  if ((int32_t)(HAL_GetTick() - phase_deadline) >= 0) {
				  HAL_GPIO_WritePin(ESP_RST_GPIO_Port, ESP_RST_Pin, GPIO_PIN_SET); //Cycle 1: Release the output
				  rx_flush();
				  at_wait_for("ready", READY_TIMEOUT_MS);
				  sub_stage = 1;
			  }
		  }
		  else if (st == AT_OK) {
			  debug("-- ESP32 REBOOT SUCCESSFUL! --\r\n"); // Cycle 2A: After successful reboot, start up wifi bringup
			  start_bring_up(RESTART_WIFI);
		  }
		  else if (st == AT_ERROR || st == AT_TIMEOUT) {
			  on_failure("no \"ready\" after hardware reset"); // Cycle 2B: Failed reboot
		  }

		  break;

	  case PH_ONLINE: {
		  if (esp_loss_passthrough) {
			  esp_loss_passthrough = false;
			  debug("-- ESP32 left passthrough, re-running WiFi bring-up --\r\n");
			  start_bring_up(RESTART_WIFI);
			  break;
		  }
#if HEARTBEAT_TIMEOUT_MS > 0
				if (HAL_GetTick() - last_rx_ms >= HEARTBEAT_TIMEOUT_MS) {
					if (fail_count < SW_RESET_POINT - 1) {
						fail_count = SW_RESET_POINT - 1;
					}
					on_failure("no heartbeat from PC");
					break;
				}
#endif

				static uint32_t last_tick = 0;
				if (HAL_GetTick() - last_tick >= 2000) {     /* every 2 seconds */
					last_tick = HAL_GetTick();
					char msg[32];
					snprintf(msg, sizeof msg, "tick %lu", (unsigned long)HAL_GetTick());
					esp_telem(msg);
				}
				break;

	  }

	   case PH_BACKOFF:
			if ((int32_t)(HAL_GetTick() - phase_deadline) >= 0) {
				if (after_backoff == PH_ESCAPE) {
					start_passthrough_escape();
				}
				else if (after_backoff == PH_HW_RESET) {
					start_hw_reset();
				}
				else {
					debug("-- Now retrying --\r\n");
					start_bring_up(step_num);
				}
			}
			break;


	  }
   }
  /* USER CODE END 3 */

}

/**
  * @brief System Clock Configuration
  * @retval None
  */
void SystemClock_Config(void)
{
  RCC_OscInitTypeDef RCC_OscInitStruct = {0};
  RCC_ClkInitTypeDef RCC_ClkInitStruct = {0};

  /** Configure the main internal regulator output voltage
  */
  __HAL_RCC_PWR_CLK_ENABLE();
  __HAL_PWR_VOLTAGESCALING_CONFIG(PWR_REGULATOR_VOLTAGE_SCALE1);

  /** Initializes the RCC Oscillators according to the specified parameters
  * in the RCC_OscInitTypeDef structure.
  */
  RCC_OscInitStruct.OscillatorType = RCC_OSCILLATORTYPE_HSE;
  RCC_OscInitStruct.HSEState = RCC_HSE_BYPASS;
  RCC_OscInitStruct.PLL.PLLState = RCC_PLL_ON;
  RCC_OscInitStruct.PLL.PLLSource = RCC_PLLSOURCE_HSE;
  RCC_OscInitStruct.PLL.PLLM = 8;
  RCC_OscInitStruct.PLL.PLLN = 384;
  RCC_OscInitStruct.PLL.PLLP = RCC_PLLP_DIV4;
  RCC_OscInitStruct.PLL.PLLQ = 8;
  RCC_OscInitStruct.PLL.PLLR = 2;
  if (HAL_RCC_OscConfig(&RCC_OscInitStruct) != HAL_OK)
  {
    Error_Handler();
  }

  /** Initializes the CPU, AHB and APB buses clocks
  */
  RCC_ClkInitStruct.ClockType = RCC_CLOCKTYPE_HCLK|RCC_CLOCKTYPE_SYSCLK
                              |RCC_CLOCKTYPE_PCLK1|RCC_CLOCKTYPE_PCLK2;
  RCC_ClkInitStruct.SYSCLKSource = RCC_SYSCLKSOURCE_PLLCLK;
  RCC_ClkInitStruct.AHBCLKDivider = RCC_SYSCLK_DIV1;
  RCC_ClkInitStruct.APB1CLKDivider = RCC_HCLK_DIV2;
  RCC_ClkInitStruct.APB2CLKDivider = RCC_HCLK_DIV1;

  if (HAL_RCC_ClockConfig(&RCC_ClkInitStruct, FLASH_LATENCY_3) != HAL_OK)
  {
    Error_Handler();
  }
}

/**
  * @brief USART3 Initialization Function
  * @param None
  * @retval None
  */
static void MX_USART3_UART_Init(void)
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

/**
  * @brief USART6 Initialization Function
  * @param None
  * @retval None
  */
static void MX_USART6_UART_Init(void)
{

  /* USER CODE BEGIN USART6_Init 0 */

  /* USER CODE END USART6_Init 0 */

  /* USER CODE BEGIN USART6_Init 1 */

  /* USER CODE END USART6_Init 1 */
  huart6.Instance = USART6;
  huart6.Init.BaudRate = 115200;
  huart6.Init.WordLength = UART_WORDLENGTH_8B;
  huart6.Init.StopBits = UART_STOPBITS_1;
  huart6.Init.Parity = UART_PARITY_NONE;
  huart6.Init.Mode = UART_MODE_TX_RX;
  huart6.Init.HwFlowCtl = UART_HWCONTROL_NONE;
  huart6.Init.OverSampling = UART_OVERSAMPLING_16;
  if (HAL_UART_Init(&huart6) != HAL_OK)
  {
    Error_Handler();
  }
  /* USER CODE BEGIN USART6_Init 2 */

  /* USER CODE END USART6_Init 2 */

}

/**
  * @brief USB_OTG_FS Initialization Function
  * @param None
  * @retval None
  */
static void MX_USB_OTG_FS_PCD_Init(void)
{

  /* USER CODE BEGIN USB_OTG_FS_Init 0 */

  /* USER CODE END USB_OTG_FS_Init 0 */

  /* USER CODE BEGIN USB_OTG_FS_Init 1 */

  /* USER CODE END USB_OTG_FS_Init 1 */
  hpcd_USB_OTG_FS.Instance = USB_OTG_FS;
  hpcd_USB_OTG_FS.Init.dev_endpoints = 6;
  hpcd_USB_OTG_FS.Init.speed = PCD_SPEED_FULL;
  hpcd_USB_OTG_FS.Init.dma_enable = DISABLE;
  hpcd_USB_OTG_FS.Init.phy_itface = PCD_PHY_EMBEDDED;
  hpcd_USB_OTG_FS.Init.Sof_enable = ENABLE;
  hpcd_USB_OTG_FS.Init.low_power_enable = DISABLE;
  hpcd_USB_OTG_FS.Init.lpm_enable = DISABLE;
  hpcd_USB_OTG_FS.Init.battery_charging_enable = ENABLE;
  hpcd_USB_OTG_FS.Init.vbus_sensing_enable = ENABLE;
  hpcd_USB_OTG_FS.Init.use_dedicated_ep1 = DISABLE;
  if (HAL_PCD_Init(&hpcd_USB_OTG_FS) != HAL_OK)
  {
    Error_Handler();
  }
  /* USER CODE BEGIN USB_OTG_FS_Init 2 */

  /* USER CODE END USB_OTG_FS_Init 2 */

}

/**
  * @brief GPIO Initialization Function
  * @param None
  * @retval None
  */
static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  /* USER CODE BEGIN MX_GPIO_Init_1 */

  /* USER CODE END MX_GPIO_Init_1 */

  /* GPIO Ports Clock Enable */
  __HAL_RCC_GPIOC_CLK_ENABLE();
  __HAL_RCC_GPIOH_CLK_ENABLE();
  __HAL_RCC_GPIOB_CLK_ENABLE();
  __HAL_RCC_GPIOD_CLK_ENABLE();
  __HAL_RCC_GPIOG_CLK_ENABLE();
  __HAL_RCC_GPIOA_CLK_ENABLE();

  /*Configure GPIO pin Output Level */
  HAL_GPIO_WritePin(GPIOB, LD1_Pin|LD3_Pin|LD2_Pin, GPIO_PIN_RESET);

  /*Configure GPIO pin Output Level */
  HAL_GPIO_WritePin(USB_PowerSwitchOn_GPIO_Port, USB_PowerSwitchOn_Pin, GPIO_PIN_RESET);

  /*Configure GPIO pin Output Level */
  HAL_GPIO_WritePin(ESP_RST_GPIO_Port, ESP_RST_Pin, GPIO_PIN_SET);

  /*Configure GPIO pin : USER_Btn_Pin */
  GPIO_InitStruct.Pin = USER_Btn_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_IT_RISING;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(USER_Btn_GPIO_Port, &GPIO_InitStruct);

  /*Configure GPIO pins : LD1_Pin LD3_Pin LD2_Pin */
  GPIO_InitStruct.Pin = LD1_Pin|LD3_Pin|LD2_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_OUTPUT_PP;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(GPIOB, &GPIO_InitStruct);

  /*Configure GPIO pin : USB_PowerSwitchOn_Pin */
  GPIO_InitStruct.Pin = USB_PowerSwitchOn_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_OUTPUT_PP;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(USB_PowerSwitchOn_GPIO_Port, &GPIO_InitStruct);

  /*Configure GPIO pin : USB_OverCurrent_Pin */
  GPIO_InitStruct.Pin = USB_OverCurrent_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_INPUT;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(USB_OverCurrent_GPIO_Port, &GPIO_InitStruct);

  /*Configure GPIO pin : ESP_RST_Pin */
  GPIO_InitStruct.Pin = ESP_RST_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_OUTPUT_OD;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(ESP_RST_GPIO_Port, &GPIO_InitStruct);

  /* USER CODE BEGIN MX_GPIO_Init_2 */

  /* USER CODE END MX_GPIO_Init_2 */
}

/* USER CODE BEGIN 4 */

/* USER CODE END 4 */

/**
  * @brief  This function is executed in case of error occurrence.
  * @retval None
  */
void Error_Handler(void)
{
  /* USER CODE BEGIN Error_Handler_Debug */
  /* User can add his own implementation to report the HAL error return state */
  __disable_irq();
  while (1)
  {
  }
  /* USER CODE END Error_Handler_Debug */
}
#ifdef USE_FULL_ASSERT
/**
  * @brief  Reports the name of the source file and the source line number
  *         where the assert_param error has occurred.
  * @param  file: pointer to the source file name
  * @param  line: assert_param error line source number
  * @retval None
  */
void assert_failed(uint8_t *file, uint32_t line)
{
  /* USER CODE BEGIN 6 */
  /* User can add his own implementation to report the file name and line number,
     ex: printf("Wrong parameters value: file %s on line %d\r\n", file, line) */
  /* USER CODE END 6 */
}
#endif /* USE_FULL_ASSERT */
