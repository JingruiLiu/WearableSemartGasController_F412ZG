/* USER CODE BEGIN Header */
/**
  ******************************************************************************
  * @file    i2c.h
  * @brief   This file contains all the function prototypes for
  *          the i2c.c file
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
#ifndef __I2C_H__
#define __I2C_H__

#ifdef __cplusplus
extern "C" {
#endif

/* Includes ------------------------------------------------------------------*/
#include "main.h"

/* USER CODE BEGIN Includes */

/* USER CODE END Includes */

extern I2C_HandleTypeDef hi2c1;

extern I2C_HandleTypeDef hi2c2;

extern I2C_HandleTypeDef hi2c3;

/* USER CODE BEGIN Private defines */
//-- Enumerations --------------------------------------------------------------
// I2C header
typedef enum{
  SFM_ADR     = 0x40    // default sensor I2C address
}etI2cHeader;

// Error codes (shared error type for the SFM/SF05 and Sensirion sensor stack:
// the Sensirion headers define CRC_ERROR/BYTE_NUM_ERROR but rely on NO_ERROR here)
typedef enum{
  NO_ERROR       			= 0x00, // no error
  ACK_ERROR      			= 0x01, // no acknowledgment error
  CHECKSUM_ERROR 			= 0x02,  // checksum mismatch error
}etError;

// SFM sensor commands
typedef enum{
  FLOW_MEASUREMENT        = 0x1000, // command: flow measurement
  READ_SERIAL_NUMBER_HIGH = 0x31AE, // command: read serial number (bit 31:16)
  READ_SERIAL_NUMBER_LOW  = 0x31AF, // command: read serial number (bit 15:0)
  SFM_SOFT_RESET              = 0X2000  // command: soft reset
}etCommands;
/* USER CODE END Private defines */

void MX_I2C1_Init(void);
void MX_I2C2_Init(void);
void MX_I2C3_Init(void);

/* USER CODE BEGIN Prototypes */

/* USER CODE END Prototypes */

#ifdef __cplusplus
}
#endif

#endif /* __I2C_H__ */

