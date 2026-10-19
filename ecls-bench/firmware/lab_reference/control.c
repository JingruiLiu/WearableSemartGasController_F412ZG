/*
 * control.c
 *
 *  Created on: Sep 28, 2024
 *      Author: jingruil
 */

#include "control.h"
#include "tim.h"
#include "gas.h"
#include <stdio.h>

PID_InitTypeDef sweep;
PID_InitTypeDef flow;

//float _SweepRate = 1;
float ManualSweep = 1;
float tEGCO2 = 20;
float setPoint = 1;
uint32_t ManualFlag = Blower_PID;

void PID_Sweep_Init(float Kp, float Ki, float Kd)
{
	sweep.currTime = HAL_GetTick();
	sweep.Kp = 0.1;
	sweep.Ki = 0.000002;
	sweep.Kd = 0;
	sweep.preError = 0;
	sweep.p_out = 0;
	sweep.i_out = 0;
	sweep.d_out = 0;
	sweep.output = 0;
}


void PID_Flow_Init(float Kp, float Ki, float Kd)
{
    flow.currTime = HAL_GetTick();
    flow.Kp = Kp;
    flow.Ki = Ki;
    flow.Kd = Kd;
    flow.preError = 0;
    flow.p_out = 0;
    flow.i_out = 0;
    flow.d_out = 0;
    flow.output = 0;
}


void Set_Manual_Sweep(float newSweep)
{
	ManualSweep = newSweep;
	ManualFlag = Blower_MANUAL;
}


float PID_Suggest_Sweep(PID_InitTypeDef *pid, float currCO2, uint32_t tegco2, PID_Reset_State reset)
{
	pid->error = currCO2 - tegco2; //  60
	pid->d_out = pid->Kd * (pid->error - pid->preError)/(HAL_GetTick() - pid->currTime);   // neg small number
	pid->p_out = pid->Kp * pid->error; // 60

	pid->i_out += pid->Ki * (HAL_GetTick() - pid->currTime) * pid->error; //66
	if (reset) {
		pid->i_out = 0;
	}

	printf("[sweep_P = %.3f]", pid->p_out);
	printf("[sweep_I = %.3f]", pid->i_out);
	printf("[sweep_D = %.3f]", pid->d_out);
	printf("[sweep_E = %.3f] \r\n", pid->error);

	pid->currTime = HAL_GetTick();
	pid->output = pid->p_out + pid->i_out + pid->d_out; //66
	pid->preError = pid->error;

	Clamp_Sweep(pid);
	printf("[pidSweep = %f] \r\n", pid->output);

	return pid->output;
}

float Suggest_Sweep()
{
	float currCO2 = 0;

	//create set point for blower based on sweep requirement
	if (ManualFlag){
		setPoint = ManualSweep;
//		ManualFlag = Blower_PID;
	}else{
		currCO2 = (Get_CO2(CO2_AFT_LUNG) * 0.00076 * 12.38) - 1.9;		//TODO: modify after CO2 sensors programmed
		setPoint = PID_Suggest_Sweep(&sweep, currCO2, tEGCO2, PID_NO_RESET);		//setpoint to sweep flow
	}

	printf("------------------------Blower_Report------------------------\r\n");
	printf("[Flow Setpoint: %.3f] \r\n", setPoint);

	return setPoint;
}

float PID_Flow(PID_InitTypeDef *pid, float currFlow, float setpoint)
{
	uint32_t i_band = 30;

	pid->error = setpoint - currFlow;

	pid->p_out = pid->Kp * pid->error;

	if (pid->error < i_band){
		pid->i_out += pid->Ki * pid->error;
	}else{
		pid->i_out = 0;
	}


//	limit(&(pid->i_out), pid->i_limit);


	pid->d_out =  pid->Kd * (pid->error - pid->preError);

	pid->output = pid->p_out + pid->i_out + pid->d_out;

	pid->preError = pid->error;

	printf("[flow_P = %.3f]", pid->p_out);
	printf("[flow_I = %.3f]", pid->i_out);
	printf("[flow_D = %.3f] \r\n", pid->d_out);

	//full flow = 40.8 = 1000 pwm out @ 12V
	float PWMout = 20.8 * pid->output;			//TODO: convert it to pwm output [0, 1000]
	printf("[PWMout = %f] \r\n", PWMout);

	PWMout =  Clamp_Flow(PWMout);
	printf("[pidFlow = %f] \r\n", PWMout);

	return PWMout;
}

float Sweep_Flow()
{
	float currFlow = 0;
	float BlowerPWM = 0;
	//control blowers based on that set point
	currFlow = Get_Flow();
	BlowerPWM = PID_Flow(&flow, currFlow, setPoint);

	printf("[Plot][Current Flow: %.3f] [Flow Setpoint: %.3f] \r\n", currFlow, setPoint);

	return BlowerPWM;
}

/*control the range of sweep gas*/
void Clamp_Sweep(PID_InitTypeDef *pid)
{
	float maxSweep = 20;
	float minSweep = 0.7;

	if (pid->output < minSweep){
	  //integral = (0.5-(error-Kp));
	  //integral += 1;
		pid->output = minSweep;
	}
	if (pid->output > maxSweep){
	  //integral = (5-(error*Kp));
	  //integral -= 1000;
		pid->output = maxSweep;
	}
}

/*control the range of flow rate*/
float Clamp_Flow(float pwmout)
{
	float maxFlow = 1000;
	float minFlow = 0;

	if (pwmout < minFlow){
		pwmout = minFlow;
	}
	if (pwmout > maxFlow){
		pwmout = maxFlow;
	}

	return pwmout;
}

void Set_tEGCO2(float newEGCO2)
{
	tEGCO2 = newEGCO2;
}

