################################################################################
# Automatically-generated file. Do not edit!
# Toolchain: GNU Tools for STM32 (13.3.rel1)
################################################################################

# Add inputs and outputs from these tool invocations to the build variables 
C_SRCS += \
../STC_DEVICE/Src/sensirion_common.c \
../STC_DEVICE/Src/sensirion_i2c.c \
../STC_DEVICE/Src/sf05.c \
../STC_DEVICE/Src/sht4x_i2c.c \
../STC_DEVICE/Src/stc3x_i2c.c 

OBJS += \
./STC_DEVICE/Src/sensirion_common.o \
./STC_DEVICE/Src/sensirion_i2c.o \
./STC_DEVICE/Src/sf05.o \
./STC_DEVICE/Src/sht4x_i2c.o \
./STC_DEVICE/Src/stc3x_i2c.o 

C_DEPS += \
./STC_DEVICE/Src/sensirion_common.d \
./STC_DEVICE/Src/sensirion_i2c.d \
./STC_DEVICE/Src/sf05.d \
./STC_DEVICE/Src/sht4x_i2c.d \
./STC_DEVICE/Src/stc3x_i2c.d 


# Each subdirectory must supply rules for building sources it contributes
STC_DEVICE/Src/%.o STC_DEVICE/Src/%.su STC_DEVICE/Src/%.cyclo: ../STC_DEVICE/Src/%.c STC_DEVICE/Src/subdir.mk
	arm-none-eabi-gcc "$<" -mcpu=cortex-m4 -std=gnu11 -g3 -DDEBUG -DUSE_HAL_DRIVER -DSTM32F412Zx -c -I../Core/Inc -I../Drivers/STM32F4xx_HAL_Driver/Inc -I../Drivers/STM32F4xx_HAL_Driver/Inc/Legacy -I../Drivers/CMSIS/Device/ST/STM32F4xx/Include -I../Drivers/CMSIS/Include -I"C:/Users/R1358/OneDrive/Document/STM32CubeIDE/workspace_1.16.0/WSR_NUCLEO144-F412ZG/STC_DEVICE/Inc" -I../FATFS/Target -I../FATFS/App -I../Middlewares/Third_Party/FatFs/src -O0 -ffunction-sections -fdata-sections -Wall -fstack-usage -fcyclomatic-complexity -MMD -MP -MF"$(@:%.o=%.d)" -MT"$@" --specs=nano.specs -mfpu=fpv4-sp-d16 -mfloat-abi=hard -mthumb -o "$@"

clean: clean-STC_DEVICE-2f-Src

clean-STC_DEVICE-2f-Src:
	-$(RM) ./STC_DEVICE/Src/sensirion_common.cyclo ./STC_DEVICE/Src/sensirion_common.d ./STC_DEVICE/Src/sensirion_common.o ./STC_DEVICE/Src/sensirion_common.su ./STC_DEVICE/Src/sensirion_i2c.cyclo ./STC_DEVICE/Src/sensirion_i2c.d ./STC_DEVICE/Src/sensirion_i2c.o ./STC_DEVICE/Src/sensirion_i2c.su ./STC_DEVICE/Src/sf05.cyclo ./STC_DEVICE/Src/sf05.d ./STC_DEVICE/Src/sf05.o ./STC_DEVICE/Src/sf05.su ./STC_DEVICE/Src/sht4x_i2c.cyclo ./STC_DEVICE/Src/sht4x_i2c.d ./STC_DEVICE/Src/sht4x_i2c.o ./STC_DEVICE/Src/sht4x_i2c.su ./STC_DEVICE/Src/stc3x_i2c.cyclo ./STC_DEVICE/Src/stc3x_i2c.d ./STC_DEVICE/Src/stc3x_i2c.o ./STC_DEVICE/Src/stc3x_i2c.su

.PHONY: clean-STC_DEVICE-2f-Src

