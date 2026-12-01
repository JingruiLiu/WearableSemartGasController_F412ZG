/*
实际发送步骤：
1. 定义一个静态帧对象 EricToolProtocolSenderFrame。
2. 每次发送前填充 EricToolProtocolSenderPayload。
3. 如果只想拿到完整帧，调用 erictool_protocol_sender_build_frame()。
4. 如果想直接通过统一接口发送，调用 erictool_protocol_sender_send_frame()，
   并传入你自己的底层发送函数。

STM32 HAL 串口 DMA 示例：

#include "usart.h"

static EricToolProtocolSenderFrame g_erictool_protocol_sender_frame;

static int erictool_protocol_sender_uart_dma_send(const uint8_t *data, uint16_t length, void *user)
{
    UART_HandleTypeDef *huart = (UART_HandleTypeDef *)user;
    return (int)HAL_UART_Transmit_DMA(huart, (uint8_t *)data, length);
}

void upload_custom_protocol(void)
{
    EricToolProtocolSenderPayload payload;

    payload.value1 = (float)motorIq;
    payload.value0 = (float)motorId;

    erictool_protocol_sender_send_frame(&g_erictool_protocol_sender_frame,
                                        &payload,
                                        erictool_protocol_sender_uart_dma_send,
                                        &huart2);
}
*/

/**
 * @file erictool_protocol_sender.c
 * @brief 由 EricTool 自动生成的协议发送侧实现
 *
 * 协议名: Protocol1
 * 生成时间: 2026-05-22T16:38:51
 *
 * 说明:
 * 1. 本文件会根据协议特征自动选择 packed struct 直发或默认字节写入方案。
 * 2. 用户只需填充 payload，并提供底层发送回调即可完成接入。
 */

#include "erictool_protocol_sender.h"

#include <string.h>

// 增量更新 sum8 校验，便于校验范围跨过 checksum 字段时分段计算。
static void erictool_update_sum8(uint8_t *sum, const uint8_t *data, uint16_t length)
{
    for (uint16_t index = 0; index < length; ++index)
    {
        *sum = (uint8_t)(*sum + data[index]);
    }
}

// 计算 sum8 校验；连续范围直接走本函数。
static uint16_t erictool_calc_sum8(const uint8_t *data, uint16_t length)
{
    uint8_t sum = 0u;
    erictool_update_sum8(&sum, data, length);
    return sum;
}

// 1. 同步保存 payload 快照，保证用户填值结构和底层帧对象保持一致。
// 2. 根据协议特征选择 packed struct 直发或默认字节写入方案。
// 3. 本函数只负责组帧，不直接操作串口或 DMA。
uint16_t erictool_protocol_sender_build_frame(EricToolProtocolSenderFrame *frame, const EricToolProtocolSenderPayload *payload)
{
    if (frame == NULL || payload == NULL)
    {
        return 0u;
    }

    // 1. 先清空整帧结构，保证 Skip 和保留字节区可预测。
    // 2. 再把 payload 快照写回，避免 memset 覆盖用户数据。
    memset(frame, 0, sizeof(*frame));
    frame->payload = *payload;

    // 写入字段 header，角色为 header。
    frame->header[0] = 0XAAU;
    frame->header[1] = 0X55U;

    // 校验字段 checksum 在前序字段全部写完后统一回填。

    // 写入字段 tail，角色为 tail。
    frame->tail[0] = 0X0DU;
    frame->tail[1] = 0X0AU;

    // 按字段序号范围计算校验字段，并直接回填到 packed struct 成员中。
    {
        uint8_t checksum_state = 0u;
        erictool_update_sum8(&checksum_state, &((const uint8_t *)frame)[0], 10u);
        erictool_update_sum8(&checksum_state, &((const uint8_t *)frame)[11], 2u);
        const uint16_t checksum_value = checksum_state;
        frame->checksum = (uint8_t)checksum_value;
    }

    return ERICTOOL_PROTOCOL_SENDER_FRAME_SIZE;
}

// 先组帧再调用用户提供的发送回调，方便快速接入 UART DMA 等底层发送通道。
int erictool_protocol_sender_send_frame(EricToolProtocolSenderFrame *frame, const EricToolProtocolSenderPayload *payload,
                              erictool_tx_send_fn send_fn, void *user)
{
    if (frame == NULL || payload == NULL || send_fn == NULL)
    {
        return -1;
    }

    if (erictool_protocol_sender_build_frame(frame, payload) == 0u)
    {
        return -1;
    }

    return send_fn((const uint8_t *)frame, ERICTOOL_PROTOCOL_SENDER_FRAME_SIZE, user);
}