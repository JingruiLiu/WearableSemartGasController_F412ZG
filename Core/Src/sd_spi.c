/*
 * sd_spi.c
 *
 *  microSD card driver, SPI mode, on SPI1 with software CS (PA4).
 *
 *  Created on: Oct 11, 2026
 *      Author: jingruil
 */
#include "sd_spi.h"
#include "spi.h"
#include <stdio.h>
#include <string.h>

//== Defines ============================================================================

#define SD_SPI			hspi1

#define SD_CS_LOW()		HAL_GPIO_WritePin(SD_CS_GPIO_Port, SD_CS_Pin, GPIO_PIN_RESET)
#define SD_CS_HIGH()	HAL_GPIO_WritePin(SD_CS_GPIO_Port, SD_CS_Pin, GPIO_PIN_SET)

/* Init must run at <= 400 kHz; APB2 is 100 MHz so /256 = 390.6 kHz.
 * Run speed /16 = 6.25 MHz is conservative and tolerant of jumper wiring.
 * Try /8 (12.5 MHz) only once the link is proven stable. */
#define SD_PRESCALER_SLOW	SPI_BAUDRATEPRESCALER_256
#define SD_PRESCALER_FAST	SPI_BAUDRATEPRESCALER_16

/* Every wait in this file is bounded by one of these. */
#define SD_BYTE_TIMEOUT_MS		50U     /* single SPI byte (HAL-level)        */
#define SD_READY_TIMEOUT_MS		500U    /* card busy after a write            */
#define SD_INIT_TIMEOUT_MS		1500U   /* ACMD41 initialisation loop         */
#define SD_TOKEN_TIMEOUT_MS		250U    /* wait for a data token              */
#define SD_R1_RETRIES			10U     /* Ncr: response within 8 bytes       */

/* Command indices */
#define CMD0_GO_IDLE			0U
#define CMD8_SEND_IF_COND		8U
#define CMD9_SEND_CSD			9U
#define CMD10_SEND_CID			10U
#define CMD16_SET_BLOCKLEN		16U
#define CMD17_READ_BLOCK		17U
#define CMD24_WRITE_BLOCK		24U
#define CMD55_APP_CMD			55U
#define CMD58_READ_OCR			58U
#define ACMD41_SEND_OP_COND		41U

#define R1_IDLE					0x01U
#define R1_ILLEGAL_CMD			0x04U
#define DATA_TOKEN_START		0xFEU
#define DATA_RESP_MASK			0x1FU
#define DATA_RESP_ACCEPTED		0x05U


//== Module state =======================================================================

static SD_Info sd_info;
static uint8_t sd_ready = 0U;   /* set once SD_Init() has succeeded */


//== Low-level SPI ======================================================================

/* Exchange one byte. On a HAL error/timeout this returns 0xFF, which every
 * caller treats as "no useful response" and eventually times out. */
static uint8_t SD_Xfer(uint8_t tx)
{
	uint8_t rx = 0xFFU;

	if (HAL_SPI_TransmitReceive(&SD_SPI, &tx, &rx, 1U, SD_BYTE_TIMEOUT_MS) != HAL_OK) {
		return 0xFFU;
	}
	return rx;
}

static void SD_SetPrescaler(uint32_t prescaler)
{
	__HAL_SPI_DISABLE(&SD_SPI);
	MODIFY_REG(SD_SPI.Instance->CR1, SPI_CR1_BR, prescaler);
	__HAL_SPI_ENABLE(&SD_SPI);
}

/* Deselect and clock 8 more bits so the card releases MISO. Skipping this
 * trailing byte is a classic SD-over-SPI bug: the next transaction reads back
 * garbage because the card is still driving the line. */
static void SD_Deselect(void)
{
	SD_CS_HIGH();
	(void)SD_Xfer(0xFFU);
}

/* Wait until the card stops holding MISO low (busy). Bounded. */
static SD_Status SD_WaitReady(uint32_t timeout_ms)
{
	uint32_t start = HAL_GetTick();

	do {
		if (SD_Xfer(0xFFU) == 0xFFU) {
			return SD_OK;
		}
	} while ((HAL_GetTick() - start) < timeout_ms);

	return SD_ERR_TIMEOUT;
}

static SD_Status SD_Select(void)
{
	SD_CS_LOW();
	if (SD_WaitReady(SD_READY_TIMEOUT_MS) != SD_OK) {
		SD_Deselect();
		return SD_ERR_TIMEOUT;
	}
	return SD_OK;
}


//== Command layer ======================================================================

/* Send a command frame and return the R1 response (0xFF on no response).
 * CRC only matters for CMD0 and CMD8; it is ignored for the rest in SPI mode. */
