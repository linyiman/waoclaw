/**
 * PowerNode 组件 - 算力节点管理组件
 * 
 * 该组件用于管理和选择远程算力节点（通过隧道连接）。
 * 用户可以从获取的节点列表中选择一个节点，将其配置为当前使用的 AI 模型服务提供者。
 * 
 * 主要功能：
 * 1. 从服务器获取隧道节点列表
 * 2. 展示节点列表（包含名称、状态、URL、模型等信息）
 * 3. 选择节点并应用配置（更新 API 配置、模型列表、代理设置等）
 * 4. 显示加载状态和错误信息
 * 5. 支持刷新节点列表
 */

import React, { useEffect, useMemo, useState } from 'react';
import { useDispatch } from 'react-redux';
import { waoApi } from '../../api';
import RefreshIcon from '../icons/Refresh';
import EmptyEmpty from '../icons/EmptyEmpty';

import { apiService } from '../../services/api';
import { getProviderDisplayName, type AppConfig } from '../../config';
import { configService } from '../../services/config';
import { setAvailableModels, setSelectedModel } from '../../store/slices/modelSlice';
import { agentService } from '../../services/agent';
import { store } from '../../store';
import { toOpenClawModelRef } from '../../utils/openclawModelRef';
import { i18nService } from '../../services/i18n';


/**
 * 隧道节点项的类型定义
 * 
 * @property client_id - 客户端ID，用于唯一标识节点
 * @property url - 节点的访问地址
 * @property path - 节点路径
 * @property model - 节点支持的模型名称
 * @property name - 节点名称
 * @property ws_server - WebSocket 服务器地址
 * @property created_at - 节点创建时间
 * @property last_ping_at - 最后心跳时间
 * @property status - 节点状态信息
 */
