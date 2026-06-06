/**
 * coworkConfigStore.ts - Cowork API 配置存储模块
 * 
 * 本模块管理 Cowork 功能的 API 配置，包括：
 * - 配置加载和保存（apiKey、baseURL、model、apiType）
 * - 配置文件路径管理（userData/api-config.json）
 * - 配置验证和规范化
 * - 配置删除
 * 
 * 支持的 API 类型：
 * - anthropic: Anthropic API 格式（默认）
 * - openai: OpenAI 兼容 API 格式
 */

import { app } from 'electron';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';

/** Cowork API 类型（anthropic 或 openai） */
export type CoworkApiType = 'anthropic' | 'openai';

/** Cowork API 配置接口 */
export type CoworkApiConfig = {
  apiKey: string;
  baseURL: string;
  model: string;
  apiType?: CoworkApiType;
};

/** 配置文件名 */
const CONFIG_FILE_NAME = 'api-config.json';

/**
 * 获取配置文件路径
 * @returns 配置文件的绝对路径
 */
function getConfigPath(): string {
  const userDataPath = app.getPath('userData');
  return join(userDataPath, CONFIG_FILE_NAME);
}

/**
 * 加载 Cowork API 配置
 * @returns 配置对象或 null（文件不存在或格式错误）
 */
export function loadCoworkApiConfig(): CoworkApiConfig | null {
  try {
    const configPath = getConfigPath();
    if (!existsSync(configPath)) {
      return null;
    }

    const raw = readFileSync(configPath, 'utf8');
    const config = JSON.parse(raw) as CoworkApiConfig;
    if (config.apiKey && config.baseURL && config.model) {
      const normalizedApiType =
        config.apiType === 'openai' || config.apiType === 'anthropic'
          ? config.apiType
          : 'anthropic';
      config.apiType = normalizedApiType;
      return config;
    }

    return null;
  } catch (error) {
    console.error('[cowork-config] Failed to load API config:', error);
    return null;
  }
}

/**
 * 保存 Cowork API 配置
 * @param config - 要保存的配置对象
 * @throws 如果配置无效（缺少必填字段）
 */
export function saveCoworkApiConfig(config: CoworkApiConfig): void {
  const configPath = getConfigPath();
  const userDataPath = app.getPath('userData');

  if (!existsSync(userDataPath)) {
    mkdirSync(userDataPath, { recursive: true });
  }

  if (!config.apiKey || !config.baseURL || !config.model) {
    throw new Error('Invalid config: apiKey, baseURL, and model are required');
  }

  const normalized: CoworkApiConfig = {
    apiKey: config.apiKey.trim(),
    baseURL: config.baseURL.trim(),
    model: config.model.trim(),
    apiType: config.apiType === 'openai' ? 'openai' : 'anthropic',
  };

  writeFileSync(configPath, JSON.stringify(normalized, null, 2), 'utf8');
  console.info('[cowork-config] API config saved successfully');
}

/**
 * 删除 Cowork API 配置文件
 */
export function deleteCoworkApiConfig(): void {
  try {
    const configPath = getConfigPath();
    if (existsSync(configPath)) {
      unlinkSync(configPath);
      console.info('[cowork-config] API config deleted');
    }
  } catch (error) {
    console.error('[cowork-config] Failed to delete API config:', error);
  }
}
