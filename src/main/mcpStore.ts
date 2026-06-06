/**
 * mcpStore.ts - MCP 服务器配置存储管理
 * 
 * 本模块提供 Model Context Protocol (MCP) 服务器的增删改查功能。
 * MCP 是一种标准化协议，用于将外部工具和数据源连接到 AI 模型。
 * 
 * 存储特性：
 * - 使用 SQLite 数据库持久化存储
 * - 支持三种传输类型：stdio（标准输入输出）、SSE（服务器发送事件）、HTTP
 * - 配置信息以 JSON 格式存储在 config_json 字段中
 * - 支持内置服务器和用户自定义服务器
 * - 支持从 GitHub 和 MCP 注册表导入
 */

import crypto from 'crypto';
import Database from 'better-sqlite3';

/** MCP 服务器记录接口 */
export interface McpServerRecord {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  transportType: 'stdio' | 'sse' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  isBuiltIn: boolean;
  githubUrl?: string;
  registryId?: string;
  createdAt: number;
  updatedAt: number;
}

/** MCP 服务器表单数据接口（用于创建和更新） */
export interface McpServerFormData {
  name: string;
  description: string;
  transportType: 'stdio' | 'sse' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  isBuiltIn?: boolean;
  githubUrl?: string;
  registryId?: string;
}

/** MCP 服务器数据库行接口（内部使用） */
interface McpServerRow {
  id: string;
  name: string;
  description: string;
  enabled: number;
  transport_type: string;
  config_json: string;
  created_at: number;
  updated_at: number;
}

/** MCP 配置 JSON 结构（存储在 config_json 字段中） */
interface McpConfigJson {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  isBuiltIn?: boolean;
  githubUrl?: string;
  registryId?: string;
}

/**
 * McpStore - MCP 服务器配置存储类
 * 提供 MCP 服务器的完整 CRUD 操作
 */
export class McpStore {
  private db: Database.Database;

  /**
   * 构造函数
   * @param db - SQLite 数据库实例
   */
  constructor(db: Database.Database) {
    this.db = db;
  }

