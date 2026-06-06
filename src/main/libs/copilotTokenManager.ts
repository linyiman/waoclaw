/**
 * copilotTokenManager.ts - Copilot Token 管理器
 * 
 * 本模块管理 GitHub Copilot API Token 的自动刷新，包括：
 * - Token 过期时间跟踪
 * - 提前刷新机制（过期前 5 分钟）
 * - 按需刷新（检测到认证错误时）
 * - Token 更新广播到所有渲染进程
 * - 刷新去重（防止并发刷新）
 * 
 * Token 生命周期：
 * - GitHub Copilot API Token 有效期约 30 分钟
 * - 在过期前 5 分钟自动刷新
 * - 刷新失败后 60 秒重试
 * 
 * 参考：OpenClaw 的 RuntimeAuthState + scheduleRuntimeAuthRefresh 机制
 */

import { BrowserWindow } from 'electron';
import { getCopilotToken } from './githubCopilotAuth';

/** Token 刷新提前量（毫秒）- 过期前 5 分钟刷新 */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
/** 刷新尝试最小间隔（毫秒）- 防止频繁刷新 */
const MIN_REFRESH_DELAY_MS = 10 * 1000;
/** 刷新失败后重试延迟（毫秒） */
const RETRY_DELAY_MS = 60 * 1000;

/** Token 状态接口 */
interface TokenState {
  /** 当前 Copilot API Token（Bearer Token） */
  copilotToken: string;
  /** 从 Token 的 proxy-ep 派生的基础 URL */
  baseUrl: string;
  /** 过期时间戳（毫秒） */
  expiresAt: number;
  /** 用于交换 Copilot Token 的长期 GitHub OAuth Token */
  githubToken: string;
}

/** 当前 Token 状态 */
let tokenState: TokenState | null = null;
/** 刷新定时器 */
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
/** 正在进行的刷新 Promise（用于去重） */
let refreshInFlight: Promise<void> | undefined;
/** Store 访问函数 */
let getStoreFn: (() => { get: (key: string) => unknown; set: (key: string, value: unknown) => void }) | null = null;
/** Token 刷新回调列表 */
let onTokenRefreshCallbacks: Array<(state: TokenState) => void> = [];

/**
 * 初始化 Token 管理器
 * @param getStore - 获取 Store 实例的函数
 */
export function initCopilotTokenManager(
  getStore: () => { get: (key: string) => unknown; set: (key: string, value: unknown) => void },
): void {
  getStoreFn = getStore;
}

/**
 * 设置 Token 状态（登录成功后或手动刷新时调用）
 * 启动自动刷新调度器
 * @param params - Token 参数
 */
export function setCopilotTokenState(params: {
  copilotToken: string;
  baseUrl: string;
  expiresAt: number;
  githubToken: string;
}): void {
  tokenState = {
    copilotToken: params.copilotToken,
    baseUrl: params.baseUrl,
    expiresAt: params.expiresAt,
    githubToken: params.githubToken,
  };
  scheduleRefresh();
}

/**
 * 清除 Token 状态并停止刷新定时器（如退出登录时）
 */
export function clearCopilotTokenState(): void {
  tokenState = null;
  clearRefreshTimer();
}

/**
 * 获取当前 Copilot Token（如果可用且未过期）
 * @returns Token 状态或 null
 */
export function getCurrentCopilotToken(): TokenState | null {
  if (!tokenState) {
    return null;
  }
  // Still return it even if "close" to expiry — the scheduled refresh handles proactive renewal.
  return tokenState;
}

/**
 * 检查当前 Token 是否已过期或即将过期
 * @returns 是否过期
 */
export function isCopilotTokenExpired(): boolean {
  if (!tokenState) {
    return true;
  }
  return tokenState.expiresAt - Date.now() < MIN_REFRESH_DELAY_MS;
}

/**
 * 按需刷新 Copilot Token（如认证错误后）
 * 返回新的 Token 状态，刷新失败则抛出异常
 * 支持并发去重（多个请求共享同一个刷新 Promise）
 * @returns 新的 Token 状态
 */
