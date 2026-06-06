/**
 * WaoClawAI 应用主进程入口文件
 * 
 * 本文件是 Electron 应用的主进程核心代码，负责：
 * - 应用生命周期管理（启动、退出、信号处理）
 * - 主窗口创建和管理
 * - IPC 通信处理（渲染进程与主进程通信）
 * - 系统托盘管理
 * - 自定义协议注册
 * - 代理配置管理
 * - 多引擎路由（Claude SDK / OpenClaw）
 * - IM 网关管理（钉钉、飞书、企业微信等）
 * - WebSocket 连接管理（移动端/远端接入）
 * - MCP 服务器管理
 * - 技能（Skill）管理
 * - 定时任务调度
 * - 自动更新
 * - 日志导出
 */

// ==================== 导入模块 ====================

// Electron 核心模块导入
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import type { WebContents } from 'electron';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, powerMonitor, powerSaveBlocker, protocol, session, shell } from 'electron';

// Node.js 内置模块
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

// 定时任务相关模块
import { buildScheduledTaskEnginePrompt } from '../scheduledTask/enginePrompt';
import { migrateScheduledTaskRunsToOpenclaw, migrateScheduledTasksToOpenclaw } from '../scheduledTask/migrate';

// 通用类型和工具
import {
  DEFAULT_COWORK_TOOL_SECURITY_MODE,
  isCoworkToolSecurityMode,
} from '../common/coworkToolSecurityMode';
import { PlatformRegistry } from '../shared/platform';

// 主进程内部模块
import { AgentManager } from './agentManager';
import { APP_NAME } from './appConstants';
import { getAutoLaunchEnabled, isAutoLaunched, setAutoLaunchEnabled } from './autoLaunchManager';
import { CoworkStore } from './coworkStore';
import { setLanguage, t } from './i18n';
import { IMGatewayConfig, IMGatewayManager } from './im';
import {
  approvePairingCode,
  listPairingRequests,
  readAllowFromStore,
  rejectPairingRequest,
} from './im/imPairingStore';
import type { DingTalkInstanceConfig, FeishuInstanceConfig, Platform, QQInstanceConfig } from './im/types';
import {
  getCronJobService,
  initCronJobServiceManager,
  initScheduledTaskHelpers,
  registerScheduledTaskHandlers,
  type ScheduledTaskHandlerDeps,
} from './ipcHandlers/scheduledTask';
import {
  ClaudeRuntimeAdapter,
  type CoworkAgentEngine,
  CoworkEngineRouter,
  OpenClawRuntimeAdapter,
} from './libs/agentEngine';
import { cancelActiveDownload, downloadUpdate, installUpdate } from './libs/appUpdateInstaller';
import { clearServerModelMetadata, getCurrentApiConfig, resolveAllEnabledProviderConfigs, resolveCurrentApiConfig, resolveRawApiConfig, setAuthTokensGetter, setServerBaseUrlGetter, setStoreGetter, updateServerModelMetadata } from './libs/claudeSettings';
import {
  clearCopilotTokenState,
  initCopilotTokenManager,
  refreshCopilotTokenNow,
  setCopilotTokenState,
} from './libs/copilotTokenManager';
import { saveCoworkApiConfig } from './libs/coworkConfigStore';
import { getCoworkLogPath } from './libs/coworkLogger';
import { registerProxyTokenRefresher, startCoworkOpenAICompatProxy, stopCoworkOpenAICompatProxy } from './libs/coworkOpenAICompatProxy';
import { CoworkRunner } from './libs/coworkRunner';
import { generateSessionTitle, probeCoworkModelReadiness } from './libs/coworkUtil';
import { getServerApiBaseUrl, refreshEndpointsTestMode } from './libs/endpoints';
import { mergeEnterpriseOpenclawConfig, resolveEnterpriseConfigPath, syncEnterpriseConfig } from './libs/enterpriseConfigSync';
import { exportLogsZip } from './libs/logExport';
import { McpBridgeServer } from './libs/mcpBridgeServer';
import { McpServerManager } from './libs/mcpServerManager';
import { resolveQualifiedAgentModelRef } from './libs/openclawAgentModels';
import {
  buildManagedSessionKey,
  DEFAULT_MANAGED_AGENT_ID,
  OpenClawChannelSessionSync,
} from './libs/openclawChannelSessionSync';
import type { McpBridgeConfig } from './libs/openclawConfigSync';
import { buildProviderSelection, OpenClawConfigSync } from './libs/openclawConfigSync';
import { OpenClawEngineManager, type OpenClawEngineStatus } from './libs/openclawEngineManager';
import { BenchmarkRunner } from './libs/benchmarkRunner';
import {
  addMemoryEntry,
  deleteMemoryEntry,
  ensureDefaultIdentity,
  migrateSqliteToMemoryMd,
  readBootstrapFile,
  readMemoryEntries,
  resolveMemoryFilePath,
  searchMemoryEntries,
  syncMemoryFileOnWorkspaceChange,
  updateMemoryEntry,
  writeBootstrapFile,
} from './libs/openclawMemoryFile';
import { startOpenClawTokenProxy, stopOpenClawTokenProxy } from './libs/openclawTokenProxy';
import { ensurePythonRuntimeReady } from './libs/pythonRuntime';
import {
  applySystemProxyEnv,
  resolveSystemProxyUrl,
  restoreOriginalProxyEnv,
  setSystemProxyEnabled,
} from './libs/systemProxy';
import { getLogFilePath, getRecentMainLogEntries, initLogger } from './logger';
import type { McpServerFormData } from './mcpStore';
import { McpStore } from './mcpStore';
import { OpenClawSessionPolicyIpc } from './openclawSessionPolicy/constants';
import { loadOpenClawSessionPolicyConfig, saveOpenClawSessionPolicyConfig } from './openclawSessionPolicy/store';
import { SkillManager } from './skillManager';
import { getSkillServiceManager } from './skillServices';
import { SqliteStore } from './sqliteStore';
import { createTray, destroyTray, updateTrayMenu } from './trayManager';
import { WsChannelHandler } from './im/wsChannelHandler';
import type { WsChannelOutboundMessage, WsChannelUserMessage, WsChannelPermissionResponse, WsChannelChatEdit, WsChannelChatDelete, WsChannelGetItemContent } from './im/wsChannelHandler';
import { createIMScheduledTaskRequestDetector } from './im/imScheduledTaskHandler';

// ==================== 应用初始化 ====================

// 设置应用程序名称，确保在任务栏、窗口标题等位置显示正确的名称
app.name = APP_NAME;
app.setName(APP_NAME);

// ==================== 常量定义 ====================

/** 文件名中非法字符的正则表达式，用于清理导出文件名 */
const INVALID_FILE_NAME_PATTERN = /[<>:"/\\|?*\u0000-\u001F]/g;

/** WebSocket 回调函数，用于向移动端/远端客户端发送消息 */
let sendToWsCallback: ((message: string) => boolean) | null = null;

// ==================== IPC 通信限制常量 ====================

/** 内存文件用户记忆最小条目数 */
const MIN_MEMORY_USER_MEMORIES_MAX_ITEMS = 1;
/** 内存文件用户记忆最大条目数 */
const MAX_MEMORY_USER_MEMORIES_MAX_ITEMS = 60;
/** IPC 消息内容最大字符数，防止超大消息阻塞通信 */
const IPC_MESSAGE_CONTENT_MAX_CHARS = 120_000;
/** IPC 更新内容最大字符数 */
const IPC_UPDATE_CONTENT_MAX_CHARS = 120_000;
/** IPC 字符串最大字符数 */
const IPC_STRING_MAX_CHARS = 4_000;
/** IPC 负载最大嵌套深度 */
const IPC_MAX_DEPTH = 5;
/** IPC 对象最大键值对数量 */
const IPC_MAX_KEYS = 80;
/** IPC 数组最大项数 */
const IPC_MAX_ITEMS = 40;
/** 内联附件最大字节数（25MB） */
const MAX_INLINE_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** 引擎未就绪错误码 */
const ENGINE_NOT_READY_CODE = 'ENGINE_NOT_READY';

/** MIME 类型到文件扩展名的映射表 */
const MIME_EXTENSION_MAP: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
  'text/csv': '.csv',
};

// ==================== 文件名处理工具函数 ====================

/**
 * 清理导出文件名，移除非法字符
 * @param value - 原始文件名
 * @returns 清理后的文件名，如果为空则返回默认值 'cowork-session'
 */
const sanitizeExportFileName = (value: string): string => {
  const sanitized = value.replace(INVALID_FILE_NAME_PATTERN, ' ').replace(/\s+/g, ' ').trim();
  return sanitized || 'cowork-session';
};

/**
 * 解析默认 Agent 模型引用
 * 根据当前 API 配置构建模型引用字符串
 * @returns 模型引用字符串，如果配置不存在则返回空字符串
 */
const resolveDefaultAgentModelRef = (): string => {
  const apiResolution = resolveRawApiConfig();
  const config = apiResolution.config;
  if (!config?.model?.trim()) {
    return '';
  }

  return buildProviderSelection({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    modelId: config.model.trim(),
    apiType: config.apiType,
    providerName: apiResolution.providerMetadata?.providerName,
    authType: apiResolution.providerMetadata?.authType,
    codingPlanEnabled: apiResolution.providerMetadata?.codingPlanEnabled,
    supportsImage: apiResolution.providerMetadata?.supportsImage,
    modelName: apiResolution.providerMetadata?.modelName,
  }).primaryModel;
};

/**
 * 构建可用的 OpenClaw 提供商列表
 * 遍历所有启用的提供商配置，构建模型映射表
 * @returns 提供商 ID 到模型列表的映射
 */
const buildAvailableOpenClawProviders = (): Record<string, { models: Array<{ id: string }> }> => {
  const providerMap: Record<string, { models: Array<{ id: string }> }> = {};

  for (const provider of resolveAllEnabledProviderConfigs()) {
    for (const model of provider.models) {
      const selection = buildProviderSelection({
        apiKey: provider.apiKey,
        baseURL: provider.baseURL,
        modelId: model.id,
        apiType: provider.apiType,
        providerName: provider.providerName,
        authType: provider.authType,
        codingPlanEnabled: provider.codingPlanEnabled,
        supportsImage: model.supportsImage,
        modelName: model.name,
      });

      if (!providerMap[selection.providerId]) {
        providerMap[selection.providerId] = { models: [] };
      }
      if (!providerMap[selection.providerId].models.some((entry) => entry.id === selection.sessionModelId)) {
        providerMap[selection.providerId].models.push({ id: selection.sessionModelId });
      }
    }
  }

  return providerMap;
};

/**
 * 迁移 Agent 模型引用
 * 当提供商配置变更时，更新 Agent 的模型引用为新的合格引用
 * @returns 变更的 Agent 数量
 */
const migrateAgentModelRefs = (): number => {
  const defaultModelRef = resolveDefaultAgentModelRef();
  if (!defaultModelRef) return 0;

  const availableProviders = buildAvailableOpenClawProviders();
  const agents = getAgentManager().listAgents();
  let changed = 0;

  for (const agent of agents) {
    const normalizedModel = agent.model.trim();
    if (!normalizedModel) continue;

    const qualification = resolveQualifiedAgentModelRef({
      agentModel: normalizedModel,
      availableProviders,
    });

    if (qualification.status === 'ambiguous') {
      console.warn(
        `[Main] Skipped ambiguous agent model migration for "${agent.id}" because "${qualification.modelId}" matches multiple providers: ${qualification.providerIds.join(', ')}`,
      );
      continue;
    }

    if (qualification.status !== 'qualified' || qualification.primaryModel === normalizedModel) {
      continue;
    }

    getCoworkStore().updateAgent(agent.id, { model: qualification.primaryModel });
    changed += 1;
  }

  return changed;
};

/**
 * 清理附件文件名，移除非法字符
 * @param value - 原始文件路径或文件名
 * @returns 清理后的文件名，如果为空则返回 'attachment'
 */
const sanitizeAttachmentFileName = (value?: string): string => {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return 'attachment';
  const fileName = path.basename(raw);
  const sanitized = fileName.replace(INVALID_FILE_NAME_PATTERN, ' ').replace(/\s+/g, ' ').trim();
  return sanitized || 'attachment';
};

/**
 * 推断附件扩展名
 * 优先从文件名中提取，其次从 MIME 类型推断
 * @param fileName - 文件名
 * @param mimeType - MIME 类型（可选）
 * @returns 文件扩展名（带点号），如果无法推断则返回空字符串
 */
const inferAttachmentExtension = (fileName: string, mimeType?: string): string => {
  const fromName = path.extname(fileName).toLowerCase();
  if (fromName) {
    return fromName;
  }
  if (typeof mimeType === 'string') {
    const normalized = mimeType.toLowerCase().split(';')[0].trim();
    return MIME_EXTENSION_MAP[normalized] ?? '';
  }
  return '';
};

/**
 * 解析内联附件存储目录
 * 如果提供了有效的工作目录，则使用工作目录下的临时文件夹
 * 否则使用系统临时目录
 * @param cwd - 工作目录（可选）
 * @returns 附件存储目录路径
 */
const resolveInlineAttachmentDir = (cwd?: string): string => {
  const trimmed = typeof cwd === 'string' ? cwd.trim() : '';
  if (trimmed) {
    const resolved = path.resolve(trimmed);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return path.join(resolved, '.cowork-temp', 'attachments', 'manual');
    }
  }
  return path.join(app.getPath('temp'), 'WaoClawAI', 'attachments');
};

/**
 * 确保文件名以 .png 结尾
 * @param value - 文件名
 * @returns 确保以 .png 结尾的文件名
 */
const ensurePngFileName = (value: string): string => {
  return value.toLowerCase().endsWith('.png') ? value : `${value}.png`;
};

/**
 * 确保文件名以 .zip 结尾
 * @param value - 文件名
 * @returns 确保以 .zip 结尾的文件名
 */
const ensureZipFileName = (value: string): string => {
  return value.toLowerCase().endsWith('.zip') ? value : `${value}.zip`;
};

/**
 * 将数字格式化为两位数字符串（如 1 -> "01"）
 * @param value - 数字
 * @returns 两位数字符串
 */
const padTwoDigits = (value: number): string => value.toString().padStart(2, '0');

/**
 * 构建日志导出文件名
 * 格式：WaoClawAI-logs-YYYYMMDD-HHMMSS.zip
 * @returns 日志导出文件名
 */
const buildLogExportFileName = (): string => {
  const now = new Date();
  const datePart = `${now.getFullYear()}${padTwoDigits(now.getMonth() + 1)}${padTwoDigits(now.getDate())}`;
  const timePart = `${padTwoDigits(now.getHours())}${padTwoDigits(now.getMinutes())}${padTwoDigits(now.getSeconds())}`;
  return `WaoClawAI-logs-${datePart}-${timePart}.zip`;
};

// ==================== IPC 数据清理工具函数 ====================

/**
 * 截断字符串到指定长度
 * @param value - 原始字符串
 * @param maxChars - 最大字符数
 * @returns 截断后的字符串，如果超长则添加截断标记
 */