static uint8_t SD_SendCmd(uint8_t cmd, uint32_t arg, uint8_t crc)
{
	(void)SD_Xfer(0xFFU);                      /* one idle byte before the frame */

	(void)SD_Xfer((uint8_t)(0x40U | cmd));
	(void)SD_Xfer((uint8_t)(arg >> 24));
	(void)SD_Xfer((uint8_t)(arg >> 16));
	(void)SD_Xfer((uint8_t)(arg >> 8));
	(void)SD_Xfer((uint8_t)arg);
	(void)SD_Xfer(crc);

	for (uint8_t i = 0U; i < SD_R1_RETRIES; i++) {
		uint8_t r1 = SD_Xfer(0xFFU);
		if ((r1 & 0x80U) == 0U) {              /* MSB clear = valid R1 */
			return r1;
		}
	}
	return 0xFFU;                              /* no response */
}

/* CMD55 + ACMD<n> */
static uint8_t SD_SendACmd(uint8_t cmd, uint32_t arg)
{
	(void)SD_SendCmd(CMD55_APP_CMD, 0UL, 0xFFU);
	return SD_SendCmd(cmd, arg, 0xFFU);
}

/* Receive a data block: wait for the 0xFE token, read 'len' bytes, drop CRC. */
static SD_Status SD_RxDataBlock(uint8_t *buf, uint16_t len)
{
	uint32_t start = HAL_GetTick();
	uint8_t token;

	do {
		token = SD_Xfer(0xFFU);
		if (token != 0xFFU) {
			break;
		}
	} while ((HAL_GetTick() - start) < SD_TOKEN_TIMEOUT_MS);

	if (token != DATA_TOKEN_START) {
		return SD_ERR_READ;
	}

	for (uint16_t i = 0U; i < len; i++) {
		buf[i] = SD_Xfer(0xFFU);
	}

	(void)SD_Xfer(0xFFU);   /* CRC hi - not checked, CRC is off in SPI mode */
	(void)SD_Xfer(0xFFU);   /* CRC lo */

	return SD_OK;
}


//== Card identification ================================================================

/* Decode capacity from the CSD register (handles both CSD v1.0 and v2.0). */
static void SD_DecodeCapacity(void)
{
	const uint8_t *csd = sd_info.csd;
	uint32_t blocks = 0UL;

	if ((csd[0] >> 6) == 1U) {
		/* CSD v2.0 (SDHC/SDXC): capacity = (C_SIZE + 1) * 512 KB */
		uint32_t c_size = ((uint32_t)(csd[7] & 0x3FU) << 16)
		                | ((uint32_t)csd[8] << 8)
		                |  (uint32_t)csd[9];
		blocks = (c_size + 1UL) * 1024UL;
	} else {
		/* CSD v1.0 (SDSC) */
		uint32_t read_bl_len = (uint32_t)(csd[5] & 0x0FU);
		uint32_t c_size = ((uint32_t)(csd[6] & 0x03U) << 10)
		                | ((uint32_t)csd[7] << 2)
		                | ((uint32_t)(csd[8] & 0xC0U) >> 6);
		uint32_t c_size_mult = ((uint32_t)(csd[9] & 0x03U) << 1)
		                     | ((uint32_t)(csd[10] & 0x80U) >> 7);
		uint32_t mult = 1UL << (c_size_mult + 2UL);
		uint32_t bl_len = 1UL << read_bl_len;
		blocks = ((c_size + 1UL) * mult) * (bl_len / SD_BLOCK_SIZE);
	}

	sd_info.block_count = blocks;
	sd_info.capacity_mb = blocks / 2048UL;   /* blocks * 512 / (1024*1024) */
}

static SD_Status SD_ReadRegister(uint8_t cmd, uint8_t *buf)
{
	SD_Status st;

	if (SD_Select() != SD_OK) {
		return SD_ERR_TIMEOUT;
	}

	if (SD_SendCmd(cmd, 0UL, 0xFFU) != 0x00U) {
		SD_Deselect();
		return SD_ERR_READ;
	}

	st = SD_RxDataBlock(buf, 16U);
	SD_Deselect();
	return st;
}


//== Public API =========================================================================

