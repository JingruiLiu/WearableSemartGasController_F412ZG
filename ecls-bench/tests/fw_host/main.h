/* Stand-in for the STM32 main.h when firmware/ecls_wearable's protocol files are compiled on
 * the PC (tests/test_ecls_link.py). Only what ecls_device.c and ecls_link.c use. */
#ifndef MAIN_H
#define MAIN_H
#include <stdint.h>
uint32_t HAL_GetTick(void);
uint32_t HAL_GetUIDw0(void);
uint32_t HAL_GetUIDw1(void);
uint32_t HAL_GetUIDw2(void);
#endif
