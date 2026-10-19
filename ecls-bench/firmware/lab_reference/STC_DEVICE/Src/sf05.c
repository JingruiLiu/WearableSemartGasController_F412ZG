//==============================================================================
//    S E N S I R I O N   AG,  Laubisruetistr. 50, CH-8712 Staefa, Switzerland
//==============================================================================
// Project   :  SF05 Sample Code (V1.1)
// File      :  sf05.c (V1.2)
// Author    :  RFU
// Date      :  20-Aug-2015
// Controller:  STM32F100RB
// IDE       :  �Vision V4.60.0.0
// Compiler  :  Armcc
// Brief     :  Sensor Layer: Implementation of functions for sensor access.
//==============================================================================

//-- Includes ------------------------------------------------------------------
#include "sf05.h"

//-- Global Variables ----------------------------------------------------------
uint16_t currentCommand = 0x0000;

/*//==============================================================================
void SF05_Init(void){
//==============================================================================
  I2c_Init(); // init I2C
}*/

//==============================================================================
etError SF05_WriteCommand(etCommands cmd){
//==============================================================================
	etError error = NO_ERROR; // error code
	uint8_t data[2];

	// Place the command into the data array
	data[0] = cmd >> 8; // upper 8 bits
	data[1] = cmd & 0xFF; // lower 8 bits

	// Send the command using HAL I2C
	if (HAL_I2C_Master_Transmit(&hi2c2, SFM_ADR << 1, data, 2, HAL_MAX_DELAY) != HAL_OK) {
		error = ACK_ERROR; // Set error if transmit fails
	} else {
		error = NO_ERROR;
		// if no error, store current command
		currentCommand = cmd;
	}

	return error;
}

//==============================================================================
etError SF05_ReadCommandResult(uint16_t *result){
//==============================================================================
  etError  error = NO_ERROR;    // error code
  uint8_t  checksum; // checksum byte
  uint8_t  data[2];  // read data array
  uint8_t  buffer[3]; // buffer to hold the received bytes

  // Read two data bytes and one checksum byte using HAL I2C
  if (HAL_I2C_Master_Receive(&hi2c2, (SFM_ADR << 1), buffer, 3, HAL_MAX_DELAY) != HAL_OK) {
    return ACK_ERROR; // Set error if receive fails
  }

  // Extract the received bytes and checksum from the buffer
  data[0] = buffer[0];
  data[1] = buffer[1];
  checksum = buffer[2];

  // checksum verification
  error  = SF05_CheckCrc (data, 2, checksum);
  
  // if no error, combine 16-bit result from the read data array
  if(error == NO_ERROR)
    *result = (data[0] << 8) | data[1];
  
  return error;
}

//==============================================================================
etError SF05_ReadCommandResultWithTimeout(uint8_t maxRetries, uint16_t *result){
//==============================================================================
  etError error; //variable for error code
  
  while(maxRetries--)
  {
    // try to read command result
    error = SF05_ReadCommandResult(result); 
    
    // if read command result was successful -> exit loop
    // it will only be successful if a new valid measurement was performed
    if(error == NO_ERROR) break;
    
    // if it was not successful -> wait a short time and then try it again
    delay_us(10000);
  }

  return error;
}
 
//==============================================================================
etError SF05_GetFlow(float offset, float scale, float *flow){
//==============================================================================
  etError     error = NO_ERROR; // error code
  uint16_t    result;           // read result from sensor
  
  // write command if it is not already set 
  if(currentCommand != FLOW_MEASUREMENT)
    error = SF05_WriteCommand(FLOW_MEASUREMENT);
  
  // if no error, read command result
  if(error == NO_ERROR)
    error = SF05_ReadCommandResult(&result);

  // if no error, compute the flow
  if(error == NO_ERROR)
    *flow = ((float)result - offset) / scale;
  
  return error;
}

//==============================================================================
etError SF05_GetSerialNumber(uint32_t *serialNumber){
//==============================================================================
  etError  error = NO_ERROR; // error code
  uint16_t result;              // read result from sensor
  
  // write command "read serial number (bit 31:16)"
  error = SF05_WriteCommand(READ_SERIAL_NUMBER_HIGH);
  
  // if no error, read command result
  if(error == NO_ERROR)
    error = SF05_ReadCommandResult(&result);
  
  // if no error, copy upper 16 bits to serial number
  if(error == NO_ERROR)
    *serialNumber = result << 16;
  
  // if no error, write command "read serial number (bit 15:0)"
  if(error == NO_ERROR)
    error = SF05_WriteCommand(READ_SERIAL_NUMBER_LOW);
  
  // if no error, read command result
  if(error == NO_ERROR)
    error = SF05_ReadCommandResult(&result);
  
  // if no error, copy lower 16 bits to serial number
  if(error == NO_ERROR)
    *serialNumber |= result;
  
  return error;
}

//==============================================================================
etError SF05_SoftReset(void){
//==============================================================================
  etError error = NO_ERROR; // error code
  
  error = SF05_WriteCommand(SFM_SOFT_RESET);
  
  return error;
}

//==============================================================================
etError SF05_CheckCrc(uint8_t data[], uint8_t nbrOfBytes, uint8_t checksum){
//==============================================================================
  uint8_t bit;     // bit mask
  uint8_t crc = 0; // calculated checksum
  uint8_t byteCtr; // byte counter
  
  // calculates 8-Bit checksum with given polynomial
  for(byteCtr = 0; byteCtr < nbrOfBytes; byteCtr++)
  {
    crc ^= (data[byteCtr]);
    for(bit = 8; bit > 0; --bit)
    {
      if(crc & 0x80) crc = (crc << 1) ^ POLYNOMIAL;
      else           crc = (crc << 1);
    }
  }
  
  // verify checksum
  if(crc != checksum) return CHECKSUM_ERROR;
  else                return NO_ERROR;
}