SD_Status SD_Init(void)
{
	uint8_t r1;
	uint8_t ocr[4];
	uint32_t start;

	sd_ready = 0U;
	memset(&sd_info, 0, sizeof(sd_info));

	/* --- 1. Wake the card: >=74 clocks with CS HIGH and MOSI high ----------- */
	SD_SetPrescaler(SD_PRESCALER_SLOW);
	SD_CS_HIGH();
	HAL_Delay(10);
	for (uint8_t i = 0U; i < 10U; i++) {   /* 10 bytes = 80 clocks */
		(void)SD_Xfer(0xFFU);
	}

	/* --- 2. CMD0: enter idle / SPI mode (needs a valid CRC) ----------------- */
	SD_CS_LOW();
	r1 = 0xFFU;
	for (uint8_t attempt = 0U; attempt < 10U; attempt++) {
		r1 = SD_SendCmd(CMD0_GO_IDLE, 0UL, 0x95U);
		if (r1 == R1_IDLE) {
			break;
		}
	}
	if (r1 != R1_IDLE) {
		SD_Deselect();
		return SD_ERR_NO_CARD;
	}

	/* --- 3. CMD8: voltage check, distinguishes v2.0+ from v1.x -------------- */
	uint8_t is_v2 = 0U;
	r1 = SD_SendCmd(CMD8_SEND_IF_COND, 0x000001AAUL, 0x87U);
	if (r1 == R1_IDLE) {
		uint8_t echo[4];
		for (uint8_t i = 0U; i < 4U; i++) {
			echo[i] = SD_Xfer(0xFFU);       /* rest of the R7 response */
		}
		if ((echo[2] != 0x01U) || (echo[3] != 0xAAU)) {
			SD_Deselect();
			return SD_ERR_VOLTAGE;          /* card rejected 2.7-3.6 V */
		}
		is_v2 = 1U;
	} else if ((r1 & R1_ILLEGAL_CMD) == 0U) {
		SD_Deselect();
		return SD_ERR_NO_CARD;              /* neither a valid v2 nor v1 reply */
	}
	/* illegal-command here simply means a v1.x card: continue */

	/* --- 4. ACMD41: leave idle. HCS bit set only for v2 cards --------------- */
	start = HAL_GetTick();
	do {
		r1 = SD_SendACmd(ACMD41_SEND_OP_COND, is_v2 ? 0x40000000UL : 0UL);
		if (r1 == 0x00U) {
			break;
		}
	} while ((HAL_GetTick() - start) < SD_INIT_TIMEOUT_MS);

	if (r1 != 0x00U) {
		SD_Deselect();
		return SD_ERR_INIT_TIMEOUT;
	}

	/* --- 5. CMD58: read OCR, CCS bit tells block vs byte addressing --------- */
	sd_info.type = is_v2 ? SD_TYPE_SDSC_V2 : SD_TYPE_SDSC_V1;
	sd_info.block_addressing = 0U;

	if (is_v2) {
		if (SD_SendCmd(CMD58_READ_OCR, 0UL, 0xFFU) != 0x00U) {
			SD_Deselect();
			return SD_ERR_OCR;
		}
		for (uint8_t i = 0U; i < 4U; i++) {
			ocr[i] = SD_Xfer(0xFFU);
		}
		if ((ocr[0] & 0x40U) != 0U) {       /* CCS = 1 */
			sd_info.type = SD_TYPE_SDHC;
			sd_info.block_addressing = 1U;
		}
	}

	/* --- 6. Standard-capacity cards need an explicit 512-byte block length -- */
	if (sd_info.block_addressing == 0U) {
		if (SD_SendCmd(CMD16_SET_BLOCKLEN, SD_BLOCK_SIZE, 0xFFU) != 0x00U) {
			SD_Deselect();
			return SD_ERR_BLOCKLEN;
		}
	}

	SD_Deselect();

	/* --- 7. Safe to go fast now --------------------------------------------- */
	SD_SetPrescaler(SD_PRESCALER_FAST);
	sd_ready = 1U;

	/* --- 8. Identity and geometry ------------------------------------------- */
	if (SD_ReadRegister(CMD10_SEND_CID, sd_info.cid) != SD_OK) {
		sd_ready = 0U;
		return SD_ERR_READ;
	}
	if (SD_ReadRegister(CMD9_SEND_CSD, sd_info.csd) != SD_OK) {
		sd_ready = 0U;
		return SD_ERR_READ;
	}
	SD_DecodeCapacity();

	return SD_OK;
}

SD_Status SD_ReadBlock(uint32_t block, uint8_t *buf)
{
	SD_Status st;

	if (buf == NULL) {
		return SD_ERR_PARAM;
	}
	if (sd_ready == 0U) {
		return SD_ERR_NOT_READY;
	}

	/* Standard-capacity cards address by byte, high-capacity by block. */
	uint32_t addr = sd_info.block_addressing ? block : (block * SD_BLOCK_SIZE);

	if (SD_Select() != SD_OK) {
		return SD_ERR_TIMEOUT;
	}

	if (SD_SendCmd(CMD17_READ_BLOCK, addr, 0xFFU) != 0x00U) {
		SD_Deselect();
		return SD_ERR_READ;
	}

	st = SD_RxDataBlock(buf, SD_BLOCK_SIZE);
	SD_Deselect();
	return st;
}

