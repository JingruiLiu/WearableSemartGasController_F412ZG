/*
 * datalog.c
 *
 *  Continuous study data logging to a timestamped CSV file on the SD card.
 *
 *  Created on: Oct 11, 2026
 *      Author: jingruil
 */
#include "datalog.h"
#include "fatfs.h"
#include "rtc.h"
#include "control.h"
#include <stdio.h>
#include <string.h>

//== Module state =======================================================================

typedef struct
{
	uint32_t tick_ms;
	float    sweep_setpoint;
	float    flow;
	float    target_egco2;
	float    co2;
	float    pwm;
	float    temperature;
	uint16_t flags;
} LogSample;

/* Single-producer (control path) / single-consumer (Log_Task) ring buffer.
 * head is only advanced by the producer and tail only by the consumer, so no
 * locking is needed as long as that stays true. */
static LogSample ring[LOG_RING_SAMPLES];
static volatile uint32_t ring_head = 0UL;
static volatile uint32_t ring_tail = 0UL;

static char line_buf[2048];          /* staging for one batch of CSV lines */
static char session_name[32] = "";

static uint8_t  log_active = 0U;
static uint32_t last_sync_ms = 0UL;

static uint32_t stat_written = 0UL;
static uint32_t stat_dropped = 0UL;
static uint32_t stat_errors = 0UL;


//== Helpers ============================================================================

static uint32_t ring_count(void)
{
	return ring_head - ring_tail;   /* wraps correctly with unsigned math */
}

/* True if the RTC holds a plausible date (i.e. it has actually been set). */
static uint8_t rtc_read(RTC_TimeTypeDef *t, RTC_DateTypeDef *d)
{
	if (HAL_RTC_GetTime(&hrtc, t, RTC_FORMAT_BIN) != HAL_OK) {
		return 0U;
	}
	/* GetDate MUST follow GetTime: reading the time locks the RTC shadow
	 * registers and only reading the date releases them again. */
	if (HAL_RTC_GetDate(&hrtc, d, RTC_FORMAT_BIN) != HAL_OK) {
		return 0U;
	}
	return (d->Year >= 25U) ? 1U : 0U;   /* year >= 2025 => RTC was set */
}

/* Create the session file. Prefers an RTC timestamp name; falls back to a
 * sequential name if the clock was never set. FA_CREATE_NEW means we never
 * silently overwrite an existing session. */
static LogStatus open_session_file(void)
{
	RTC_TimeTypeDef t;
	RTC_DateTypeDef d;

	if (rtc_read(&t, &d) != 0U) {
		(void)snprintf(session_name, sizeof(session_name),
		               "%04u%02u%02u_%02u%02u%02u.CSV",
		               2000U + (unsigned)d.Year, (unsigned)d.Month, (unsigned)d.Date,
		               (unsigned)t.Hours, (unsigned)t.Minutes, (unsigned)t.Seconds);

		if (f_open(&USERFile, session_name, FA_CREATE_NEW | FA_WRITE) == FR_OK) {
			return LOG_OK;
		}
	}

	/* No usable RTC (or that name already existed): take the next free index. */
	for (uint32_t i = 1UL; i <= 99999UL; i++) {
		(void)snprintf(session_name, sizeof(session_name), "LOG%05lu.CSV",
		               (unsigned long)i);
		if (f_open(&USERFile, session_name, FA_CREATE_NEW | FA_WRITE) == FR_OK) {
			return LOG_OK;
		}
	}

	session_name[0] = '\0';
	return LOG_ERR_OPEN;
}

static LogStatus write_header(void)
{
	RTC_TimeTypeDef t;
	RTC_DateTypeDef d;
	UINT bw = 0U;
	int n;

	if (rtc_read(&t, &d) != 0U) {
		n = snprintf(line_buf, sizeof(line_buf),
		    "# WSR wearable gas controller - session log\r\n"
		    "# started: %04u-%02u-%02u %02u:%02u:%02u\r\n",
		    2000U + (unsigned)d.Year, (unsigned)d.Month, (unsigned)d.Date,
		    (unsigned)t.Hours, (unsigned)t.Minutes, (unsigned)t.Seconds);
	} else {
		n = snprintf(line_buf, sizeof(line_buf),
		    "# WSR wearable gas controller - session log\r\n"
		    "# started: RTC not set, times are ms since boot\r\n");
	}

	n += snprintf(&line_buf[n], sizeof(line_buf) - (size_t)n,
	    "# sweep PID: Kp=%g Ki=%g Kd=%g  (EGCO2 mmHg -> sweep L/min)\r\n"
	    "# flow  PID: Kp=%g Ki=%g Kd=%g  (flow L/min -> blower PWM)\r\n"
	    "# flags: 0x1=MANUAL 0x2=CO2_FAULT 0x4=FLOW_FAULT 0x8=PWM_HELD\r\n"
	    "time_s,setpoint_lpm,flow_lpm,target_egco2_mmHg,co2_mmHg,pwm,temp_C,flags\r\n",
	    (double)SWEEP_KP_DEFAULT, (double)SWEEP_KI_DEFAULT, (double)SWEEP_KD_DEFAULT,
	    (double)FLOW_KP_DEFAULT,  (double)FLOW_KI_DEFAULT,  (double)FLOW_KD_DEFAULT);

	if (f_write(&USERFile, line_buf, (UINT)n, &bw) != FR_OK) {
		return LOG_ERR_WRITE;
	}
	return LOG_OK;
}


