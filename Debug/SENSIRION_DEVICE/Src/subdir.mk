################################################################################
# Automatically-generated file. Do not edit!
# Toolchain: GNU Tools for STM32 (12.3.rel1)
################################################################################

# Add inputs and outputs from these tool invocations to the build variables 
C_SRCS += \
../SENSIRION_DEVICE/Src/sf05.c \
../SENSIRION_DEVICE/Src/shtc3.c 

OBJS += \
./SENSIRION_DEVICE/Src/sf05.o \
./SENSIRION_DEVICE/Src/shtc3.o 

C_DEPS += \
./SENSIRION_DEVICE/Src/sf05.d \
./SENSIRION_DEVICE/Src/shtc3.d 


# Each subdirectory must supply rules for building sources it contributes
SENSIRION_DEVICE/Src/%.o SENSIRION_DEVICE/Src/%.su SENSIRION_DEVICE/Src/%.cyclo: ../SENSIRION_DEVICE/Src/%.c SENSIRION_DEVICE/Src/subdir.mk
	arm-none-eabi-gcc "$<" -mcpu=cortex-m4 -std=gnu11 -g3 -DDEBUG -DUSE_HAL_DRIVER -DSTM32F412Zx -c -I../Core/Inc -I../Drivers/STM32F4xx_HAL_Driver/Inc -I../Drivers/STM32F4xx_HAL_Driver/Inc/Legacy -I../Drivers/CMSIS/Device/ST/STM32F4xx/Include -I../Drivers/CMSIS/Include -I"H:/My Documents/STM32CubeIDE/workspace_1.16.0/WSR_NUCLEO144-F412ZG/STC_DEVICE/Inc" -I"H:/My Documents/STM32CubeIDE/workspace_1.16.0/WSR_NUCLEO144-F412ZG/SENSIRION_DEVICE/Inc" -O0 -ffunction-sections -fdata-sections -Wall -fstack-usage -fcyclomatic-complexity -MMD -MP -MF"$(@:%.o=%.d)" -MT"$@" --specs=nano.specs -mfpu=fpv4-sp-d16 -mfloat-abi=hard -mthumb -o "$@"

clean: clean-SENSIRION_DEVICE-2f-Src

clean-SENSIRION_DEVICE-2f-Src:
	-$(RM) ./SENSIRION_DEVICE/Src/sf05.cyclo ./SENSIRION_DEVICE/Src/sf05.d ./SENSIRION_DEVICE/Src/sf05.o ./SENSIRION_DEVICE/Src/sf05.su ./SENSIRION_DEVICE/Src/shtc3.cyclo ./SENSIRION_DEVICE/Src/shtc3.d ./SENSIRION_DEVICE/Src/shtc3.o ./SENSIRION_DEVICE/Src/shtc3.su

.PHONY: clean-SENSIRION_DEVICE-2f-Src

