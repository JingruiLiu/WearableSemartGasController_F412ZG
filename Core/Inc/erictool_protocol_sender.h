/**
 * @file erictool_protocol_sender.h
 * @brief 由 EricTool 自动生成的协议发送侧头文件
 *
 * 协议名: Protocol1
 * 生成时间: 2026-05-22T16:38:51
 * 固定帧长: 13 字节
 */

#ifndef ERICTOOL_PROTOCOL_SENDER_PROTOCOL_H
#define ERICTOOL_PROTOCOL_SENDER_PROTOCOL_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// 固定帧参数；发送代码按这些编译期常量直接写 buffer，不做运行时解释。
#define ERICTOOL_PROTOCOL_SENDER_FRAME_SIZE ((uint16_t)13u)
#define ERICTOOL_PROTOCOL_SENDER_DATA_FIELD_COUNT ((uint16_t)2u)

// 底层发送函数回调；用户可在工程里适配 UART DMA、USB CDC 或其他传输通道。
typedef int (*erictool_tx_send_fn)(const uint8_t *data, uint16_t length, void *user);

// 需要由用户填充的协议业务数据；字段顺序和协议编辑器中的 Data 字段保持一致。
#pragma pack(push, 1)
typedef struct
{
    float value1; // 数据字段 value1
    float value0; // 数据字段 value0
} EricToolProtocolSenderPayload;
#pragma pack(pop)

// 当前协议的数据字段连续且全部为小端，Payload 和 Frame 都按 1 字节对齐以保证线帧布局。
#pragma pack(push, 1)
typedef struct
{
    uint8_t header[2]; // 字段 header
    EricToolProtocolSenderPayload payload; // 连续数据区，用户只需维护这一份字段定义
    uint8_t checksum; // 校验字段 checksum
    uint8_t tail[2]; // 字段 tail
} EricToolProtocolSenderFrame;
#pragma pack(pop)

// 根据 payload 组装一帧完整数据，并返回实际帧长；失败时返回 0。
uint16_t erictool_protocol_sender_build_frame(EricToolProtocolSenderFrame *frame, const EricToolProtocolSenderPayload *payload);

// 先组帧再调用用户提供的发送回调；返回底层发送回调结果，参数无效时返回 -1。
int erictool_protocol_sender_send_frame(EricToolProtocolSenderFrame *frame, const EricToolProtocolSenderPayload *payload,
                              erictool_tx_send_fn send_fn, void *user);

#ifdef __cplusplus
}
#endif

#endif // ERICTOOL_PROTOCOL_SENDER_PROTOCOL_H