SD_Status SD_WriteBlock(uint32_t block, const uint8_t *buf)
{
	if (buf == NULL) {
		return SD_ERR_PARAM;
	}
	if (sd_ready == 0U) {
		return SD_ERR_NOT_READY;
	}

	uint32_t addr = sd_info.block_addressing ? block : (block * SD_BLOCK_SIZE);

	if (SD_Select() != SD_OK) {
		return SD_ERR_TIMEOUT;
	}

	if (SD_SendCmd(CMD24_WRITE_BLOCK, addr, 0xFFU) != 0x00U) {
		SD_Deselect();
		return SD_ERR_WRITE;
	}

	(void)SD_Xfer(0xFFU);                  /* one idle byte before the token */
	(void)SD_Xfer(DATA_TOKEN_START);

	for (uint16_t i = 0U; i < SD_BLOCK_SIZE; i++) {
		(void)SD_Xfer(buf[i]);
	}

	(void)SD_Xfer(0xFFU);                  /* dummy CRC */
	(void)SD_Xfer(0xFFU);

	uint8_t resp = SD_Xfer(0xFFU);
	if ((resp & DATA_RESP_MASK) != DATA_RESP_ACCEPTED) {
		SD_Deselect();
		return SD_ERR_WRITE;
	}

	/* The card now programs the block and holds MISO low while busy. This is
	 * the unbounded-looking part of an SD write - strictly bounded here. */
	if (SD_WaitReady(SD_READY_TIMEOUT_MS) != SD_OK) {
		SD_Deselect();
		return SD_ERR_TIMEOUT;
	}

	SD_Deselect();
	return SD_OK;
}

const SD_Info *SD_GetInfo(void)
{
	return &sd_info;
}

const char *SD_StatusName(SD_Status status)
{
	switch (status) {
		case SD_OK:				return "OK";
		case SD_ERR_NO_CARD:	return "no card / no CMD0 response";
		case SD_ERR_VOLTAGE:	return "voltage not supported";
		case SD_ERR_INIT_TIMEOUT: return "ACMD41 init timeout";
		case SD_ERR_OCR:		return "read OCR failed";
		case SD_ERR_BLOCKLEN:	return "set block length failed";
		case SD_ERR_READ:		return "read failed";
		case SD_ERR_WRITE:		return "write failed";
		case SD_ERR_TIMEOUT:	return "card busy timeout";
		case SD_ERR_NOT_READY:	return "not initialised";
		case SD_ERR_PARAM:		return "bad parameter";
		default:				return "unknown";
	}
}

void SD_Probe(void)
{
	SD_Status st = SD_Init();

	printf("------------------------SD_Report------------------------\r\n");

	if (st != SD_OK) {
		printf("[SD Error: %s]\r\n", SD_StatusName(st));
		return;
	}

	const char *type_name;
	switch (sd_info.type) {
		case SD_TYPE_SDSC_V1:	type_name = "SDSC v1.x"; break;
		case SD_TYPE_SDSC_V2:	type_name = "SDSC v2.0"; break;
		case SD_TYPE_SDHC:		type_name = "SDHC/SDXC"; break;
		default:				type_name = "unknown";   break;
	}

	printf("[SD Type: %s] [Addressing: %s]\r\n",
	       type_name, sd_info.block_addressing ? "block" : "byte");
	printf("[SD Capacity: %lu MB (%lu blocks)]\r\n",
	       (unsigned long)sd_info.capacity_mb, (unsigned long)sd_info.block_count);

	/* CID: byte 0 = manufacturer ID, bytes 1-2 = OEM, 3-7 = product name,
	 * bytes 9-12 = serial number. */
	printf("[SD MID: 0x%02X] [OEM: %c%c] [Name: %c%c%c%c%c]\r\n",
	       sd_info.cid[0], sd_info.cid[1], sd_info.cid[2],
	       sd_info.cid[3], sd_info.cid[4], sd_info.cid[5],
	       sd_info.cid[6], sd_info.cid[7]);
	printf("[SD Serial: 0x%02X%02X%02X%02X]\r\n",
	       sd_info.cid[9], sd_info.cid[10], sd_info.cid[11], sd_info.cid[12]);
	printf("---------------------------------------------------------\r\n");
}