  /**
   * 反序列化数据库行为 MCP 服务器记录
   * @param row - 数据库行
   * @returns MCP 服务器记录
   */
  private deserializeRow(row: McpServerRow): McpServerRecord {
    let config: McpConfigJson = {};
    try {
      config = JSON.parse(row.config_json) as McpConfigJson;
    } catch {
      // JSON 解析失败时使用默认配置
    }

    return {
      id: row.id,
      name: row.name,
      description: row.description,
      enabled: row.enabled === 1,
      transportType: row.transport_type as 'stdio' | 'sse' | 'http',
      command: config.command,
      args: config.args,
      env: config.env,
      url: config.url,
      headers: config.headers,
      isBuiltIn: config.isBuiltIn === true,
      githubUrl: config.githubUrl,
      registryId: config.registryId,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /**
   * 序列化表单数据为 JSON 字符串
   * @param data - 表单数据（部分字段）
   * @returns JSON 字符串
   */
  private serializeConfig(data: Partial<McpServerFormData>): string {
    const config: McpConfigJson = {};
    if (data.command !== undefined) config.command = data.command;
    if (data.args !== undefined) config.args = data.args;
    if (data.env !== undefined && Object.keys(data.env).length > 0) config.env = data.env;
    if (data.url !== undefined) config.url = data.url;
    if (data.headers !== undefined && Object.keys(data.headers).length > 0) config.headers = data.headers;
    if (data.isBuiltIn) config.isBuiltIn = true;
    if (data.githubUrl) config.githubUrl = data.githubUrl;
    if (data.registryId) config.registryId = data.registryId;
    return JSON.stringify(config);
  }

  /**
   * 列出所有 MCP 服务器
   * @returns MCP 服务器记录数组，按创建时间升序排列
   */
  listServers(): McpServerRecord[] {
    const rows = this.db
      .prepare(
        'SELECT id, name, description, enabled, transport_type, config_json, created_at, updated_at FROM mcp_servers ORDER BY created_at ASC',
      )
      .all() as McpServerRow[];
    return rows.map((row) => this.deserializeRow(row));
  }

  /**
   * 获取单个 MCP 服务器
   * @param id - 服务器 ID
   * @returns MCP 服务器记录，不存在时返回 null
   */
  getServer(id: string): McpServerRecord | null {
    const row = this.db
      .prepare(
        'SELECT id, name, description, enabled, transport_type, config_json, created_at, updated_at FROM mcp_servers WHERE id = ?',
      )
      .get(id) as McpServerRow | undefined;
    if (!row) return null;
    return this.deserializeRow(row);
  }

  /**
   * 创建新的 MCP 服务器
   * @param data - 服务器表单数据
   * @returns 创建的服务器记录
   */
  createServer(data: McpServerFormData): McpServerRecord {
    const id = crypto.randomUUID();
    const now = Date.now();
    const configJson = this.serializeConfig(data);

    this.db
      .prepare(
        `INSERT INTO mcp_servers (id, name, description, enabled, transport_type, config_json, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(id, data.name, data.description, data.transportType, configJson, now, now);

    return this.getServer(id)!;
  }

  /**
   * 更新 MCP 服务器配置
   * @param id - 服务器 ID
   * @param data - 要更新的字段（部分字段）
   * @returns 更新后的服务器记录，不存在时返回 null
   */
  updateServer(id: string, data: Partial<McpServerFormData>): McpServerRecord | null {
    const existing = this.getServer(id);
    if (!existing) return null;

    const now = Date.now();
    // 合并现有数据和新数据
    const merged: McpServerFormData = {
      name: data.name ?? existing.name,
      description: data.description ?? existing.description,
      transportType: data.transportType ?? existing.transportType,
      command: data.command !== undefined ? data.command : existing.command,
      args: data.args !== undefined ? data.args : existing.args,
      env: data.env !== undefined ? data.env : existing.env,
      url: data.url !== undefined ? data.url : existing.url,
      headers: data.headers !== undefined ? data.headers : existing.headers,
      isBuiltIn: data.isBuiltIn !== undefined ? data.isBuiltIn : existing.isBuiltIn,
      githubUrl: data.githubUrl !== undefined ? data.githubUrl : existing.githubUrl,
      registryId: data.registryId !== undefined ? data.registryId : existing.registryId,
    };

    const configJson = this.serializeConfig(merged);

    this.db
      .prepare(
        `UPDATE mcp_servers SET name = ?, description = ?, transport_type = ?, config_json = ?, updated_at = ? WHERE id = ?`,
      )
      .run(merged.name, merged.description, merged.transportType, configJson, now, id);

    return this.getServer(id);
  }

  /**
   * 删除 MCP 服务器
   * @param id - 服务器 ID
   * @returns 是否删除成功
   */
  deleteServer(id: string): boolean {
    const existing = this.getServer(id);
    if (!existing) return false;

    this.db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
    return true;
  }

  /**
   * 设置 MCP 服务器的启用状态
   * @param id - 服务器 ID
   * @param enabled - 是否启用
   * @returns 是否更新成功
   */
  setEnabled(id: string, enabled: boolean): boolean {
    const existing = this.getServer(id);
    if (!existing) return false;

    const now = Date.now();
    this.db
      .prepare('UPDATE mcp_servers SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, now, id);
    return true;
  }

  /**
   * 获取所有已启用的 MCP 服务器
   * @returns 已启用的服务器记录数组，按创建时间升序排列
   */
  getEnabledServers(): McpServerRecord[] {
    const rows = this.db
      .prepare(
        'SELECT id, name, description, enabled, transport_type, config_json, created_at, updated_at FROM mcp_servers WHERE enabled = 1 ORDER BY created_at ASC',
      )
      .all() as McpServerRow[];
    return rows.map((row) => this.deserializeRow(row));
  }
}
