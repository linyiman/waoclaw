/**
 * constants.ts - OpenClaw 会话策略常量定义
 * 
 * 本模块定义 OpenClaw 引擎会话管理相关的常量和类型，包括：
 * - 会话保活策略（1天、7天、30天、1年）
 * - 会话策略存储键
 * - 会话维护配置（清理过期时间、最大条目数、日志轮转大小）
 * - IPC 通信协议定义
 * 
 * 会话保活策略说明：
 * - 保活时间决定了会话在空闲多久后被重置
 * - 默认策略为 30 天（30d）
 * - 保活时间映射到空闲分钟数，用于 OpenClaw 引擎的 idle 模式
 */

/**
 * OpenClaw 会话保活策略枚举
 * 
 * 定义了四种保活时间选项：
 * - 1d: 1天（1440分钟）
 * - 7d: 7天（10080分钟）
 * - 30d: 30天（43200分钟）
 * - 365d: 1年（525600分钟）
 */
export const OpenClawSessionKeepAlive = {
  OneDay: '1d',
  SevenDays: '7d',
  ThirtyDays: '30d',
  OneYear: '365d',
} as const;

/** OpenClaw 会话保活策略类型 */
export type OpenClawSessionKeepAlive =
  typeof OpenClawSessionKeepAlive[keyof typeof OpenClawSessionKeepAlive];

/** 会话策略存储键 */
export const OPENCLAW_SESSION_POLICY_STORE_KEY = 'openclaw_session_policy';

/** OpenClaw 会话策略配置接口 */
export interface OpenClawSessionPolicyConfig {
  keepAlive: OpenClawSessionKeepAlive;
}

/** 默认会话策略配置（30天保活） */
export const DEFAULT_OPENCLAW_SESSION_POLICY_CONFIG: OpenClawSessionPolicyConfig = {
  keepAlive: OpenClawSessionKeepAlive.ThirtyDays,
};

/**
 * OpenClaw 会话维护配置
 * 
 * 定义了会话数据的维护策略：
 * - pruneAfter: 365天后清理过期会话数据
 * - maxEntries: 最大保留 1000000 条会话记录
 * - rotateBytes: 日志文件达到 1GB 时进行轮转
 */
export const OPENCLAW_SESSION_MAINTENANCE = {
  pruneAfter: '365d',
  maxEntries: 1000000,
  rotateBytes: '1gb',
} as const;

/**
 * OpenClaw 会话策略 IPC 通信协议
 * 
 * 定义了主进程与渲染进程之间的 IPC 消息类型：
 * - Get: 获取当前会话策略配置
 * - Set: 设置新的会话策略配置
 */
export const OpenClawSessionPolicyIpc = {
  Get: 'openclaw:sessionPolicy:get',
  Set: 'openclaw:sessionPolicy:set',
} as const;

export type OpenClawSessionPolicyIpc =
  typeof OpenClawSessionPolicyIpc[keyof typeof OpenClawSessionPolicyIpc];