export async function refreshCopilotTokenNow(): Promise<TokenState> {
  if (!tokenState?.githubToken) {
    // Try to recover from store
    const stored = getStoreFn?.()?.get('github_copilot_github_token') as string | undefined;
    if (!stored) {
      throw new Error('No GitHub token available for Copilot token refresh');
    }
    if (!tokenState) {
      // Bootstrap minimal state
      tokenState = {
        copilotToken: '',
        baseUrl: '',
        expiresAt: 0,
        githubToken: stored,
      };
    } else {
      tokenState.githubToken = stored;
    }
  }

  if (refreshInFlight) {
    await refreshInFlight;
    if (!tokenState) {
      throw new Error('Token refresh completed but state was cleared');
    }
    return tokenState;
  }

  refreshInFlight = (async () => {
    const githubToken = tokenState!.githubToken;
    console.log('[CopilotTokenManager] refreshing Copilot API token...');
    try {
      const { token, expiresAt, baseUrl } = await getCopilotToken(githubToken);
      tokenState = {
        copilotToken: token,
        baseUrl,
        expiresAt,
        githubToken,
      };
      console.log(`[CopilotTokenManager] token refreshed, expires in ${Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))}s`);

      // Push updated token to all renderer windows
      broadcastTokenUpdate(token, baseUrl);

      // Notify external listeners (e.g. OpenClaw cache sync)
      for (const cb of onTokenRefreshCallbacks) {
        try {
          cb(tokenState!);
        } catch (cbErr) {
          console.warn('[CopilotTokenManager] onTokenRefresh callback error:', cbErr);
        }
      }

      // Reschedule the next refresh
      scheduleRefresh();
    } finally {
      refreshInFlight = undefined;
    }
  })();

  await refreshInFlight;
  return tokenState!;
}

/**
 * 检测错误消息是否表示 Copilot 认证失败（需要刷新 Token）
 * @param errorText - 错误消息文本
 * @returns 是否为认证错误
 */
export function isCopilotAuthError(errorText: string): boolean {
  if (!errorText) return false;
  const lower = errorText.toLowerCase();
  return (
    lower.includes('401')
    || lower.includes('unauthorized')
    || lower.includes('token expired')
    || lower.includes('invalid token')
    || lower.includes('authentication')
    || lower.includes('auth')
    // GitHub Copilot specific
    || lower.includes('editor-version')
    || lower.includes('ide auth')
  );
}

/**
 * Register a callback to be invoked whenever the Copilot token is refreshed.
 * Returns an unsubscribe function.
 */
export function onCopilotTokenRefreshed(callback: (state: { copilotToken: string; baseUrl: string; expiresAt: number; githubToken: string }) => void): () => void {
  onTokenRefreshCallbacks.push(callback);
  return () => {
    onTokenRefreshCallbacks = onTokenRefreshCallbacks.filter(cb => cb !== callback);
  };
}

// ── Internal helpers ──

function clearRefreshTimer(): void {
  if (refreshTimer !== undefined) {
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
  }
}

function scheduleRefresh(): void {
  clearRefreshTimer();

  if (!tokenState?.expiresAt || !tokenState.githubToken) {
    return;
  }

  const now = Date.now();
  const refreshAt = tokenState.expiresAt - REFRESH_MARGIN_MS;
  const delayMs = Math.max(MIN_REFRESH_DELAY_MS, refreshAt - now);

  console.log(`[CopilotTokenManager] scheduling token refresh in ${Math.round(delayMs / 1000)}s`);

  refreshTimer = setTimeout(async () => {
    try {
      await refreshCopilotTokenNow();
    } catch (err) {
      console.warn('[CopilotTokenManager] scheduled refresh failed, retrying in 60s:', err);
      // Retry once after RETRY_DELAY_MS
      refreshTimer = setTimeout(async () => {
        try {
          await refreshCopilotTokenNow();
        } catch (retryErr) {
          console.error('[CopilotTokenManager] retry refresh also failed:', retryErr);
        }
      }, RETRY_DELAY_MS);
    }
  }, delayMs);
}

function broadcastTokenUpdate(newToken: string, newBaseUrl: string): void {
  const windows = BrowserWindow.getAllWindows();
  for (const win of windows) {
    if (!win.isDestroyed()) {
      win.webContents.send('github-copilot:token-updated', { token: newToken, baseUrl: newBaseUrl });
    }
  }
}