const truncateIpcString = (value: string, maxChars: number): string => {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n...[truncated in main IPC forwarding]`;
};

/**
 * 清理 IPC 负载数据，防止超大或恶意数据阻塞通信
 * - 截断超长字符串
 * - 限制嵌套深度
 * - 限制对象键值对数量
 * - 限制数组项数
 * - 检测循环引用
 * - 转换 BigInt 为字符串
 * - 标记函数类型
 * 
 * @param value - 原始负载数据
 * @param depth - 当前嵌套深度（内部使用）
 * @param seen - 已访问对象集合，用于检测循环引用（内部使用）
 * @returns 清理后的负载数据
 */
const sanitizeIpcPayload = (value: unknown, depth = 0, seen?: WeakSet<object>): unknown => {
  const localSeen = seen ?? new WeakSet<object>();
  if (
    value === null
    || typeof value === 'number'
    || typeof value === 'boolean'
    || typeof value === 'undefined'
  ) {
    return value;
  }
  if (typeof value === 'string') {
    return truncateIpcString(value, IPC_STRING_MAX_CHARS);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'function') {
    return '[function]';
  }
  if (depth >= IPC_MAX_DEPTH) {
    return '[truncated-depth]';
  }
  if (Array.isArray(value)) {
    const result = value.slice(0, IPC_MAX_ITEMS).map((entry) => sanitizeIpcPayload(entry, depth + 1, localSeen));
    if (value.length > IPC_MAX_ITEMS) {
      result.push(`[truncated-items:${value.length - IPC_MAX_ITEMS}]`);
    }
    return result;
  }
  if (typeof value === 'object') {
    if (localSeen.has(value as object)) {
      return '[circular]';
    }
    localSeen.add(value as object);
    const entries = Object.entries(value as Record<string, unknown>);
    const result: Record<string, unknown> = {};
    for (const [key, entry] of entries.slice(0, IPC_MAX_KEYS)) {
      result[key] = sanitizeIpcPayload(entry, depth + 1, localSeen);
    }
    if (entries.length > IPC_MAX_KEYS) {
      result.__truncated_keys__ = entries.length - IPC_MAX_KEYS;
    }
    return result;
  }
  return String(value);
};

/**
 * 清理 Cowork 消息用于 IPC 传输
 * 特殊处理：保留 imageAttachments 不被截断（base64 数据可能很大）
 * @param message - 原始消息对象
 * @returns 清理后的消息对象
 */
const sanitizeCoworkMessageForIpc = (message: unknown): unknown => {
  if (!message || typeof message !== 'object') {
    return message;
  }
  const messageRecord = message as { metadata?: unknown; content?: unknown };

  // 保留 metadata 中的 imageAttachments 原样（base64 数据可能很大，不应被通用清理器截断）
  let sanitizedMetadata: unknown;
  if (messageRecord.metadata && typeof messageRecord.metadata === 'object') {
    const { imageAttachments, ...rest } = messageRecord.metadata as Record<string, unknown>;
    const sanitizedRest = sanitizeIpcPayload(rest) as Record<string, unknown> | undefined;
    sanitizedMetadata = {
      ...(sanitizedRest && typeof sanitizedRest === 'object' ? sanitizedRest : {}),
      ...(Array.isArray(imageAttachments) && imageAttachments.length > 0
        ? { imageAttachments }
        : {}),
    };
  } else {
    sanitizedMetadata = undefined;
  }

  return {
    ...message,
    content: typeof messageRecord.content === 'string'
      ? truncateIpcString(messageRecord.content, IPC_MESSAGE_CONTENT_MAX_CHARS)
      : '',
    metadata: sanitizedMetadata,
  };
};

/**
 * 清理权限请求数据用于 IPC 传输
 * @param request - 原始权限请求对象
 * @returns 清理后的权限请求对象
 */
const sanitizePermissionRequestForIpc = (request: unknown): unknown => {
  if (!request || typeof request !== 'object') {
    return request;
  }
  const requestRecord = request as { toolInput?: unknown };
  return {
    ...request,
    toolInput: sanitizeIpcPayload(requestRecord.toolInput ?? {}),
  };
};

// ==================== 截图区域工具函数 ====================

/** 截图区域坐标和尺寸定义 */
type CaptureRect = { x: number; y: number; width: number; height: number };

/**
 * 规范化截图区域坐标
 * 确保坐标和尺寸为有效的非负整数
 * @param rect - 原始截图区域（可选）
 * @returns 规范化后的截图区域，如果无效则返回 null
 */
const normalizeCaptureRect = (rect?: Partial<CaptureRect> | null): CaptureRect | null => {
  if (!rect) return null;
  const normalized = {
    x: Math.max(0, Math.round(typeof rect.x === 'number' ? rect.x : 0)),
    y: Math.max(0, Math.round(typeof rect.y === 'number' ? rect.y : 0)),
    width: Math.max(0, Math.round(typeof rect.width === 'number' ? rect.width : 0)),
    height: Math.max(0, Math.round(typeof rect.height === 'number' ? rect.height : 0)),
  };
  return normalized.width > 0 && normalized.height > 0 ? normalized : null;
};

/**
 * 解析任务工作目录
 * - 解析为绝对路径
 * - 拒绝 Windows 裸盘符根目录（如 "D:\"），会导致 EPERM 错误
 * - 如果目录不存在则创建
 * - 验证路径是否为目录
 * 
 * @param workspaceRoot - 工作区根目录
 * @returns 解析后的任务工作目录路径
 * @throws 如果路径是盘符根目录或不是目录则抛出错误
 */
const resolveTaskWorkingDirectory = (workspaceRoot: string): string => {
  const resolvedWorkspaceRoot = path.resolve(workspaceRoot);
  // 拒绝 Windows 裸盘符根目录（如 "D:\"）— 在盘符根目录上 mkdir 会导致 EPERM，
  // 且某些 Agent 引擎（OpenClaw）在给定盘符根目录作为工作区时也会失败。
  if (process.platform === 'win32' && /^[a-zA-Z]:\\?$/.test(resolvedWorkspaceRoot)) {
    throw new Error(`Cannot use a drive root as the working directory (${resolvedWorkspaceRoot}). Please select a subfolder instead, for example: ${resolvedWorkspaceRoot}Projects`);
  }
  if (!fs.existsSync(resolvedWorkspaceRoot)) {
    fs.mkdirSync(resolvedWorkspaceRoot, { recursive: true });
  }
  if (!fs.statSync(resolvedWorkspaceRoot).isDirectory()) {
    throw new Error(`Selected workspace is not a directory: ${resolvedWorkspaceRoot}`);
  }
  return resolvedWorkspaceRoot;
};

// ==================== 图片导出工具函数 ====================

/**
 * 获取默认导出图片名称
 * @param defaultFileName - 默认文件名（可选）
 * @returns 确保以 .png 结尾的导出文件名
 */
const getDefaultExportImageName = (defaultFileName?: string): string => {
  const normalized = typeof defaultFileName === 'string' && defaultFileName.trim()
    ? defaultFileName.trim()
    : `cowork-session-${Date.now()}`;
  return ensurePngFileName(sanitizeExportFileName(normalized));
};

/**
 * 显示保存对话框并保存 PNG 图片
 * @param webContents - 网页内容对象
 * @param pngData - PNG 图片数据
 * @param defaultFileName - 默认文件名（可选）
 * @returns 保存结果，包含成功状态、是否取消、文件路径和错误信息
 */
const savePngWithDialog = async (
  webContents: WebContents,
  pngData: Buffer,
  defaultFileName?: string,
): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }> => {
  const defaultName = getDefaultExportImageName(defaultFileName);
  const ownerWindow = BrowserWindow.fromWebContents(webContents);
  const saveOptions = {
    title: 'Export Session Image',
    defaultPath: path.join(app.getPath('downloads'), defaultName),
    filters: [{ name: 'PNG Image', extensions: ['png'] }],
  };
  const saveResult = ownerWindow
    ? await dialog.showSaveDialog(ownerWindow, saveOptions)
    : await dialog.showSaveDialog(saveOptions);

  if (saveResult.canceled || !saveResult.filePath) {
    return { success: true, canceled: true };
  }

  const outputPath = ensurePngFileName(saveResult.filePath);
  await fs.promises.writeFile(outputPath, pngData);
  return { success: true, canceled: false, path: outputPath };
};

// ==================== 应用路径配置 ====================

/**
 * 配置用户数据目录
 * 将 userData 路径设置为标准位置（appData/APP_NAME）
 */
const configureUserDataPath = (): void => {
  const appDataPath = app.getPath('appData');
  const preferredUserDataPath = path.join(appDataPath, APP_NAME);
  const currentUserDataPath = app.getPath('userData');

  if (currentUserDataPath !== preferredUserDataPath) {
    app.setPath('userData', preferredUserDataPath);
    console.log(`[Main] userData path updated: ${currentUserDataPath} -> ${preferredUserDataPath}`);
  }
};

// 立即执行路径配置和日志初始化
// ==================== 运行时常量和环境配置 ====================

/** 是否为开发模式（未打包） */
const isDev = !app.isPackaged;
/** 是否为 Linux 平台 */
const isLinux = process.platform === 'linux';
/** 是否为 macOS 平台 */
const isMac = process.platform === 'darwin';
/** 是否为 Windows 平台 */
const isWindows = process.platform === 'win32';
/** 开发服务器 URL，用于加载前端页面 */
const DEV_SERVER_URL = process.env.ELECTRON_START_URL || 'http://localhost:5175';
/** 是否启用详细日志（通过环境变量控制） */
const enableVerboseLogging =
  process.env.ELECTRON_ENABLE_LOGGING === '1' ||
  process.env.ELECTRON_ENABLE_LOGGING === 'true';
/** 是否禁用 GPU 加速（通过环境变量控制） */
const disableGpu =
  process.env.WaoClawAI_DISABLE_GPU === '1' ||
  process.env.WaoClawAI_DISABLE_GPU === 'true' ||
  process.env.ELECTRON_DISABLE_GPU === '1' ||
  process.env.ELECTRON_DISABLE_GPU === 'true';
/** 子进程崩溃时是否自动重载（通过环境变量控制） */
const reloadOnChildProcessGone =
  process.env.ELECTRON_RELOAD_ON_CHILD_PROCESS_GONE === '1' ||
  process.env.ELECTRON_RELOAD_ON_CHILD_PROCESS_GONE === 'true';
/** 首次运行资源提取延迟时间（7秒） */
const FIRST_RUN_EXTRACT_DELAY_MS = 7_000;
/** 标题栏高度（像素） */
const TITLEBAR_HEIGHT = 48;
/** 标题栏颜色配置（深色/浅色主题） */
const TITLEBAR_COLORS = {
  dark: { color: '#0F1117', symbolColor: '#E4E5E9' },
  // 浅色标题栏与应用浅色表面柔和色调对齐，减少视觉对比
  light: { color: '#F3F4F6', symbolColor: '#1A1D23' },
} as const;

// ==================== 通用工具函数 ====================

/**
 * 安全解码 URI 组件
 * 如果解码失败则返回原始值
 * @param value - 编码的字符串
 * @returns 解码后的字符串，失败则返回原始值
 */
const safeDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/**
 * 延迟执行函数
 * @param ms - 延迟毫秒数
 * @returns Promise 对象
 */
const sleep = (ms: number): Promise<void> => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

// ==================== Windows 首次运行资源提取 ====================

/**
 * 解析提取进度页面路径
 * 优先使用打包后的资源路径，否则使用开发环境路径
 * @returns 提取进度页面 HTML 文件路径
 */
const resolveExtractingPagePath = (): string => {
  const packagedPath = path.join(process.resourcesPath, 'extracting.html');
  if (fs.existsSync(packagedPath)) {
    return packagedPath;
  }
  return path.resolve(__dirname, '../../resources/extracting.html');
};

/**
 * 推送提取进度到进度窗口
 * @param progressWindow - 进度窗口对象
 * @param percent - 进度百分比（0-100）
 * @param text - 进度文本描述
 * @param currentFile - 当前处理的文件名（可选）
 */
const pushExtractProgress = async (
  progressWindow: BrowserWindow,
  percent: number,
  text: string,
  currentFile = '',
): Promise<void> => {
  if (progressWindow.isDestroyed()) return;
  if (progressWindow.webContents.isDestroyed()) return;
  const safePercent = Math.max(0, Math.min(100, Math.round(percent)));
  const safeText = JSON.stringify(text);
  const safeCurrentFile = JSON.stringify(currentFile);
  try {
    await progressWindow.webContents.executeJavaScript(
      `window.setProgress(${safePercent}, ${safeText}, ${safeCurrentFile});`,
      true,
    );
  } catch {
    // 忽略窗口销毁期间的渲染器时序竞争
  }
};

/**
 * 确保 Windows 打包资源就绪（首次运行资源提取）
 * 仅在 Windows 生产模式下执行，提取 cfmind 资源包
 * 显示进度窗口，使用子进程执行解压脚本
 */
const ensureWindowsBundledResourcesReady = async (): Promise<void> => {
  if (!isWindows) {
    console.log('[Main] Skip first-run extraction: non-Windows platform');
    return;
  }
  if (isDev) {
    console.log('[Main] Skip first-run extraction: development mode');
    return;
  }

  const resourcesDir = process.resourcesPath;
  const runtimeDir = path.join(resourcesDir, 'cfmind');
  const tarPath = path.join(resourcesDir, 'win-resources.tar');
  const unpackScriptPath = path.join(resourcesDir, 'unpack-cfmind.cjs');

  if (fs.existsSync(runtimeDir)) {
    console.log('[Main] Skip first-run extraction: cfmind already exists');
    return;
  }
  if (!fs.existsSync(tarPath)) {
    console.warn('[Main] First-run resource tar not found, skipping deferred extraction:', tarPath);
    return;
  }
  if (!fs.existsSync(unpackScriptPath)) {
    throw new Error(`unpack script is missing: ${unpackScriptPath}`);
  }

  const progressWindow = new BrowserWindow({
    width: 800,
    height: 600,
    resizable: false,
    maximizable: false,
    minimizable: false,
    closable: false,
    show: false,
    autoHideMenuBar: true,
    title: 'WaoClawAI 安装必要资源文件...',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  progressWindow.setMenuBarVisibility(false);
  const extractingPagePath = resolveExtractingPagePath();
  await progressWindow.loadFile(extractingPagePath);
  progressWindow.show();
  await pushExtractProgress(progressWindow, 0, t('firstRunExtractPreparing'));
  await sleep(FIRST_RUN_EXTRACT_DELAY_MS);
  await pushExtractProgress(progressWindow, 0, t('firstRunExtractStarting'));

  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [unpackScriptPath, tarPath, resourcesDir, '--progress'],
      {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );

    let stdoutBuffer = '';
    child.stdout.on('data', (chunk: Buffer | string) => {
      stdoutBuffer += chunk.toString();
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (!line.startsWith('__UNPACK_PROGRESS__')) {
          console.log('[unpack-cfmind]', line);
          continue;
        }
        try {
          const payload = JSON.parse(line.slice('__UNPACK_PROGRESS__'.length)) as { percent?: number; text?: string; currentFile?: string };
          void pushExtractProgress(
            progressWindow,
            typeof payload.percent === 'number' ? payload.percent : 0,
            typeof payload.text === 'string' ? payload.text : t('firstRunExtractProgress'),
            typeof payload.currentFile === 'string' ? payload.currentFile : '',
          );
        } catch (error) {
          console.warn('[Main] Failed to parse unpack progress payload:', error);
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer | string) => {
      const text = chunk.toString().trim();
      if (text) {
        console.error('[unpack-cfmind]', text);
      }
    });

    child.on('error', (error) => {
      reject(error);
    });

    child.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`unpack-cfmind exited with code ${code}`));
    });
  });

  await pushExtractProgress(progressWindow, 100, t('firstRunExtractDone'));
  try {
    await progressWindow.webContents.executeJavaScript(
      'window.finishProgress(); window.enableStartButton(); window.waitForStartExperience();',
      true,
    );
    await sleep(5000);
  } catch (error) {
    console.warn('[Main] Failed while waiting for user to start after extraction:', error);
  }
  if (!progressWindow.isDestroyed()) {
    progressWindow.hide();
  }
};

/**
 * 规范化 Windows Shell 路径
 * 处理 file:// 协议前缀和 Unix 风格的盘符路径
 * @param inputPath - 原始路径
 * @returns 规范化后的 Windows 路径
 */
const normalizeWindowsShellPath = (inputPath: string): string => {
  if (!isWindows) return inputPath;

  const trimmed = inputPath.trim();
  if (!trimmed) return inputPath;

  let normalized = trimmed;
  if (/^file:\/\//i.test(normalized)) {
    normalized = safeDecodeURIComponent(normalized.replace(/^file:\/\//i, ''));
  }

  if (/^\/[A-Za-z]:/.test(normalized)) {
    normalized = normalized.slice(1);
  }

  const unixDriveMatch = normalized.match(/^[/\\]([A-Za-z])[/\\](.+)$/);
  if (unixDriveMatch) {
    const drive = unixDriveMatch[1].toUpperCase();
    const rest = unixDriveMatch[2].replace(/[/\\]+/g, '\\');
    return `${drive}:\\${rest}`;
  }

  if (/^[A-Za-z]:[/\\]/.test(normalized)) {
    const drive = normalized[0].toUpperCase();
    const rest = normalized.slice(1).replace(/\//g, '\\');
    return `${drive}${rest}`;
  }

  return normalized;
};

// ==================== macOS 日历权限管理 ====================

/**
 * 检查日历权限状态
 * - macOS: 尝试访问 Calendar 应用检查权限
 * - Windows: 检查 Outlook 是否可用
 * - Linux: 返回 'not-supported'
 * 
 * @returns 权限状态：'authorized' | 'denied' | 'restricted' | 'not-determined' | 'not-supported'
 */
const checkCalendarPermission = async (): Promise<string> => {
  if (process.platform === 'darwin') {
    try {
      // 尝试访问 Calendar 以检查权限
      const { exec } = require('child_process');
      const util = require('util');
      const execAsync = util.promisify(exec);

      // 快速测试是否可以访问 Calendar
      await execAsync('osascript -l JavaScript -e \'Application("Calendar").name()\'', { timeout: 5000 });
      console.log('[Permissions] macOS Calendar access: authorized');
      return 'authorized';
    } catch (error: unknown) {
      const stderr = typeof error === 'object' && error && 'stderr' in error
        ? String((error as { stderr?: unknown }).stderr ?? '')
        : '';
      // 检查是否为权限错误
      if (stderr.includes('不能获取对象') ||
          stderr.includes('not authorized') ||
          stderr.includes('Permission denied')) {
        console.log('[Permissions] macOS Calendar access: not-determined (needs permission)');
        return 'not-determined';
      }
      console.warn('[Permissions] Failed to check macOS calendar permission:', error);
      return 'not-determined';
    }
  }

  if (process.platform === 'win32') {
    // Windows 没有系统级日历权限，改为检查 Outlook 是否可用
    try {
      const { exec } = require('child_process');
      const util = require('util');
      const execAsync = util.promisify(exec);

      // 检查 Outlook COM 对象是否可访问
      const checkScript = `
        try {
          $Outlook = New-Object -ComObject Outlook.Application
          $Outlook.Version
        } catch { exit 1 }
      `;
      await execAsync('powershell -Command "' + checkScript + '"', { timeout: 10000 });
      console.log('[Permissions] Windows Outlook is available');
      return 'authorized';
    } catch {
      console.log('[Permissions] Windows Outlook not available or not accessible');
      return 'not-determined';
    }
  }

  return 'not-supported';
};

/**
 * 请求日历权限
 * - macOS: 触发系统权限对话框
 * - Windows: 检查 Outlook 是否可用（无权限对话框）
 * 
 * @returns 是否获得授权
 */
const requestCalendarPermission = async (): Promise<boolean> => {
  if (process.platform === 'darwin') {
    try {
      // 在 macOS 上，通过尝试访问 Calendar 触发权限请求
      // 如果需要，系统会显示权限对话框
      const { exec } = require('child_process');
      const util = require('util');
      const execAsync = util.promisify(exec);

      await execAsync('osascript -l JavaScript -e \'Application("Calendar").calendars()[0].name()\'', { timeout: 10000 });
      return true;
    } catch (error) {
      console.warn('[Permissions] Failed to request macOS calendar permission:', error);
      return false;
    }
  }

  if (process.platform === 'win32') {
    // Windows 没有 COM 对象的权限对话框，直接检查 Outlook 是否可用
    const status = await checkCalendarPermission();
    return status === 'authorized';
  }

  return false;
};

// ==================== Electron 应用配置 ====================

// 配置应用
// Linux/Windows 禁用 Chromium 沙箱：桌面应用渲染自有代码，风险可控；
// Windows 下以管理员运行时沙箱无法降权会导致 GPU 进程启动失败 (error_code=18)
if (isLinux || isWindows) {
  app.commandLine.appendSwitch('no-sandbox');
}
if (isLinux) {
  app.commandLine.appendSwitch('disable-dev-shm-usage');
}
if (disableGpu) {
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-software-rasterizer');
  // 禁用硬件加速
  app.disableHardwareAcceleration();
}
if (enableVerboseLogging) {
  app.commandLine.appendSwitch('enable-logging');
  app.commandLine.appendSwitch('v', '1');
}

// 配置网络服务
app.on('ready', () => {
  // 配置网络服务重启策略
  app.configureHostResolver({
    enableBuiltInResolver: true,
    secureDnsMode: 'off'
  });
});

// ==================== 进程错误处理 ====================

// 添加错误处理
app.on('render-process-gone', (_event, webContents, details) => {
  console.error('Render process gone:', details);
  const shouldReload =
    details.reason === 'crashed' ||
    details.reason === 'killed' ||
    details.reason === 'oom' ||
    details.reason === 'launch-failed' ||
    details.reason === 'integrity-failure';
  if (shouldReload) {
    scheduleReload(`render-process-gone (${details.reason})`, webContents);
  }
});

app.on('child-process-gone', (_event, details) => {
  console.error('Child process gone:', details);
  if (reloadOnChildProcessGone && (details.type === 'GPU' || details.type === 'Utility')) {
    scheduleReload(`child-process-gone (${details.type}/${details.reason})`);
  }
});

// 处理未捕获的异常
process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', error);
});

process.on('unhandledRejection', (error) => {
  console.error('Unhandled Rejection:', error);
});

process.on('exit', (code) => {
  console.log(`[Main] Process exiting with code: ${code}`);
});

// ==================== 全局状态变量 ====================

/** SQLite 数据库存储实例 */
let store: SqliteStore | null = null;
/** Cowork 业务数据存储 */
let coworkStore: CoworkStore | null = null;
/** Cowork 任务执行器 */
let coworkRunner: CoworkRunner | null = null;
/** Claude SDK 运行时适配器 */
let claudeRuntimeAdapter: ClaudeRuntimeAdapter | null = null;
/** OpenClaw 运行时适配器 */
let openClawRuntimeAdapter: OpenClawRuntimeAdapter | null = null;
/** Cowork 引擎路由器（多引擎路由） */
let coworkEngineRouter: CoworkEngineRouter | null = null;
/** 技能管理器 */
let skillManager: SkillManager | null = null;
/** MCP 数据存储 */
let mcpStore: McpStore | null = null;
/** MCP 服务器管理器 */
let mcpServerManager: McpServerManager | null = null;
/** MCP Bridge 服务器 */
let mcpBridgeServer: McpBridgeServer | null = null;
/** MCP Bridge 密钥 */
let mcpBridgeSecret: string | null = null;
/** MCP Bridge 启动 Promise（防止重复启动） */
let mcpBridgeStartPromise: Promise<McpBridgeConfig | null> | null = null;
/** IM 网关管理器（钉钉、飞书、企业微信等） */
let imGatewayManager: IMGatewayManager | null = null;
/** Store 初始化 Promise（防止重复初始化） */
let storeInitPromise: Promise<SqliteStore> | null = null;
/** OpenClaw 引擎管理器 */
let openClawEngineManager: OpenClawEngineManager | null = null;
/** OpenClaw 配置同步器 */
let openClawConfigSync: OpenClawConfigSync | null = null;
/** OpenClaw 引擎启动 Promise（防止重复启动） */
let openClawBootstrapPromise: Promise<OpenClawEngineStatus> | null = null;
/** OpenClaw 状态转发器是否已绑定 */
let openClawStatusForwarderBound = false;
/** Cowork 运行时转发器是否已绑定 */
let coworkRuntimeForwarderBound = false;
/** 内存迁移是否已完成 */
let memoryMigrationDone = false;
/** 阻止系统睡眠的 blocker ID */
let preventSleepBlockerId: number | null = null;

// ==================== Store 初始化 ====================

// 主进程单例注册区。
// 这些实例采用按需懒加载，避免启动阶段一次性初始化过多依赖，
// 也便于在 Electron ready 之后按顺序完成各个子系统的启动。

/**
 * 初始化 SQLite 数据库存储
 * 使用 Promise.race 防止初始化超时（15秒）
 * @returns SqliteStore 实例
 */
const initStore = async (): Promise<SqliteStore> => {
  if (!storeInitPromise) {
    if (!app.isReady()) {
      throw new Error('Store accessed before app is ready.');
    }
    // better-sqlite3 同步打开数据库，Promise.resolve() 立即解析。
    // 超时作为安全网，防止未来异步变更或意外 OS 级别阻塞（如启动时文件锁定）。
    storeInitPromise = Promise.race([
      Promise.resolve(SqliteStore.create(app.getPath('userData'))),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Store initialization timed out after 15s')), 15_000)
      ),
    ]);
  }
  return storeInitPromise;
};

/**
 * 获取已初始化的 Store 实例
 * @returns SqliteStore 实例
 * @throws 如果 Store 未初始化则抛出错误
 */
const getStore = (): SqliteStore => {
  if (!store) {
    throw new Error('Store not initialized. Call initStore() first.');
  }
  return store;
};

// ==================== OpenClaw 引擎管理 ====================

/**
 * 获取 OpenClaw 引擎管理器（懒加载单例）
 * @returns OpenClawEngineManager 实例
 */
const getOpenClawEngineManager = (): OpenClawEngineManager => {
  if (!openClawEngineManager) {
    openClawEngineManager = new OpenClawEngineManager();
  }
  return openClawEngineManager;
};

/**
 * 转发 OpenClaw 引擎状态到所有渲染进程窗口
 * @param status - 引擎状态对象
 */
const forwardOpenClawStatus = (status: OpenClawEngineStatus): void => {
  const windows = BrowserWindow.getAllWindows();
  windows.forEach((win) => {
    if (win.isDestroyed()) return;
    try {
      win.webContents.send('openclaw:engine:onProgress', status);
    } catch (error) {
      console.error('Failed to forward OpenClaw engine status:', error);
    }
  });
};

/**
 * 绑定 OpenClaw 引擎状态转发器
 * 监听引擎状态变化并广播到所有渲染进程
 */
const bindOpenClawStatusForwarder = (): void => {
  if (openClawStatusForwarderBound) return;
  const manager = getOpenClawEngineManager();
  manager.on('status', (status) => {
    forwardOpenClawStatus(status);
  });
  openClawStatusForwarderBound = true;
  forwardOpenClawStatus(manager.getStatus());
};

/**
 * 构建引擎未就绪响应
 * @param status - 引擎状态对象
 * @returns 包含错误码和状态信息的响应对象
 */
const getEngineNotReadyResponse = (status: OpenClawEngineStatus) => {
  const fallbackMessage = 'AI engine is initializing. Please try again in a moment.';
  return {
    success: false,
    code: ENGINE_NOT_READY_CODE,
    error: status.message || fallbackMessage,
    engineStatus: status,
  };
};

/**
 * 端到端启动 OpenClaw 运行时
 * 1) 先确保 bridge 和配置前置条件已准备好
 * 2) 将生成后的配置同步到磁盘
 * 3) 确保运行时已安装完成
 * 4) 启动 gateway，并返回最新状态
 * 
 * @param options - 启动选项（forceReinstall: 强制重装, reason: 启动原因）
 * @returns OpenClaw 引擎状态
 */
const bootstrapOpenClawEngine = async (options: { forceReinstall?: boolean; reason?: string } = {}) => {
  if (openClawBootstrapPromise) {
    return openClawBootstrapPromise;
  }

  const manager = getOpenClawEngineManager();
  bindOpenClawStatusForwarder();

  const task = async (): Promise<OpenClawEngineStatus> => {
    const reason = options.reason || 'unknown';
    const t0 = Date.now();
    const elapsed = () => `${Date.now() - t0}ms`;
    try {
      console.log(`[OpenClaw] bootstrap starting (reason=${reason})`);

      // 在配置同步之前启动 MCP Bridge，以便 mcpBridge tools 包含在 openclaw.json 中
      const bridgeResult = await startMcpBridge().catch((err: unknown) => {
        console.error(`[OpenClaw] bootstrap: MCP bridge startup failed (non-fatal):`, err);
        return null as McpBridgeConfig | null;
      });
      console.log(`[OpenClaw] bootstrap: MCP bridge setup done (${elapsed()}), result=${bridgeResult ? `${bridgeResult.tools.length} tools` : 'null'}`);
      console.log(`[OpenClaw] bootstrap: mcpBridgeServer=${mcpBridgeServer?.callbackUrl || 'null'}, mcpServerManager.tools=${mcpServerManager?.toolManifest?.length ?? 'null'}, secret=${mcpBridgeSecret ? 'set' : 'null'}`);

      // 确保 IDENTITY.md 在当前工作区有默认内容
      try {
        ensureDefaultIdentity(getCoworkStore().getConfig().workingDirectory);
      } catch (err) {
        console.warn('[OpenClaw] bootstrap: ensureDefaultIdentity failed (non-fatal):', err);
      }

      const syncResult = await syncOpenClawConfig({
        reason: `bootstrap:${reason}`,
        restartGatewayIfRunning: false,
      });
      console.log(`[OpenClaw] bootstrap: syncOpenClawConfig done (${elapsed()}), success=${syncResult.success}`);
      if (!syncResult.success) {
        return syncResult.status || manager.getStatus();
      }
      if (options.forceReinstall) {
        await manager.stopGateway();
        console.log(`[OpenClaw] bootstrap: stopGateway done (${elapsed()})`);
      }
      const ensuredStatus = await manager.ensureReady();
      console.log(`[OpenClaw] bootstrap: ensureReady done (${elapsed()}), phase=${ensuredStatus.phase}`);
      if (ensuredStatus.phase !== 'ready' && ensuredStatus.phase !== 'running') {
        return ensuredStatus;
      }
      const result = await manager.startGateway();
      console.log(`[OpenClaw] bootstrap completed (${elapsed()}), phase=${result.phase}`);
      return result;
    } catch (error) {
      console.error(`[OpenClaw] bootstrap failed (${reason}, ${elapsed()}):`, error);
      return manager.getStatus();
    }
  };

  const promise = task().finally(() => {
    if (openClawBootstrapPromise === promise) {
      openClawBootstrapPromise = null;
    }
  });
  openClawBootstrapPromise = promise;
  return promise;
};

// Module-level handle so ensureOpenClawRunningForCowork can await any in-flight
// proactive token refresh before syncing config to the gateway.
let pendingTokenRefresh: Promise<string | null> | null = null;

const ensureOpenClawRunningForCowork = async () => {
  const manager = getOpenClawEngineManager();
  const status = manager.getStatus();
  if (status.phase === 'running') {
    // Token proxy handles dynamic token injection — no need to restart
    // the gateway for token changes. Just wait for any in-flight refresh.
    if (pendingTokenRefresh) {
      console.log('[OpenClaw] ensureRunning: awaiting pending token refresh before proceeding');
      await pendingTokenRefresh.catch(() => {});
    }
    return manager.getStatus();
  }
  if (status.phase === 'starting') {
    return status;
  }

  // Wait for any in-flight token refresh so that the gateway starts with
  // a fresh token rather than the stale one that triggered the refresh.
  if (pendingTokenRefresh) {
    console.log('[OpenClaw] ensureRunning: awaiting pending token refresh before gateway start');
    await pendingTokenRefresh.catch(() => {});
  }

  // Ensure MCP bridge is started and config is synced before launching the gateway,
  // so that mcpBridge tools are available in openclaw.json when the gateway loads.
  await startMcpBridge().catch((err: unknown) => {
    console.error('[OpenClaw] ensureRunning: MCP bridge startup failed (non-fatal):', err);
  });
  const syncResult = await syncOpenClawConfig({
    reason: 'ensureRunning:mcpBridge',
    restartGatewayIfRunning: false,
  });
  if (!syncResult.success) {
    console.error('[OpenClaw] ensureRunning: config sync failed:', syncResult.error);
  }

  return await manager.startGateway();
};

const getCoworkStore = () => {
  if (!coworkStore) {
    const sqliteStore = getStore();
    coworkStore = new CoworkStore(sqliteStore.getDatabase());
    const cleaned = coworkStore.autoDeleteNonPersonalMemories();
    if (cleaned > 0) {
      console.info(`[cowork-memory] Auto-deleted ${cleaned} non-personal/procedural memories`);
    }
  }
  return coworkStore;
};

let agentManager: AgentManager | null = null;
const getAgentManager = () => {
  if (!agentManager) {
    agentManager = new AgentManager(getCoworkStore());
  }
  return agentManager;
};

const resolveCoworkAgentEngine = (): CoworkAgentEngine => {
  const configured = getCoworkStore().getConfig().agentEngine;
  return configured === 'openclaw' ? 'openclaw' : 'yd_cowork';
};

// 构建动态的 OpenClaw 配置同步器。
// 这里的大多数回调都会在调用时读取最新状态，
// 以确保生成出的配置始终反映当前的 store / IM / MCP / agent 设置。
const getOpenClawConfigSync = (): OpenClawConfigSync => {
  if (!openClawConfigSync) {
    openClawConfigSync = new OpenClawConfigSync({
      engineManager: getOpenClawEngineManager(),
      getCoworkConfig: () => getCoworkStore().getConfig(),
      isEnterprise: () => !!getStore().get('enterprise_config'),
      getOpenClawSessionPolicy: () => loadOpenClawSessionPolicyConfig(getStore()),
      getSkillsList: () => getSkillManager().listSkills().map(s => ({ id: s.id, enabled: s.enabled })),
      getTelegramOpenClawConfig: () => {
        try {
          return getIMGatewayManager()?.getConfig()?.telegram ?? null;
        } catch {
          return null;
        }
      },
      getDingTalkInstances: () => {
        try {
          return getIMGatewayManager().getIMStore().getDingTalkInstances();
        } catch {
          return [];
        }
      },
      getFeishuInstances: () => {
        try {
          return getIMGatewayManager().getIMStore().getFeishuInstances();
        } catch {
          return [];
        }
      },
      getQQInstances: () => {
        try {
          return getIMGatewayManager().getIMStore().getQQInstances();
        } catch {
          return [];
        }
      },
      getWecomConfig: () => {
        try {
          return getIMGatewayManager().getConfig().wecom;
        } catch {
          return null;
        }
      },
      getPopoConfig: () => {
        try {
          return getIMGatewayManager().getConfig().popo;
          } catch {
          return null;
        }
      },
      getNimConfig: () => {
        try {
          return getIMGatewayManager().getConfig().nim;
        } catch {
          return null;
        }
      },
      getNeteaseBeeChanConfig: () => {
        try {
          return getIMGatewayManager().getConfig()['netease-bee'];
        } catch {
          return null;
        }
      },
      getWeixinConfig: () => {
        try {
          return getIMGatewayManager().getConfig().weixin;
        } catch {
          return null;
        }
      },
      getIMSettings: () => {
        try {
          return getIMGatewayManager().getConfig().settings;
        } catch {
          return null;
        }
      },
      getDiscordOpenClawConfig: () => {
        try {
          return getIMGatewayManager()?.getConfig()?.discord ?? null;
        } catch {
          return null;
        }
      },
      getMcpBridgeConfig: (): McpBridgeConfig | null => {
        if (!mcpBridgeServer?.callbackUrl || !mcpBridgeServer?.askUserCallbackUrl || !mcpBridgeSecret) {
          return null;
        }
        return {
          callbackUrl: mcpBridgeServer.callbackUrl,
          askUserCallbackUrl: mcpBridgeServer.askUserCallbackUrl,
          secret: mcpBridgeSecret,
          tools: mcpServerManager?.toolManifest ?? [],
        };
      },
      getAgents: () => getCoworkStore().listAgents(),
    });
  }
  return openClawConfigSync;
};

// Deferred gateway restart: when a config change requires a gateway restart
// but active cowork sessions or cron jobs exist, we defer the restart until
// all workloads complete.  A polling interval checks periodically; a hard
// timeout ensures the restart eventually happens even if a session hangs.
let deferredRestartTimer: ReturnType<typeof setInterval> | null = null;
let deferredRestartTimeout: ReturnType<typeof setTimeout> | null = null;
const DEFERRED_RESTART_POLL_MS = 3_000;
const DEFERRED_RESTART_MAX_WAIT_MS = 5 * 60_000; // 5 minutes hard cap

const hasActiveGatewayWorkloads = (): boolean => {
  if (openClawRuntimeAdapter?.hasActiveSessions()) return true;
  try {
    if (getCronJobService()?.hasRunningJobs()) return true;
  } catch {
    // CronJobService may not be initialized yet.
  }
  return false;
};

const clearDeferredRestart = () => {
  if (deferredRestartTimer) { clearInterval(deferredRestartTimer); deferredRestartTimer = null; }
  if (deferredRestartTimeout) { clearTimeout(deferredRestartTimeout); deferredRestartTimeout = null; }
};

const executeDeferredGatewayRestart = async (reason: string) => {
  clearDeferredRestart();
  console.log(`[OpenClaw] executeDeferredGatewayRestart: performing deferred restart (reason: ${reason})`);
  await syncOpenClawConfig({ reason: `deferred:${reason}` });
};

const scheduleDeferredGatewayRestart = (reason: string) => {
  // If already scheduled, the latest config is already on disk — just let
  // the existing timer handle the restart.
  if (deferredRestartTimer) {
    console.log(`[OpenClaw] scheduleDeferredGatewayRestart: already scheduled, skipping (reason: ${reason})`);
    return;
  }

  deferredRestartTimer = setInterval(() => {
    if (!hasActiveGatewayWorkloads()) {
      void executeDeferredGatewayRestart(reason);
    }
  }, DEFERRED_RESTART_POLL_MS);

  // Hard timeout: restart anyway after max wait to avoid config drift.
  deferredRestartTimeout = setTimeout(() => {
    console.warn(`[OpenClaw] scheduleDeferredGatewayRestart: max wait exceeded, forcing restart (reason: ${reason})`);
    void executeDeferredGatewayRestart(reason);
  }, DEFERRED_RESTART_MAX_WAIT_MS);
};

const syncOpenClawConfig = async (
  options: { reason: string; restartGatewayIfRunning?: boolean } = { reason: 'unknown' },
): Promise<{ success: boolean; changed: boolean; status?: OpenClawEngineStatus; error?: string }> => {
  console.log(`[OpenClaw] syncOpenClawConfig: called (reason: ${options.reason}, restart gateway if running: ${options.restartGatewayIfRunning ? 'yes' : 'no'})`);
  // Always write openclaw.json immediately. OpenClaw's built-in file-watcher
  // will detect the change and gracefully reload (waiting for active tasks to
  // complete before restarting, up to a 30s drain timeout).  Previous versions
  // deferred the file write when active workloads existed, but that caused
  // stale config (e.g. model switches not taking effect for new sessions).

  const syncResult = getOpenClawConfigSync().sync(options.reason);
  if (!syncResult.ok) {
    const status = getOpenClawEngineManager().setExternalError(
      `OpenClaw config sync failed: ${syncResult.error || 'unknown error'}`,
    );
    return {
      success: false,
      changed: false,
      status,
      error: syncResult.error,
    };
  }

  // After every successful config sync, merge enterprise openclaw.json
  // fields into the generated runtime config. Enterprise values win.
  try {
    mergeEnterpriseOpenclawConfig(getOpenClawEngineManager().getConfigPath());
  } catch { /* non-critical */ }

  // Update secret env vars so the gateway process receives the latest
  // plaintext credentials via environment variables (openclaw.json only
  // contains ${VAR} placeholders, never plaintext secrets).
  const nextSecretEnvVars = getOpenClawConfigSync().collectSecretEnvVars();
  const prevSecretEnvVars = getOpenClawEngineManager().getSecretEnvVars();
  const secretEnvVarsChanged = JSON.stringify(nextSecretEnvVars) !== JSON.stringify(prevSecretEnvVars);
  getOpenClawEngineManager().setSecretEnvVars(nextSecretEnvVars);

  // When secret env vars change, the running gateway must be restarted even if
  // the caller didn't request it — the ${VAR} placeholders in openclaw.json
  // resolve from the process environment which is fixed at spawn time.
  const needsHardRestart = secretEnvVarsChanged || (syncResult.changed && options.restartGatewayIfRunning);

  if (!needsHardRestart) {
    // Config file was written; OpenClaw's file-watcher will handle the reload.
    return {
      success: true,
      changed: syncResult.changed,
    };
  }

  const manager = getOpenClawEngineManager();
  const status = manager.getStatus();
  if (status.phase !== 'running') {
    return {
      success: true,
      changed: true,
      status,
    };
  }

  // Hard restart required (e.g. secret env vars changed) but active workloads
  // exist — defer the restart to avoid killing in-flight sessions.
  if (hasActiveGatewayWorkloads()) {
    console.log(`[OpenClaw] syncOpenClawConfig: deferring hard restart because active workloads exist (reason: ${options.reason})`);
    scheduleDeferredGatewayRestart(options.reason);
    return {
      success: true,
      changed: true,
      status,
    };
  }

  // Tear down the runtime adapter's WebSocket client BEFORE killing the gateway process.
  // This prevents a race where the old client's async `onClose` fires after a new client
  // has already been created, destroying the new connection.
  if (openClawRuntimeAdapter) {
    console.log(`[OpenClaw] syncOpenClawConfig: pre-emptively disconnecting runtime adapter before gateway restart (reason: ${options.reason})`);
    openClawRuntimeAdapter.disconnectGatewayClient();
  }

  await manager.stopGateway();
  const restarted = await manager.startGateway();
  if (restarted.phase !== 'running') {
    return {
      success: false,
      changed: true,
      status: restarted,
      error: restarted.message || 'Failed to restart OpenClaw gateway after config sync.',
    };
  }
  return {
    success: true,
    changed: true,
    status: restarted,
  };
};

const getCoworkRunner = () => {
  if (!coworkRunner) {
    coworkRunner = new CoworkRunner(getCoworkStore());

    // Provide MCP server configuration to the runner
    coworkRunner.setMcpServerProvider(() => {
      return getMcpStore().getEnabledServers();
    });
  }
  return coworkRunner;
};

// 将当前 cowork 引擎产生的运行时事件转发到所有渲染进程窗口。
// 转发前会先做 IPC 安全处理和尺寸裁剪，避免传输不安全或过大的载荷。
const bindCoworkRuntimeForwarder = (): void => {
  if (coworkRuntimeForwarderBound) return;
  const runtime = getCoworkEngineRouter();

  runtime.on('message', (sessionId: string, message: unknown) => {
    const safeMessage = sanitizeCoworkMessageForIpc(message);
    const windows = BrowserWindow.getAllWindows();
    const messageType = typeof message === 'object' && message && 'type' in message
      ? (message as { type?: unknown }).type
      : undefined;
    console.log('[CoworkForwarder] forwarding message: sessionId=', sessionId, 'type=', messageType, 'windowCount=', windows.length);
    windows.forEach((win) => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send('cowork:stream:message', { sessionId, message: safeMessage });
      } catch (error) {
        console.error('Failed to forward cowork message:', error);
      }
    });
  });

  runtime.on('messageUpdate', (sessionId: string, messageId: string, content: string) => {
    const safeContent = truncateIpcString(content, IPC_UPDATE_CONTENT_MAX_CHARS);
    const windows = BrowserWindow.getAllWindows();
    windows.forEach((win) => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send('cowork:stream:messageUpdate', { sessionId, messageId, content: safeContent });
      } catch (error) {
        console.error('Failed to forward cowork message update:', error);
      }
    });
  });

  runtime.on('permissionRequest', (sessionId: string, request: unknown) => {
    if (runtime.getSessionConfirmationMode(sessionId) === 'text') {
      return;
    }
    const safeRequest = sanitizePermissionRequestForIpc(request);
    const windows = BrowserWindow.getAllWindows();
    windows.forEach((win) => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send('cowork:stream:permission', { sessionId, request: safeRequest });
      } catch (error) {
        console.error('Failed to forward cowork permission request:', error);
      }
    });
  });

  runtime.on('complete', (sessionId: string, claudeSessionId: string | null) => {
    const windows = BrowserWindow.getAllWindows();
    windows.forEach((win) => {
      if (win.isDestroyed()) return;
      win.webContents.send('cowork:stream:complete', { sessionId, claudeSessionId });
    });
    // If session used a server model, notify renderer to refresh quota
    try {
      const apiConfig = resolveCurrentApiConfig();
      if (apiConfig.providerMetadata?.providerName === 'WaoClawAI-server') {
        const windows = BrowserWindow.getAllWindows();
        windows.forEach((win) => {
          if (win.isDestroyed()) return;
          win.webContents.send('auth:quotaChanged');
        });
      }
    } catch {
      // ignore
    }
  });

  runtime.on('error', (sessionId: string, error: string) => {
    // Mark session as error in store so the .catch() fallback can detect duplicates.
    try { getCoworkStore().updateSession(sessionId, { status: 'error' }); } catch { /* ignore */ }
    const windows = BrowserWindow.getAllWindows();
    windows.forEach((win) => {
      if (win.isDestroyed()) return;
      win.webContents.send('cowork:stream:error', { sessionId, error });
    });
  });

  coworkRuntimeForwarderBound = true;
};

const getCoworkEngineRouter = () => {
  if (!coworkEngineRouter) {
    if (!claudeRuntimeAdapter) {
      claudeRuntimeAdapter = new ClaudeRuntimeAdapter(getCoworkRunner());
    }
    if (!openClawRuntimeAdapter) {
      openClawRuntimeAdapter = new OpenClawRuntimeAdapter(getCoworkStore(), getOpenClawEngineManager());
      openClawRuntimeAdapter.setNotificationForwarder((raw) => {
        if (!sendToWsCallback) return;
        sendToWsCallback(raw);
      });
      // Wire up channel session sync for IM conversations via OpenClaw
      try {
        const imManager = getIMGatewayManager();
        const imStore = imManager.getIMStore();
        if (imStore) {
          const channelSessionSync = new OpenClawChannelSessionSync({
            coworkStore: getCoworkStore(),
            imStore,
            getDefaultCwd: () => getCoworkStore().getConfig().workingDirectory || os.homedir(),
            resolveJobName: (jobId) => getCronJobService().getJobNameSync(jobId),
          });
          openClawRuntimeAdapter.setChannelSessionSync(channelSessionSync);
        }
      } catch (error) {
        console.warn('[Main] Failed to set up channel session sync:', error);
      }
    }
    coworkEngineRouter = new CoworkEngineRouter({
      getCurrentEngine: resolveCoworkAgentEngine,
      openclawRuntime: openClawRuntimeAdapter,
      claudeRuntime: claudeRuntimeAdapter,
    });
  }
  return coworkEngineRouter;
};

const getSkillManager = () => {
  if (!skillManager) {
    skillManager = new SkillManager(getStore);
  }
  return skillManager;
};

const getMcpStore = () => {
  if (!mcpStore) {
    const sqliteStore = getStore();
    mcpStore = new McpStore(sqliteStore.getDatabase());
  }
  return mcpStore;
};

/**
 * Start the MCP Bridge: server manager + HTTP callback.
 * Called during OpenClaw bootstrap before config sync.
 * Returns the bridge config to be written into openclaw.json.
 *
 * The HTTP callback server is always started (even without MCP servers)
 * because the AskUserQuestion plugin also uses it for user confirmation dialogs.
 */
const startMcpBridge = (): Promise<McpBridgeConfig | null> => {
  // Deduplicate concurrent calls — only one initialization at a time
  if (mcpBridgeStartPromise) {
    return mcpBridgeStartPromise;
  }
  mcpBridgeStartPromise = (async (): Promise<McpBridgeConfig | null> => {
  try {
    console.log('[McpBridge] startMcpBridge called');

    // Generate a per-session secret for bridge auth
    if (!mcpBridgeSecret) {
      const crypto = await import('crypto');
      mcpBridgeSecret = crypto.randomUUID();
    }

    // Discover MCP tools (may be empty if no servers configured)
    const enabledServers = getMcpStore().getEnabledServers();
    console.log(`[McpBridge] enabledServers: ${enabledServers.length} (${enabledServers.map(s => s.name).join(', ')})`);

    let tools: Awaited<ReturnType<McpServerManager['startServers']>> = [];
    if (enabledServers.length > 0) {
      if (!mcpServerManager) {
        mcpServerManager = new McpServerManager();
      }
      console.log('[McpBridge] starting MCP servers...');
      tools = await mcpServerManager.startServers(enabledServers);
      console.log(`[McpBridge] tools discovered: ${tools.length}`);
    }

    // Always start HTTP callback server (serves both MCP Bridge and AskUserQuestion)
    if (!mcpServerManager) {
      mcpServerManager = new McpServerManager();
    }
    if (!mcpBridgeServer) {
      mcpBridgeServer = new McpBridgeServer(mcpServerManager, mcpBridgeSecret);
    }
    if (!mcpBridgeServer.port) {
      console.log('[McpBridge] starting HTTP callback server...');
      await mcpBridgeServer.start();
    }

    // Register AskUserQuestion callback — shows a permission modal when the
    // ask-user-question OpenClaw plugin sends a request via HTTP.
    mcpBridgeServer.onAskUser((request) => {
      const windows = BrowserWindow.getAllWindows();
      windows.forEach((win) => {
        if (win.isDestroyed()) return;
        try {
          win.webContents.send('cowork:stream:permission', {
            sessionId: '__askuser__',
            request: {
              requestId: request.requestId,
              toolName: 'AskUserQuestion',
              toolInput: { questions: request.questions },
            },
          });
        } catch (error) {
          console.error('[AskUser] failed to send permission request to window:', error);
        }
      });
    });

    // Dismiss the AskUser modal when timeout or resolved from server side.
    // Simulate a deny response to remove it from the renderer's pending queue.
    mcpBridgeServer.onAskUserDismiss((requestId) => {
      const windows = BrowserWindow.getAllWindows();
      windows.forEach((win) => {
        if (win.isDestroyed()) return;
        try {
          win.webContents.send('cowork:stream:permissionDismiss', { requestId });
        } catch {
          // ignore
        }
      });
    });

    const callbackUrl = mcpBridgeServer.callbackUrl;
    const askUserCallbackUrl = mcpBridgeServer.askUserCallbackUrl;
    if (!callbackUrl || !askUserCallbackUrl) {
      console.error('[McpBridge] failed to get callback URL');
      return null;
    }

    console.log(`[McpBridge] started: ${tools.length} MCP tools, callback=${callbackUrl}`);
    return { callbackUrl, askUserCallbackUrl, secret: mcpBridgeSecret, tools };
  } catch (error) {
    console.error('[McpBridge] startup error:', error instanceof Error ? error.stack || error.message : String(error));
    return null;
  }
  })().finally(() => {
    mcpBridgeStartPromise = null;
  });
  return mcpBridgeStartPromise;
};

/**
 * Stop the MCP Bridge: server manager + HTTP callback.
 */
const _stopMcpBridge = async (): Promise<void> => {
  try {
    if (mcpServerManager) {
      await mcpServerManager.stopServers();
    }
    if (mcpBridgeServer) {
      await mcpBridgeServer.stop();
    }
  } catch (error) {
    console.error('[McpBridge] shutdown error:', error instanceof Error ? error.message : String(error));
  }
};

/**
 * Refresh the MCP Bridge after server config changes:
 * stop existing MCP servers → restart with new config → sync openclaw.json → restart gateway.
 * Returns a summary for the renderer to display.
 */
let mcpBridgeRefreshPromise: Promise<{ tools: number; error?: string }> | null = null;

const broadcastMcpBridgeSync = (channel: string, data?: Record<string, unknown>): void => {
  const windows = BrowserWindow.getAllWindows();
  windows.forEach((win) => {
    if (win.isDestroyed()) return;
    try {
      win.webContents.send(channel, data ?? {});
    } catch (error) {
      console.error(`[McpBridge] Failed to broadcast ${channel}:`, error);
    }
  });
};

const refreshMcpBridge = (): Promise<{ tools: number; error?: string }> => {
  if (mcpBridgeRefreshPromise) {
    return mcpBridgeRefreshPromise;
  }
  mcpBridgeRefreshPromise = (async () => {
    try {
      console.log('[McpBridge] refreshing after config change...');
      broadcastMcpBridgeSync('mcp:bridge:syncStart');

      // 1. Stop existing MCP servers (but keep HTTP callback server alive — port stays the same)
      if (mcpServerManager) {
        await mcpServerManager.stopServers();
      }

      // 2. Re-discover tools from the new set of enabled servers
      const bridgeConfig = await startMcpBridge();
      const toolCount = bridgeConfig?.tools.length ?? 0;
      console.log(`[McpBridge] refresh: ${toolCount} tools discovered`);

      // 3. Sync openclaw.json — OpenClaw's file watcher will hot-reload;
      // hard restart only happens when secret env vars change.
      const syncResult = await syncOpenClawConfig({
        reason: 'mcp-server-changed',
      });
      if (!syncResult.success) {
        console.error('[McpBridge] refresh: config sync failed:', syncResult.error);
        return { tools: toolCount, error: syncResult.error };
      }

      console.log(`[McpBridge] refresh complete: ${toolCount} tools, gateway restarted=${syncResult.changed}`);
      return { tools: toolCount };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error('[McpBridge] refresh error:', msg);
      return { tools: 0, error: msg };
    }
  })().then((result) => {
    broadcastMcpBridgeSync('mcp:bridge:syncDone', { tools: result.tools, error: result.error });
    return result;
  }).catch((err) => {
    const error = err instanceof Error ? err.message : String(err);
    broadcastMcpBridgeSync('mcp:bridge:syncDone', { tools: 0, error });
    return { tools: 0, error };
  }).finally(() => {
    mcpBridgeRefreshPromise = null;
  });
  return mcpBridgeRefreshPromise;
};

const getIMGatewayManager = () => {
  if (!imGatewayManager) {
    const sqliteStore = getStore();

    // 这里把 IM gateway 和 cowork runtime 关联起来，
    // 这样频道消息就能进入与桌面会话相同的 OpenClaw/Claude 执行链路。
    // Get Cowork dependencies for IM Cowork mode
    const runtime = getCoworkEngineRouter();
    const store = getCoworkStore();

    imGatewayManager = new IMGatewayManager(
      sqliteStore.getDatabase(),
      {
        coworkRuntime: runtime,
        coworkStore: store,
        ensureCoworkReady: async () => {
          if (resolveCoworkAgentEngine() !== 'openclaw') {
            return;
          }
          const status = await ensureOpenClawRunningForCowork();
          if (status.phase !== 'running') {
            throw new Error(status.message || 'AI engine is initializing. Please try again in a moment.');
          }
        },
        isOpenClawEngine: () => resolveCoworkAgentEngine() === 'openclaw',
        syncOpenClawConfig: async () => {
          await syncOpenClawConfig({
            reason: 'im-gateway-start',
          });
        },
        ensureOpenClawGatewayConnected: async () => {
          if (openClawRuntimeAdapter) {
            await openClawRuntimeAdapter.connectGatewayIfNeeded();
          }
        },
        getOpenClawGatewayClient: () => openClawRuntimeAdapter?.getGatewayClient() ?? null,
        ensureOpenClawGatewayReady: async () => {
          if (!openClawRuntimeAdapter) {
            throw new Error('OpenClaw runtime adapter not initialized.');
          }
          await openClawRuntimeAdapter.ensureReady();
          await openClawRuntimeAdapter.connectGatewayIfNeeded();
        },
        getOpenClawSessionKeysForCoworkSession: (sessionId: string) => {
          return openClawRuntimeAdapter?.getSessionKeysForSession(sessionId) ?? [];
        },
        createScheduledTask: async ({ sessionId, message, request }) => {
          // if (message.platform === 'dingtalk') {
          //   await getIMGatewayManager().primeConversationReplyRoute(
          //     message.platform,
          //     message.conversationId,
          //     sessionId,
          //   );
          // }
          const channelName = PlatformRegistry.channelOf(message.platform);
          const hasChannel = !!(channelName && message.conversationId);
          // Strip IM subtype prefix (e.g. "direct:ou_xxx" -> "ou_xxx")
          let deliveryTo = message.conversationId;
          if (hasChannel && deliveryTo) {
            const colonIdx = deliveryTo.indexOf(':');
            if (colonIdx > 0) {
              deliveryTo = deliveryTo.slice(colonIdx + 1);
            }
          }
          const task = await getCronJobService().addJob({
            name: request.taskName,
            description: '',
            enabled: true,
            schedule: {
              kind: 'at',
              at: request.scheduleAt,
            },
            sessionTarget: hasChannel ? 'isolated' : 'main',
            wakeMode: 'now',
            payload: hasChannel
              ? { kind: 'agentTurn', message: request.payloadText }
              : { kind: 'systemEvent', text: request.payloadText },
            delivery: {
              mode: hasChannel ? 'announce' : 'none',
              ...(channelName ? { channel: channelName } : {}),
              ...(hasChannel ? { to: deliveryTo } : message.conversationId ? { to: message.conversationId } : {}),
            },
            agentId: DEFAULT_MANAGED_AGENT_ID,
            ...(hasChannel ? {} : { sessionKey: buildManagedSessionKey(sessionId, DEFAULT_MANAGED_AGENT_ID) }),
          });
          return {
            id: task.id,
            name: task.name,
            agentId: task.agentId,
            sessionKey: task.sessionKey,
            payloadText: task.payload.kind === 'systemEvent'
              ? task.payload.text
              : task.payload.kind === 'agentTurn'
                ? task.payload.message
                : '',
            scheduleAt: task.schedule.kind === 'at' ? task.schedule.at : request.scheduleAt,
          };
        },
        sendToWs: (message: string): boolean => {
          if (!sendToWsCallback) {
            console.warn('[MainWs] sendToWsCallback not initialized');
            return false;
          }
          return sendToWsCallback(message);
        },
      }
    );

    // Initialize with LLM config provider
    imGatewayManager.initialize({
      getLLMConfig: async () => {
        type LlmProviderConfig = {
          enabled?: boolean;
          apiKey?: string;
          baseUrl?: string;
          models?: Array<{ id: string }>;
        };
        type LlmAppConfig = {
          providers?: Record<string, LlmProviderConfig>;
          api?: { key?: string; baseUrl?: string };
          model?: { defaultModel?: string };
        };
        const appConfig = sqliteStore.get<LlmAppConfig>('app_config');
        if (!appConfig) return null;

        // Find first enabled provider
        const providers = appConfig.providers || {};
        for (const [providerName, providerConfig] of Object.entries(providers)) {
          if (providerConfig.enabled && providerConfig.apiKey) {
            const model = providerConfig.models?.[0]?.id;
            return {
              apiKey: providerConfig.apiKey,
              baseUrl: providerConfig.baseUrl,
              model: model,
              provider: providerName,
            };
          }
        }

        // Fallback to legacy api config
        if (appConfig.api?.key) {
          return {
            apiKey: appConfig.api.key,
            baseUrl: appConfig.api.baseUrl,
            model: appConfig.model?.defaultModel,
          };
        }

        return null;
      },
      getSkillsPrompt: async () => {
        return getSkillManager().buildAutoRoutingPrompt();
      },
    });

    // Forward IM events to renderer
    imGatewayManager.on('statusChange', (status) => {
      const windows = BrowserWindow.getAllWindows();
      windows.forEach(win => {
        if (!win.isDestroyed()) {
          win.webContents.send('im:status:change', status);
        }
      });
    });

    imGatewayManager.on('message', (message) => {
      const windows = BrowserWindow.getAllWindows();
      windows.forEach(win => {
        if (!win.isDestroyed()) {
          win.webContents.send('im:message:received', message);
        }
      });
    });

    imGatewayManager.on('error', ({ platform, error }) => {
      console.error(`[IM Gateway] ${platform} error:`, error);
    });
  }
  return imGatewayManager;
};

/**
 * 合并 Cowork 系统提示词
 * 将定时任务引擎提示词与用户自定义系统提示词合并
 * @param engine - Cowork Agent 引擎类型
 * @param systemPrompt - 用户自定义系统提示词（可选）
 * @returns 合并后的系统提示词
 */
function mergeCoworkSystemPrompt(
  engine: CoworkAgentEngine,
  systemPrompt?: string,
): string | undefined {
  const sections = [
    buildScheduledTaskEnginePrompt(engine),
    systemPrompt?.trim() || '',
  ].filter(Boolean);
  return sections.length > 0 ? sections.join('\n\n') : undefined;
}

// ==================== 预加载路径和图标配置 ====================

// 获取正确的预加载脚本路径
const PRELOAD_PATH = app.isPackaged
  ? path.join(__dirname, 'preload.js')
  : path.join(__dirname, '../dist-electron/preload.js');

/**
 * 获取应用图标路径
 * Windows 使用 .ico，其他平台使用 .png
 * @returns 图标文件路径，macOS/Linux 返回 undefined
 */
const getAppIconPath = (): string | undefined => {
  if (process.platform !== 'win32' && process.platform !== 'linux') return undefined;
  const basePath = app.isPackaged
    ? path.join(process.resourcesPath, 'tray')
    : path.join(__dirname, '..', 'resources', 'tray');
  return process.platform === 'win32'
    ? path.join(basePath, 'tray-icon.ico')
    : path.join(basePath, 'tray-icon.png');
};

// ==================== 主窗口管理 ====================

// 保存对主窗口的引用
let mainWindow: BrowserWindow | null = null;

/** 应用是否正在退出 */
let isQuitting = false;

// 存储活跃的流式请求控制器
const activeStreamControllers = new Map<string, AbortController>();
/** 上次重载时间戳 */
let lastReloadAt = 0;
/** 最小重载间隔（5秒） */
const MIN_RELOAD_INTERVAL_MS = 5000;

/** 应用配置设置类型定义 */
type AppConfigSettings = {
  theme?: string;
  language?: string;
  useSystemProxy?: boolean;
};

/**
 * 从配置中获取系统代理设置
 * @param config - 配置对象（可选）
 * @returns 是否启用系统代理
 */
const getUseSystemProxyFromConfig = (config?: { useSystemProxy?: boolean }): boolean => {
  return config?.useSystemProxy === true;
};

/**
 * 从配置中解析主题
 * @param config - 配置对象（可选）
 * @returns 'light' 或 'dark'
 */
const resolveThemeFromConfig = (config?: AppConfigSettings): 'light' | 'dark' => {
  if (config?.theme === 'dark') {
    return 'dark';
  }
  if (config?.theme === 'light') {
    return 'light';
  }
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
};

/**
 * 获取初始主题
 * 从 Store 中读取配置，如果不存在则使用系统主题
 * @returns 'light' 或 'dark'
 */
const getInitialTheme = (): 'light' | 'dark' => {
  const config = getStore().get<AppConfigSettings>('app_config');
  return resolveThemeFromConfig(config);
};

/**
 * 获取标题栏覆盖层选项
 * 根据当前主题返回对应的颜色配置
 * @returns 标题栏覆盖层配置对象
 */
const getTitleBarOverlayOptions = () => {
  const config = getStore().get<AppConfigSettings>('app_config');
  const theme = resolveThemeFromConfig(config);
  return {
    color: TITLEBAR_COLORS[theme].color,
    symbolColor: TITLEBAR_COLORS[theme].symbolColor,
    height: TITLEBAR_HEIGHT,
  };
};

/**
 * 更新标题栏覆盖层
 * 同时更新窗口背景色以匹配主题
 */
const updateTitleBarOverlay = () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!isMac && !isWindows) {
    mainWindow.setTitleBarOverlay(getTitleBarOverlayOptions());
  }
  // 同时更新窗口背景色以匹配主题
  const config = getStore().get<AppConfigSettings>('app_config');
  const theme = resolveThemeFromConfig(config);
  mainWindow.setBackgroundColor(theme === 'dark' ? '#0F1117' : '#F8F9FB');
};

/**
 * 应用代理偏好设置
 * 配置 Electron 会话代理和进程环境变量
 * @param useSystemProxy - 是否使用系统代理
 */
const applyProxyPreference = async (useSystemProxy: boolean): Promise<void> => {
  try {
    await session.defaultSession.setProxy({ mode: useSystemProxy ? 'system' : 'direct' });
  } catch (error) {
    console.error('[Main] Failed to apply session proxy mode:', error);
  }

  setSystemProxyEnabled(useSystemProxy);

  if (!useSystemProxy) {
    restoreOriginalProxyEnv();
    console.log('[Main] System proxy disabled (direct mode).');
    return;
  }

  const proxyUrl = await resolveSystemProxyUrl('https://openrouter.ai');
  applySystemProxyEnv(proxyUrl);

  if (proxyUrl) {
    console.log('[Main] System proxy enabled for process env:', proxyUrl);
  } else {
    console.warn('[Main] System proxy mode enabled, but no proxy endpoint was resolved (DIRECT).');
  }
};

/**
 * 发送窗口状态变化事件到渲染进程
 */
const emitWindowState = () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send('window:state-changed', {
    isMaximized: mainWindow.isMaximized(),
    isFullscreen: mainWindow.isFullScreen(),
    isFocused: mainWindow.isFocused(),
  });
};

/**
 * 显示系统菜单（Windows 专用）
 * 在标题栏右键时显示窗口控制菜单
 * @param position - 菜单弹出位置（可选）
 */
const showSystemMenu = (position?: { x?: number; y?: number }) => {
  if (!isWindows) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const targetWindow = mainWindow;
  const isMaximized = targetWindow.isMaximized();
  const menu = Menu.buildFromTemplate([
    { label: 'Restore', enabled: isMaximized, click: () => targetWindow.restore() },
    { role: 'minimize' },
    { label: 'Maximize', enabled: !isMaximized, click: () => targetWindow.maximize() },
    { type: 'separator' },
    { role: 'close' },
  ]);

  menu.popup({
    window: targetWindow,
    x: Math.max(0, Math.round(position?.x ?? 0)),
    y: Math.max(0, Math.round(position?.y ?? 0)),
  });
};

/**
 * 调度窗口重载
 * 防止频繁重载（最小间隔 5 秒）
 * @param reason - 重载原因
 * @param webContents - 要重载的网页内容（可选，默认使用主窗口）
 */
const scheduleReload = (reason: string, webContents?: WebContents) => {
  const target = webContents ?? mainWindow?.webContents;
  if (!target || target.isDestroyed()) {
    return;
  }
  const now = Date.now();
  if (now - lastReloadAt < MIN_RELOAD_INTERVAL_MS) {
    console.warn(`Skipping reload (${reason}); last reload was ${now - lastReloadAt}ms ago.`);
    return;
  }
  lastReloadAt = now;
  console.warn(`Reloading window due to ${reason}`);
  target.reloadIgnoringCache();
};

// ==================== 应用单例和自定义协议 ====================

// 确保应用程序只有一个实例
console.log('[Main] Starting application...');
const gotTheLock = app.requestSingleInstanceLock();
console.log(`[Main] Got single instance lock: ${gotTheLock}`);

if (!gotTheLock) {
  console.log('[Main] Another instance is running, exiting...');
  app.quit();
} else {
  console.log('[Main] Registering protocol client...');
  // 注册自定义协议用于 OAuth 回调
  app.setAsDefaultProtocolClient('WaoClawAI');

  // 在渲染进程就绪前接收的深度链接授权码缓冲
  let pendingAuthCode: string | null = null;

  // ==================== WebSocket 客户端管理 ====================

  /** WebSocket 事件负载类型 */
  type WsEventPayload =
    | { type: 'open'; url: string }
    | { type: 'close'; code?: number; reason?: string }
    | { type: 'error'; error: string }
    | { type: 'message'; data: unknown };

  /** WebSocket 状态负载类型 */
  type WsStatePayload = {
    connectedNo: string | null;
  };

  /** WebSocket 客户端接口定义 */
  type WsClientLike = {
    readyState: number;
    on: (event: 'open' | 'message' | 'error' | 'close', listener: (...args: unknown[]) => void) => void;
    once: (event: 'error' | 'close', listener: (...args: unknown[]) => void) => void;
    send: (data: string) => void;
    close: () => void;
  };

  const WebSocketCtor = require('ws') as {
    new (url: string, options?: { headers?: Record<string, string> }): WsClientLike;
    OPEN: number;
    CLOSED: number;
  };

  /** WebSocket 命令常量 */
  const WsNodeCommand = {
    Ping: 'ping',
    ClawChat: 'claw_chat',
    ClawResult: 'claw_result',
    ImMessage: 'im_message',
    ImPermissionResponse: 'im_permission_response',
    GetImChatLists: 'get_im_chat_lists',
    GetImItemContent: 'get_im_item_content',
    GetImItemContentResult: 'get_im_item_content_result',
    ImChatEdit: 'im_chat_edit',
    ImChatDelete: 'im_chat_delete',
    CheckClientOnline: 'check_client_online',
    CheckClientOnlineResult: 'check_client_online_result',
    ImScheduledList: 'im_scheduled_list',
    ImScheduledDelete: 'im_scheduled_delete',
  } as const;

  /** 默认 Agent ID */
  const WS_DEFAULT_AGENT_ID = 'main';

  /** WebSocket 客户端实例 */
  let wsClient: WsClientLike | null = null;
  /** WebSocket Ping 定时器 */
  let wsPingInterval: NodeJS.Timeout | null = null;
  /** 已连接设备编号 */
  let wsConnectedNo: string | null = null;
  /** WebSocket 重连尝试次数 */
  let wsReconnectAttempt = 0;
  /** WebSocket 重连定时器 */
  let wsReconnectTimer: NodeJS.Timeout | null = null;
  /** WebSocket 重连延迟数组（毫秒） */
  const WS_RECONNECT_DELAYS = [10000, 30000, 60000, 120000];

  /** WsChannelHandler 实例 */
  let wsChannelHandler: WsChannelHandler | null = null;

  /** WebSocket Store 键常量 */
  const WsStoreKey = {
    ConnectedGroup: 'wao_connected_group',
    AccessKey: 'wao_access_key',
  } as const;

  /**
   * 发送 WebSocket 事件到渲染进程
   * @param payload - 事件负载
   */
  const emitWsEvent = (payload: WsEventPayload) => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
    mainWindow.webContents.send('ws:event', payload);
  };

  /**
   * 发送 WebSocket 状态到渲染进程
   */
  const emitWsState = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
    const payload: WsStatePayload = { connectedNo: wsConnectedNo };
    mainWindow.webContents.send('ws:state', payload);
  };

  /**
   * 设置已连接设备编号并触发状态更新
   * @param nextNo - 设备编号
   */
  const setWsConnectedNo = (nextNo: string | null) => {
    const normalized = typeof nextNo === 'string' && nextNo.trim().length > 0 ? nextNo.trim() : null;
    if (wsConnectedNo === normalized) return;
    wsConnectedNo = normalized;
    emitWsState();
  };

  /**
   * 停止 WebSocket Ping 定时器
   */
  const stopWsPing = () => {
    if (!wsPingInterval) return;
    clearInterval(wsPingInterval);
    wsPingInterval = null;
  };

  /**
   * 关闭 WebSocket 客户端并等待关闭完成
   * @param timeoutMs - 超时时间（毫秒）
   */
  const closeWsClientAndWait = async (timeoutMs = 2000) => {
    stopWsPing();
    const currentClient = wsClient;
    wsClient = null;
    setWsConnectedNo(null);
    if (!currentClient || currentClient.readyState === WebSocketCtor.CLOSED) return;

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };

      const timer = setTimeout(() => {
        console.warn('[MainWs] timeout while waiting websocket close, continue anyway');
        finish();
      }, timeoutMs);

      const onDone = () => {
        clearTimeout(timer);
        finish();
      };

      try {
        currentClient.once('close', onDone);
        currentClient.once('error', onDone);
      } catch {
        clearTimeout(timer);
        finish();
        return;
      }

      try {
        currentClient.close();
      } catch {
        clearTimeout(timer);
        finish();
      }
    });
  };

  /**
   * 规范化 Node WebSocket URL
   * 移除尾部斜杠，确保以 /ws 结尾
   * @param rawUrl - 原始 URL
   * @returns 规范化后的 WebSocket URL
   */
  const normalizeNodeWsUrl = (rawUrl: string): string => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    const withoutTrailingSlash = trimmed.replace(/\/+$/, '');
    return withoutTrailingSlash.endsWith('/ws') ? withoutTrailingSlash : `${withoutTrailingSlash}/ws`;
  };

  /**
   * 规范化持久化 WebSocket 服务器 URL
   * 移除 /ws 后缀用于存储
   * @param rawUrl - 原始 URL
   * @returns 规范化后的服务器 URL
   */
  const normalizePersistedWsServer = (rawUrl: string): string => {
    const normalized = normalizeNodeWsUrl(rawUrl);
    return normalized.endsWith('/ws') ? normalized.slice(0, -3) : normalized;
  };

  /**
   * 持久化 WebSocket 连接信息到 Store
   * @param connectedNo - 设备编号
   * @param rawUrl - WebSocket 服务器 URL
   * @param accessKey - 访问密钥
   */
  const persistWsConnectionInfo = (connectedNo: string, rawUrl: string, accessKey: string) => {
    const normalizedNo = typeof connectedNo === 'string' ? connectedNo.trim() : '';
    const normalizedWsServer = normalizePersistedWsServer(rawUrl);
    const normalizedAccessKey = typeof accessKey === 'string' ? accessKey.trim() : '';
    if (!normalizedNo || !normalizedWsServer || !normalizedAccessKey) return;
    getStore().set(WsStoreKey.ConnectedGroup, {
      no: normalizedNo,
      ws_server: normalizedWsServer,
    });
    getStore().set(WsStoreKey.AccessKey, normalizedAccessKey);
  };

  /**
   * 清除持久化的 WebSocket 连接信息
   */
  const clearPersistedWsConnectionInfo = () => {
    getStore().delete(WsStoreKey.ConnectedGroup);
    getStore().delete(WsStoreKey.AccessKey);
  };

  /**
   * 发送 Claw 结果到 WebSocket 客户端
   * @param requestId - 请求 ID
   * @param message - 结果消息
   * @returns 是否发送成功
   */
  const sendClawResultToWs = (requestId: string, message: string): boolean => {
    const rid = typeof requestId === 'string' ? requestId.trim() : '';
    if (!rid) return false;
    if (!wsClient || wsClient.readyState !== WebSocketCtor.OPEN) {
      console.warn('[MainWs] skipped claw_result send because websocket is not connected');
      return false;
    }
    const payload = {
      request_id: rid,
      cmd: WsNodeCommand.ClawResult,
      params: { msg: String(message ?? '') },
    };
    try {
      wsClient.send(JSON.stringify(payload));
      return true;
    } catch (error) {
      console.error('[MainWs] failed to send claw_result:', error);
      return false;
    }
  };

  /**
   * 处理检查客户端在线状态请求
   */
  const handleCheckClientOnline = (payload: Record<string, unknown>): boolean => {
    const params = payload.params && typeof payload.params === 'object'
      ? payload.params as Record<string, unknown>
      : null;
    
    const accessKey = params?.access_key as string | undefined;
    const requestId = typeof payload.request_id === 'string' ? payload.request_id.trim() : '';

    if (!requestId) {
      console.warn('[MainWs] check_client_online: missing request_id');
      return false;
    }

    // 检查客户端是否在线（通过检查 WebSocket 连接状态和访问密钥）
    const isOnline = wsClient?.readyState === WebSocketCtor.OPEN && wsConnectedNo !== null;
    
    // 获取当前的访问密钥
    const currentAccessKey = getStore().get<string>(WsStoreKey.AccessKey) || '';
    
    // 验证访问密钥是否匹配（如果提供了的话）
    const isKeyMatch = !accessKey || accessKey === currentAccessKey;
    
    const online = isOnline && isKeyMatch;

    console.log(`[MainWs] check_client_online: access_key=${accessKey}, online=${online}, wsConnected=${isOnline}, keyMatch=${isKeyMatch}`);

    // 发送响应
    if (wsChannelHandler) {
      wsChannelHandler.sendToWs({
        request_id: requestId,
        cmd: WsNodeCommand.CheckClientOnlineResult,
        params: {
          access_key: currentAccessKey,
          online: online,
          type: 'claw',
        },
        status: 200,
      });
    }
    
    return true;
  };

  sendToWsCallback = (message: string): boolean => {
    const requestId = `im_reply_${Date.now()}`;
    
    // 解析消息，提取 summary、error 和 sessionId 字段（定时任务返回的是 JSON 字符串）
    let replyText = String(message ?? '');
    let sessionId: string | undefined;
    try {
      const parsed = JSON.parse(message);
      if (parsed.summary) {
        replyText = parsed.summary;
      } else if (parsed.error) {
        replyText = `定时任务执行失败：${parsed.error}`;
      }
      if (parsed.sessionId) {
        sessionId = parsed.sessionId;
      }
    } catch {
      // 不是 JSON，直接使用原文本
    }
    
    const params: Record<string, unknown> = { reply: replyText };
    if (sessionId) {
      params.sessionid = sessionId;
    }
    
    console.log('[MainWs] sending im_scheduled_task payload to websocket:', {
      request_id: requestId,
      cmd: 'im_scheduled_task',
      params,
    });
    
    if (!wsClient || wsClient.readyState !== WebSocketCtor.OPEN) {
      console.warn('[MainWs] skipped im_scheduled_task send because websocket is not connected');
      return false;
    }
    
    const payload = {
      request_id: requestId,
      cmd: 'im_scheduled_task',
      params,
    };
    
    try {
      wsClient.send(JSON.stringify(payload));
      return true;
    } catch (error) {
     
      return false;
    }
  };

  /**
   * 发送 WsChannel 消息到 WebSocket
   * @param message - WsChannel 出站消息
   * @returns 是否发送成功
   */
  const sendWsChannelMessage = (message: WsChannelOutboundMessage): boolean => {
    if (!wsClient || wsClient.readyState !== WebSocketCtor.OPEN) {
      console.warn('[MainWs] skipped ws_channel send because websocket is not connected');
      return false;
    }
    try {
      wsClient.send(JSON.stringify(message));
      return true;
    } catch (error) {
      console.error('[MainWs] failed to send ws_channel message:', error);
      return false;
    }
  };

  /**
   * 初始化 WsChannelHandler
   */
  const initWsChannelHandler = () => {
    if (wsChannelHandler) return;

    const coworkStoreInstance = getCoworkStore();
    const runtime = getCoworkEngineRouter();
    const imManager = getIMGatewayManager();
    const imStore = imManager.getIMStore();

    if (!imStore) {
      console.warn('[MainWs] IMStore not available, skipping WsChannelHandler initialization');
      return;
    }

    wsChannelHandler = new WsChannelHandler({
      coworkRuntime: runtime as any,
      coworkStore: coworkStoreInstance,
      imStore,
      getSkillsPrompt: async () => {
        return getSkillManager().buildAutoRoutingPrompt();
      },
      detectScheduledTaskRequest: (() => {
        const imManagerInstance = getIMGatewayManager();
        const llmConfigProvider = async () => {
          type LlmProviderConfig = {
            enabled?: boolean;
            apiKey?: string;
            baseUrl?: string;
            models?: Array<{ id: string }>;
          };
          type LlmAppConfig = {
            providers?: Record<string, LlmProviderConfig>;
          };
          const appConfig = (getStore().get('llm') || {}) as unknown as LlmAppConfig;
          const providers = appConfig.providers || {};
          for (const [key, config] of Object.entries(providers)) {
            if (config.enabled && config.apiKey && config.baseUrl) {
              return {
                apiKey: config.apiKey,
                baseUrl: config.baseUrl,
                model: config.models?.[0]?.id,
                provider: key,
              };
            }
          }
          return null;
        };
        return createIMScheduledTaskRequestDetector({
          getLLMConfig: llmConfigProvider,
        });
      })(),
      createScheduledTask: async ({ sessionId, message, request }) => {
        const channelName = 'ws-channel';
        const deliveryTo = message.conversationId;
        
        const task = await getCronJobService().addJob({
          name: request.taskName,
          description: '',
          enabled: true,
          schedule: {
            kind: 'at',
            at: request.scheduleAt,
          },
          sessionTarget: 'main',
          wakeMode: 'now',
          payload: { kind: 'systemEvent', text: request.payloadText },
          delivery: {
            mode: 'announce',
            channel: channelName,
            to: deliveryTo,
          },
          agentId: DEFAULT_MANAGED_AGENT_ID,
          sessionKey: buildManagedSessionKey(sessionId, DEFAULT_MANAGED_AGENT_ID),
        });
        
        return {
          id: task.id,
          name: task.name,
          agentId: task.agentId,
          sessionKey: task.sessionKey,
          payloadText: task.payload.kind === 'systemEvent'
            ? task.payload.text
            : task.payload.kind === 'agentTurn'
              ? task.payload.message
              : '',
          scheduleAt: task.schedule.kind === 'at' ? task.schedule.at : request.scheduleAt,
        };
      },
      sendToWs: sendWsChannelMessage,
    });

    console.log('[MainWs] WsChannelHandler initialized');
  };

  /**
   * 处理 WsChannel 用户消息
   */
  const handleWsChannelUserMessage = async (payload: WsChannelUserMessage): Promise<boolean> => {
    if (!wsChannelHandler) {
      initWsChannelHandler();
    }
    if (!wsChannelHandler) {
      console.warn('[MainWs] WsChannelHandler not available');
      return false;
    }

    try {
      await wsChannelHandler.processMessage(payload);
      return true;
    } catch (error) {
      console.error('[MainWs] failed to handle ws_channel user message:', error);
      return false;
    }
  };

  /**
   * 处理 WsChannel 权限响应
   */
  const handleWsChannelPermissionResponse = (payload: WsChannelPermissionResponse): boolean => {
    if (!wsChannelHandler) {
      console.warn('[MainWs] WsChannelHandler not available');
      return false;
    }

    try {
      wsChannelHandler.handlePermissionResponse(payload);
      return true;
    } catch (error) {
      console.error('[MainWs] failed to handle ws_channel permission response:', error);
      return false;
    }
  };

  /**
   * 处理获取聊天列表请求
   */
  const handleGetImChatLists = (payload: Record<string, unknown>): boolean => {
    if (!wsChannelHandler) {
      initWsChannelHandler();
    }
    if (!wsChannelHandler) {
      console.warn('[MainWs] WsChannelHandler not available');
      return false;
    }

    const requestId = typeof payload.request_id === 'string' ? payload.request_id.trim() : '';
    if (!requestId) {
      console.warn('[MainWs] get_im_chat_lists: missing request_id');
      return false;
    }

    try {
      wsChannelHandler.handleGetChatList(requestId);
      return true;
    } catch (error) {
      console.error('[MainWs] failed to handle get_im_chat_lists:', error);
      return false;
    }
  };

  /**
   * 处理获取会话内容请求
   */
  const handleGetImItemContent = (payload: Record<string, unknown>): boolean => {
    if (!wsChannelHandler) {
      initWsChannelHandler();
    }
    if (!wsChannelHandler) {
      console.warn('[MainWs] WsChannelHandler not available');
      return false;
    }

    const requestId = typeof payload.request_id === 'string' ? payload.request_id.trim() : '';
    if (!requestId) {
      console.warn('[MainWs] get_im_item_content: missing request_id');
      return false;
    }

    try {
      wsChannelHandler.handleGetItemContent(requestId, payload as unknown as WsChannelGetItemContent);
      return true;
    } catch (error) {
      console.error('[MainWs] failed to handle get_im_item_content:', error);
      return false;
    }
  };

  /**
   * 处理修改会话请求 - 参考桌面端 handleRenameSave 的逻辑
   */
  const handleImChatEdit = (payload: WsChannelChatEdit): boolean => {
    const { sessionId, title } = payload.params;

    if (!sessionId) {
      console.warn('[MainWs] im_chat_edit: missing sessionId');
      return false;
    }

    const normalizedTitle = title?.trim();
    if (!normalizedTitle) {
      console.warn('[MainWs] im_chat_edit: title is empty');
      return false;
    }

    try {
      // 参考桌面端 IPC handler 的逻辑：直接更新数据库
      getCoworkStore().updateSession(sessionId, { title: normalizedTitle });

      // 通知桌面端刷新会话列表
      const windows = BrowserWindow.getAllWindows();
      windows.forEach(win => {
        if (!win.isDestroyed()) {
          win.webContents.send('cowork:sessions:changed');
        }
      });

      // 通知 WebSocket 客户端修改成功
      if (wsChannelHandler) {
        wsChannelHandler.sendToWs({
          request_id: payload.request_id,
          cmd: 'im_chat_edit_result',
          params: {
            sessionId,
            success: true,
            message: '修改成功',
          },
        });
      }
      return true;
    } catch (error) {
      console.error('[MainWs] failed to handle im_chat_edit:', error);
      if (wsChannelHandler) {
        wsChannelHandler.sendToWs({
          request_id: payload.request_id,
          cmd: 'im_chat_edit_result',
          params: {
            sessionId,
            success: false,
            message: error instanceof Error ? error.message : '修改失败',
          },
        });
      }
      return false;
    }
  };

  /**
   * 处理删除会话请求
   */
  const handleImChatDelete = (payload: WsChannelChatDelete): boolean => {
    const { sessionId } = payload.params;

    if (!sessionId) {
      console.warn('[MainWs] im_chat_delete: missing sessionId');
      return false;
    }

    try {
      // 删除数据库中的会话
      getCoworkStore().deleteSession(sessionId);

      // 通知桌面端刷新会话列表
      const windows = BrowserWindow.getAllWindows();
      windows.forEach(win => {
        if (!win.isDestroyed()) {
          win.webContents.send('cowork:sessions:changed');
        }
      });

      // 通知 WebSocket 客户端删除成功
      if (wsChannelHandler) {
        wsChannelHandler.sendToWs({
          request_id: payload.request_id,
          cmd: 'im_chat_delete_result',
          params: {
            sessionId,
            success: true,
            message: '删除成功',
          },
        });
      }
      return true;
    } catch (error) {
      console.error('[MainWs] failed to handle im_chat_delete:', error);
      if (wsChannelHandler) {
        wsChannelHandler.sendToWs({
          request_id: payload.request_id,
          cmd: 'im_chat_delete_result',
          params: {
            sessionId,
            success: false,
            message: error instanceof Error ? error.message : '删除失败',
          },
        });
      }
      return false;
    }
  };

  /**
   * 处理获取定时任务列表请求
   */
  const handleImScheduledList = (payload: Record<string, unknown>): boolean => {
    console.log('[MainWs] handleImScheduledList called, payload:', JSON.stringify(payload));
    if (!wsChannelHandler) {
      initWsChannelHandler();
    }
    if (!wsChannelHandler) {
      console.warn('[MainWs] WsChannelHandler not available');
      return false;
    }

    const requestId = typeof payload.request_id === 'string' ? payload.request_id.trim() : '';
    if (!requestId) {
      console.warn('[MainWs] im_scheduled_list: missing request_id');
      return false;
    }

    console.log('[MainWs] im_scheduled_list: request_id=', requestId);
    try {
      getCronJobService().listJobs().then((tasks) => {
        console.log('[MainWs] im_scheduled_list: got', tasks.length, 'tasks');
        const taskList = tasks.map((task) => ({
          id: task.id,
          name: task.name,
          enabled: task.enabled,
          scheduleAt: task.schedule.kind === 'at' ? task.schedule.at : undefined,
          schedule: task.schedule.kind === 'cron' ? task.schedule.expr : task.schedule.kind === 'every' ? `${task.schedule.everyMs}ms` : undefined,
          createdAt: task.createdAt,
        }));

        const responseMessage: {
          request_id: string;
          cmd: 'im_scheduled_result';
          params: {
            success: boolean;
            tasks: Array<{
              id: string;
              name: string;
              enabled: boolean;
              scheduleAt?: string;
              schedule?: string;
              createdAt?: string;
            }>;
          };
        } = {
          request_id: requestId,
          cmd: 'im_scheduled_result',
          params: {
            success: true,
            tasks: taskList,
          },
        };
        console.log('[MainWs] Sending to client:', JSON.stringify(responseMessage, null, 2));
        wsChannelHandler!.sendToWs(responseMessage);
        console.log('[MainWs] im_scheduled_result sent');
      }).catch((error) => {
        console.error('[MainWs] failed to list scheduled tasks:', error);
        const errorMessage: {
          request_id: string;
          cmd: 'im_scheduled_result';
          params: {
            success: boolean;
            message: string;
          };
        } = {
          request_id: requestId,
          cmd: 'im_scheduled_result',
          params: {
            success: false,
            message: error instanceof Error ? error.message : 'Failed to list tasks',
          },
        };
        console.log('[MainWs] Sending error to client:', JSON.stringify(errorMessage, null, 2));
        wsChannelHandler!.sendToWs(errorMessage);
      });
      return true;
    } catch (error) {
      console.error('[MainWs] failed to handle im_scheduled_list:', error);
      return false;
    }
  };

  /**
   * 处理删除定时任务请求
   */
  const handleImScheduledDelete = (payload: Record<string, unknown>): boolean => {
    if (!wsChannelHandler) {
      initWsChannelHandler();
    }
    if (!wsChannelHandler) {
      console.warn('[MainWs] WsChannelHandler not available');
      return false;
    }

    const requestId = typeof payload.request_id === 'string' ? payload.request_id.trim() : '';
    if (!requestId) {
      console.warn('[MainWs] im_scheduled_delete: missing request_id');
      return false;
    }

    const params = payload.params && typeof payload.params === 'object' ? payload.params as Record<string, unknown> : null;
    const taskId = params && typeof params.taskId === 'string' ? params.taskId.trim() : '';
    if (!taskId) {
      console.warn('[MainWs] im_scheduled_delete: missing taskId');
      wsChannelHandler.sendToWs({
        request_id: requestId,
        cmd: 'im_scheduled_delete_result',
        params: {
          success: false,
          taskId: '',
          message: 'Missing taskId',
        },
      });
      return false;
    }

    try {
      getCronJobService().removeJob(taskId).then(() => {
        wsChannelHandler!.sendToWs({
          request_id: requestId,
          cmd: 'im_scheduled_delete_result',
          params: {
            success: true,
            taskId,
            message: '删除成功',
          },
        });
      }).catch((error) => {
        console.error('[MainWs] failed to delete scheduled task:', error);
        wsChannelHandler!.sendToWs({
          request_id: requestId,
          cmd: 'im_scheduled_delete_result',
          params: {
            success: false,
            taskId,
            message: error instanceof Error ? error.message : 'Failed to delete task',
          },
        });
      });
      return true;
    } catch (error) {
      console.error('[MainWs] failed to handle im_scheduled_delete:', error);
      wsChannelHandler.sendToWs({
        request_id: requestId,
        cmd: 'im_scheduled_delete_result',
        params: {
          success: false,
          taskId,
          message: error instanceof Error ? error.message : '删除失败',
        },
      });
      return false;
    }
  };

  // 将 WebSocket 的 "claw_chat" 请求转换成普通 cowork 会话。
  // 这样远端/移动端入口就能与桌面端保持一致的执行模型，
  // 包括会话持久化、引擎就绪检查以及结果回复流程。
  const resolveLatestAssistantMessage = (sessionId: string): string => {
    const session = getCoworkStore().getSession(sessionId);
    if (!session || !Array.isArray(session.messages) || session.messages.length === 0) {
      return '';
    }
    for (let index = session.messages.length - 1; index >= 0; index -= 1) {
      const message = session.messages[index];
      if (message.type !== 'assistant') continue;
      if (typeof message.content !== 'string') continue;
      const normalized = message.content.trim();
      if (normalized) return normalized;
    }
    return '';
  };

  const handleClawChatCommand = async (payload: Record<string, unknown>): Promise<boolean> => {
    if (payload.cmd !== WsNodeCommand.ClawChat) {
      return false;
    }

    const requestId = typeof payload.request_id === 'string' ? payload.request_id.trim() : '';
    const params = payload.params && typeof payload.params === 'object'
      ? payload.params as Record<string, unknown>
      : null;
    const promptRaw = params && typeof params.message !== 'undefined' ? params.message : '';
    const prompt = typeof promptRaw === 'string' ? promptRaw.trim() : String(promptRaw ?? '').trim();

    if (!requestId) {
      console.warn('[MainWs] skipped claw_chat message because request_id is missing');
      return true;
    }
    if (!prompt) {
      sendClawResultToWs(requestId, '消息为空');
      return true;
    }

    try {
      const activeEngine = resolveCoworkAgentEngine();
      if (activeEngine === 'openclaw') {
        const engineStatus = await ensureOpenClawRunningForCowork();
        if (engineStatus.phase !== 'running') {
          const reason = engineStatus.message?.trim() || 'OpenClaw 引擎未就绪';
          sendClawResultToWs(requestId, reason);
          return true;
        }
      }

      const coworkStoreInstance = getCoworkStore();
      const runtime = getCoworkEngineRouter();
      const existingSessionSummary = coworkStoreInstance.listSessions(WS_DEFAULT_AGENT_ID)[0];
      let sessionId = existingSessionSummary?.id ?? '';
      let createdSession = false;
      let workspaceRootForNewSession = '';

      if (!sessionId) {
        const config = coworkStoreInstance.getConfig();
        const selectedWorkspaceRoot = (config.workingDirectory || '').trim();
        if (!selectedWorkspaceRoot) {
          sendClawResultToWs(requestId, '请先选择任务文件夹');
          return true;
        }
        workspaceRootForNewSession = selectedWorkspaceRoot;
        const taskWorkingDirectory = resolveTaskWorkingDirectory(selectedWorkspaceRoot);
        const title = prompt.split('\n')[0].slice(0, 50) || 'New Session';
        const session = coworkStoreInstance.createSession(
          title,
          taskWorkingDirectory,
          mergeCoworkSystemPrompt(activeEngine, config.systemPrompt) || '',
          config.executionMode || 'local',
          [],
          WS_DEFAULT_AGENT_ID,
        );
        sessionId = session.id;
        createdSession = true;
      }

      if (runtime.isSessionActive(sessionId)) {
        sendClawResultToWs(requestId, '上一次对话未结束，暂不可再次发送');
        return true;
      }

      coworkStoreInstance.updateSession(sessionId, { status: 'running' });
      if (createdSession) {
        coworkStoreInstance.addMessage(sessionId, {
          type: 'user',
          content: prompt,
        });
      }

      let latestAssistantMessage = '';
      let latestAssistantMessageId = '';
      let settled = false;
      const finalize = (message: string) => {
        if (settled) return;
        settled = true;
        runtime.off('message', onMessage);
        runtime.off('messageUpdate', onMessageUpdate);
        runtime.off('complete', onComplete);
        runtime.off('error', onError);
        sendClawResultToWs(requestId, message.trim() || '(无输出)');
      };
      const onMessage = (incomingSessionId: string, message: unknown) => {
        if (incomingSessionId !== sessionId) return;
        if (!message || typeof message !== 'object') return;
        const messageRecord = message as { id?: unknown; type?: unknown; content?: unknown };
        if (messageRecord.type !== 'assistant') return;
        if (typeof messageRecord.id === 'string' && messageRecord.id.trim()) {
          latestAssistantMessageId = messageRecord.id.trim();
        }
        if (typeof messageRecord.content !== 'string') return;
        const normalized = messageRecord.content.trim();
        if (normalized) {
          latestAssistantMessage = normalized;
        }
      };
      const onMessageUpdate = (incomingSessionId: string, messageId: string, content: string) => {
        if (incomingSessionId !== sessionId) return;
        const normalizedMessageId = typeof messageId === 'string' ? messageId.trim() : '';
        if (latestAssistantMessageId && normalizedMessageId && normalizedMessageId !== latestAssistantMessageId) {
          return;
        }
        const normalized = typeof content === 'string' ? content.trim() : '';
        if (normalized) {
          latestAssistantMessage = normalized;
        }
      };
      const onComplete = (incomingSessionId: string) => {
        if (incomingSessionId !== sessionId) return;
        const resolvedMessage = latestAssistantMessage || resolveLatestAssistantMessage(sessionId);
        finalize(resolvedMessage);
      };
      const onError = (incomingSessionId: string, error: string) => {
        if (incomingSessionId !== sessionId) return;
        finalize((error || '').trim() || '执行失败');
      };

      runtime.on('message', onMessage);
      runtime.on('messageUpdate', onMessageUpdate);
      runtime.on('complete', onComplete);
      runtime.on('error', onError);

      if (createdSession) {
        const config = coworkStoreInstance.getConfig();
        await runtime.startSession(sessionId, prompt, {
          skipInitialUserMessage: true,
          systemPrompt: mergeCoworkSystemPrompt(activeEngine, config.systemPrompt),
          workspaceRoot: workspaceRootForNewSession,
          confirmationMode: 'text',
          agentId: WS_DEFAULT_AGENT_ID,
        });
      } else {
        const existingSession = coworkStoreInstance.getSession(sessionId);
        await runtime.continueSession(sessionId, prompt, {
          systemPrompt: mergeCoworkSystemPrompt(activeEngine, existingSession?.systemPrompt),
        });
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      sendClawResultToWs(requestId, (errorMessage || '执行失败').trim() || '执行失败');
    }

    return true;
  };

  /**
   * Parse a WaoClawAI:// deep link and send (or buffer) the auth code.
   */
  const handleDeepLink = (url: string) => {
    try {
      const parsed = new URL(url);
      if (parsed.hostname === 'auth' && parsed.pathname === '/callback') {
        const code = parsed.searchParams.get('code');
        if (code) {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('auth:callback', { code });
          } else {
            pendingAuthCode = code;
          }
        }
      }
    } catch (e) {
      console.error('[Main] Failed to parse deep link:', e);
    }
  };

  // Allow renderer to retrieve a buffered auth code on init
  ipcMain.handle('auth:getPendingCallback', () => {
    const code = pendingAuthCode;
    pendingAuthCode = null;
    return code;
  });

  // macOS: handle open-url event for deep links
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleDeepLink(url);
  });

  app.on('second-instance', (_event, commandLine, workingDirectory) => {
    console.debug('[Main] second-instance event', { commandLine, workingDirectory });

    // Check for deep link in command line args (Windows/Linux)
    const deepLink = commandLine.find(arg => arg.startsWith('WaoClawAI://'));
    if (deepLink) {
      handleDeepLink(deepLink);
    }

    // Focus main window
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      if (!mainWindow.isFocused()) mainWindow.focus();
    }
  });

  const connectMainWs = async (args?: { url?: string; accessKey?: string; status?: string; no?: string }) => {
    const requestConnectedNo = typeof args?.no === 'string' ? args.no.trim() : '';
    const isSameActiveConnection =
      !!requestConnectedNo &&
      wsConnectedNo === requestConnectedNo &&
      !!wsClient &&
      wsClient.readyState === WebSocketCtor.OPEN;
    if (isSameActiveConnection) {
      console.log(`[MainWs] skipped connect because current connection is already active for group=${requestConnectedNo}`);
      return true;
    }

    if (wsReconnectTimer) {
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = null;
    }
    wsReconnectAttempt = 0;

    const hasActiveWsClient = !!wsClient && wsClient.readyState !== WebSocketCtor.CLOSED;
    if (hasActiveWsClient) {
      console.log('[MainWs] existing websocket detected, disconnecting it before switching target');
    }
    await closeWsClientAndWait();

    return new Promise<boolean>((resolve) => {
      const rawUrl = typeof args?.url === 'string' ? args.url.trim() : '';
      const url = rawUrl ? normalizeNodeWsUrl(rawUrl) : '';
      const accessKey = typeof args?.accessKey === 'string' ? args.accessKey.trim() : '';
      const status = typeof args?.status === 'string' && args.status.trim().length > 0 ? args.status.trim() : 'idle';
      const connectedNo = typeof args?.no === 'string' ? args.no.trim() : '';

      if (!url) {
        console.warn('[MainWs] skipped connect because url is empty');
        resolve(false);
        return;
      }
      if (!accessKey) {
        console.warn('[MainWs] skipped connect because accessKey is empty');
        resolve(false);
        return;
      }

      const baseCandidates: string[] = [url];
      if (url.endsWith('/ws')) {
        baseCandidates.push(url.slice(0, -3));
      } else {
        baseCandidates.push(`${url}/ws`);
      }

      const candidateUrls: string[] = [];
      const pushUnique = (nextUrl: string) => {
        if (!nextUrl || candidateUrls.includes(nextUrl)) return;
        candidateUrls.push(nextUrl);
      };
      for (const candidate of baseCandidates) {
        if (candidate.startsWith('ws://')) {
          pushUnique(`wss://${candidate.slice('ws://'.length)}`);
          pushUnique(candidate);
        } else {
          pushUnique(candidate);
        }
      }

      console.log(`[MainWs] connect requested for ${url} with status=${status}, candidates=${candidateUrls.join(' -> ')}`);

      let settled = false;
      const resolveOnce = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };

      let candidateIndex = 0;

      // 按顺序尝试标准化后的 websocket 候选地址，
      // 调用方既可以传基础服务地址，也可以直接传显式的 /ws 端点。
      const connectWithUrl = (targetUrl: string, index: number) => {
        let client: WsClientLike;
        try {
          client = new WebSocketCtor(targetUrl, {
            headers: {
              AccessKey: accessKey,
              Status: status,
              ClientType: 'claw',
            },
          });
          wsClient = client;
        } catch (error) {
          console.error('[MainWs] failed to construct websocket client:', error);
          setWsConnectedNo(null);
          resolveOnce(false);
          return;
        }

        client.on('open', () => {
          if (wsClient !== client) return;
          console.log(`[MainWs] connection opened for ${targetUrl}`);
          
          // 初始化 WsChannelHandler
          try {
            initWsChannelHandler();
          } catch (error) {
            console.warn('[MainWs] failed to initialize WsChannelHandler:', error);
          }
          
          const sendPing = () => {
            if (!wsClient || wsClient !== client || wsClient.readyState !== WebSocketCtor.OPEN) return;
            try {
              wsClient.send(
                JSON.stringify({
                  request_id: `ping_${Date.now()}`,
                  cmd: WsNodeCommand.Ping,
                  params: {},
                })
              );
            } catch (error) {
              console.error('[MainWs] failed to send ping:', error);
            }
          };
          sendPing();
          wsPingInterval = setInterval(sendPing, 10_000);
          wsReconnectAttempt = 0;
          if (wsReconnectTimer) {
            clearTimeout(wsReconnectTimer);
            wsReconnectTimer = null;
          }
          setWsConnectedNo(connectedNo || null);
          persistWsConnectionInfo(connectedNo, url, accessKey);
          emitWsEvent({ type: 'open', url: targetUrl });
          resolveOnce(true);
        });

        client.on('message', (data: unknown) => {
          if (wsClient !== client) return;
          try {
            const raw = Buffer.isBuffer(data) ? data.toString() : typeof data === 'string' ? data : String(data ?? '');
            console.log(`[MainWs] receivedrr websocket message: ${raw}`);
            const parsed = JSON.parse(raw) as unknown;
            const parsedObject = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
            const messagePayload =
              parsedObject && typeof parsedObject.cmd === 'string'
                ? parsed
                : parsedObject && typeof parsedObject.data !== 'undefined'
                  ? parsedObject.data
                  : null;
            console.log(parsed);

            // 处理 WsChannel 消息
            if (parsedObject && typeof parsedObject.cmd === 'string') {
              const cmd = parsedObject.cmd;
              if (cmd === WsNodeCommand.ImMessage) {
                void handleWsChannelUserMessage(parsedObject as unknown as WsChannelUserMessage).catch((error) => {
                  console.error('[MainWs] failed to handle im_message:', error);
                });
                return;
              }
              if (cmd === WsNodeCommand.ImPermissionResponse) {
                handleWsChannelPermissionResponse(parsedObject as unknown as WsChannelPermissionResponse);
                return;
              }
              if (cmd === WsNodeCommand.GetImChatLists) {
                handleGetImChatLists(parsedObject);
                return;
              }
              if (cmd === WsNodeCommand.GetImItemContent) {
                handleGetImItemContent(parsedObject);
                return;
              }
              if (cmd === WsNodeCommand.ImChatEdit) {
                handleImChatEdit(parsedObject as unknown as WsChannelChatEdit);
                return;
              }
              if (cmd === WsNodeCommand.ImChatDelete) {
                handleImChatDelete(parsedObject as unknown as WsChannelChatDelete);
                return;
              }
              if (cmd === WsNodeCommand.CheckClientOnline) {
                handleCheckClientOnline(parsedObject);
                return;
              }
              if (cmd === WsNodeCommand.ImScheduledList) {
                handleImScheduledList(parsedObject);
                return;
              }
              if (cmd === WsNodeCommand.ImScheduledDelete) {
                handleImScheduledDelete(parsedObject);
                return;
              }
            }

            // 处理旧的 claw_chat 命令（向后兼容）
            if (parsedObject) {
              void handleClawChatCommand(parsedObject).catch((error) => {
                console.error('[MainWs] failed to handle claw_chat message:', error);
              });
            }
            if (messagePayload !== null) {
              emitWsEvent({ type: 'message', data: messagePayload });
            }
          } catch (error) {
            console.error('[MainWs] failed to parse message:', error);
          }
        });

        client.on('error', (...args: unknown[]) => {
          if (wsClient !== client) return;
          const error = args[0] instanceof Error ? args[0] : new Error(String(args[0]));
          const nextIndex = index + 1;
          if (nextIndex < candidateUrls.length) {
            const nextUrl = candidateUrls[nextIndex];
            candidateIndex = nextIndex;
            console.warn(`[MainWs] connection failed for ${targetUrl}, retrying with ${nextUrl}: ${error.message}`);
            try {
              client.close();
            } catch {
              // ignore close error
            }
            if (wsClient === client) {
              wsClient = null;
            }
            connectWithUrl(nextUrl, nextIndex);
            return;
          }

          console.error('[MainWs] connection error:', error);
          stopWsPing();
          setWsConnectedNo(null);
          emitWsEvent({ type: 'error', error: error.message });
          resolveOnce(false);
        });

        client.on('close', (...args: unknown[]) => {
          if (wsClient !== client) return;
          const [code, reason] = args as [number, Buffer];
          stopWsPing();
          wsClient = null;
          const reasonText = reason?.toString?.() || '';
          console.warn(`[MainWs] connection closed with code=${code} reason=${reasonText || 'none'}`);
          setWsConnectedNo(null);
          emitWsEvent({ type: 'close', code, reason: reasonText });

          const savedGroup = getStore().get(WsStoreKey.ConnectedGroup) as { no?: string; ws_server?: string } | undefined;
          const savedAccessKey = getStore().get<string>(WsStoreKey.AccessKey);
          console.log(savedGroup, savedAccessKey);
          if (savedGroup?.no && savedGroup?.ws_server && savedAccessKey) {
            wsReconnectAttempt++;
            const delay = WS_RECONNECT_DELAYS[Math.min(wsReconnectAttempt - 1, WS_RECONNECT_DELAYS.length - 1)];
            console.log(`[MainWs] 检测到已保存的连接信息，准备第 ${wsReconnectAttempt} 次重连，延迟 ${delay}ms`);
            wsReconnectTimer = setTimeout(() => {
              console.log(`[MainWs] 执行第 ${wsReconnectAttempt} 次重连...`);
              if (wsClient && wsClient.readyState === WebSocketCtor.OPEN) {
                console.log('[MainWs] WebSocket 已连接，取消重连');
                wsReconnectAttempt = 0;
                return;
              }
              const url = (savedGroup.ws_server || '').replace(/\/+$/, '');
              const wsUrl = url.endsWith('/ws') ? url : `${url}/ws`;
              void connectMainWs({ url: wsUrl, accessKey: savedAccessKey, status: 'idle', no: savedGroup.no || '' });
            }, delay);
          } else {
            console.log('[MainWs] store 中无保存的连接信息，不进行自动重连');
            wsReconnectAttempt = 0;
          }
        });
      };

      connectWithUrl(candidateUrls[candidateIndex], candidateIndex);
    });
  };

  // ==================== 通用 IPC 处理区 ====================

  // WebSocket 控制、store 访问和应用级工具类 handler 放在这里统一管理，
  // 因为它们都是会被多个渲染层页面共同使用的轻量主进程服务。
  ipcMain.handle('ws:connect', (_event, args?: { url?: string; accessKey?: string; status?: string; no?: string }) => {
    return connectMainWs(args);
  });

  ipcMain.handle('ws:disconnect', async () => {
    if (wsReconnectTimer) {
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = null;
    }
    wsReconnectAttempt = 0;
    await closeWsClientAndWait();
    clearPersistedWsConnectionInfo();
    console.log('[MainWs] disconnected by request');
    return true;
  });

  ipcMain.handle('ws:send', (_event, data: unknown) => {
    if (!wsClient || wsClient.readyState !== WebSocketCtor.OPEN) {
      console.warn('[MainWs] send failed because websocket is not connected');
      return false;
    }
    try {
      wsClient.send(JSON.stringify(data));
      return true;
    } catch (error) {
      console.error('[MainWs] send failed:', error);
      return false;
    }
  });

  ipcMain.handle('ws:getConnectedNo', () => wsConnectedNo);

  ipcMain.handle('store:get', (_event, key) => {
    return getStore().get(key);
  });

  ipcMain.handle('store:set', async (_event, key, value) => {
    getStore().set(key, value);
    if (key === 'app_config') {
      refreshEndpointsTestMode(getStore());
      const syncResult = await syncOpenClawConfig({
        reason: 'app-config-change',
        restartGatewayIfRunning: false,
      });
      if (!syncResult.success) {
        console.error('[OpenClaw] Failed to sync config after app_config update:', syncResult.error);
      }
    }
  });

  ipcMain.handle('store:remove', (_event, key) => {
    getStore().delete(key);
  });

  ipcMain.handle('enterprise:getConfig', async () => {
    try {
      return getStore().get('enterprise_config') ?? null;
    } catch {
      return null;
    }
  });

  // Network status change handler
  // Remove any existing listener first to avoid duplicate registrations
  ipcMain.removeAllListeners('network:status-change');
  ipcMain.on('network:status-change', (_event, status: 'online' | 'offline') => {
    console.log(`[Main] Network status changed: ${status}`);

    if (status === 'online' && imGatewayManager) {
      console.log('[Main] Network restored, reconnecting IM gateways...');
      imGatewayManager.reconnectAllDisconnected();
    }
  });

  // Log IPC handlers
  ipcMain.handle('log:getPath', () => {
    return getLogFilePath();
  });

  ipcMain.handle('log:openFolder', () => {
    const logPath = getLogFilePath();
    if (logPath) {
      shell.showItemInFolder(logPath);
    }
  });

  ipcMain.handle('log:exportZip', async (event) => {
    try {
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      if (!ownerWindow || ownerWindow.isDestroyed()) {
        return { success: false, error: 'Window is not available' };
      }

      const saveOptions = {
        title: 'Export Logs',
        defaultPath: path.join(app.getPath('downloads'), buildLogExportFileName()),
        filters: [{ name: 'Zip Archive', extensions: ['zip'] }],
      };

      const saveResult = await dialog.showSaveDialog(ownerWindow, saveOptions);

      if (saveResult.canceled || !saveResult.filePath) {
        return { success: true, canceled: true };
      }

      const outputPath = ensureZipFileName(saveResult.filePath);
      const archiveResult = await exportLogsZip({
        outputPath,
        entries: [
          ...getRecentMainLogEntries(),
          { archiveName: 'cowork.log', filePath: getCoworkLogPath() },
        ],
      });

      return {
        success: true,
        canceled: false,
        path: outputPath,
        missingEntries: archiveResult.missingEntries,
      };
    } catch (error) {
      console.error('[LogExport] export failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to export logs',
      };
    }
  });

  // Auto-launch IPC handlers
  // Use SQLite store as the source of truth for UI state, because
  // app.getLoginItemSettings() returns unreliable values on macOS and
  // requires matching args on Windows.
  ipcMain.handle('app:getAutoLaunch', () => {
    const stored = getStore().get<boolean>('auto_launch_enabled');
    // Fall back to OS API if SQLite has no record yet (e.g. upgraded from older version)
    const enabled = stored ?? getAutoLaunchEnabled();
    return { enabled };
  });

  ipcMain.handle('app:setAutoLaunch', (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') {
      return { success: false, error: 'Invalid parameter: enabled must be boolean' };
    }
    try {
      setAutoLaunchEnabled(enabled);
      getStore().set('auto_launch_enabled', enabled);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set auto-launch',
      };
    }
  });

  ipcMain.handle('app:getPreventSleep', () => {
    const enabled = getStore().get<boolean>('prevent_sleep_enabled') ?? false;
    return { enabled };
  });

  ipcMain.handle('app:setPreventSleep', (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') {
      return { success: false, error: 'Invalid parameter: enabled must be boolean' };
    }
    try {
      if (enabled) {
        if (preventSleepBlockerId === null || !powerSaveBlocker.isStarted(preventSleepBlockerId)) {
          preventSleepBlockerId = powerSaveBlocker.start('prevent-app-suspension');
        }
      } else {
        if (preventSleepBlockerId !== null && powerSaveBlocker.isStarted(preventSleepBlockerId)) {
          powerSaveBlocker.stop(preventSleepBlockerId);
          preventSleepBlockerId = null;
        }
      }
      getStore().set('prevent_sleep_enabled', enabled);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set prevent-sleep',
      };
    }
  });

  // Window control IPC handlers
  ipcMain.on('window-minimize', () => {
    mainWindow?.minimize();
  });

  ipcMain.on('window-maximize', () => {
    if (mainWindow?.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow?.maximize();
    }
  });

  ipcMain.on('window-close', () => {
    mainWindow?.close();
  });

  ipcMain.handle('window:isMaximized', () => {
    return mainWindow?.isMaximized() ?? false;
  });

  ipcMain.on('window:showSystemMenu', (_event, position: { x?: number; y?: number } | undefined) => {
    showSystemMenu(position);
  });

  ipcMain.handle('app:getVersion', () => app.getVersion());
  ipcMain.handle('app:getSystemLocale', () => app.getLocale());

  // ── Auth IPC handlers ──

  /**
   * Helper: Persist auth tokens into the kv store.
   */
  const saveAuthTokens = (accessToken: string, refreshToken: string) => {
    getStore().set('auth_tokens', { accessToken, refreshToken });
  };

  const getAuthTokens = (): { accessToken: string; refreshToken: string } | null => {
    return getStore().get<{ accessToken: string; refreshToken: string }>('auth_tokens') || null;
  };

  const clearAuthTokens = () => {
    getStore().delete('auth_tokens');
  };

  /**
   * Helper: Fetch with Bearer token, auto-refresh on 401 and retry once.
   */
  const fetchWithAuth = async (url: string, options?: RequestInit): Promise<Response> => {
    const tokens = getAuthTokens();
    if (!tokens) throw new Error('No auth tokens');

    const doFetch = (accessToken: string) =>
      net.fetch(url, {
        ...options,
        headers: { ...(options?.headers as Record<string, string>), Authorization: `Bearer ${accessToken}` },
      });

    let resp = await doFetch(tokens.accessToken);

    if (resp.status === 401 && tokens.refreshToken) {
      const serverBaseUrl = getServerApiBaseUrl();
      const refreshResp = await net.fetch(`${serverBaseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: tokens.refreshToken }),
      });
      if (refreshResp.ok) {
        const refreshBody = await refreshResp.json() as { code: number; data: { accessToken: string; refreshToken?: string } };
        if (refreshBody.code === 0 && refreshBody.data) {
          saveAuthTokens(refreshBody.data.accessToken, refreshBody.data.refreshToken || tokens.refreshToken);
          resp = await doFetch(refreshBody.data.accessToken);
        }
      }
    }

    return resp;
  };

  type WaoTunnelNodeInfo = {
    client_id: string;
    url: string;
    path?: string;
    model?: string;
    api_key?: string;
    name?: string;
    ws_server?: string;
    created_at?: string;
    last_ping_at?: string;
    status?: {
      code?: string;
      value?: string;
    };
  };

  type WaoTunnelListEnvelope = {
    code?: number;
    message?: string;
    data?: unknown;
  };

  /**
   * Normalize quota data from various server response formats into a unified shape.
   */
  const normalizeQuota = (raw: Record<string, unknown>) => {
    let creditsLimit = 0;
    let creditsUsed = 0;
    let planName = t('authPlanFree');
    let subscriptionStatus = 'free';

    if (typeof raw.freeCreditsTotal === 'number') {
      // Free user format from /api/user/quota
      creditsLimit = raw.freeCreditsTotal as number;
      creditsUsed = (raw.freeCreditsUsed as number) || 0;
      planName = (raw.planName as string) || t('authPlanFree');
      subscriptionStatus = (raw.subscriptionStatus as string) || 'free';
    } else if (typeof raw.monthlyCreditsLimit === 'number') {
      // Paid user format from /api/user/quota
      creditsLimit = raw.monthlyCreditsLimit as number;
      creditsUsed = (raw.monthlyCreditsUsed as number) || 0;
      planName = (raw.planName as string) || t('authPlanStandard');
      subscriptionStatus = (raw.subscriptionStatus as string) || 'active';
    } else if (typeof raw.dailyCreditsLimit === 'number') {
      // Legacy exchange format
      creditsLimit = raw.dailyCreditsLimit as number;
      creditsUsed = (raw.dailyCreditsUsed as number) || 0;
      planName = (raw.planName as string) || t('authPlanFree');
      subscriptionStatus = (raw.subscriptionStatus as string) || 'free';
    } else if (typeof raw.creditsLimit === 'number') {
      // Already normalized
      return raw;
    }

    return {
      planName,
      subscriptionStatus,
      creditsLimit,
      creditsUsed,
      creditsRemaining: Math.max(0, creditsLimit - creditsUsed),
    };
  };

  ipcMain.handle('auth:login', async (_event, { loginUrl }: { loginUrl?: string } = {}) => {
    try {
      const baseUrl = loginUrl || `${getServerApiBaseUrl()}/login`;
      const finalUrl = `${baseUrl}?source=electron`;
      await shell.openExternal(finalUrl);
      return { success: true };
    } catch (error) {
      console.error('[Auth] login failed:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to open login' };
    }
  });

  ipcMain.handle('auth:exchange', async (_event, { code }: { code: string }) => {
    try {
      const serverBaseUrl = getServerApiBaseUrl();
      const resp = await net.fetch(`${serverBaseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ authCode: code }),
      });
      if (!resp.ok) {
        return { success: false, error: `Exchange failed: ${resp.status}` };
      }
      const body = await resp.json() as {
        code: number;
        message?: string;
        data: {
          accessToken: string;
          refreshToken: string;
          user: Record<string, unknown>;
          quota: Record<string, unknown>;
        };
      };
      if (body.code !== 0 || !body.data) {
        return { success: false, error: body.message || 'Exchange failed' };
      }
      saveAuthTokens(body.data.accessToken, body.data.refreshToken);
      return { success: true, user: body.data.user, quota: normalizeQuota(body.data.quota) };
    } catch (error) {
      console.error('[Auth] exchange failed:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Exchange failed' };
    }
  });

  ipcMain.handle('auth:getUser', async () => {
    try {
      const tokens = getAuthTokens();
      if (!tokens) return { success: false };
      const serverBaseUrl = getServerApiBaseUrl();
      // Fetch user profile
      const profileResp = await fetchWithAuth(`${serverBaseUrl}/api/user/profile`);
      if (!profileResp.ok) return { success: false };
      const profileBody = await profileResp.json() as { code: number; data: Record<string, unknown> };
      if (profileBody.code !== 0 || !profileBody.data) return { success: false };
      // Fetch quota separately
      const quotaResp = await fetchWithAuth(`${serverBaseUrl}/api/user/quota`);
      let quota = null;
      if (quotaResp.ok) {
        const quotaBody = await quotaResp.json() as { code: number; data: Record<string, unknown> };
        if (quotaBody.code === 0 && quotaBody.data) {
          quota = normalizeQuota(quotaBody.data);
        }
      }
      return { success: true, user: profileBody.data, quota };
    } catch {
      return { success: false };
    }
  });

  ipcMain.handle('auth:getQuota', async () => {
    try {
      const tokens = getAuthTokens();
      if (!tokens) return { success: false };
      const serverBaseUrl = getServerApiBaseUrl();
      const resp = await fetchWithAuth(`${serverBaseUrl}/api/user/quota`);
      if (!resp.ok) return { success: false };
      const body = await resp.json() as { code: number; data: Record<string, unknown> };
      if (body.code !== 0 || !body.data) return { success: false };
      return { success: true, quota: normalizeQuota(body.data) };
    } catch {
      return { success: false };
    }
  });

  ipcMain.handle('auth:getProfileSummary', async () => {
    try {
      const tokens = getAuthTokens();
      if (!tokens) return { success: false };
      const serverBaseUrl = getServerApiBaseUrl();
      const resp = await fetchWithAuth(`${serverBaseUrl}/api/user/profile-summary`);
      if (!resp.ok) return { success: false };
      const body = await resp.json() as { code: number; data: Record<string, unknown> };
      if (body.code !== 0 || !body.data) return { success: false };
      return { success: true, data: body.data };
    } catch {
      return { success: false };
    }
  });

  ipcMain.handle('auth:logout', async () => {
    try {
      const tokens = getAuthTokens();
      if (tokens) {
        const serverBaseUrl = getServerApiBaseUrl();
        await net.fetch(`${serverBaseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${tokens.accessToken}` },
        }).catch(() => { /* best-effort */ });
      }
      clearAuthTokens();
      clearServerModelMetadata();
      clearPersistedWsConnectionInfo();
      return { success: true };
    } catch {
      clearAuthTokens();
      clearServerModelMetadata();
      clearPersistedWsConnectionInfo();
      return { success: true };
    }
  });

  ipcMain.handle('auth:refreshToken', async () => {
    try {
      const tokens = getAuthTokens();
      if (!tokens?.refreshToken) return { success: false };
      const serverBaseUrl = getServerApiBaseUrl();
      const resp = await net.fetch(`${serverBaseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: tokens.refreshToken }),
      });
      if (!resp.ok) return { success: false };
      const body = await resp.json() as { code: number; data: { accessToken: string; refreshToken?: string } };
      if (body.code !== 0 || !body.data) return { success: false };
      saveAuthTokens(body.data.accessToken, body.data.refreshToken || tokens.refreshToken);
      return { success: true, accessToken: body.data.accessToken };
    } catch {
      return { success: false };
    }
  });

  ipcMain.handle('auth:getAccessToken', async () => {
    const tokens = getAuthTokens();
    return tokens?.accessToken || null;
  });

  // 登录后的云端能力会用到的 tunnel 与模型元数据接口。
  ipcMain.handle('wao:getTunnelList', async (_event, options?: { token?: string | null }) => {
    try {
      const serverBaseUrl = getServerApiBaseUrl();
      const explicitToken = typeof options?.token === 'string' ? options.token.trim() : '';

      const response = explicitToken
        ? await net.fetch(`${serverBaseUrl}/api/tunnel/list`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${explicitToken}`,
            },
            body: JSON.stringify({}),
          })
        : await fetchWithAuth(`${serverBaseUrl}/api/tunnel/list`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          });

      if (response.status === 401) {
        return { success: false, error: '未授权或登录已过期' };
      }
      if (!response.ok) {
        return { success: false, error: `请求失败: ${response.status}` };
      }

      const body = await response.json().catch(() => ({})) as WaoTunnelListEnvelope;
      if (body.code === 400) {
        return { success: false, error: String(body.message || '请求错误') };
      }
      if (body.code !== 200) {
        return { success: false, error: String(body.message || '服务错误') };
      }
      if (!Array.isArray(body.data)) {
        return { success: true, data: [] as WaoTunnelNodeInfo[] };
      }

      const data = body.data.filter((item): item is WaoTunnelNodeInfo => !!item && typeof item === 'object');
      return { success: true, data };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : '获取算力节点失败' };
    }
  });

  ipcMain.handle('auth:getModels', async () => {
    try {
      const tokens = getAuthTokens();
      if (!tokens) {
        console.log('[Auth:getModels] No auth tokens available');
        return { success: false };
      }
      const serverBaseUrl = getServerApiBaseUrl();
      const url = `${serverBaseUrl}/api/models/available`;
      console.log('[Auth:getModels] Fetching:', url);
      const resp = await fetchWithAuth(url);
      console.log('[Auth:getModels] Response status:', resp.status);
      if (!resp.ok) {
        console.log('[Auth:getModels] Response not ok:', resp.status, resp.statusText);
        return { success: false };
      }
      const data = await resp.json() as { code: number; data: Array<{ modelId: string; modelName: string; provider: string; apiFormat: string; supportsImage?: boolean }> };
      console.log('[Auth:getModels] Response data:', JSON.stringify(data).slice(0, 500));
      if (data.code !== 0) return { success: false };
      // Cache server model metadata for use in OpenClaw config sync (supportsImage, etc.)
      updateServerModelMetadata(data.data);
      return { success: true, models: data.data };
    } catch (e) {
      console.error('[Auth:getModels] Error:', e);
      return { success: false };
    }
  });

  // Skills IPC handlers
  ipcMain.handle('skills:list', () => {
    try {
      const skills = getSkillManager().listSkills();
      return { success: true, skills };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to load skills' };
    }
  });

  ipcMain.handle('skills:setEnabled', (_event, options: { id: string; enabled: boolean }) => {
    try {
      const skills = getSkillManager().setSkillEnabled(options.id, options.enabled);
      return { success: true, skills };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to update skill' };
    }
  });

  ipcMain.handle('skills:delete', (_event, id: string) => {
    try {
      const skills = getSkillManager().deleteSkill(id);
      return { success: true, skills };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to delete skill' };
    }
  });

  ipcMain.handle('skills:download', async (_event, source: string) => {
    return getSkillManager().downloadSkill(source);
  });

  ipcMain.handle('skills:upgrade', async (_event, skillId: string, downloadUrl: string) => {
    return getSkillManager().upgradeSkill(skillId, downloadUrl);
  });

  ipcMain.handle('skills:confirmInstall', async (_event, pendingId: string, action: string) => {
    const validActions = ['install', 'installDisabled', 'cancel'];
    if (!validActions.includes(action)) {
      return { success: false, error: 'Invalid action' };
    }
    return getSkillManager().confirmPendingInstall(
      pendingId,
      action as 'install' | 'installDisabled' | 'cancel'
    );
  });

  ipcMain.handle('skills:getRoot', () => {
    try {
      const root = getSkillManager().getSkillsRoot();
      return { success: true, path: root };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to resolve skills root' };
    }
  });

  ipcMain.handle('skills:autoRoutingPrompt', () => {
    try {
      const prompt = getSkillManager().buildAutoRoutingPrompt();
      return { success: true, prompt };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to build auto-routing prompt' };
    }
  });

  ipcMain.handle('skills:getConfig', (_event, skillId: string) => {
    return getSkillManager().getSkillConfig(skillId);
  });

  ipcMain.handle('skills:setConfig', (_event, skillId: string, config: Record<string, string>) => {
    return getSkillManager().setSkillConfig(skillId, config);
  });

  ipcMain.handle('skills:testEmailConnectivity', async (
    _event,
    skillId: string,
    config: Record<string, string>
  ) => {
    return getSkillManager().testEmailConnectivity(skillId, config);
  });

  // 暴露给渲染层设置页和状态 UI 的 OpenClaw 引擎生命周期控制接口。
  ipcMain.handle('openclaw:engine:getStatus', async () => {
    try {
      const manager = getOpenClawEngineManager();
      return {
        success: true,
        status: manager.getStatus(),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get OpenClaw engine status',
      };
    }
  });

  ipcMain.handle('openclaw:engine:install', async () => {
    try {
      const status = await bootstrapOpenClawEngine({
        forceReinstall: false,
        reason: 'manual-install',
      });
      return {
        success: status.phase === 'running' || status.phase === 'ready',
        status,
      };
    } catch (error) {
      const manager = getOpenClawEngineManager();
      return {
        success: false,
        status: manager.getStatus(),
        error: error instanceof Error ? error.message : 'Failed to install OpenClaw engine',
      };
    }
  });

  ipcMain.handle('openclaw:engine:retryInstall', async () => {
    try {
      const status = await bootstrapOpenClawEngine({
        forceReinstall: true,
        reason: 'manual-retry',
      });
      return {
        success: status.phase === 'running' || status.phase === 'ready',
        status,
      };
    } catch (error) {
      const manager = getOpenClawEngineManager();
      return {
        success: false,
        status: manager.getStatus(),
        error: error instanceof Error ? error.message : 'Failed to retry OpenClaw engine install',
      };
    }
  });

  let restartGatewayPromise: Promise<OpenClawEngineStatus> | null = null;
  ipcMain.handle('openclaw:engine:restartGateway', async () => {
    if (restartGatewayPromise) {
      const status = await restartGatewayPromise;
      return { success: status.phase === 'running' || status.phase === 'ready', status };
    }
    try {
      const manager = getOpenClawEngineManager();
      restartGatewayPromise = manager.restartGateway();
      const status = await restartGatewayPromise;
      return {
        success: status.phase === 'running' || status.phase === 'ready',
        status,
      };
    } catch (error) {
      const manager = getOpenClawEngineManager();
      return {
        success: false,
        status: manager.getStatus(),
        error: error instanceof Error ? error.message : 'Failed to restart OpenClaw gateway',
      };
    } finally {
      restartGatewayPromise = null;
    }
  });

  // MCP Server IPC handlers
  ipcMain.handle('mcp:list', () => {
    try {
      const servers = getMcpStore().listServers();
      return { success: true, servers };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to list MCP servers' };
    }
  });

  ipcMain.handle('mcp:create', async (_event, data: {
    name: string;
    description: string;
    transportType: string;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    url?: string;
    headers?: Record<string, string>;
  }) => {
    try {
      getMcpStore().createServer(data as McpServerFormData);
      const servers = getMcpStore().listServers();
      // Trigger async MCP bridge refresh (don't await — let UI show DB result immediately)
      refreshMcpBridge().catch(err => console.error('[McpBridge] background refresh error:', err));
      return { success: true, servers };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to create MCP server' };
    }
  });

  ipcMain.handle('mcp:update', async (_event, id: string, data: {
    name?: string;
    description?: string;
    transportType?: string;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    url?: string;
    headers?: Record<string, string>;
  }) => {
    try {
      getMcpStore().updateServer(id, data as Partial<McpServerFormData>);
      const servers = getMcpStore().listServers();
      refreshMcpBridge().catch(err => console.error('[McpBridge] background refresh error:', err));
      return { success: true, servers };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to update MCP server' };
    }
  });

  ipcMain.handle('mcp:delete', async (_event, id: string) => {
    try {
      getMcpStore().deleteServer(id);
      const servers = getMcpStore().listServers();
      refreshMcpBridge().catch(err => console.error('[McpBridge] background refresh error:', err));
      return { success: true, servers };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to delete MCP server' };
    }
  });

  ipcMain.handle('mcp:setEnabled', async (_event, options: { id: string; enabled: boolean }) => {
    try {
      getMcpStore().setEnabled(options.id, options.enabled);
      const servers = getMcpStore().listServers();
      refreshMcpBridge().catch(err => console.error('[McpBridge] background refresh error:', err));
      return { success: true, servers };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to update MCP server' };
    }
  });

  ipcMain.handle('mcp:fetchMarketplace', async () => {
    const url = app.isPackaged
      ? 'https://api-overmind.youdao.com/openapi/get/luna/hardware/WaoClawAI/prod/mcp-marketplace'
      : 'https://api-overmind.youdao.com/openapi/get/luna/hardware/WaoClawAI/test/mcp-marketplace';
    try {
      const https = await import('https');
      const data = await new Promise<string>((resolve, reject) => {
        const req = https.get(url, { timeout: 10000 }, (res) => {
          if (res.statusCode !== 200) {
            reject(new Error(`HTTP ${res.statusCode}`));
            res.resume();
            return;
          }
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => { body += chunk; });
          res.on('end', () => resolve(body));
          res.on('error', reject);
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(); reject(new Error('Request timeout')); });
      });
      const json = JSON.parse(data);
      const value = json?.data?.value;
      if (!value) {
        return { success: false, error: 'Invalid response: missing data.value' };
      }
      const marketplace = typeof value === 'string' ? JSON.parse(value) : value;
      return { success: true, data: marketplace };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to fetch marketplace' };
    }
  });

  // Explicit bridge refresh — renderer can await this for loading state
  ipcMain.handle('mcp:refreshBridge', async () => {
    try {
      const result = await refreshMcpBridge();
      return { success: true, tools: result.tools, error: result.error };
    } catch (error) {
      return { success: false, tools: 0, error: error instanceof Error ? error.message : 'Failed to refresh MCP bridge' };
    }
  });

  // Cowork IPC handlers
  ipcMain.handle('cowork:session:start', async (_event, options: {
    prompt: string;
    cwd?: string;
    systemPrompt?: string;
    title?: string;
    activeSkillIds?: string[];
    imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string }>;
    agentId?: string;
  }) => {
    try {
      const activeEngine = resolveCoworkAgentEngine();
      if (activeEngine === 'openclaw') {
        const engineStatus = await ensureOpenClawRunningForCowork();
        if (engineStatus.phase !== 'running') {
          return getEngineNotReadyResponse(engineStatus);
        }
      }

      const coworkStoreInstance = getCoworkStore();
      const config = coworkStoreInstance.getConfig();
      const systemPrompt = mergeCoworkSystemPrompt(
        activeEngine,
        options.systemPrompt ?? config.systemPrompt,
      );
      const selectedWorkspaceRoot = (options.cwd || config.workingDirectory || '').trim();

      if (!selectedWorkspaceRoot) {
        return {
          success: false,
          error: 'Please select a task folder before submitting.',
        };
      }

      // Generate title from first line of prompt
      const fallbackTitle = options.prompt.split('\n')[0].slice(0, 50) || 'New Session';
      const title = options.title?.trim() || fallbackTitle;
      const taskWorkingDirectory = resolveTaskWorkingDirectory(selectedWorkspaceRoot);

      const session = coworkStoreInstance.createSession(
        title,
        taskWorkingDirectory,
        systemPrompt,
        config.executionMode || 'local',
        options.activeSkillIds || [],
        options.agentId || 'main'
      );

      // Update session status to 'running' before starting async task
      // This ensures the frontend receives the correct status immediately
      coworkStoreInstance.updateSession(session.id, { status: 'running' });

      // Build metadata, include imageAttachments if present
      const messageMetadata: Record<string, unknown> = {};
      if (options.activeSkillIds?.length) {
        messageMetadata.skillIds = options.activeSkillIds;
      }
      if (options.imageAttachments?.length) {
        messageMetadata.imageAttachments = options.imageAttachments;
      }
      coworkStoreInstance.addMessage(session.id, {
        type: 'user',
        content: options.prompt,
        metadata: Object.keys(messageMetadata).length > 0 ? messageMetadata : undefined,
      });

      // Update session status to 'running' before starting async task
      // This ensures the frontend receives the correct status immediately
      coworkStoreInstance.updateSession(session.id, { status: 'running' });

      // Start the session asynchronously (skip initial user message since we already added it)
      const runtime = getCoworkEngineRouter();
      runtime.startSession(session.id, options.prompt, {
        skipInitialUserMessage: true,
        systemPrompt,
        skillIds: options.activeSkillIds,
        workspaceRoot: selectedWorkspaceRoot,
        confirmationMode: 'modal',
        imageAttachments: options.imageAttachments,
        agentId: options.agentId,
      }).catch(error => {
        console.error('[Cowork] session error:', error);
        try {
          // The engine router already emits an 'error' event (handled at line ~990)
          // which sends cowork:stream:error to the renderer. Only send here if the
          // session hasn't been marked as error yet, to avoid duplicate messages.
          const existing = coworkStoreInstance.getSession(session.id);
          if (existing?.status === 'error') return;
          const errorMessage = error instanceof Error ? error.message : String(error);
          const windows = BrowserWindow.getAllWindows();
          windows.forEach((win) => {
            if (win.isDestroyed()) return;
            win.webContents.send('cowork:stream:error', { sessionId: session.id, error: errorMessage });
          });
        } catch (handlerError) {
          console.error('[Cowork] failed to send error notification to renderer:', handlerError);
        }
      });

      const sessionWithMessages = coworkStoreInstance.getSession(session.id) || {
        ...session,
        status: 'running' as const,
      };
      return { success: true, session: sessionWithMessages };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to start session',
      };
    }
  });

  ipcMain.handle('cowork:session:continue', async (_event, options: {
    sessionId: string;
    prompt: string;
    systemPrompt?: string;
    activeSkillIds?: string[];
    imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string }>;
  }) => {
    try {
      const activeEngine = resolveCoworkAgentEngine();
      if (activeEngine === 'openclaw') {
        const engineStatus = await ensureOpenClawRunningForCowork();
        if (engineStatus.phase !== 'running') {
          return getEngineNotReadyResponse(engineStatus);
        }
      }

      const runtime = getCoworkEngineRouter();
      const existingSession = getCoworkStore().getSession(options.sessionId);
      runtime.continueSession(options.sessionId, options.prompt, {
        systemPrompt: mergeCoworkSystemPrompt(
          activeEngine,
          options.systemPrompt ?? existingSession?.systemPrompt,
        ),
        skillIds: options.activeSkillIds,
        imageAttachments: options.imageAttachments,
      }).catch(error => {
        console.error('[Cowork] continue error:', error);
        try {
          // The engine router already emits an 'error' event (handled at line ~990)
          // which sends cowork:stream:error to the renderer. Only send here if the
          // session hasn't been marked as error yet, to avoid duplicate messages.
          const existing = getCoworkStore().getSession(options.sessionId);
          if (existing?.status === 'error') return;
          const errorMessage = error instanceof Error ? error.message : String(error);
          const windows = BrowserWindow.getAllWindows();
          windows.forEach((win) => {
            if (win.isDestroyed()) return;
            win.webContents.send('cowork:stream:error', { sessionId: options.sessionId, error: errorMessage });
          });
        } catch (handlerError) {
          console.error('[Cowork] failed to send error notification to renderer:', handlerError);
        }
      });

      const session = getCoworkStore().getSession(options.sessionId);
      return { success: true, session };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to continue session',
      };
    }
  });

  ipcMain.handle('cowork:session:stop', async (_event, sessionId: string) => {
    try {
      const runtime = getCoworkEngineRouter();
      runtime.stopSession(sessionId);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to stop session',
      };
    }
  });

  ipcMain.handle('cowork:session:delete', async (_event, sessionId: string) => {
    try {
      getCoworkEngineRouter().stopSession(sessionId);
      const coworkStoreInstance = getCoworkStore();
      coworkStoreInstance.deleteSession(sessionId);
      // Clean up IM session mapping so that new channel messages
      // create a fresh session instead of referencing a deleted one.
      try {
        getIMGatewayManager()?.getIMStore()?.deleteSessionMappingByCoworkSessionId(sessionId);
      } catch {
        // IM store may not be initialised yet; safe to ignore.
      }
      // Notify runtime to purge in-memory caches for this session
      // so that channel messages can create a fresh session.
      try {
        getCoworkEngineRouter().onSessionDeleted(sessionId);
      } catch {
        // Router may not be initialised yet; safe to ignore.
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete session',
      };
    }
  });

  ipcMain.handle('cowork:session:deleteBatch', async (_event, sessionIds: string[]) => {
    try {
      const runtime = getCoworkEngineRouter();
      sessionIds.forEach((sessionId) => {
        runtime.stopSession(sessionId);
      });
      const coworkStoreInstance = getCoworkStore();
      coworkStoreInstance.deleteSessions(sessionIds);
      const router = getCoworkEngineRouter();
      for (const sessionId of sessionIds) {
        try {
          getIMGatewayManager()?.getIMStore()?.deleteSessionMappingByCoworkSessionId(sessionId);
        } catch {
          // IM store may not be initialised yet; safe to ignore.
        }
        try {
          router.onSessionDeleted(sessionId);
        } catch {
          // Router may not be initialised yet; safe to ignore.
        }
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to batch delete sessions',
      };
    }
  });

  ipcMain.handle('cowork:session:pin', async (_event, options: { sessionId: string; pinned: boolean }) => {
    try {
      const coworkStoreInstance = getCoworkStore();
      coworkStoreInstance.setSessionPinned(options.sessionId, options.pinned);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update session pin',
      };
    }
  });

  ipcMain.handle('cowork:session:rename', async (_event, options: { sessionId: string; title: string }) => {
    try {
      const title = options.title.trim();
      if (!title) {
        return { success: false, error: 'Title is required' };
      }
      const coworkStoreInstance = getCoworkStore();
      coworkStoreInstance.updateSession(options.sessionId, { title });
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to rename session',
      };
    }
  });

  ipcMain.handle('cowork:session:get', async (_event, sessionId: string) => {
    try {
      const session = getCoworkStore().getSession(sessionId);
      return { success: true, session };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get session',
      };
    }
  });

  ipcMain.handle('cowork:session:remoteManaged', async (_event, sessionId: string) => {
    try {
      const mapping = getIMGatewayManager()?.getIMStore()?.getSessionMappingByCoworkSessionId(sessionId);
      return { success: true, remoteManaged: !!mapping };
    } catch (error) {
      return {
        success: false,
        remoteManaged: false,
        error: error instanceof Error ? error.message : 'Failed to check remote managed session',
      };
    }
  });

  ipcMain.handle('cowork:session:list', async (_event, agentId?: string) => {
    try {
      const sessions = getCoworkStore().listSessions(agentId);
      return { success: true, sessions };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list sessions',
      };
    }
  });

  // ========== Agent IPC Handlers ==========

  ipcMain.handle('agents:list', async () => {
    try {
      const agents = getAgentManager().listAgents();
      return { success: true, agents };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to list agents' };
    }
  });

  ipcMain.handle('agents:get', async (_event, id: string) => {
    try {
      const agent = getAgentManager().getAgent(id);
      return { success: true, agent };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to get agent' };
    }
  });

  ipcMain.handle('agents:create', async (_event, request: import('./coworkStore').CreateAgentRequest) => {
    try {
      const agent = getAgentManager().createAgent(request, resolveDefaultAgentModelRef());
      // Sync config so workspace files (SOUL.md, IDENTITY.md) are written
      // before OpenClaw scaffolds default templates for the new agent.
      syncOpenClawConfig({ reason: 'agent-created' }).catch(() => {});
      return { success: true, agent };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to create agent' };
    }
  });

  ipcMain.handle('agents:update', async (_event, id: string, updates: import('./coworkStore').UpdateAgentRequest) => {
    try {
      const agent = getAgentManager().updateAgent(id, updates);
      syncOpenClawConfig({ reason: 'agent-updated' }).catch(() => {});
      return { success: true, agent };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to update agent' };
    }
  });

  ipcMain.handle('agents:delete', async (_event, id: string) => {
    try {
      const result = getAgentManager().deleteAgent(id);

      // Clean up IM platform bindings that reference the deleted agent
      // so that channels fall back to the default 'main' agent.
      try {
        const imStore = getIMGatewayManager()?.getIMStore();
        if (imStore) {
          const imSettings = imStore.getIMSettings();
          const bindings = imSettings.platformAgentBindings;
          if (bindings) {
            let changed = false;
            for (const [platform, agentId] of Object.entries(bindings)) {
              if (agentId === id) {
                delete bindings[platform];
                changed = true;
              }
            }
            if (changed) {
              imStore.setIMSettings({ platformAgentBindings: bindings });
            }
          }
        }
      } catch {
        // IM store may not be initialised yet; safe to ignore.
      }

      syncOpenClawConfig({ reason: 'agent-deleted' }).catch(() => {});
      return { success: true, deleted: result };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to delete agent' };
    }
  });

  ipcMain.handle('agents:presets', async () => {
    try {
      const presets = getAgentManager().getPresetAgents();
      return { success: true, presets };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to get presets' };
    }
  });

  ipcMain.handle('agents:addPreset', async (_event, presetId: string) => {
    try {
      const agent = getAgentManager().addPresetAgent(presetId, resolveDefaultAgentModelRef());
      syncOpenClawConfig({ reason: 'agent-preset-added' }).catch(() => {});
      return { success: true, agent };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to add preset agent' };
    }
  });

  ipcMain.handle('cowork:session:exportResultImage', async (
    event,
    options: {
      rect: { x: number; y: number; width: number; height: number };
      defaultFileName?: string;
    }
  ) => {
    try {
      const { rect, defaultFileName } = options || {};
      const captureRect = normalizeCaptureRect(rect);
      if (!captureRect) {
        return { success: false, error: 'Capture rect is required' };
      }

      const image = await event.sender.capturePage(captureRect);
      return savePngWithDialog(event.sender, image.toPNG(), defaultFileName);
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to export session image',
      };
    }
  });

  ipcMain.handle('cowork:session:captureImageChunk', async (
    event,
    options: {
      rect: { x: number; y: number; width: number; height: number };
    }
  ) => {
    try {
      const captureRect = normalizeCaptureRect(options?.rect);
      if (!captureRect) {
        return { success: false, error: 'Capture rect is required' };
      }

      const image = await event.sender.capturePage(captureRect);
      const pngBuffer = image.toPNG();

      return {
        success: true,
        width: captureRect.width,
        height: captureRect.height,
        pngBase64: pngBuffer.toString('base64'),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to capture session image chunk',
      };
    }
  });

  ipcMain.handle('cowork:session:saveResultImage', async (
    event,
    options: {
      pngBase64: string;
      defaultFileName?: string;
    }
  ) => {
    try {
      const base64 = typeof options?.pngBase64 === 'string' ? options.pngBase64.trim() : '';
      if (!base64) {
        return { success: false, error: 'Image data is required' };
      }

      const pngBuffer = Buffer.from(base64, 'base64');
      if (pngBuffer.length <= 0) {
        return { success: false, error: 'Invalid image data' };
      }

      return savePngWithDialog(event.sender, pngBuffer, options?.defaultFileName);
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to save session image',
      };
    }
  });

  ipcMain.handle('cowork:session:exportText', async (
    event,
    options: {
      content: string;
      defaultFileName?: string;
      fileExtension?: string;
    }
  ) => {
    try {
      const content = typeof options?.content === 'string' ? options.content : '';
      if (!content) {
        return { success: false, error: 'Export content is empty' };
      }

      const ext = options?.fileExtension || 'md';
      const filterName = ext === 'json' ? 'JSON' : 'Markdown';
      const defaultName = options?.defaultFileName || `session-export.${ext}`;
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      const saveOptions = {
        title: 'Export Session',
        defaultPath: path.join(app.getPath('downloads'), defaultName),
        filters: [{ name: filterName, extensions: [ext] }],
      };
      const saveResult = ownerWindow
        ? await dialog.showSaveDialog(ownerWindow, saveOptions)
        : await dialog.showSaveDialog(saveOptions);

      if (saveResult.canceled || !saveResult.filePath) {
        return { success: true, canceled: true };
      }

      await fs.promises.writeFile(saveResult.filePath, content, 'utf-8');
      return { success: true, canceled: false, path: saveResult.filePath };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to export session',
      };
    }
  });

  ipcMain.handle('cowork:permission:respond', async (_event, options: {
    requestId: string;
    result: PermissionResult;
  }) => {
    try {
      // Dual-dispatch pattern: permission responses arrive through one IPC channel
      // but may target either of two independent subsystems.
      //
      // - resolveAskUser() handles AskUserQuestion plugin requests routed through
      //   the McpBridgeServer HTTP callback. It is a no-op when the requestId does
      //   not match a pending bridge request (i.e. for normal SDK permission requests).
      //
      // - respondToPermission() handles standard Claude Agent SDK permission requests
      //   managed by the CoworkEngineRouter. It is a no-op when the requestId does
      //   not match a pending SDK permission (i.e. for bridge plugin requests).
      //
      // Both calls are safe to invoke unconditionally; exactly one will match.

      // AskUserQuestion plugin responses go to the bridge server, not the runtime
      if (mcpBridgeServer && options.requestId) {
        const result = options.result;
        const askUserResponse: import('./libs/mcpBridgeServer').AskUserResponse = {
          behavior: result.behavior === 'allow' ? 'allow' : 'deny',
          answers: result.behavior === 'allow' && result.updatedInput && typeof result.updatedInput === 'object'
            ? (result.updatedInput as Record<string, unknown>).answers as Record<string, string> | undefined
            : undefined,
        };
        mcpBridgeServer.resolveAskUser(options.requestId, askUserResponse);
      }

      const runtime = getCoworkEngineRouter();
      runtime.respondToPermission(options.requestId, options.result);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to respond to permission',
      };
    }
  });

  ipcMain.handle('cowork:config:get', async () => {
    try {
      const config = getCoworkStore().getConfig();
      return { success: true, config };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get config',
      };
    }
  });

  ipcMain.handle(OpenClawSessionPolicyIpc.Get, async () => {
    try {
      return {
        success: true,
        config: loadOpenClawSessionPolicyConfig(getStore()),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get OpenClaw session policy',
      };
    }
  });

  ipcMain.handle(OpenClawSessionPolicyIpc.Set, async (_event, config: unknown) => {
    try {
      const savedConfig = saveOpenClawSessionPolicyConfig(getStore(), config);
      return {
        success: true,
        config: savedConfig,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to save OpenClaw session policy',
      };
    }
  });

  ipcMain.handle('cowork:memory:listEntries', async (_event, input: {
    query?: string;
    status?: 'created' | 'stale' | 'deleted' | 'all';
    includeDeleted?: boolean;
    limit?: number;
    offset?: number;
  }) => {
    try {
      const config = getCoworkStore().getConfig();
      const filePath = resolveMemoryFilePath(config.workingDirectory);

      // Lazy migration: SQLite → MEMORY.md (one-time, cached in memory)
      if (!memoryMigrationDone) {
        migrateSqliteToMemoryMd(filePath, {
          isMigrationDone: () => getStore().get<string>('openclawMemory.migration.v1.completed') === '1',
          markMigrationDone: () => {
            getStore().set('openclawMemory.migration.v1.completed', '1');
            memoryMigrationDone = true;
          },
          getActiveMemoryTexts: () => {
            return getCoworkStore().listUserMemories({ status: 'all', includeDeleted: false, limit: 200 })
              .map((m) => m.text);
          },
        });
        // Even if migration found nothing, skip future checks this session
        memoryMigrationDone = true;
      }

      const query = input?.query?.trim() || '';
      const entries = query
        ? searchMemoryEntries(filePath, query)
        : readMemoryEntries(filePath);
      return { success: true, entries };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list memory entries',
      };
    }
  });
  ipcMain.handle('cowork:memory:createEntry', async (_event, input: {
    text: string;
    confidence?: number;
    isExplicit?: boolean;
  }) => {
    try {
      const config = getCoworkStore().getConfig();
      const filePath = resolveMemoryFilePath(config.workingDirectory);
      const entry = addMemoryEntry(filePath, input.text);
      return { success: true, entry };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to create memory entry',
      };
    }
  });
  ipcMain.handle('cowork:memory:updateEntry', async (_event, input: {
    id: string;
    text?: string;
    confidence?: number;
    status?: 'created' | 'stale' | 'deleted';
    isExplicit?: boolean;
  }) => {
    try {
      const config = getCoworkStore().getConfig();
      const filePath = resolveMemoryFilePath(config.workingDirectory);
      if (!input.text) {
        return { success: false, error: 'Memory text is required' };
      }
      const entry = updateMemoryEntry(filePath, input.id, input.text);
      if (!entry) {
        return { success: false, error: 'Memory entry not found' };
      }
      return { success: true, entry };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update memory entry',
      };
    }
  });
  ipcMain.handle('cowork:memory:deleteEntry', async (_event, input: {
    id: string;
  }) => {
    try {
      const config = getCoworkStore().getConfig();
      const filePath = resolveMemoryFilePath(config.workingDirectory);
      const success = deleteMemoryEntry(filePath, input.id);
      return success
        ? { success: true }
        : { success: false, error: 'Memory entry not found' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete memory entry',
      };
    }
  });
  ipcMain.handle('cowork:memory:getStats', async () => {
    try {
      const config = getCoworkStore().getConfig();
      const filePath = resolveMemoryFilePath(config.workingDirectory);
      const entries = readMemoryEntries(filePath);
      return {
        success: true,
        stats: {
          total: entries.length,
          created: entries.length,
          stale: 0,
          deleted: 0,
          explicit: entries.length,
          implicit: 0,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get memory stats',
      };
    }
  });
  ipcMain.handle('cowork:bootstrap:read', async (_event, filename: string) => {
    try {
      const config = getCoworkStore().getConfig();
      const content = readBootstrapFile(config.workingDirectory, filename);
      return { success: true, content };
    } catch (error) {
      return {
        success: false,
        content: '',
        error: error instanceof Error ? error.message : 'Failed to read bootstrap file',
      };
    }
  });
  ipcMain.handle('cowork:bootstrap:write', async (_event, filename: string, content: string) => {
    try {
      const config = getCoworkStore().getConfig();
      writeBootstrapFile(config.workingDirectory, filename, content);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to write bootstrap file',
      };
    }
  });
  ipcMain.handle('cowork:config:set', async (_event, config: {
    workingDirectory?: string;
    executionMode?: 'auto' | 'local' | 'sandbox';
    agentEngine?: CoworkAgentEngine;
    toolSecurityMode?: 'safe' | 'cautious' | 'open';
    memoryEnabled?: boolean;
    memoryImplicitUpdateEnabled?: boolean;
    memoryLlmJudgeEnabled?: boolean;
    memoryGuardLevel?: 'strict' | 'standard' | 'relaxed';
    memoryUserMemoriesMaxItems?: number;
  }) => {
    try {
      const normalizedExecutionMode =
        config.executionMode && String(config.executionMode) === 'container'
          ? 'local'
          : config.executionMode;
      const normalizedAgentEngine = config.agentEngine === 'yd_cowork'
        ? 'yd_cowork'
        : config.agentEngine === 'openclaw'
          ? 'openclaw'
          : undefined;
      const normalizedToolSecurityMode = isCoworkToolSecurityMode(config.toolSecurityMode)
        ? config.toolSecurityMode
        : config.toolSecurityMode === undefined
          ? undefined
          : DEFAULT_COWORK_TOOL_SECURITY_MODE;
      const normalizedMemoryEnabled = typeof config.memoryEnabled === 'boolean'
        ? config.memoryEnabled
        : undefined;
      const normalizedMemoryImplicitUpdateEnabled = typeof config.memoryImplicitUpdateEnabled === 'boolean'
        ? config.memoryImplicitUpdateEnabled
        : undefined;
      const normalizedMemoryLlmJudgeEnabled = typeof config.memoryLlmJudgeEnabled === 'boolean'
        ? config.memoryLlmJudgeEnabled
        : undefined;
      const normalizedMemoryGuardLevel = config.memoryGuardLevel === 'strict'
        || config.memoryGuardLevel === 'standard'
        || config.memoryGuardLevel === 'relaxed'
        ? config.memoryGuardLevel
        : undefined;
      const normalizedMemoryUserMemoriesMaxItems =
        typeof config.memoryUserMemoriesMaxItems === 'number' && Number.isFinite(config.memoryUserMemoriesMaxItems)
          ? Math.max(
            MIN_MEMORY_USER_MEMORIES_MAX_ITEMS,
            Math.min(MAX_MEMORY_USER_MEMORIES_MAX_ITEMS, Math.floor(config.memoryUserMemoriesMaxItems))
          )
        : undefined;
      const normalizedConfig: Parameters<CoworkStore['setConfig']>[0] = {
        ...config,
        executionMode: normalizedExecutionMode,
        agentEngine: normalizedAgentEngine,
        toolSecurityMode: normalizedToolSecurityMode,
        memoryEnabled: normalizedMemoryEnabled,
        memoryImplicitUpdateEnabled: normalizedMemoryImplicitUpdateEnabled,
        memoryLlmJudgeEnabled: normalizedMemoryLlmJudgeEnabled,
        memoryGuardLevel: normalizedMemoryGuardLevel,
        memoryUserMemoriesMaxItems: normalizedMemoryUserMemoriesMaxItems,
      };
      const previousConfig = getCoworkStore().getConfig();
      const previousWorkingDir = previousConfig.workingDirectory;
      getCoworkStore().setConfig(normalizedConfig);
      if (normalizedConfig.workingDirectory !== undefined && normalizedConfig.workingDirectory !== previousWorkingDir) {
        getSkillManager().handleWorkingDirectoryChange();
        // Sync MEMORY.md to new workspace directory
        const syncResult = syncMemoryFileOnWorkspaceChange(previousWorkingDir, normalizedConfig.workingDirectory);
        if (syncResult.error) {
          console.warn('[OpenClaw Memory] Workspace sync failed:', syncResult.error);
        }
        // Ensure IDENTITY.md has default content in the new workspace
        try {
          ensureDefaultIdentity(normalizedConfig.workingDirectory);
        } catch (err) {
          console.warn('[OpenClaw] ensureDefaultIdentity failed (non-fatal):', err);
        }
      }

      const nextConfig = getCoworkStore().getConfig();
      if (normalizedAgentEngine !== undefined && normalizedAgentEngine !== previousConfig.agentEngine) {
        getCoworkEngineRouter().handleEngineConfigChanged(normalizedAgentEngine);
      }
      const switchedToOpenClaw = normalizedAgentEngine === 'openclaw'
        && previousConfig.agentEngine !== 'openclaw';

      const shouldSyncOpenClawConfig = normalizedExecutionMode !== undefined
        || normalizedAgentEngine !== undefined
        || normalizedToolSecurityMode !== undefined
        || (normalizedConfig.workingDirectory !== undefined && normalizedConfig.workingDirectory !== previousWorkingDir);
      if (shouldSyncOpenClawConfig) {
        const requiresGatewayRestart = normalizedToolSecurityMode !== undefined;
        const syncResult = await syncOpenClawConfig({
          reason: 'cowork-config-change',
          restartGatewayIfRunning: requiresGatewayRestart,
        });
        if (!syncResult.success && nextConfig.agentEngine === 'openclaw') {
          return {
            success: false,
            code: ENGINE_NOT_READY_CODE,
            error: syncResult.error || 'OpenClaw config sync failed.',
            engineStatus: syncResult.status || getOpenClawEngineManager().getStatus(),
          };
        }
      }

      if (switchedToOpenClaw) {
        void ensureOpenClawRunningForCowork().catch((error) => {
          console.error('[OpenClaw] Failed to auto-start gateway after engine switch:', error);
        });
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set config',
      };
    }
  });

  // ==================== Scheduled Task IPC Handlers (OpenClaw) ====================

  initCronJobServiceManager({
    getOpenClawRuntimeAdapter: () => openClawRuntimeAdapter,
  });
  initScheduledTaskHelpers({
    getIMGatewayManager: () => ({
      getConfig: () => getIMGatewayManager().getConfig() as unknown as Record<string, unknown>,
    }),
  });
  registerScheduledTaskHandlers({
    getCronJobService,
    getIMGatewayManager: () => ({
      getIMStore: () => {
        const imStore = getIMGatewayManager().getIMStore();
        if (!imStore) return undefined;
        return {
          getSessionMapping: (conversationId: string, platform: string) => {
            const mapping = imStore.getSessionMapping(conversationId, platform as Platform);
            if (!mapping) return undefined;
            return { coworkSessionId: mapping.coworkSessionId };
          },
          listSessionMappings: (platform: string, agentId?: string) =>
            imStore.listSessionMappings(platform as Platform, agentId).map((mapping) => ({
              ...mapping,
              lastActiveAt: String(mapping.lastActiveAt),
            })),
        };
      },
      primeConversationReplyRoute: (
        platform: string,
        conversationId: string,
        coworkSessionId: string,
      ) => getIMGatewayManager().primeConversationReplyRoute(platform as Platform, conversationId, coworkSessionId),
    }),
    getOpenClawRuntimeAdapter: () => openClawRuntimeAdapter,
  });

  // ==================== Permissions IPC Handlers ====================

  ipcMain.handle('permissions:checkCalendar', async () => {
    try {
      const status = await checkCalendarPermission();

      // Development mode: Auto-request permission if not determined
      // This provides a better dev experience without affecting production
      if (isDev && status === 'not-determined' && process.platform === 'darwin') {
        console.log('[Permissions] Development mode: Auto-requesting calendar permission...');
        try {
          await requestCalendarPermission();
          const newStatus = await checkCalendarPermission();
          console.log('[Permissions] Development mode: Permission status after request:', newStatus);
          return { success: true, status: newStatus, autoRequested: true };
        } catch (requestError) {
          console.warn('[Permissions] Development mode: Auto-request failed:', requestError);
        }
      }

      return { success: true, status };
    } catch (error) {
      console.error('[Main] Error checking calendar permission:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to check permission' };
    }
  });

  ipcMain.handle('permissions:requestCalendar', async () => {
    try {
      // Request permission and check status
      const granted = await requestCalendarPermission();
      const status = await checkCalendarPermission();
      return { success: true, granted, status };
    } catch (error) {
      console.error('[Main] Error requesting calendar permission:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to request permission' };
    }
  });

  // ==================== IM Gateway IPC Handlers ====================

  ipcMain.handle('im:config:get', async () => {
    try {
      const config = getIMGatewayManager().getConfig();
      return { success: true, config };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get IM config',
      };
    }
  });

  // Debounce + serialization for im:config:set → syncOpenClawConfig.
  // Rapid sequential config changes (e.g. toggling 4 platforms) are coalesced
  // into a single gateway restart instead of N restarts.
  // The running/pending flags prevent concurrent sync operations from racing:
  // if a sync is in progress when new changes arrive, they are queued and
  // a follow-up sync runs after the current one completes.
  let imConfigSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let imConfigSyncRunning = false;
  let imConfigSyncPending = false;
  const IM_CONFIG_SYNC_DEBOUNCE_MS = 600;

  const doImConfigSync = async () => {
    imConfigSyncRunning = true;
    try {
      await syncOpenClawConfig({
        reason: 'im-config-change',
      });
      // After config sync, ensure the runtime adapter's WebSocket client
      // is connected so channel events are received.
      if (openClawRuntimeAdapter) {
        try {
          await openClawRuntimeAdapter.connectGatewayIfNeeded();
        } catch (connectError) {
          console.error('[IM] Failed to connect gateway client after config sync:', connectError);
        }
      }
    } catch (error) {
      console.error('[IM] Debounced config sync failed:', error);
    } finally {
      imConfigSyncRunning = false;
      if (imConfigSyncPending) {
        imConfigSyncPending = false;
        scheduleImConfigSync();
      }
    }
  };

  const scheduleImConfigSync = () => {
    if (imConfigSyncRunning) {
      // A sync is already in progress; mark pending so it re-runs after completion.
      imConfigSyncPending = true;
      return;
    }
    if (imConfigSyncTimer) clearTimeout(imConfigSyncTimer);
    imConfigSyncTimer = setTimeout(() => {
      imConfigSyncTimer = null;
      void doImConfigSync();
    }, IM_CONFIG_SYNC_DEBOUNCE_MS);
  };

  ipcMain.handle('im:config:set', async (_event, config: Partial<IMGatewayConfig>, options?: { syncGateway?: boolean }) => {
    try {
      getIMGatewayManager().setConfig(config, { syncGateway: options?.syncGateway });

      // Sync OpenClaw config once for all platform changes (instead of per-platform).
      // setConfig() already persists to DB synchronously, so syncOpenClawConfig just
      // needs to regenerate openclaw.json and restart the gateway once.
      // Only trigger sync when explicitly requested via syncGateway flag (e.g. from
      // the global Save button), to avoid frequent gateway restarts on every field blur.
      const hasOpenClawChange = config.telegram || config.discord || config.dingtalk
        || config.feishu || config.qq || config.wecom || config.popo || config.weixin;
      if (options?.syncGateway && hasOpenClawChange && getOpenClawEngineManager().getStatus().phase === 'running') {
        scheduleImConfigSync();
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set IM config',
      };
    }
  });

  // Explicitly trigger OpenClaw config sync + gateway restart.
  // Called from the global Settings Save button after config fields have been
  // persisted to DB via im:config:set (without syncGateway flag).
  ipcMain.handle('im:config:sync', async () => {
    try {
      if (getOpenClawEngineManager().getStatus().phase === 'running') {
        scheduleImConfigSync();
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to sync IM config',
      };
    }
  });

  ipcMain.handle('im:gateway:start', async (_event, platform: Platform) => {
    try {
      // Persist enabled state
      const manager = getIMGatewayManager();
      manager.setConfig({ [platform]: { enabled: true } });
      await manager.startGateway(platform);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to start gateway',
      };
    }
  });

  ipcMain.handle('im:gateway:stop', async (_event, platform: Platform) => {
    try {
      // Persist disabled state
      const manager = getIMGatewayManager();
      manager.setConfig({ [platform]: { enabled: false } });
      await manager.stopGateway(platform);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to stop gateway',
      };
    }
  });

  ipcMain.handle('im:gateway:test', async (
    _event,
    platform: Platform,
    configOverride?: Partial<IMGatewayConfig>
  ) => {
    try {
      const result = await getIMGatewayManager().testGateway(platform, configOverride);
      return { success: true, result };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to test gateway connectivity',
      };
    }
  });

  // Weixin QR login
  ipcMain.handle('im:weixin:qr-login-start', async () => {
    try {
      const result = await getIMGatewayManager().weixinQrLoginStart();
      return { success: true, ...result };
    } catch (error) {
      return { success: false, message: error instanceof Error ? error.message : 'Failed to start Weixin QR login' };
    }
  });

  ipcMain.handle('im:weixin:qr-login-wait', async (_event, accountId?: string) => {
    try {
      const result = await getIMGatewayManager().weixinQrLoginWait(accountId);
      if (result.connected) {
        // Restart gateway so the plugin picks up the new token and starts
        // a fresh monitor loop (the old one may be stuck in a session pause).
        console.log('[IMGatewayManager] Weixin login succeeded, restarting OpenClaw gateway');
        await getOpenClawEngineManager().restartGateway();
      }
      return { success: true, ...result };
    } catch (error) {
      return { success: false, connected: false, message: error instanceof Error ? error.message : 'Weixin QR login failed' };
    }
  });

  ipcMain.handle('im:status:get', async () => {
    try {
      const status = getIMGatewayManager().getStatus();
      return { success: true, status };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get IM status',
      };
    }
  });

  ipcMain.handle('im:getLocalIp', () => {
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] || []) {
        if (net.family === 'IPv4' && !net.internal) {
          return net.address;
        }
      }
    }
    return '127.0.0.1';
  });
  ipcMain.handle('im:openclaw:config-schema', async () => {
    try {
      const result = await getIMGatewayManager().getOpenClawConfigSchema();
      return { success: true, result };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get OpenClaw config schema',
      };
    }
  });

  // ---- Pairing IPC handlers ----

  ipcMain.handle('im:pairing:list', async (_event, platform: string) => {
    try {
      const stateDir = getOpenClawEngineManager().getStateDir();
      const requests = listPairingRequests(platform, stateDir);
      const allowFrom = readAllowFromStore(platform, stateDir);
      return { success: true, requests, allowFrom };
    } catch (error) {
      return {
        success: false,
        requests: [],
        allowFrom: [],
        error: error instanceof Error ? error.message : 'Failed to list pairing requests',
      };
    }
  });

  ipcMain.handle('im:pairing:approve', async (_event, platform: string, code: string) => {
    try {
      const stateDir = getOpenClawEngineManager().getStateDir();
      const approved = approvePairingCode(platform, code, stateDir);
      if (!approved) {
        return { success: false, error: 'Pairing code not found or expired' };
      }
      await syncOpenClawConfig({
        reason: `im-pairing-approval:${platform}`,
      });
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to approve pairing code',
      };
    }
  });

  ipcMain.handle('im:pairing:reject', async (_event, platform: string, code: string) => {
    try {
      const stateDir = getOpenClawEngineManager().getStateDir();
      const rejected = rejectPairingRequest(platform, code, stateDir);
      if (!rejected) {
        return { success: false, error: 'Pairing code not found or expired' };
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to reject pairing request',
      };
    }
  });

  // DingTalk Multi-Instance handlers
  ipcMain.handle('im:dingtalk:instance:add', async (_event, name: string) => {
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_DINGTALK_OPENCLAW_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'DingTalk Bot',
      };
      getIMGatewayManager().getIMStore().setDingTalkInstanceConfig(instanceId, instance);
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add DingTalk instance',
      };
    }
  });

  ipcMain.handle('im:dingtalk:instance:delete', async (_event, instanceId: string) => {
    try {
      getIMGatewayManager().getIMStore().deleteDingTalkInstance(instanceId);
      if (getOpenClawEngineManager().getStatus().phase === 'running') {
        scheduleImConfigSync();
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete DingTalk instance',
      };
    }
  });

  ipcMain.handle('im:dingtalk:instance:config:set', async (_event, instanceId: string, config: Partial<DingTalkInstanceConfig>, options?: { syncGateway?: boolean }) => {
    try {
      getIMGatewayManager().getIMStore().setDingTalkInstanceConfig(instanceId, config);
      if (options?.syncGateway && getOpenClawEngineManager().getStatus().phase === 'running') {
        scheduleImConfigSync();
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set DingTalk instance config',
      };
    }
  });

  // QQ Multi-Instance handlers
  ipcMain.handle('im:qq:instance:add', async (_event, name: string) => {
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_QQ_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'QQ Bot',
      };
      getIMGatewayManager().getIMStore().setQQInstanceConfig(instanceId, instance);
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add QQ instance',
      };
    }
  });

  ipcMain.handle('im:qq:instance:delete', async (_event, instanceId: string) => {
    try {
      getIMGatewayManager().getIMStore().deleteQQInstance(instanceId);
      if (getOpenClawEngineManager().getStatus().phase === 'running') {
        scheduleImConfigSync();
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete QQ instance',
      };
    }
  });

  ipcMain.handle('im:qq:instance:config:set', async (_event, instanceId: string, config: Partial<QQInstanceConfig>, options?: { syncGateway?: boolean }) => {
    try {
      getIMGatewayManager().getIMStore().setQQInstanceConfig(instanceId, config);
      if (options?.syncGateway && getOpenClawEngineManager().getStatus().phase === 'running') {
        scheduleImConfigSync();
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set QQ instance config',
      };
    }
  });

  // Feishu Multi-Instance handlers
  ipcMain.handle('im:feishu:instance:add', async (_event, name: string) => {
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_FEISHU_OPENCLAW_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'Feishu Bot',
      };
      getIMGatewayManager().getIMStore().setFeishuInstanceConfig(instanceId, instance);
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add Feishu instance',
      };
    }
  });

  ipcMain.handle('im:feishu:instance:delete', async (_event, instanceId: string) => {
    try {
      getIMGatewayManager().getIMStore().deleteFeishuInstance(instanceId);
      if (getOpenClawEngineManager().getStatus().phase === 'running') {
        scheduleImConfigSync();
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete Feishu instance',
      };
    }
  });

  ipcMain.handle('im:feishu:instance:config:set', async (_event, instanceId: string, config: Partial<FeishuInstanceConfig>, options?: { syncGateway?: boolean }) => {
    try {
      getIMGatewayManager().getIMStore().setFeishuInstanceConfig(instanceId, config);
      if (options?.syncGateway && getOpenClawEngineManager().getStatus().phase === 'running') {
        scheduleImConfigSync();
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set Feishu instance config',
      };
    }
  });

  // Feishu bot install helpers
  ipcMain.handle('feishu:install:qrcode', async (_event, { isLark }: { isLark: boolean }) => {
    try {
      return await getIMGatewayManager().startFeishuInstallQrcode(isLark);
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : '获取二维码失败');
    }
  });

  ipcMain.handle('feishu:install:poll', async (_event, { deviceCode }: { deviceCode: string }) => {
    try {
      return await getIMGatewayManager().pollFeishuInstall(deviceCode);
    } catch (error) {
      return { done: false, error: error instanceof Error ? error.message : '轮询失败' };
    }
  });

  ipcMain.handle('feishu:install:verify', async (_event, { appId, appSecret }: { appId: string; appSecret: string }) => {
    try {
      return await getIMGatewayManager().verifyFeishuCredentials(appId, appSecret);
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : '验证失败' };
    }
  });

  // GitHub Copilot device code authentication handlers
  ipcMain.handle('github-copilot:request-device-code', async () => {
    const { requestDeviceCode } = await import('./libs/githubCopilotAuth');
    try {
      const result = await requestDeviceCode();
      return {
        userCode: result.user_code,
        verificationUri: result.verification_uri,
        deviceCode: result.device_code,
        interval: result.interval,
        expiresIn: result.expires_in,
      };
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : 'Failed to request device code');
    }
  });

  ipcMain.handle('github-copilot:poll-for-token', async (_event, { deviceCode, interval, expiresIn }: { deviceCode: string; interval: number; expiresIn: number }) => {
    const { pollForAccessToken, getCopilotToken, getGitHubUser } = await import('./libs/githubCopilotAuth');
    try {
      const githubAccessToken = await pollForAccessToken(deviceCode, interval, expiresIn);
      const githubUser = await getGitHubUser(githubAccessToken);
      const { token: copilotToken, expiresAt, baseUrl } = await getCopilotToken(githubAccessToken);
      // Store the GitHub access token for later token refresh
      getStore().set('github_copilot_github_token', githubAccessToken);
      // Register with the token manager for automatic refresh
      setCopilotTokenState({ copilotToken, baseUrl, expiresAt, githubToken: githubAccessToken });
      return { success: true, token: copilotToken, githubUser, baseUrl };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Authentication failed' };
    }
  });

  ipcMain.handle('github-copilot:cancel-polling', async () => {
    const { cancelPolling } = await import('./libs/githubCopilotAuth');
    cancelPolling();
  });

  ipcMain.handle('github-copilot:sign-out', async () => {
    getStore().delete('github_copilot_github_token');
    clearCopilotTokenState();
  });

  ipcMain.handle('github-copilot:refresh-token', async () => {
    try {
      const state = await refreshCopilotTokenNow();
      return { success: true, token: state.copilotToken, baseUrl: state.baseUrl };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Token refresh failed' };
    }
  });

  ipcMain.handle('generate-session-title', async (_event, userInput: string | null) => {
    return generateSessionTitle(userInput);
  });

  ipcMain.handle('get-recent-cwds', async (_event, limit?: number) => {
    const boundedLimit = limit ? Math.min(Math.max(limit, 1), 20) : 8;
    return getCoworkStore().listRecentCwds(boundedLimit);
  });

  ipcMain.handle('get-api-config', async () => {
    return getCurrentApiConfig();
  });

  ipcMain.handle('check-api-config', async (_event, options?: { probeModel?: boolean }) => {
    const { config, error } = resolveCurrentApiConfig();
    if (config && options?.probeModel) {
      const probe = await probeCoworkModelReadiness();
      if (probe.ok === false) {
        return { hasConfig: false, config: null, error: probe.error };
      }
    }
    return { hasConfig: config !== null, config, error };
  });

  ipcMain.handle('save-api-config', async (_event, config: {
    apiKey: string;
    baseURL: string;
    model: string;
    apiType?: 'anthropic' | 'openai';
  }) => {
    try {
      saveCoworkApiConfig(config);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to save API config',
      };
    }
  });

  // Dialog handlers
  ipcMain.handle('dialog:selectDirectory', async (event) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);
    const dialogOptions = {
      properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
    };
    const result = ownerWindow
      ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled || result.filePaths.length === 0) {
      return { success: true, path: null };
    }
    return { success: true, path: result.filePaths[0] };
  });

  ipcMain.handle('dialog:selectFile', async (event, options?: { title?: string; filters?: { name: string; extensions: string[] }[] }) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);
    const dialogOptions = {
      properties: ['openFile'] as ('openFile')[],
      title: options?.title,
      filters: options?.filters,
    };
    const result = ownerWindow
      ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled || result.filePaths.length === 0) {
      return { success: true, path: null };
    }
    return { success: true, path: result.filePaths[0] };
  });

  ipcMain.handle('dialog:selectFiles', async (event, options?: { title?: string; filters?: { name: string; extensions: string[] }[] }) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);
    const dialogOptions = {
      properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[],
      title: options?.title,
      filters: options?.filters,
    };
    const result = ownerWindow
      ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled || result.filePaths.length === 0) {
      return { success: true, paths: [] };
    }
    return { success: true, paths: result.filePaths };
  });

  ipcMain.handle(
    'dialog:saveInlineFile',
    async (
      _event,
      options?: { dataBase64?: string; fileName?: string; mimeType?: string; cwd?: string }
    ) => {
      try {
        const dataBase64 = typeof options?.dataBase64 === 'string' ? options.dataBase64.trim() : '';
        if (!dataBase64) {
          return { success: false, path: null, error: 'Missing file data' };
        }

        const buffer = Buffer.from(dataBase64, 'base64');
        if (!buffer.length) {
          return { success: false, path: null, error: 'Invalid file data' };
        }
        if (buffer.length > MAX_INLINE_ATTACHMENT_BYTES) {
          return {
            success: false,
            path: null,
            error: `File too large (max ${Math.floor(MAX_INLINE_ATTACHMENT_BYTES / (1024 * 1024))}MB)`,
          };
        }

        const dir = resolveInlineAttachmentDir(options?.cwd);
        await fs.promises.mkdir(dir, { recursive: true });

        const safeFileName = sanitizeAttachmentFileName(options?.fileName);
        const extension = inferAttachmentExtension(safeFileName, options?.mimeType);
        const baseName = extension ? safeFileName.slice(0, -extension.length) : safeFileName;
        const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const finalName = `${baseName || 'attachment'}-${uniqueSuffix}${extension}`;
        const outputPath = path.join(dir, finalName);

        await fs.promises.writeFile(outputPath, buffer);
        return { success: true, path: outputPath };
      } catch (error) {
        return {
          success: false,
          path: null,
          error: error instanceof Error ? error.message : 'Failed to save inline file',
        };
      }
    }
  );

  // Read a local file as a data URL (data:<mime>;base64,...)
  const MAX_READ_AS_DATA_URL_BYTES = 20 * 1024 * 1024;
  const MIME_BY_EXT: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml',
    '.tiff': 'image/tiff',
    '.tif': 'image/tiff',
    '.ico': 'image/x-icon',
    '.avif': 'image/avif',
  };
  ipcMain.handle(
    'dialog:readFileAsDataUrl',
    async (_event, filePath?: string): Promise<{ success: boolean; dataUrl?: string; error?: string }> => {
      try {
        if (typeof filePath !== 'string' || !filePath.trim()) {
          return { success: false, error: 'Missing file path' };
        }
        const resolvedPath = path.resolve(filePath.trim());
        const stat = await fs.promises.stat(resolvedPath);
        if (!stat.isFile()) {
          return { success: false, error: 'Not a file' };
        }
        if (stat.size > MAX_READ_AS_DATA_URL_BYTES) {
          return {
            success: false,
            error: `File too large (max ${Math.floor(MAX_READ_AS_DATA_URL_BYTES / (1024 * 1024))}MB)`,
          };
        }
        const buffer = await fs.promises.readFile(resolvedPath);
        const ext = path.extname(resolvedPath).toLowerCase();
        const mimeType = MIME_BY_EXT[ext] || 'application/octet-stream';
        const base64 = buffer.toString('base64');
        return { success: true, dataUrl: `data:${mimeType};base64,${base64}` };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to read file',
        };
      }
    }
  );

  // Shell handlers - 打开文件/文件夹
  ipcMain.handle('shell:openPath', async (_event, filePath: string) => {
    try {
      const normalizedPath = normalizeWindowsShellPath(filePath);
      const result = await shell.openPath(normalizedPath);
      if (result) {
        // 如果返回非空字符串，表示打开失败
        return { success: false, error: result };
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle('shell:showItemInFolder', async (_event, filePath: string) => {
    try {
      const normalizedPath = normalizeWindowsShellPath(filePath);
      shell.showItemInFolder(normalizedPath);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle('shell:openExternal', async (_event, url: string) => {
    try {
      await shell.openExternal(url);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  // App update download & install
  ipcMain.handle('appUpdate:download', async (event, url: string) => {
    // Block downloads in enterprise mode
    const enterprise = getStore().get<{ disableUpdate?: boolean }>('enterprise_config');
    if (enterprise?.disableUpdate) {
      return { success: false, error: 'Updates are managed by enterprise' };
    }
    try {
      const filePath = await downloadUpdate(url, (progress) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('appUpdate:downloadProgress', progress);
        }
      });
      return { success: true, filePath };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Download failed' };
    }
  });

  ipcMain.handle('appUpdate:cancelDownload', async () => {
    const cancelled = cancelActiveDownload();
    return { success: cancelled };
  });

  ipcMain.handle('appUpdate:install', async (_event, filePath: string) => {
    try {
      await installUpdate(filePath);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Installation failed' };
    }
  });

  // Helper: detect if a URL belongs to GitHub Copilot and apply token refresh on 401.
  const isCopilotUrl = (url: string) =>
    url.includes('githubcopilot.com');
  const retryCopilotWithRefreshedToken = async (
    opts: { url: string; method: string; headers: Record<string, string>; body?: string },
  ): Promise<{ headers: Record<string, string>; retried: boolean }> => {
    try {
      const state = await refreshCopilotTokenNow();
      const refreshedHeaders = { ...opts.headers, Authorization: `Bearer ${state.copilotToken}` };
      console.log('[CopilotRetry] token refreshed, retrying request');
      return { headers: refreshedHeaders, retried: true };
    } catch (err) {
      console.warn('[CopilotRetry] token refresh failed, not retrying:', err);
      return { headers: opts.headers, retried: false };
    }
  };

  // API 代理处理程序 - 解决 CORS 问题
  ipcMain.handle('api:fetch', async (_event, options: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
  }) => {
    console.log(`[api:fetch] ${options.method} ${options.url}, headers: ${JSON.stringify(options.headers)}, body: ${options.body}`);

    const doFetch = async (headers: Record<string, string>) => {
      const response = await session.defaultSession.fetch(options.url, {
        method: options.method,
        headers,
        body: options.body,
      });

      const contentType = response.headers.get('content-type') || '';
      let data: string | object;

      if (contentType.includes('text/event-stream')) {
        data = await response.text();
      } else if (contentType.includes('application/json')) {
        data = await response.json();
      } else {
        data = await response.text();
      }

      return {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        headers: Object.fromEntries(response.headers.entries()),
        data,
      };
    };

    try {
      let result = await doFetch(options.headers);
      console.log(`[api:fetch] ${options.method} ${options.url} -> ${result.status} ${result.statusText}`, typeof result.data === 'object' ? JSON.stringify(result.data) : result.data);

      // Auto-retry once for Copilot 401/403
      if (!result.ok && (result.status === 401 || result.status === 403) && isCopilotUrl(options.url)) {
        console.log('[api:fetch] Copilot auth error, attempting token refresh and retry');
        const { headers: refreshedHeaders, retried } = await retryCopilotWithRefreshedToken(options);
        if (retried) {
          result = await doFetch(refreshedHeaders);
          console.log(`[api:fetch] retry -> ${result.status} ${result.statusText}`);
        }
      }

      return result;
    } catch (error) {
      console.error(`[api:fetch] ${options.method} ${options.url} -> ERROR:`, error instanceof Error ? error.message : error);
      return {
        ok: false,
        status: 0,
        statusText: error instanceof Error ? error.message : 'Network error',
        headers: {},
        data: null,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  // SSE 流式 API 代理
  ipcMain.handle('api:stream', async (event, options: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
    requestId: string;
  }) => {
    const controller = new AbortController();

    // 存储 controller 以便后续取消
    activeStreamControllers.set(options.requestId, controller);

    try {
      let response = await session.defaultSession.fetch(options.url, {
        method: options.method,
        headers: options.headers,
        body: options.body,
        signal: controller.signal,
      });

      // Auto-retry once for Copilot 401/403
      if (!response.ok && (response.status === 401 || response.status === 403) && isCopilotUrl(options.url)) {
        console.log('[api:stream] Copilot auth error, attempting token refresh and retry');
        const { headers: refreshedHeaders, retried } = await retryCopilotWithRefreshedToken(options);
        if (retried) {
          response = await session.defaultSession.fetch(options.url, {
            method: options.method,
            headers: refreshedHeaders,
            body: options.body,
            signal: controller.signal,
          });
          console.log(`[api:stream] retry -> ${response.status} ${response.statusText}`);
        }
      }

      if (!response.ok) {
        const errorData = await response.text();
        activeStreamControllers.delete(options.requestId);
        return {
          ok: false,
          status: response.status,
          statusText: response.statusText,
          error: errorData,
        };
      }

      if (!response.body) {
        activeStreamControllers.delete(options.requestId);
        return {
          ok: false,
          status: response.status,
          statusText: 'No response body',
        };
      }

      // 读取流式响应并通过 IPC 发送
      const reader = response.body.getReader();
      const decoder = new TextDecoder();

      const readStream = async () => {
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) {
              event.sender.send(`api:stream:${options.requestId}:done`);
              break;
            }
            const chunk = decoder.decode(value);
            event.sender.send(`api:stream:${options.requestId}:data`, chunk);
          }
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') {
            event.sender.send(`api:stream:${options.requestId}:abort`);
          } else {
            event.sender.send(`api:stream:${options.requestId}:error`,
              error instanceof Error ? error.message : 'Stream error');
          }
        } finally {
          activeStreamControllers.delete(options.requestId);
        }
      };

      // 异步读取流，立即返回成功状态
      readStream();

      return {
        ok: true,
        status: response.status,
        statusText: response.statusText,
      };
    } catch (error) {
      activeStreamControllers.delete(options.requestId);
      return {
        ok: false,
        status: 0,
        statusText: error instanceof Error ? error.message : 'Network error',
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  // 取消流式请求
  ipcMain.handle('api:stream:cancel', (_event, requestId: string) => {
    const controller = activeStreamControllers.get(requestId);
    if (controller) {
      controller.abort();
      activeStreamControllers.delete(requestId);
      return true;
    }
    return false;
  });

  // ─── end OAuth ───

  // 企微 SDK 授权弹窗白名单域名
  const WECOM_AUTH_HOSTNAMES = new Set([
    'work.weixin.qq.com',
    'open.work.weixin.qq.com',
    'wwcdn.weixin.qq.com',
  ]);

  const isWecomAuthUrl = (url: string): boolean => {
    try {
      const hostname = new URL(url).hostname;
      return WECOM_AUTH_HOSTNAMES.has(hostname);
    } catch {
      return false;
    }
  };

  // 设置 Content Security Policy
  const setContentSecurityPolicy = () => {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      // 跳过企微授权页面，让其使用自身的 CSP（否则外部脚本被阻止导致空白页）
      if (isWecomAuthUrl(details.url)) {
        callback({ responseHeaders: details.responseHeaders });
        return;
      }

      const devPort = process.env.ELECTRON_START_URL?.match(/:(\d+)/)?.[1] || '5175';
      const cspDirectives = [
        "default-src 'self'",
        isDev ? `script-src 'self' 'unsafe-inline' http://localhost:${devPort} ws://localhost:${devPort}` : "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: https: http: localfile:",
        // 允许连接到所有域名，不做限制
        "connect-src *",
        "font-src 'self' data:",
        "media-src 'self'",
        "worker-src 'self' blob:",
        "frame-src 'self'"
      ];

      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': cspDirectives.join('; ')
        }
      });
    });
  };

  // 创建主窗口
  const createWindow = () => {
    // 如果窗口已经存在，就不再创建新窗口
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      if (!mainWindow.isFocused()) mainWindow.focus();
      return;
    }

    mainWindow = new BrowserWindow({
      width: 1200,
      height: 800,
      title: APP_NAME,
      icon: getAppIconPath(),
      // 根据平台设置标题栏样式
      ...(isMac
        ? {
            titleBarStyle: 'hiddenInset' as const,
            trafficLightPosition: { x: 12, y: 20 },
          }
        : isWindows
          ? {
              frame: false,
              titleBarStyle: 'hidden' as const,
            }
          : {
            titleBarStyle: 'hidden' as const,
            titleBarOverlay: getTitleBarOverlayOptions(),
          }),
      // 网页安全偏好设置
      webPreferences: {
        nodeIntegration: false, // 禁用 Node.js 集成
        contextIsolation: true, // 启用上下文隔离
        sandbox: true, // 启用沙箱
        webSecurity: true, // 启用 Web 安全
        preload: PRELOAD_PATH, // 预加载脚本路径
        backgroundThrottling: false, // 禁用后台节流
        devTools: isDev, // 开发模式启用开发者工具
        spellcheck: false, // 禁用拼写检查
        enableWebSQL: false, // 禁用 WebSQL
        autoplayPolicy: 'document-user-activation-required', // 自动播放策略
        disableDialogs: true, // 禁用对话框
        navigateOnDragDrop: false // 禁用拖放导航
      },
      // 根据主题设置背景色
      backgroundColor: getInitialTheme() === 'dark' ? '#0F1117' : '#F8F9FB',
      show: false, // 初始隐藏，等待 ready-to-show 事件
      autoHideMenuBar: true, // 自动隐藏菜单栏
      enableLargerThanScreen: false // 禁止窗口大于屏幕
    });

    // 设置 macOS Dock 图标（开发模式下 Electron 默认图标不是应用 Logo）
    if (isMac && isDev) {
      const iconPath = path.join(__dirname, '../build/icons/png/icon_256x256.png');
      const dock = app.dock;
      if (dock && fs.existsSync(iconPath)) {
        dock.setIcon(nativeImage.createFromPath(iconPath));
      }
    }

    // 禁用窗口菜单
    mainWindow.setMenu(null);

    // 处理 window.open 请求（企微 SDK 授权弹窗等）
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (isWecomAuthUrl(url)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 950,
            height: 640,
            title: '企业微信授权',
            autoHideMenuBar: true,
            webPreferences: {
              nodeIntegration: false,
              contextIsolation: true,
              sandbox: true,
            },
          },
        };
      }
      shell.openExternal(url);
      return { action: 'deny' };
    });

    // 监听子窗口创建事件（企微授权弹窗安全限制）
    mainWindow.webContents.on('did-create-window', (childWindow) => {
      // 限制子窗口只能导航到企微域名，防止被劫持到其他站点
      childWindow.webContents.on('will-navigate', (event, navUrl) => {
        if (!isWecomAuthUrl(navUrl)) {
          event.preventDefault();
        }
      });
    });

    // 设置窗口的最小尺寸
    mainWindow.setMinimumSize(800, 600);

    // 设置窗口加载超时
    const loadTimeout = setTimeout(() => {
      if (mainWindow && mainWindow.webContents.isLoadingMainFrame()) {
        console.log('Window load timed out, attempting to reload...');
        scheduleReload('load-timeout');
      }
    }, 30000);

    // 清除超时
    mainWindow.webContents.once('did-finish-load', () => {
      clearTimeout(loadTimeout);
    });
    mainWindow.webContents.on('did-finish-load', () => {
      const targetWindow = mainWindow;
      emitWindowState();
      if (openClawEngineManager && targetWindow && !targetWindow.isDestroyed()) {
        targetWindow.webContents.send('openclaw:engine:onProgress', openClawEngineManager.getStatus());
      }
    });

    // 处理窗口关闭
    mainWindow.on('close', (e) => {
      // 开发模式下关闭窗口会退出应用，生产模式下隐藏到托盘
      if (mainWindow && !isQuitting && !isDev) {
        e.preventDefault();
        mainWindow.hide();
      }
    });

    // 处理渲染进程崩溃或退出
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
      console.error('Window render process gone:', details);
      scheduleReload('webContents-crashed');
    });

    if (isDev) {
      // 开发环境：加载开发服务器 URL
      const maxRetries = 3;
      let retryCount = 0;

      const tryLoadURL = () => {
        mainWindow?.loadURL(DEV_SERVER_URL).catch((err) => {
          console.error('Failed to load URL:', err);
          retryCount++;

          if (retryCount < maxRetries) {
            console.log(`Retrying to load URL (${retryCount}/${maxRetries})...`);
            setTimeout(tryLoadURL, 3000);
          } else {
            console.error('Failed to load URL after maximum retries');
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.loadFile(path.join(__dirname, '../resources/error.html'));
            }
          }
        });
      };

      tryLoadURL();

      // 打开开发者工具
      mainWindow.webContents.openDevTools();
    } else {
      // 生产环境：加载打包后的 HTML 文件
      mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
    }

    // 添加错误处理
    mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
      console.error('Page failed to load:', errorCode, errorDescription);
      // 如果加载失败，尝试重新加载
      if (isDev) {
        setTimeout(() => {
          scheduleReload('did-fail-load');
        }, 3000);
      }
    });

    // 当窗口关闭时，清除引用
    mainWindow.on('closed', () => {
      mainWindow = null;
    });

    // 转发窗口状态变化事件
    const forwardWindowState = () => emitWindowState();
    mainWindow.on('maximize', forwardWindowState);
    mainWindow.on('unmaximize', forwardWindowState);
    mainWindow.on('enter-full-screen', forwardWindowState);
    mainWindow.on('leave-full-screen', forwardWindowState);
    mainWindow.on('focus', forwardWindowState);
    mainWindow.on('blur', forwardWindowState);

    // 等待内容加载完成后再显示窗口
    mainWindow.once('ready-to-show', () => {
      emitWindowState();
      // 开机自启时不显示窗口，仅显示托盘图标
      if (!isAutoLaunched()) {
        mainWindow?.show();
      }
      // 从 Store 初始化主进程 i18n 语言设置
      const initLang = getStore().get<{ language?: string }>('app_config')?.language;
      setLanguage(initLang === 'en' ? 'en' : 'zh');
      // 窗口就绪后创建系统托盘
      createTray(() => mainWindow);

      // 窗口就绪后启动定时任务轮询
      (async () => {
        try {
          getCronJobService().startPolling();
        } catch (err) {
          console.warn('[Main] CronJobService not available yet, will start polling when OpenClaw is ready:', err);
        }

        // 一次性迁移：将定时任务从旧版 SQLite 表迁移到 OpenClaw 网关
        migrateScheduledTasksToOpenclaw({
          db: getStore().getDatabase(),
          getKv: (key) => getStore().get(key),
          setKv: (key, value) => getStore().set(key, value),
          cronJobService: getCronJobService(),
        }).catch((err) => {
          console.warn('[Main] Scheduled tasks migration failed:', err);
        });

        // One-time migration: copy legacy run history to OpenClaw cron/runs/ JSONL files.
        migrateScheduledTaskRunsToOpenclaw({
          db: getStore().getDatabase(),
          getKv: (key) => getStore().get(key),
          setKv: (key, value) => getStore().set(key, value),
          openclawStateDir: getOpenClawEngineManager().getStateDir(),
        }).catch((err) => {
          console.warn('[Main] Scheduled task run history migration failed:', err);
        });
      })();
    });
  };

  let isCleanupFinished = false;
  let isCleanupInProgress = false;

  const runAppCleanup = async (): Promise<void> => {
    console.log('[Main] App is quitting, starting cleanup...');
    destroyTray();
    skillManager?.stopWatching();

    // Stop Cowork sessions without blocking shutdown.
    if (coworkEngineRouter) {
      console.log('[Main] Stopping cowork sessions...');
      coworkEngineRouter.stopAllSessions();
    }

    await stopCoworkOpenAICompatProxy().catch((error) => {
      console.error('Failed to stop OpenAI compatibility proxy:', error);
    });

    stopOpenClawTokenProxy();

    // Stop skill services.
    const skillServices = getSkillServiceManager();
    await skillServices.stopAll();

    // Stop all IM gateways gracefully.
    if (imGatewayManager) {
      await imGatewayManager.stopAll().catch(err => {
        console.error('[IM Gateway] Error stopping gateways on quit:', err);
      });
    }

    if (openClawEngineManager) {
      await openClawEngineManager.stopGateway().catch((error) => {
        console.error('[OpenClaw] Failed to stop gateway on quit:', error);
      });
    }

    // Stop the cron job polling
    try {
      getCronJobService().stopPolling();
    } catch {
      // CronJobService may not have been initialized — safe to ignore.
    }

    // Close the SQLite database to flush the WAL and release the file lock.
    try {
      getStore().close();
    } catch {
      // Store may not have been initialized — safe to ignore.
    }
  };

  app.on('before-quit', (e) => {
    if (isCleanupFinished) return;

    e.preventDefault();
    if (isCleanupInProgress) {
      return;
    }

    isCleanupInProgress = true;
    isQuitting = true;

    void runAppCleanup()
      .catch((error) => {
        console.error('[Main] Cleanup error:', error);
      })
      .finally(() => {
        isCleanupFinished = true;
        isCleanupInProgress = false;
        app.exit(0);
      });
  });

  const handleTerminationSignal = (signal: NodeJS.Signals) => {
    if (isCleanupFinished || isCleanupInProgress) {
      return;
    }
    console.log(`[Main] Received ${signal}, running cleanup before exit...`);
    isCleanupInProgress = true;
    isQuitting = true;
    void runAppCleanup()
      .catch((error) => {
        console.error(`[Main] Cleanup error during ${signal}:`, error);
      })
      .finally(() => {
        isCleanupFinished = true;
        isCleanupInProgress = false;
        app.exit(0);
      });
  };

  process.once('SIGINT', () => handleTerminationSignal('SIGINT'));
  process.once('SIGTERM', () => handleTerminationSignal('SIGTERM'));

  // 初始化应用
  const initApp = async () => {
    console.log('[Main] initApp: waiting for app.whenReady()');
    await app.whenReady();
    console.log('[Main] initApp: app is ready');

    // Note: Calendar permission is checked on-demand when calendar operations are requested
    // We don't trigger permission dialogs at startup to avoid annoying users

    // Ensure default working directory exists
    const defaultProjectDir = path.join(os.homedir(), 'WaoClawAI', 'project');
    if (!fs.existsSync(defaultProjectDir)) {
      fs.mkdirSync(defaultProjectDir, { recursive: true });
      console.log('Created default project directory:', defaultProjectDir);
    }
    console.log('[Main] initApp: default project dir ensured');

    await ensureWindowsBundledResourcesReady();
    console.log('[Main] initApp: first-run resource extraction check done');

    // 注册 localfile:// 自定义协议，用于安全加载本地文件（图片等）
    protocol.handle('localfile', (request) => {
      const url = new URL(request.url);
      const filePath = decodeURIComponent(url.pathname);
      return net.fetch(`file://${filePath}`);
    });

    console.log('[Main] initApp: starting initStore()');
    store = await initStore();
    console.log('[Main] initApp: store initialized');
    refreshEndpointsTestMode(store);

    // Defensive recovery: app may be force-closed during execution and leave
    // stale running flags in DB. Normalize them on startup.
    const resetCount = getCoworkStore().resetRunningSessions();
    console.log('[Main] initApp: resetRunningSessions done, count:', resetCount);
    if (resetCount > 0) {
      console.log(`[Main] Reset ${resetCount} stuck cowork session(s) from running -> idle`);
    }
    // Inject store getter into claudeSettings
    setStoreGetter(() => store);
    // Inject auth getters for WaoClawAI-server provider routing
    // The getter proactively triggers a background token refresh when the
    // accessToken is within 5 minutes of expiry, so that the SDK always
    // gets a fresh token without blocking.
    //
    // refreshOnce() is the single entry-point for all token refresh paths
    // (proactive, proxy 401/403 retry). It deduplicates concurrent calls via
    // pendingTokenRefresh so that rolling refresh tokens are never consumed twice.
    const refreshOnce = async (reason: string): Promise<string | null> => {
      if (pendingTokenRefresh) {
        return pendingTokenRefresh;
      }
      let resolvedToken: string | null = null;
      pendingTokenRefresh = (async () => {
        try {
          const tokens = getAuthTokens();
          if (!tokens?.refreshToken) return null;
          const serverBaseUrl = getServerApiBaseUrl();
          const resp = await net.fetch(`${serverBaseUrl}/api/auth/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refreshToken: tokens.refreshToken }),
          });
          if (resp.ok) {
            const body = await resp.json() as { code: number; data: { accessToken: string; refreshToken?: string } };
            if (body.code === 0 && body.data) {
              saveAuthTokens(body.data.accessToken, body.data.refreshToken || tokens.refreshToken);
              console.log(`[Auth] token refresh succeeded (reason: ${reason})`);
              resolvedToken = body.data.accessToken;
              // Token proxy handles fresh tokens dynamically — no need
              // to restart the gateway on token refresh.
              syncOpenClawConfig({ reason: `token-refresh:${reason}`, restartGatewayIfRunning: false }).catch((err) => {
                console.warn('[Auth] post-refresh OpenClaw config sync failed:', err);
              });
            }
          }
        } catch (err) {
          console.warn(`[Auth] token refresh failed (reason: ${reason}):`, err);
        } finally {
          pendingTokenRefresh = null;
        }
        return resolvedToken;
      })();
      return pendingTokenRefresh;
    };

    setAuthTokensGetter(() => {
      const tokens = getAuthTokens();
      if (!tokens) return null;
      // Check if accessToken is close to expiry and trigger background refresh
      try {
        const payload = JSON.parse(Buffer.from(tokens.accessToken.split('.')[1], 'base64').toString());
        const expiresAt = payload.exp * 1000;
        if (expiresAt - Date.now() < 5 * 60 * 1000) {
          void refreshOnce('proactive'); // fire-and-forget
        }
      } catch { /* unable to parse JWT, return token as-is */ }
      return tokens;
    });
    setServerBaseUrlGetter(() => getServerApiBaseUrl());

    // Initialize Copilot token manager and restore token state if available
    initCopilotTokenManager(getStore);
    const storedGithubToken = getStore().get('github_copilot_github_token') as string | undefined;
    if (storedGithubToken) {
      import('./libs/githubCopilotAuth').then(({ getCopilotToken }) =>
        getCopilotToken(storedGithubToken).then(({ token, expiresAt, baseUrl }) => {
          setCopilotTokenState({ copilotToken: token, baseUrl, expiresAt, githubToken: storedGithubToken });
          console.log('[Main] restored Copilot token state from stored GitHub token');
        })
      ).catch((err) => {
        console.warn('[Main] failed to restore Copilot token on startup:', err);
      });
    }

    registerProxyTokenRefresher('WaoClawAI-server', async () => {
      const tokens = getAuthTokens();
      if (!tokens?.refreshToken) return null;
      const serverBaseUrl = getServerApiBaseUrl();
      try {
        const resp = await net.fetch(`${serverBaseUrl}/api/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: tokens.refreshToken }),
        });
        if (resp.ok) {
          const body = await resp.json() as { code: number; data: { accessToken: string; refreshToken?: string } };
          if (body.code === 0 && body.data) {
            saveAuthTokens(body.data.accessToken, body.data.refreshToken || tokens.refreshToken);
            console.log('[Auth] proxy token refresh succeeded');
            return body.data.accessToken;
          }
        }
      } catch (err) {
        console.warn('[Auth] proxy token refresh failed:', err);
      }
      return null;
    });

    registerProxyTokenRefresher('github-copilot', async () => {
      try {
        const { refreshCopilotTokenNow } = await import('./libs/copilotTokenManager');
        const refreshed = await refreshCopilotTokenNow();
        return refreshed.copilotToken;
      } catch (err) {
        console.warn('[Auth] Copilot proxy token refresh failed:', err);
        return null;
      }
    });

    // Start the lightweight token proxy before OpenClaw config sync so that
    // WaoClawAI-server provider can use the proxy URL in its config.
    try {
      await startOpenClawTokenProxy({
        getAuthTokens,
        refreshToken: refreshOnce,
        getServerBaseUrl: getServerApiBaseUrl,
      });
      console.log('[Main] OpenClaw token proxy started');
    } catch (err) {
      console.warn('[Main] OpenClaw token proxy failed to start (non-fatal):', err);
    }

    // Enterprise config sync — must run before openclawConfigSync
    // so enterprise data is in SQLite when the config is generated.
    const enterpriseConfigPath = resolveEnterpriseConfigPath();
    if (enterpriseConfigPath) {
      try {
        const imStoreInstance = getIMGatewayManager().getIMStore();
        const mcpStoreInstance = getMcpStore();
        syncEnterpriseConfig(
          enterpriseConfigPath,
          store,
          imStoreInstance,
          (server) => {
            const existing = mcpStoreInstance.listServers().find(s => s.name === server.name);
            if (existing) {
              mcpStoreInstance.updateServer(existing.id, {
                name: server.name,
                description: server.description,
                transportType: server.transportType as 'stdio' | 'sse' | 'http',
                command: server.command,
                args: server.args,
                env: server.env,
              });
            } else {
              mcpStoreInstance.createServer({
                name: server.name,
                description: server.description,
                transportType: server.transportType as 'stdio' | 'sse' | 'http',
                command: server.command,
                args: server.args,
                env: server.env,
              });
            }
          },
          () => {
            // Clear all MCP servers (for overwrite mode)
            for (const s of mcpStoreInstance.listServers()) {
              mcpStoreInstance.deleteServer(s.id);
            }
          },
          (config) => {
            const cs = getCoworkStore();
            cs.setConfig(config);
          },
          () => {
            const cs = getCoworkStore();
            return cs.getConfig().workingDirectory;
          },
        );
      } catch (error) {
        console.error('[Enterprise] config sync failed:', error);
      }
    } else {
      // No enterprise config package found — clear any previously stored config
      // so the app exits enterprise mode after the package is removed.
      const hadEnterprise = store.get('enterprise_config');
      if (hadEnterprise) {
        store.delete('enterprise_config');
        // Reset executionMode to default so sandbox mode reverts to "off".
        const cs = getCoworkStore();
        cs.setConfig({ executionMode: 'local' });
        console.log('[Enterprise] config package removed, cleared enterprise mode and reset executionMode');
      }
    }

    bindCoworkRuntimeForwarder();
    bindOpenClawStatusForwarder();

    const defaultAgentModelRef = resolveDefaultAgentModelRef();
    const backfilledAgentModels = getCoworkStore().backfillEmptyAgentModels(defaultAgentModelRef);
    const qualifiedAgentModels = migrateAgentModelRefs();
    if (backfilledAgentModels > 0 || qualifiedAgentModels > 0) {
      console.log(
        `[Main] migrated agent model bindings: backfilled=${backfilledAgentModels}, qualified=${qualifiedAgentModels}`,
      );
    }

    const startupSync = await syncOpenClawConfig({
      reason: 'startup',
      restartGatewayIfRunning: false,
    });
    if (!startupSync.success) {
      console.error('[OpenClaw] Startup config sync failed:', startupSync.error);
    }
    if (resolveCoworkAgentEngine() === 'openclaw') {
      void ensureOpenClawRunningForCowork().then(() => {
        // Start cron polling once the gateway is confirmed running.
        try {
          getCronJobService().startPolling();
        } catch (err) {
          console.warn('[Main] CronJobService not available after OpenClaw startup:', err);
        }
      }).catch((error) => {
        console.error('[OpenClaw] Failed to auto-start gateway on app startup:', error);
      });
    }

    console.log('[Main] initApp: setStoreGetter done');
    const manager = getSkillManager();
    console.log('[Main] initApp: getSkillManager done');

    // When skills change (install/enable/disable/delete), re-sync AGENTS.md
    // so OpenClaw's IM channel agents pick up the latest skill list.
    manager.onSkillsChanged(() => {
      syncOpenClawConfig({ reason: 'skills-changed' }).catch((error) => {
        console.warn('[Main] Failed to sync OpenClaw config after skills change:', error);
      });
    });

    // Non-critical: sync bundled skills to user data.
    // Wrapped in try-catch so a failure here does not block window creation.
    try {
      manager.syncBundledSkillsToUserData();
      console.log('[Main] initApp: syncBundledSkillsToUserData done');
    } catch (error) {
      console.error('[Main] initApp: syncBundledSkillsToUserData failed:', error);
    }

    try {
      manager.recoverInterruptedUpgrades();
      console.log('[Main] initApp: recoverInterruptedUpgrades done');
    } catch (error) {
      console.error('[Main] initApp: recoverInterruptedUpgrades failed:', error);
    }

    try {
      const runtimeResult = await ensurePythonRuntimeReady();
      if (!runtimeResult.success) {
        console.error('[Main] initApp: ensurePythonRuntimeReady failed:', runtimeResult.error);
      } else {
        console.log('[Main] initApp: ensurePythonRuntimeReady done');
      }
    } catch (error) {
      console.error('[Main] initApp: ensurePythonRuntimeReady threw:', error);
    }

    try {
      manager.startWatching();
      console.log('[Main] initApp: startWatching done');
    } catch (error) {
      console.error('[Main] initApp: startWatching failed:', error);
    }

    // Start skill services (non-critical)
    try {
      const skillServices = getSkillServiceManager();
      console.log('[Main] initApp: getSkillServiceManager done');
      await skillServices.startAll();
      console.log('[Main] initApp: skill services started');
    } catch (error) {
      console.error('[Main] initApp: skill services failed:', error);
    }

    const appConfig = getStore().get<AppConfigSettings>('app_config');
    await applyProxyPreference(getUseSystemProxyFromConfig(appConfig));

    await startCoworkOpenAICompatProxy().catch((error) => {
      console.error('Failed to start OpenAI compatibility proxy:', error);
    });

    // Re-sync OpenClaw config after proxy is ready so that providers that route
    // through the proxy (e.g. github-copilot) get the correct baseUrl.
    if (resolveCoworkAgentEngine() === 'openclaw') {
      const proxyResync = await syncOpenClawConfig({
        reason: 'proxy-ready',
      });
      if (proxyResync.changed) {
        console.log('[Main] OpenClaw config updated after proxy ready, gateway will restart to pick up new config');
      }
    }

    // 设置安全策略
    setContentSecurityPolicy();

    // 创建窗口
    console.log('[Main] initApp: creating window');
    createWindow();
    console.log('[Main] initApp: window created');

    const startupSavedGroup = getStore().get(WsStoreKey.ConnectedGroup) as { no?: string; ws_server?: string } | undefined;
    const startupSavedAccessKey = getStore().get<string>(WsStoreKey.AccessKey);
    if (startupSavedGroup?.no && startupSavedGroup?.ws_server && startupSavedAccessKey) {
      const startupWsUrl = normalizeNodeWsUrl(startupSavedGroup.ws_server);
      console.log('[MainWs] startup reconnect triggered from persisted store');
      void connectMainWs({
        url: startupWsUrl,
        accessKey: startupSavedAccessKey,
        status: 'idle',
        no: startupSavedGroup.no,
      }).then((ok) => {
        if (!ok) {
          console.warn('[MainWs] startup reconnect failed');
        }
      });
    }

    // Windows/Linux cold start: parse deep link from process.argv
    // Always buffer since renderer is not ready yet after createWindow()
    const coldStartDeepLink = process.argv.find(arg => arg.startsWith('WaoClawAI://'));
    if (coldStartDeepLink) {
      try {
        const parsed = new URL(coldStartDeepLink);
        if (parsed.hostname === 'auth' && parsed.pathname === '/callback') {
          const code = parsed.searchParams.get('code');
          if (code) {
            pendingAuthCode = code;
          }
        }
      } catch (e) {
        console.error('[Main] Failed to parse cold-start deep link:', e);
      }
    }

    // Auto-reconnect IM bots that were enabled before restart
    getIMGatewayManager().startAllEnabled().catch((error) => {
      console.error('[IM] Failed to auto-start enabled gateways:', error);
    });

    // Reconnect OpenClaw gateway WS after system wake from sleep/suspend
    powerMonitor.on('resume', () => {
      if (openClawRuntimeAdapter) {
        openClawRuntimeAdapter.onSystemResume();
      }
    });

    // 首次启动时默认开启开机自启动（先写标记再设置，避免崩溃后重复设置）
    if (!getStore().get('auto_launch_initialized')) {
      getStore().set('auto_launch_initialized', true);
      getStore().set('auto_launch_enabled', true);
      setAutoLaunchEnabled(true);
    }

    // Restore prevent-sleep setting
    const preventSleepEnabled = getStore().get<boolean>('prevent_sleep_enabled');
    if (preventSleepEnabled) {
      try {
        preventSleepBlockerId = powerSaveBlocker.start('prevent-display-sleep');
      } catch (err) {
        console.error('[Main] Failed to start prevent-sleep blocker:', err);
      }
    }

    let lastLanguage = getStore().get<AppConfigSettings>('app_config')?.language;
    let lastUseSystemProxy = getUseSystemProxyFromConfig(getStore().get<AppConfigSettings>('app_config'));
    getStore().onDidChange<AppConfigSettings>('app_config', (newConfig, oldConfig) => {
      updateTitleBarOverlay();
      // 仅在语言变更时刷新托盘菜单文本
      const currentLanguage = newConfig?.language;
      if (currentLanguage !== lastLanguage) {
        lastLanguage = currentLanguage;
        setLanguage(currentLanguage === 'en' ? 'en' : 'zh');
        updateTrayMenu(() => mainWindow);
      }

      const previousUseSystemProxy = oldConfig
        ? getUseSystemProxyFromConfig(oldConfig)
        : lastUseSystemProxy;
      const currentUseSystemProxy = getUseSystemProxyFromConfig(newConfig);
      if (currentUseSystemProxy !== previousUseSystemProxy) {
        void applyProxyPreference(currentUseSystemProxy).then(() => {
          if (getOpenClawEngineManager().getStatus().phase === 'running') {
            void getOpenClawEngineManager().restartGateway();
          }
        });
      }
      lastUseSystemProxy = currentUseSystemProxy;
    });

    // 在 macOS 上，当点击 dock 图标时显示已有窗口或重新创建
    app.on('activate', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (!mainWindow.isVisible()) mainWindow.show();
        if (!mainWindow.isFocused()) mainWindow.focus();
        return;
      }
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });

    // 启动 benchmark
    setTimeout(() => {
      try {
        const runtime = getCoworkEngineRouter();
        const store = getCoworkStore();
        console.log('[Benchmark] Starting...');
        const benchmarkDir = path.join(app.getPath('documents'), 'WaoClawAI', 'benchmark');
        new BenchmarkRunner(runtime, store, benchmarkDir).run().catch((e: unknown) => {
          console.error('[Benchmark] Error:', e);
        });
      } catch (e) {
        console.error('[Benchmark] Failed:', e);
      }
    }, 15000);
  };

  // 启动应用
  initApp().catch(console.error);

  // 当所有窗口关闭时退出应用
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
