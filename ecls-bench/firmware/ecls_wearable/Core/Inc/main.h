/* USER CODE BEGIN Header */
/**
  ******************************************************************************
  * @file           : main.h
  * @brief          : Header for main.c file.
  *                   This file contains the common defines of the application.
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

/* Define to prevent recursive inclusion -------------------------------------*/
#ifndef __MAIN_H
#define __MAIN_H

#ifdef __cplusplus
extern "C" {
#endif

/* Includes ------------------------------------------------------------------*/
#include "stm32f4xx_hal.h"

/* Private includes ----------------------------------------------------------*/
/* USER CODE BEGIN Includes */

/* USER CODE END Includes */

/* Exported types ------------------------------------------------------------*/
/* USER CODE BEGIN ET */

/* USER CODE END ET */

/* Exported constants --------------------------------------------------------*/
/* USER CODE BEGIN EC */

/* USER CODE END EC */

/* Exported macro ------------------------------------------------------------*/
/* USER CODE BEGIN EM */

/* USER CODE END EM */

/* Exported functions prototypes ---------------------------------------------*/
void Error_Handler(void);

/* USER CODE BEGIN EFP */
void delay_us(uint32_t delay);   /* main.c; inside USER CODE so CubeMX keeps it */
uint8_t CDC_Transmit_FS(uint8_t* Buf, uint16_t Len);
/* USER CODE END EFP */

/* Private defines -----------------------------------------------------------*/
#define USER_BUTTON_Pin GPIO_PIN_13
#define USER_BUTTON_GPIO_Port GPIOC
#define SENS2_SDA_Pin GPIO_PIN_0
#define SENS2_SDA_GPIO_Port GPIOF
#define SENS2_SCL_Pin GPIO_PIN_1
#define SENS2_SCL_GPIO_Port GPIOF
#define AMBIENT_PRESSURE_Pin GPIO_PIN_0
#define AMBIENT_PRESSURE_GPIO_Port GPIOA
#define GAS_PRESSURE_Pin GPIO_PIN_1
#define GAS_PRESSURE_GPIO_Port GPIOA
#define LED1_Pin GPIO_PIN_0
#define LED1_GPIO_Port GPIOB
#define M1_Pin GPIO_PIN_9
#define M1_GPIO_Port GPIOE
#define M2_Pin GPIO_PIN_11
#define M2_GPIO_Port GPIOE
#define BUTTON1_Pin GPIO_PIN_12
#define BUTTON1_GPIO_Port GPIOB
#define EN1_Pin GPIO_PIN_13
#define EN1_GPIO_Port GPIOB
#define LED2_Pin GPIO_PIN_14
#define LED2_GPIO_Port GPIOB
#define BUTTON2_Pin GPIO_PIN_15
#define BUTTON2_GPIO_Port GPIOB
#define SENS3_SDA_Pin GPIO_PIN_9
#define SENS3_SDA_GPIO_Port GPIOC
#define SENS3_SCL_Pin GPIO_PIN_8
#define SENS3_SCL_GPIO_Port GPIOA
#define SENS1_SCL_Pin GPIO_PIN_6
#define SENS1_SCL_GPIO_Port GPIOB
#define SENS1_SDA_Pin GPIO_PIN_9
#define SENS1_SDA_GPIO_Port GPIOB

/* USER CODE BEGIN Private defines */
#define PORT_USB			GPIOA
#define CPU_FREQUENCY_MHZ   100		// STM32 system frequency
/* USER CODE END Private defines */

#ifdef __cplusplus
}
#endif

#endif /* __MAIN_H */