type TunnelNodeItem = {
  client_id?: string;
  url?: string;
  path?: string;
  model?: string;
  super_image?: number | string | boolean;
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

/**
 * PowerNode 组件的属性定义
 * 
 * @property onNodeApplied - 节点应用成功后的回调函数（可选）
 */
type PowerNodeProps = {
  onNodeApplied?: () => void;
};

/**
 * PowerNode 组件主函数
 * 
 * @param onNodeApplied - 节点应用成功后的回调
 * @returns React.FC 组件
 */
const PowerNode: React.FC<PowerNodeProps> = ({ onNodeApplied }) => {
  // Redux dispatch 用于更新全局状态
  const dispatch = useDispatch();
  
  // 组件状态
  const [loading, setLoading] = useState<boolean>(false); // 加载状态
  const [errorMessage, setErrorMessage] = useState<string>(''); // 错误信息
  const [nodeList, setNodeList] = useState<TunnelNodeItem[]>([]); // 节点列表
  const [selectedNodeKey, setSelectedNodeKey] = useState<string>(''); // 当前选中的节点Key

  /**
   * 构建节点的唯一标识Key
   * 
   * @param node - 节点项
   * @param index - 节点在列表中的索引
   * @returns 节点的唯一Key
   */
  const buildNodeKey = (node: TunnelNodeItem, index: number): string => (
    (typeof node.client_id === 'string' && node.client_id.trim())
      ? node.client_id.trim()
      : `node-${index}`
  );

  /**
   * 标准化节点URL，确保符合 WaoAIDC 服务的要求
   * 
   * 处理逻辑：
   * 1. 去除首尾空格
   * 2. 如果没有协议，添加 http://
   * 3. 使用接口返回的 path 字段拼接路径
   * 4. 移除查询参数和哈希值
   * 
   * @param rawUrl - 原始URL
   * @param rawPath - 接口返回的路径字段
   * @returns 标准化后的URL
   */
  const normalizeNodeUrlForWaoAIDC = (rawUrl: string, rawPath?: string): string => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    const trimmedPath = typeof rawPath === 'string' ? rawPath.trim() : '';
    
    // 添加协议前缀
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    
    try {
      const parsed = new URL(withProtocol);
      const currentPath = parsed.pathname.replace(/\/+$/, '');

      // 优先使用接口返回的 path 字段，不再强制拼接 /v1
      if (trimmedPath) {
        const cleanPath = trimmedPath.split('?')[0].split('#')[0].trim().replace(/\/+$/, '');
        parsed.pathname = cleanPath
          ? (cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`)
          : '/';
      } else {
        parsed.pathname = currentPath || '/';
      }
      
      // 清理查询参数和哈希
      parsed.search = '';
      parsed.hash = '';
      
      return parsed.toString().replace(/\/$/, '');
    } catch {
      // 如果URL解析失败，做简单处理
      const normalized = withProtocol.replace(/\/+$/, '');
      if (!trimmedPath) {
        return normalized;
      }
      const cleanPath = trimmedPath.split('?')[0].split('#')[0].trim().replace(/\/+$/, '');
      if (!cleanPath) {
        return normalized;
      }
      const normalizedPath = cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`;
      return `${normalized}${normalizedPath}`;
    }
  };

  /**
   * 根据提供者配置重建可用模型列表
   * 
   * @param providers - 提供者配置对象
   */
  const rebuildAvailableModels = (providers: NonNullable<AppConfig['providers']>) => {
    const allModels: { id: string; name: string; provider?: string; providerKey?: string; supportsImage?: boolean }[] = [];
    
    Object.entries(providers).forEach(([providerName, config]) => {
      if (config.enabled && config.models) {
        config.models.forEach((model) => {
          allModels.push({
            id: model.id,
            name: model.name,
            provider: getProviderDisplayName(providerName, config),
            providerKey: providerName,
            supportsImage: model.supportsImage ?? false,
          });
        });
      }
    });
    
    // 更新全局可用模型列表
    dispatch(setAvailableModels(allModels));
  };

  const normalizeNodeApiKey = (rawApiKey: string): string => {
    const trimmed = rawApiKey.trim();
    if (!trimmed) return '';
    if (/^bearer\s+/i.test(trimmed)) {
      return trimmed.replace(/^bearer\s+/i, '').trim();
    }
    return trimmed;
  };

  /**
   * 将选中的节点应用到 WaoAIDC 配置
   * 
   * 主要操作：
   * 1. 验证 URL 和模型参数
   * 2. 更新配置服务中的提供者配置
   * 3. 更新 API 服务配置
   * 4. 更新可用模型列表和选中模型
   * 5. 同步更新当前绑定的 Agent 模型
   * 
   * @param node - 要应用的节点项
   * @param index - 节点在列表中的索引
   * @returns 是否应用成功
   */
  const applyNodeToWaoAIDC = async (node: TunnelNodeItem, index: number): Promise<boolean> => {
    // 获取节点的 URL 和模型信息
    const urlRaw = typeof node.url === 'string' ? node.url : '';
    const pathRaw = typeof node.path === 'string' ? node.path : '';
    const modelRaw = typeof node.model === 'string' ? node.model : '';
    const apiKeyRaw = typeof node.api_key === 'string' ? node.api_key : '';
    const normalizedUrl = normalizeNodeUrlForWaoAIDC(urlRaw, pathRaw);
    const normalizedModel = modelRaw.trim();
    const normalizedApiKey = normalizeNodeApiKey(apiKeyRaw);
    const supportsImage = node.super_image === 1 || node.super_image === '1' || node.super_image === true;

    // 验证必要参数
    if (!normalizedUrl) {
      setErrorMessage(i18nService.t('waoNodeUrlMissing'));
      return false;
    }
    if (!normalizedModel) {
      setErrorMessage(i18nService.t('waoNodeModelMissing'));
      return false;
    }
    if (!normalizedApiKey) {
      setErrorMessage(i18nService.t('waoNodeApiKeyMissing'));
      return false;
    }

    try {
      // 获取当前配置
      const currentConfig = configService.getConfig();
      const currentProviders = (currentConfig.providers ?? {}) as NonNullable<AppConfig['providers']>;
      
      // 构建新的提供者配置
      const nextProviders = {
        ...currentProviders,
        waoaidc: {
          ...(currentProviders.waoaidc ?? {
            enabled: true,
            apiKey: '',
            baseUrl: '',
            apiFormat: 'openai' as const,
            models: [],
          }),
          enabled: true,
          apiKey: normalizedApiKey,
          baseUrl: normalizedUrl,
          apiFormat: 'openai' as const,
          models: [
            {
              id: normalizedModel,
              name: normalizedModel,
              supportsImage,
            },
          ],
        },
      } as NonNullable<AppConfig['providers']>;

      // 构建节点的唯一标识
      const nextNodeKey = buildNodeKey(node, index);

      // 更新配置服务
      await configService.updateConfig({
        api: {
          key: normalizedApiKey,
          baseUrl: normalizedUrl,
        },
        model: {
          ...currentConfig.model,
          availableModels: [
            {
              id: normalizedModel,
              name: normalizedModel,
              supportsImage,
            },
          ],
          defaultModel: normalizedModel,
          defaultModelProvider: 'waoaidc',
        },
        providers: nextProviders,
        app: {
          ...currentConfig.app,
          selectedPowerNodeKey: nextNodeKey,
          selectedPowerNodeUrl: normalizedUrl,
          selectedPowerNodeModel: normalizedModel,
        },
      });

      // 更新 API 服务配置
      apiService.setConfig({
        apiKey: normalizedApiKey,
        baseUrl: normalizedUrl,
      });

      // 重建可用模型列表
      rebuildAvailableModels(nextProviders);
      
      // 设置选中的模型
      const nextSelectedModel = {
        id: normalizedModel,
        name: normalizedModel,
        provider: getProviderDisplayName('waoaidc', nextProviders.waoaidc),
        providerKey: 'waoaidc',
        supportsImage,
      };
      dispatch(setSelectedModel(nextSelectedModel));

      // 同步更新当前绑定的 Agent 模型，避免"agent model unavailable"警告
      const state = store.getState();
      const currentAgentId = state.agent.currentAgentId || 'main';
      const boundAgent = state.agent.agents.find((agent) => agent.id === currentAgentId)
        || state.agent.agents.find((agent) => agent.id === 'main');
      const nextAgentModelRef = toOpenClawModelRef(nextSelectedModel);
      if (boundAgent && (boundAgent.model ?? '').trim() !== nextAgentModelRef) {
        await agentService.updateAgent(boundAgent.id, { model: nextAgentModelRef });
      }

      // 更新选中状态，清除错误信息
      setSelectedNodeKey(nextNodeKey);
      setErrorMessage('');
      return true;
    } catch (error) {
      // 处理异常情况
      const message = error instanceof Error ? error.message : i18nService.t('waoNodeApplyFailed');
      setErrorMessage(message);
      return false;
    }
  };

  /**
   * 处理节点选择事件
   * 
   * @param node - 选中的节点项
   * @param index - 节点在列表中的索引
   */
  const handleSelectNode = async (node: TunnelNodeItem, index: number) => {
    const success = await applyNodeToWaoAIDC(node, index);
    if (!success) return;
    
    // 重新获取节点列表，确保状态同步
    await fetchNodeList();
    
    // 调用回调函数
    onNodeApplied?.();
  };
  /**
   * 从服务器获取隧道节点列表
   * 
   * 处理逻辑：
   * 处理逻辑：
   * 1. 设置加载状态
   * 2. 调用 API 获取节点列表
   * 3. 验证返回数据格式
   * 4. 恢复上次选中的节点（如果存在）
   * 5. 处理错误情况
   * 6. 确保最小加载时间（避免闪烁）
   */
  const fetchNodeList = async () => {
    setLoading(true);
    setErrorMessage('');
    const startTime = Date.now();
    const minLoadingTime = 200; // 最小加载时间，避免UI闪烁

    try {
      // 调用 API 获取隧道节点列表
      const result = await waoApi.getTunnelList({}, undefined);
      
      // 检查 API 返回码
      if (typeof result?.code === 'number' && result.code !== 200) {
        throw new Error(typeof result.message === 'string' ? result.message : i18nService.t('waoNodeListFetchFailed'));
      }
      
      // 验证数据格式
      const payload = result?.data;
      if (!Array.isArray(payload)) {
        setNodeList([]);
        return;
      }
      
      // 过滤并规范化节点数据
      const normalized = payload.filter((item): item is TunnelNodeItem => {
        return !!item && typeof item === 'object';
      });
      setNodeList(normalized);

      // 恢复上次选中的节点
      const persistedNodeKey = configService.getConfig().app?.selectedPowerNodeKey ?? '';
      if (persistedNodeKey) {
        const exists = normalized.some((item, idx) => buildNodeKey(item, idx) === persistedNodeKey);
        setSelectedNodeKey(exists ? persistedNodeKey : '');
      } else {
        setSelectedNodeKey('');
      }
    } catch (error) {
      // 处理错误
      const message = error instanceof Error ? error.message : i18nService.t('waoNodeListFetchFailed');
      setErrorMessage(message);
      setNodeList([]);
    } finally {
      // 确保最小加载时间
      const elapsed = Date.now() - startTime;
      const remaining = Math.max(0, minLoadingTime - elapsed);
      setTimeout(() => {
        setLoading(false);
      }, remaining);
    }
  };

  /**
   * 组件挂载时初始化
   * 
   * 1. 恢复上次选中的节点Key
   * 2. 获取节点列表
   */
  useEffect(() => {
    const persistedNodeKey = configService.getConfig().app?.selectedPowerNodeKey ?? '';
    setSelectedNodeKey(persistedNodeKey);
    void fetchNodeList();
  }, []);

  // 选中节点Key的记忆化值，用于避免不必要的重渲染
  const selectedNodeKeyMemo = useMemo(() => selectedNodeKey, [selectedNodeKey]);

  /**
   * 渲染组件
   */
  return (
    <div>
      {/* 头部：节点数量和刷新按钮 */}
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs text-secondary">
          {i18nService.t('waoOnlineNodeCount').replace('{count}', String(nodeList.length))}
        </span>
        <button 
          type="button" 
          className="text-xs text-primary flex items-center border border-primary rounded-md px-2 py-1 cursor-pointer" 
          onClick={() => void fetchNodeList()}
        >
          <RefreshIcon className="h-4 w-4" /><span className="ml-1">{i18nService.t('refresh')}</span>
        </button>
      </div>
      
      {/* 错误信息显示 */}
      {errorMessage && <div className="mb-2 text-sm text-red-500">{errorMessage}</div>}
      
      {/* 加载状态 - 显示骨架屏 */}
      {loading ? (
        <div className="space-y-1 overflow-auto pl-1 pr-1 pt-2">
          {[1, 2].map((i) => (
            <div
              key={i}
              className="w-full text-left pl-4 py-3 p-2 rounded bg-gray-50 dark:bg-gray-800"
            >
              <div className="flex justify-between items-center">
                <div className="h-4 w-20 bg-gray-300 dark:bg-gray-700 rounded"></div>
                <div className="flex items-center gap-2">
                  <div className="h-3 w-8 bg-gray-300 dark:bg-gray-700 rounded"></div>
                </div>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                <div className="h-3 w-24 bg-gray-300 dark:bg-gray-700 rounded"></div>
                <div className="h-3 w-20 bg-gray-300 dark:bg-gray-700 rounded"></div>
              </div>
            </div>
          ))}
        </div>
      ) : nodeList.length === 0 ? (
        /* 空状态提示 */
        <div className="text-sm  py-3 text-center text-secondary">
          <EmptyEmpty className="h-10 w-10  mx-auto mb-2" />
          {i18nService.t('waoNoNodeData')}
        </div>
      ) : (
        /* 节点列表 */
        <div className="space-y-1 overflow-auto pl-1 pr-1 pt-2">
          {nodeList.map((node, index) => {
            const key = buildNodeKey(node, index);
            const isSelected = selectedNodeKeyMemo === key;
            return (
              <button
                type="button"
                onClick={() => void handleSelectNode(node, index)}
                className={`w-full text-left pl-4 p-2 rounded transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-blue-50 dark:bg-blue-900/20 ring-1 ring-blue-100/10'
                    : 'bg-gray-50 dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700'
                }`}
                key={key}
              >
                {/* 节点名称和状态 */}
                <div className="flex justify-between items-center">
                  <span className="text-sm text-foreground">
                    {node.name || node.client_id || i18nService.t('waoUnnamedNode')}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-green-500 dark:text-green-400">
                      {node.status?.value ?? ''}
                    </span>
                    {isSelected && <span className="text-xs text-blue-500 dark:text-blue-300">✓</span>}
                  </div>
                </div>

                {/* 节点URL和模型信息 */}
                <div className="mt-1 flex flex-wrap items-center text-xs text-secondary gap-x-3 gap-y-1">
                  <span>{node.url ?? ''}</span>
                  <span>{i18nService.t('model')}: {node.model ?? '-'}</span>
                  {node.super_image === 1 && (
                    <span className="inline-flex items-center rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-700 dark:bg-green-900/40 dark:text-green-300">
                      支持图像
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default PowerNode;