//== Public API =========================================================================

LogStatus Log_Start(void)
{
	log_active = 0U;
	ring_head = 0UL;
	ring_tail = 0UL;
	stat_written = 0UL;
	stat_dropped = 0UL;
	stat_errors = 0UL;
	session_name[0] = '\0';

	/* Force an immediate mount so a missing/unformatted card fails here. */
	if (f_mount(&USERFatFS, USERPath, 1) != FR_OK) {
		return LOG_ERR_MOUNT;
	}

	if (open_session_file() != LOG_OK) {
		return LOG_ERR_OPEN;
	}

	/* Reserve contiguous space up front. This keeps the FAT from being updated
	 * on every cluster boundary mid-session, which is both the slow path and
	 * the main corruption window. Non-fatal if the card is too fragmented. */
	(void)f_expand(&USERFile, LOG_PREALLOC_BYTES, 0);

	if (write_header() != LOG_OK) {
		(void)f_close(&USERFile);
		return LOG_ERR_WRITE;
	}

	(void)f_sync(&USERFile);
	last_sync_ms = HAL_GetTick();
	log_active = 1U;

	printf("[Log: writing %s]\r\n", session_name);
	return LOG_OK;
}

void Log_Sample(float sweep_setpoint, float flow, float target_egco2,
                float co2, float pwm, float temperature, uint16_t flags)
{
	if (log_active == 0U) {
		return;
	}

	/* Full? Drop and count - never block the control path waiting on storage. */
	if (ring_count() >= LOG_RING_SAMPLES) {
		stat_dropped++;
		return;
	}

	LogSample *s = &ring[ring_head % LOG_RING_SAMPLES];

	s->tick_ms        = HAL_GetTick();
	s->sweep_setpoint = sweep_setpoint;
	s->flow           = flow;
	s->target_egco2   = target_egco2;
	s->co2            = co2;
	s->pwm            = pwm;
	s->temperature    = temperature;
	s->flags          = flags;

	ring_head++;   /* publish only after the sample is fully written */
}

void Log_Task(void)
{
	if (log_active == 0U) {
		return;
	}

	uint32_t available = ring_count();

	if (available > 0UL) {
		uint32_t batch = (available > LOG_BATCH_SAMPLES) ? LOG_BATCH_SAMPLES : available;
		int used = 0;

		for (uint32_t i = 0UL; i < batch; i++) {
			const LogSample *s = &ring[(ring_tail + i) % LOG_RING_SAMPLES];

			used += snprintf(&line_buf[used], sizeof(line_buf) - (size_t)used,
			                 "%.3f,%.3f,%.3f,%.3f,%.3f,%.1f,%.2f,0x%04X\r\n",
			                 (double)s->tick_ms / 1000.0,
			                 (double)s->sweep_setpoint,
			                 (double)s->flow,
			                 (double)s->target_egco2,
			                 (double)s->co2,
			                 (double)s->pwm,
			                 (double)s->temperature,
			                 (unsigned)s->flags);
		}

		UINT bw = 0U;
		if (f_write(&USERFile, line_buf, (UINT)used, &bw) != FR_OK) {
			stat_errors++;
			/* Drop the batch rather than retrying: the live control loop
			 * matters more than one batch of history. */
		} else {
			stat_written += batch;
		}
		ring_tail += batch;
	}

	/* Periodic flush bounds what a power cut can cost to a few seconds. */
	if ((HAL_GetTick() - last_sync_ms) >= LOG_SYNC_INTERVAL_MS) {
		if (f_sync(&USERFile) != FR_OK) {
			stat_errors++;
		}
		last_sync_ms = HAL_GetTick();
	}
}

LogStatus Log_Stop(void)
{
	if (log_active == 0U) {
		return LOG_ERR_NOT_ACTIVE;
	}

	/* Flush whatever is still buffered. Bounded: the ring is finite and
	 * Log_Sample() cannot add more once log_active is cleared. */
	log_active = 1U;
	while (ring_count() > 0UL) {
		Log_Task();
	}

	log_active = 0U;
	(void)f_close(&USERFile);

	printf("[Log: closed %s - %lu samples]\r\n",
	       session_name, (unsigned long)stat_written);
	return LOG_OK;
}

const char *Log_FileName(void)
{
	return session_name;
}

void Log_GetStats(uint32_t *samples_written, uint32_t *samples_dropped,
                  uint32_t *write_errors)
{
	if (samples_written != NULL) { *samples_written = stat_written; }
	if (samples_dropped != NULL) { *samples_dropped = stat_dropped; }
	if (write_errors != NULL)    { *write_errors = stat_errors; }
}

void Log_Report(void)
{
	printf("[Log: %s] [file %s] [written %lu] [dropped %lu] [errors %lu]\r\n",
	       log_active ? "active" : "stopped",
	       (session_name[0] != '\0') ? session_name : "-",
	       (unsigned long)stat_written,
	       (unsigned long)stat_dropped,
	       (unsigned long)stat_errors);
}
