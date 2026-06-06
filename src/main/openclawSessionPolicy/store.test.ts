/**
 * store.test.ts - OpenClaw 会话策略存储模块单元测试
 * 
 * 本文件测试 store.ts 中的核心逻辑：
 * - normalizeOpenClawSessionPolicyConfig: 配置规范化
 * - mapKeepAliveToSessionReset: 保活时间映射
 * - buildOpenClawSessionConfig: 会话配置构建
 * - loadOpenClawSessionPolicyConfig: 配置加载
 * - saveOpenClawSessionPolicyConfig: 配置保存
 * 
 * 测试策略：
 * - 使用 Vitest 框架进行单元测试
 * - 使用 vi.fn() 创建 mock 存储实例
 * - 验证边界情况（无效值、默认值等）
 */

import { describe, expect, test, vi } from 'vitest';

import {
  DEFAULT_OPENCLAW_SESSION_POLICY_CONFIG,
  OPENCLAW_SESSION_MAINTENANCE,
  OPENCLAW_SESSION_POLICY_STORE_KEY,
  OpenClawSessionKeepAlive,
} from './constants';
import {
  buildOpenClawSessionConfig,
  loadOpenClawSessionPolicyConfig,
  mapKeepAliveToSessionReset,
  normalizeOpenClawSessionPolicyConfig,
  saveOpenClawSessionPolicyConfig,
} from './store';

// ==================== normalizeOpenClawSessionPolicyConfig 测试 ====================

describe('normalizeOpenClawSessionPolicyConfig', () => {
  test('falls back to default when keepAlive is invalid', () => {
    const config = normalizeOpenClawSessionPolicyConfig({ keepAlive: 'bad-value' });
    expect(config).toEqual(DEFAULT_OPENCLAW_SESSION_POLICY_CONFIG);
  });
});

// ==================== mapKeepAliveToSessionReset 测试 ====================

describe('mapKeepAliveToSessionReset', () => {
  test('maps thirty days to idle reset', () => {
    expect(mapKeepAliveToSessionReset(OpenClawSessionKeepAlive.ThirtyDays)).toEqual({
      mode: 'idle',
      idleMinutes: 43200,
    });
  });
});

// ==================== buildOpenClawSessionConfig 测试 ====================

describe('buildOpenClawSessionConfig', () => {
  test('uses default policy when omitted', () => {
    expect(buildOpenClawSessionConfig()).toEqual({
      dmScope: 'per-account-channel-peer',
      reset: {
        mode: 'idle',
        idleMinutes: 43200,
      },
      maintenance: OPENCLAW_SESSION_MAINTENANCE,
    });
  });
});

// ==================== load/save 配置测试 ====================

describe('load/save session policy config', () => {
  test('load falls back to default when nothing stored', () => {
    const store = {
      get: vi.fn(() => undefined as undefined),
      set: vi.fn(),
    };

    const result = loadOpenClawSessionPolicyConfig(store);

    expect(store.get).toHaveBeenCalledWith(OPENCLAW_SESSION_POLICY_STORE_KEY);
    expect(result).toEqual(DEFAULT_OPENCLAW_SESSION_POLICY_CONFIG);
  });

  test('save writes normalized configuration', () => {
    const store = {
      get: vi.fn(),
      set: vi.fn(),
    };

    const result = saveOpenClawSessionPolicyConfig(store, { keepAlive: 'bad' });

    expect(store.set).toHaveBeenCalledWith(
      OPENCLAW_SESSION_POLICY_STORE_KEY,
      DEFAULT_OPENCLAW_SESSION_POLICY_CONFIG,
    );
    expect(result).toEqual(DEFAULT_OPENCLAW_SESSION_POLICY_CONFIG);
  });
});
