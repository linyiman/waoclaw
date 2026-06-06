/**
 * store.ts - OpenClaw 会话策略存储管理
 * 
 * 本模块提供 OpenClaw 会话策略配置的存储和加载功能，包括：
 * - 配置规范化：验证并规范化用户输入的配置
 * - 保活时间映射：将保活策略转换为空闲分钟数
 * - 会话配置构建：生成完整的 OpenClaw 会话配置对象
 * - 持久化存储：通过 KeyValueStore 接口保存和加载配置
 * 
 * 核心功能：
 * - normalizeOpenClawSessionPolicyConfig: 配置规范化
 * - mapKeepAliveToSessionReset: 保活时间到空闲分钟数的映射
 * - buildOpenClawSessionConfig: 构建完整会话配置
 * - loadOpenClawSessionPolicyConfig: 从存储加载配置
 * - saveOpenClawSessionPolicyConfig: 保存配置到存储
 */

import {
  DEFAULT_OPENCLAW_SESSION_POLICY_CONFIG,
  OPENCLAW_SESSION_MAINTENANCE,
  OPENCLAW_SESSION_POLICY_STORE_KEY,
  OpenClawSessionKeepAlive,
  type OpenClawSessionPolicyConfig,
} from './constants';

/**
 * 键值存储接口抽象
 * 
 * 用于解耦存储实现，支持多种存储后端（如 SqliteStore、localStorage 等）
 */
type KeyValueStore = {
  get: <T>(key: string) => T | undefined;
  set: (key: string, value: unknown) => void;
};

/**
 * 规范化 OpenClaw 会话策略配置
 * 
 * 功能：
 * - 验证输入的 keepAlive 值是否为有效的保活策略
 * - 如果无效，返回默认配置
 * - 如果有效，返回规范化的配置对象
 * 
 * @param value - 用户输入的配置对象（可能包含无效值）
 * @returns 规范化后的会话策略配置
 */
export const normalizeOpenClawSessionPolicyConfig = (
  value: unknown,
): OpenClawSessionPolicyConfig => {
  const keepAlive = (value as { keepAlive?: string } | null)?.keepAlive;
  const validValues = new Set(Object.values(OpenClawSessionKeepAlive));
  if (keepAlive && validValues.has(keepAlive as OpenClawSessionKeepAlive)) {
    return { keepAlive: keepAlive as OpenClawSessionKeepAlive };
  }
  return DEFAULT_OPENCLAW_SESSION_POLICY_CONFIG;
};

/**
 * 将保活策略映射到会话重置配置
 * 
 * 功能：
 * - 将保活时间（1d/7d/30d/365d）转换为空闲分钟数
 * - 返回 idle 模式的重置配置
 * 
 * 映射关系：
 * - 1d -> 1440 分钟（24小时）
 * - 7d -> 10080 分钟（7天）
 * - 30d -> 43200 分钟（30天）
 * - 365d -> 525600 分钟（1年）
 * 
 * @param keepAlive - 保活策略
 * @returns 会话重置配置对象
 */
export const mapKeepAliveToSessionReset = (
  keepAlive: OpenClawSessionKeepAlive,
): { mode: 'idle'; idleMinutes: number } => {
  switch (keepAlive) {
    case OpenClawSessionKeepAlive.OneDay:
      return { mode: 'idle', idleMinutes: 1440 };
    case OpenClawSessionKeepAlive.SevenDays:
      return { mode: 'idle', idleMinutes: 10080 };
    case OpenClawSessionKeepAlive.OneYear:
      return { mode: 'idle', idleMinutes: 525600 };
    case OpenClawSessionKeepAlive.ThirtyDays:
    default:
      return { mode: 'idle', idleMinutes: 43200 };
  }
};

/**
 * 构建完整的 OpenClaw 会话配置
 * 
 * 功能：
 * - 生成 dmScope（对话范围）配置
 * - 根据保活策略生成 reset（重置）配置
 * - 包含 maintenance（维护）配置
 * 
 * 配置说明：
 * - dmScope: 'per-account-channel-peer' - 每个账号-频道-对等方独立会话
 * - reset: idle 模式，根据保活策略设置空闲时间
 * - maintenance: 会话维护策略（清理、限制、轮转）
 * 
 * @param policy - 会话策略配置（可选，默认使用 30 天保活）
 * @returns 完整的 OpenClaw 会话配置对象
 */
export const buildOpenClawSessionConfig = (
  policy: OpenClawSessionPolicyConfig = DEFAULT_OPENCLAW_SESSION_POLICY_CONFIG,
): {
  dmScope: 'per-account-channel-peer';
  reset: { mode: 'idle'; idleMinutes: number };
  maintenance: typeof OPENCLAW_SESSION_MAINTENANCE;
} => ({
  dmScope: 'per-account-channel-peer',
  reset: mapKeepAliveToSessionReset(policy.keepAlive),
  maintenance: { ...OPENCLAW_SESSION_MAINTENANCE },
});

/**
 * 从存储加载 OpenClaw 会话策略配置
 * 
 * 功能：
 * - 从 KeyValueStore 中读取存储的配置
 * - 自动规范化配置（处理无效值）
 * - 如果存储中没有配置，返回默认配置
 * 
 * @param store - 键值存储实例
 * @returns 规范化后的会话策略配置
 */
export const loadOpenClawSessionPolicyConfig = (
  store: KeyValueStore,
): OpenClawSessionPolicyConfig => {
  return normalizeOpenClawSessionPolicyConfig(store.get(OPENCLAW_SESSION_POLICY_STORE_KEY));
};

/**
 * 保存 OpenClaw 会话策略配置到存储
 * 
 * 功能：
 * - 规范化输入的配置（处理无效值）
 * - 将规范化后的配置保存到 KeyValueStore
 * - 返回规范化后的配置对象
 * 
 * @param store - 键值存储实例
 * @param value - 要保存的配置对象（可能包含无效值）
 * @returns 规范化后的会话策略配置
 */
export const saveOpenClawSessionPolicyConfig = (
  store: KeyValueStore,
  value: unknown,
): OpenClawSessionPolicyConfig => {
  const normalized = normalizeOpenClawSessionPolicyConfig(value);
  store.set(OPENCLAW_SESSION_POLICY_STORE_KEY, normalized);
  return normalized;
};
