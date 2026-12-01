/* USER CODE BEGIN Header */
/**
  ******************************************************************************
  * @file   fatfs.c
  * @brief  Code for fatfs applications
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
#include "fatfs.h"

uint8_t retUSER;    /* Return value for USER */
char USERPath[4];   /* USER logical drive path */
FATFS USERFatFS;    /* File system object for USER logical drive */
FIL USERFile;       /* File object for USER */

/* USER CODE BEGIN Variables */
#include "rtc.h"

/* Fallback stamp used if the RTC cannot be read: 2026-01-01 00:00:00.
 * FAT rejects years before 1980, so a valid constant is safer than 0. */
#define FATFS_FALLBACK_TIME  (((DWORD)(2026U - 1980U) << 25) | ((DWORD)1U << 21) | ((DWORD)1U << 16))
/* USER CODE END Variables */

void MX_FATFS_Init(void)
{
  /*## FatFS: Link the USER driver ###########################*/
  retUSER = FATFS_LinkDriver(&USER_Driver, USERPath);

  /* USER CODE BEGIN Init */
  /* additional user code for init */
  /* USER CODE END Init */
}

/**
  * @brief  Gets Time from RTC
  * @param  None
  * @retval Time in DWORD
  */
DWORD get_fattime(void)
{
  /* USER CODE BEGIN get_fattime */
  RTC_TimeTypeDef sTime;
  RTC_DateTypeDef sDate;

  if (HAL_RTC_GetTime(&hrtc, &sTime, RTC_FORMAT_BIN) != HAL_OK) {
    return FATFS_FALLBACK_TIME;
  }
  /* GetDate MUST follow GetTime: reading the time locks the RTC shadow
   * registers and only reading the date releases them again. */
  if (HAL_RTC_GetDate(&hrtc, &sDate, RTC_FORMAT_BIN) != HAL_OK) {
    return FATFS_FALLBACK_TIME;
  }

  uint32_t year = 2000U + (uint32_t)sDate.Year;
  if (year < 1980U) {
    return FATFS_FALLBACK_TIME;
  }

  return ((DWORD)(year - 1980U)      << 25)
       | ((DWORD)sDate.Month         << 21)
       | ((DWORD)sDate.Date          << 16)
       | ((DWORD)sTime.Hours         << 11)
       | ((DWORD)sTime.Minutes       <<  5)
       | ((DWORD)(sTime.Seconds / 2U));
  /* USER CODE END get_fattime */
}

/* USER CODE BEGIN Application */

/* USER CODE END Application */
