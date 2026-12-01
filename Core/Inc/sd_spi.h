/*
 * sd_spi.h
 *
 *  microSD card driver, SPI mode, on SPI1 (PA5/PA6/PA7) with software CS (PA4).
 *
 *  Every wait loop in this driver is bounded by a timeout: a missing, faulty or
 *  hot-removed card returns an error code and never blocks the caller. That is a
 *  hard requirement here - this code may run on the same CPU as the sweep-gas
 *  control loop.
 *
 *  Created on: Oct 11, 2026
 *      Author: jingruil
 */

#ifndef SD_SPI_H_
#define SD_SPI_H_

#include "main.h"

#define SD_BLOCK_SIZE   512U

typedef enum
{
	SD_OK = 0,
	SD_ERR_NO_CARD,        /* no response to CMD0 - wiring, power or no card   */
	SD_ERR_VOLTAGE,        /* CMD8 rejected - card not compatible with 3.3 V   */
	SD_ERR_INIT_TIMEOUT,   /* ACMD41 never left idle state                     */
	SD_ERR_OCR,            /* CMD58 (read OCR) failed                          */
	SD_ERR_BLOCKLEN,       /* CMD16 (set block length) failed                  */
	SD_ERR_READ,           /* read command rejected or bad data token          */
	SD_ERR_WRITE,          /* write command rejected or data not accepted      */
	SD_ERR_TIMEOUT,        /* card stayed busy past its timeout                */
	SD_ERR_NOT_READY,      /* SD_Init() has not completed successfully         */
	SD_ERR_PARAM           /* bad argument                                     */
} SD_Status;

typedef enum
{
	SD_TYPE_UNKNOWN = 0,
	SD_TYPE_SDSC_V1,       /* standard capacity, spec v1.x - byte addressing   */
	SD_TYPE_SDSC_V2,       /* standard capacity, spec v2.0 - byte addressing   */
	SD_TYPE_SDHC           /* high/extended capacity      - block addressing   */
} SD_CardType;

typedef struct
{
	SD_CardType type;
	uint8_t     block_addressing;   /* 1 = address in blocks, 0 = address in bytes */
	uint32_t    block_count;        /* capacity in 512-byte blocks */
	uint32_t    capacity_mb;        /* capacity in MB (1 MB = 1024*1024) */
	uint8_t     cid[16];            /* raw CID register */
	uint8_t     csd[16];            /* raw CSD register */
} SD_Info;

/* Bring the card up: 74-clock wake, CMD0/CMD8/ACMD41/CMD58, then switch SPI to
 * run speed. Safe to call again to re-initialise after a card swap. */
SD_Status SD_Init(void);

/* Single 512-byte block transfers. 'block' is always a block index; the driver
 * converts to a byte address internally for standard-capacity cards. */
SD_Status SD_ReadBlock(uint32_t block, uint8_t *buf);
SD_Status SD_WriteBlock(uint32_t block, const uint8_t *buf);

/* Card geometry/identity, valid only after SD_Init() returns SD_OK. */
const SD_Info *SD_GetInfo(void);

/* Human-readable status, for logging. */
const char *SD_StatusName(SD_Status status);

/* Bring-up helper: initialise and print card type, capacity and serial over the
 * debug log. Call this once from main() before building anything on top. */
void SD_Probe(void);

#endif /* SD_SPI_H_ */
