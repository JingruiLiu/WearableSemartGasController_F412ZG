################################################################################
# Automatically-generated file. Do not edit!
# Toolchain: GNU Tools for STM32 (12.3.rel1)
################################################################################

# Add inputs and outputs from these tool invocations to the build variables 
C_SRCS += \
../SHTC_DEVICE/Src/shtc3.c 

OBJS += \
./SHTC_DEVICE/Src/shtc3.o 

C_DEPS += \
./SHTC_DEVICE/Src/shtc3.d 


# Each subdirectory must supply rules for building sources it contributes
SHTC_DEVICE/Src/%.o SHTC_DEVICE/Src/%.su SHTC_DEVICE/Src/%.cyclo: ../SHTC_DEVICE/Src/%.c SHTC_DEVICE/Src/subdir.mk
	arm-none-eabi-gcc "$<" -mcpu=cortex-m4 -std=gnu11 -g3 -DDEBUG -DUSE_HAL_DRIVER -DSTM32F412Zx -c -I../Core/Inc -I../Drivers/STM32F4xx_HAL_Driver/Inc -I../Drivers/STM32F4xx_HAL_Driver/Inc/Legacy -I../Drivers/CMSIS/Device/ST/STM32F4xx/Include -I../Drivers/CMSIS/Include -I"H:/My Documents/STM32CubeIDE/workspace_1.16.0/WSR_NUCLEO144-F412ZG/STC_DEVICE/Inc" -I"H:/My Documents/STM32CubeIDE/workspace_1.16.0/WSR_NUCLEO144-F412ZG/SFM_DEVICE/Inc" -I"H:/My Documents/STM32CubeIDE/workspace_1.16.0/WSR_NUCLEO144-F412ZG/SHTC_DEVICE/Inc" -O0 -ffunction-sections -fdata-sections -Wall -fstack-usage -fcyclomatic-complexity -MMD -MP -MF"$(@:%.o=%.d)" -MT"$@" --specs=nano.specs -mfpu=fpv4-sp-d16 -mfloat-abi=hard -mthumb -o "$@"

clean: clean-SHTC_DEVICE-2f-Src

clean-SHTC_DEVICE-2f-Src:
	-$(RM) ./SHTC_DEVICE/Src/shtc3.cyclo ./SHTC_DEVICE/Src/shtc3.d ./SHTC_DEVICE/Src/shtc3.o ./SHTC_DEVICE/Src/shtc3.su

.PHONY: clean-SHTC_DEVICE-2f-Src

