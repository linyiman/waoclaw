/**
 * AgentManager - Agent 管理器
 * 
 * 本模块负责管理 AI Agent 的 CRUD 操作，包括：
 * - 自定义 Agent 的创建、查询、更新、删除
 * - 预设 Agent 的安装和管理
 * - 默认 Agent 的获取
 * 
 * 所有 Agent 数据都存储在 SQLite 数据库的 `agents` 表中，
 * 通过 CoworkStore 进行持久化操作。
 */

import type { Agent, CoworkStore, CreateAgentRequest, UpdateAgentRequest } from './coworkStore';
import { PRESET_AGENTS, type PresetAgent, presetToCreateRequest } from './presetAgents';

/**
 * AgentManager 类
 * 封装对 CoworkStore 中 Agent 数据的操作，提供业务逻辑层
 */
export class AgentManager {
  /** CoworkStore 实例，用于数据库操作 */
  private store: CoworkStore;

  /**
   * 构造函数
   * @param store - CoworkStore 实例，提供数据库访问能力
   */
  constructor(store: CoworkStore) {
    this.store = store;
  }

  /**
   * 获取所有 Agent 列表
   * @returns Agent 数组，包含所有已创建的 Agent
   */
  listAgents(): Agent[] {
    return this.store.listAgents();
  }

  /**
   * 根据 ID 获取单个 Agent
   * @param agentId - Agent 唯一标识符
   * @returns Agent 对象，如果不存在则返回 null
   */
  getAgent(agentId: string): Agent | null {
    return this.store.getAgent(agentId);
  }

  /**
   * 获取默认 Agent
   * 优先查找标记为默认的 Agent，如果不存在则返回第一个 Agent
   * @returns 默认 Agent 对象
   */
  getDefaultAgent(): Agent {
    const agents = this.store.listAgents();
    return agents.find(a => a.isDefault) || agents[0];
  }

  /**
   * 创建新的 Agent
   * @param request - 创建请求，包含 Agent 的名称、描述、模型等配置
   * @param defaultModel - 默认模型名称（可选），当请求中未指定模型时使用
   * @returns 新创建的 Agent 对象
   */
  createAgent(request: CreateAgentRequest, defaultModel?: string): Agent {
    return this.store.createAgent({
      ...request,
      model: request.model?.trim() || defaultModel?.trim() || '',
    });
  }

  /**
   * 更新现有 Agent 的配置
   * @param agentId - 要更新的 Agent ID
   * @param updates - 更新内容，包含需要修改的字段
   * @returns 更新后的 Agent 对象，如果 Agent 不存在则返回 null
   */
  updateAgent(agentId: string, updates: UpdateAgentRequest): Agent | null {
    return this.store.updateAgent(agentId, updates);
  }

  /**
   * 删除指定 Agent
   * @param agentId - 要删除的 Agent ID
   * @returns 是否删除成功
   */
  deleteAgent(agentId: string): boolean {
    return this.store.deleteAgent(agentId);
  }

  // ==================== 预设 Agent 管理 ====================

  /**
   * 获取尚未安装的预设 Agent 列表
   * 过滤掉已经添加到数据库中的预设 Agent
   * @returns 未安装的预设 Agent 数组
   */
  getPresetAgents(): PresetAgent[] {
    const existingAgents = this.store.listAgents();
    const existingPresetIds = new Set(
      existingAgents.filter(a => a.source === 'preset').map(a => a.presetId)
    );
    // 仅返回尚未安装的预设 Agent
    return PRESET_AGENTS.filter(p => !existingPresetIds.has(p.id));
  }

  /**
   * 获取所有预设 Agent 列表（包括已安装和未安装的）
   * @returns 所有预设 Agent 数组
   */
  getAllPresetAgents(): PresetAgent[] {
    return PRESET_AGENTS;
  }

  /**
   * 安装指定的预设 Agent
   * 如果该预设 Agent 已存在，则直接返回现有实例
   * @param presetId - 预设 Agent 的唯一标识符
   * @param defaultModel - 默认模型名称（可选）
   * @returns 安装后的 Agent 对象，如果预设不存在则返回 null
   */
  addPresetAgent(presetId: string, defaultModel?: string): Agent | null {
    const preset = PRESET_AGENTS.find(p => p.id === presetId);
    if (!preset) return null;

    // 检查是否已安装
    const existing = this.store.getAgent(preset.id);
    if (existing) return existing;

    return this.store.createAgent({
      ...presetToCreateRequest(preset),
      model: defaultModel?.trim() || '',
    });
  }
}
