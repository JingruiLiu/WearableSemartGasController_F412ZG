################################################################################
# Automatically-generated file. Do not edit!
# Toolchain: GNU Tools for STM32 (12.3.rel1)
################################################################################

# Add inputs and outputs from these tool invocations to the build variables 
C_SRCS += \
../SFM_DEVICE/Src/i2c_hal.c \
../SFM_DEVICE/Src/sf05.c 

OBJS += \
./SFM_DEVICE/Src/i2c_hal.o \
./SFM_DEVICE/Src/sf05.o 

C_DEPS += \
./SFM_DEVICE/Src/i2c_hal.d \
./SFM_DEVICE/Src/sf05.d 


# Each subdirectory must supply rules for building sources it contributes
SFM_DEVICE/Src/%.o SFM_DEVICE/Src/%.su SFM_DEVICE/Src/%.cyclo: ../SFM_DEVICE/Src/%.c SFM_DEVICE/Src/subdir.mk
	arm-none-eabi-gcc "$<" -mcpu=cortex-m4 -std=gnu11 -g3 -DDEBUG -DUSE_HAL_DRIVER -DSTM32F412Zx -c -I../Core/Inc -I../Drivers/STM32F4xx_HAL_Driver/Inc -I../Drivers/STM32F4xx_HAL_Driver/Inc/Legacy -I../Drivers/CMSIS/Device/ST/STM32F4xx/Include -I../Drivers/CMSIS/Include -I"H:/My Documents/STM32CubeIDE/workspace_1.16.0/WSR_NUCLEO144-F412ZG/STC_DEVICE/Inc" -I"H:/My Documents/STM32CubeIDE/workspace_1.16.0/WSR_NUCLEO144-F412ZG/SFM_DEVICE/Inc" -I"H:/My Documents/STM32CubeIDE/workspace_1.16.0/WSR_NUCLEO144-F412ZG/SHTC_DEVICE/Inc" -O0 -ffunction-sections -fdata-sections -Wall -fstack-usage -fcyclomatic-complexity -MMD -MP -MF"$(@:%.o=%.d)" -MT"$@" --specs=nano.specs -mfpu=fpv4-sp-d16 -mfloat-abi=hard -mthumb -o "$@"

clean: clean-SFM_DEVICE-2f-Src

clean-SFM_DEVICE-2f-Src:
	-$(RM) ./SFM_DEVICE/Src/i2c_hal.cyclo ./SFM_DEVICE/Src/i2c_hal.d ./SFM_DEVICE/Src/i2c_hal.o ./SFM_DEVICE/Src/i2c_hal.su ./SFM_DEVICE/Src/sf05.cyclo ./SFM_DEVICE/Src/sf05.d ./SFM_DEVICE/Src/sf05.o ./SFM_DEVICE/Src/sf05.su

.PHONY: clean-SFM_DEVICE-2f-Src

