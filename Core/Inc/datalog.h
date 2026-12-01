/*
 * datalog.h
 *
 *  Continuous study data logging to a timestamped CSV file on the SD card.
 *
 *  Design contract:
 *   - Log_Sample() is called from the control path. It only copies into a RAM
 *     ring buffer and returns. It never touches the SD card, never blocks, and
 *     never fails: if the buffer is full the sample is dropped and counted.
 *   - Log_Task() is called from the main loop (later: a scheduler task). It
 *     formats and writes at most LOG_BATCH_SAMPLES lines per call, so the work
 *     per iteration is bounded and the control loop is never starved.
 *
 *  One file per session, named from the RTC (e.g. 20261011_143022.CSV), with a
 *  metadata header so each file is self-identifying. Crash tolerance comes from
 *  contiguous pre-allocation (f_expand) plus a periodic f_sync, which bounds
 *  loss on a power cut to a few seconds rather than the session.
 *
 *  Created on: Oct 11, 2026
 *      Author: jingruil
 */

#ifndef DATALOG_H_
#define DATALOG_H_

#include "main.h"

#define LOG_RING_SAMPLES		64U      /* ring capacity (samples)           */
#define LOG_BATCH_SAMPLES		16U      /* max lines formatted per Log_Task  */
#define LOG_SYNC_INTERVAL_MS	5000U    /* f_sync cadence                    */
#define LOG_PREALLOC_BYTES		(16UL * 1024UL * 1024UL)  /* ~8 h at 10 Hz    */

/* Status/mode bits stored with every sample. Logging the risk-control events
 * matters: "the blower held last value because the CO2 read failed at t=..."
 * is exactly the record a reviewer will ask for. */
#define LOG_FLAG_MANUAL_MODE	0x0001U
#define LOG_FLAG_CO2_FAULT		0x0002U
#define LOG_FLAG_FLOW_FAULT		0x0004U
#define LOG_FLAG_PWM_HELD		0x0008U

typedef enum
{
	LOG_OK = 0,
	LOG_ERR_MOUNT,        /* f_mount failed - no card or not formatted FAT32 */
	LOG_ERR_OPEN,         /* could not create the session file               */
	LOG_ERR_WRITE,        /* write failed                                    */
	LOG_ERR_NOT_ACTIVE    /* Log_Start() not called / already stopped        */
} LogStatus;

/* Mount the card and open a new session file. */
LogStatus Log_Start(void);

/* Non-blocking. Call from the control path, once per control cycle. */
void Log_Sample(float sweep_setpoint, float flow, float target_egco2,
                float co2, float pwm, float temperature, uint16_t flags);

/* Drains the ring buffer and writes. Call from the main loop - never from the
 * control path. */
void Log_Task(void);

/* Flush everything still buffered and close the file. Call at session end. */
LogStatus Log_Stop(void);

/* Name of the open session file (empty string if not logging). */
const char *Log_FileName(void);

void Log_GetStats(uint32_t *samples_written, uint32_t *samples_dropped,
                  uint32_t *write_errors);
void Log_Report(void);

#endif /* DATALOG_H_ */
