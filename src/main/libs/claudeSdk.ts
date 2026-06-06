/**
 * claudeSdk.ts - Claude SDK 动态加载模块
 * 
 * 本模块负责在运行时动态加载 Claude Agent SDK，包括：
 * - 打包环境和开发环境的 SDK 路径解析
 * - 使用 Function 构造器进行 ESM 动态导入
 * - SDK 加载失败时的错误处理和日志记录
 * - 单例模式：SDK 只加载一次，后续调用返回缓存的 Promise
 * 
 * 路径解析策略：
 * - 打包环境：从 resourcesPath/app.asar.unpacked/node_modules 加载
 * - 开发环境：从项目根目录的 node_modules 加载
 * 
 * 技术背景：
 * - Claude SDK 是 ESM 模块，而 Electron 主进程使用 CJS
 * - 使用 new Function('return import(specifier)') 绕过 CJS 限制
 * - 使用 pathToFileURL 将文件路径转换为 file:// URL
 */

import { app } from 'electron';
import { existsSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { coworkLog } from './coworkLogger';

/** Claude SDK 模块类型 */
export type ClaudeSdkModule = typeof import('@anthropic-ai/claude-agent-sdk');

/** Claude SDK 加载 Promise 缓存（单例） */
let claudeSdkPromise: Promise<ClaudeSdkModule> | null = null;

/** Claude SDK 路径片段 */
const CLAUDE_SDK_PATH_PARTS = ['@anthropic-ai', 'claude-agent-sdk'];

/**
 * 获取 Claude SDK 的文件路径
 * 
 * 路径解析策略：
 * - 打包环境：从 app.asar.unpacked/node_modules 加载
 * - 开发环境：从项目根目录的 node_modules 加载
 * 
 * @returns SDK 文件的绝对路径
 */
function getClaudeSdkPath(): string {
  if (app.isPackaged) {
    return join(
      process.resourcesPath,
      'app.asar.unpacked',
      'node_modules',
      ...CLAUDE_SDK_PATH_PARTS,
      'sdk.mjs'
    );
  }

  // In development, try to find the SDK in the project root node_modules
  // app.getAppPath() might point to dist-electron or other build output directories
  // We need to look in the project root
  const appPath = app.getAppPath();
  // If appPath ends with dist-electron, go up one level
  const rootDir = appPath.endsWith('dist-electron')
    ? join(appPath, '..')
    : appPath;

  const sdkPath = join(
    rootDir,
    'node_modules',
    ...CLAUDE_SDK_PATH_PARTS,
    'sdk.mjs'
  );

  console.log('[ClaudeSDK] Resolved SDK path:', sdkPath);
  return sdkPath;
}

export function loadClaudeSdk(): Promise<ClaudeSdkModule> {
  if (!claudeSdkPromise) {
    // Use runtime dynamic import so the CJS build can load the SDK's ESM entry.
    const dynamicImport = new Function('specifier', 'return import(specifier)') as (
      specifier: string
    ) => Promise<ClaudeSdkModule>;
    const sdkPath = getClaudeSdkPath();
    const sdkUrl = pathToFileURL(sdkPath).href;
    const sdkExists = existsSync(sdkPath);

    coworkLog('INFO', 'loadClaudeSdk', 'Loading Claude SDK', {
      sdkPath,
      sdkUrl,
      sdkExists,
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
    });

    claudeSdkPromise = dynamicImport(sdkUrl).catch((error) => {
      coworkLog('ERROR', 'loadClaudeSdk', 'Failed to load Claude SDK', {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        sdkPath,
        sdkExists,
      });
      claudeSdkPromise = null;
      throw error;
    });
  }

  return claudeSdkPromise;
}
