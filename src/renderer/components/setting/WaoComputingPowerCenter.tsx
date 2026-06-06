/**
 * WaoComputingPowerCenter 组件 - WAO 算力中心组件
 * 
 * 该组件用于管理 WAO 算力资源，包括智能调度开关、节点列表管理和 WebSocket 连接管理。
 * 
 * 主要功能：
 * 1. 智能调度开关控制（当前禁用状态）
 * 2. 展示算力节点列表（当智能调度关闭时）
 * 3. 管理 WebSocket 连接状态
 * 4. 获取和展示运行中的组列表
 * 5. 支持连接/断开算力组
 */

import React, { useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { toast } from 'react-toastify';

import { waoApi, type WaoGroupListsResponse } from '../../api';
import { configService } from '../../services/config';
import { i18nService } from '../../services/i18n';
import type { RootState } from '../../store';
import { clearConnectedGroup,setConnectedGroup } from '../../store/slices/authSlice';
import PowerNode from './PowerNode';
import Ws from './Ws';

/**
 * 组项的类型定义
 * 
 * @property no - 组编号，用于唯一标识组
 * @property name - 组名称
 * @property ws_server - WebSocket 服务器地址
 * @property created_at - 组创建时间
 * @property last_ping_at - 最后心跳时间
 * @property status - 组状态信息（包含 code 和 value）
 */
type GroupItem = {
    no?: string;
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
 * WaoComputingPowerCenter 组件的属性定义
 * 
 * @property onNodeApplied - 节点应用成功后的回调函数（可选）
 */
type WaoComputingPowerCenterProps = {
    onNodeApplied?: () => void;
};

/**
 * WaoComputingPowerCenter 组件主函数
 * 
 * @param onNodeApplied - 节点应用成功后的回调
 * @returns React.FC 组件
 */
const WaoComputingPowerCenter: React.FC<WaoComputingPowerCenterProps> = ({ onNodeApplied }) => {
    // Redux dispatch 用于更新全局状态
    const dispatch = useDispatch();
    
    // 组件状态
    const [loading, setLoading] = useState<boolean>(false); // 加载状态
    const [connectingNo, setConnectingNo] = useState<string | null>(null); // 正在连接的组编号
    const [connectedNo, setConnectedNo] = useState<string | null>(null); // 当前已连接的组编号
    const [closeRefreshTick, setCloseRefreshTick] = useState<number>(0); // ws 连接状态变化触发的列表重渲染计数
    const [errorMessage, setErrorMessage] = useState<string>(''); // 错误信息
    const [groupListResponse, setGroupListResponse] = useState<WaoGroupListsResponse | null>(null); // 组列表响应数据
    const [smartSchedulingEnabled, setSmartSchedulingEnabled] = useState<boolean>(false); // 智能调度启用状态
    
    // Redux 状态
    const cachedAccessKey = useSelector((state: RootState) => state.auth.quota?.accessKey ?? null); // 缓存的访问密钥
    const cachedToken = useSelector((state: RootState) => state.auth.quota?.token ?? null); // 缓存的令牌

    /**
     * 从 API 响应负载中提取访问密钥
     * 
     * @param payload - API 响应数据
     * @returns 提取的访问密钥，如果未找到则返回 null
     */
    const extractAccessKeyFromPayload = (payload: unknown): string | null => {
        if (!payload || typeof payload !== 'object') return null;
        const data = payload as {
            access_key?: unknown;
            assets_key?: unknown;
            data?: { access_key?: unknown; assets_key?: unknown };
        };
        // 优先从顶层提取
        const direct = typeof data.access_key === 'string' && data.access_key.trim()
            ? data.access_key.trim()
            : (typeof data.assets_key === 'string' && data.assets_key.trim() ? data.assets_key.trim() : '');
        if (direct) return direct;
        // 从嵌套的 data 字段提取
        const nested = data.data;
        if (!nested || typeof nested !== 'object') return null;
        if (typeof nested.access_key === 'string' && nested.access_key.trim()) return nested.access_key.trim();
        if (typeof nested.assets_key === 'string' && nested.assets_key.trim()) return nested.assets_key.trim();
        return null;
    };

    /**
     * 获取运行中的组列表
     * 
     * 通过 API 获取状态为 running 的组列表，并更新组件状态。
     * 如果请求失败，会设置错误信息。
     */
    const fetchGroups = async () => {
        setLoading(true);
        setErrorMessage('');
        try {
            const result = await waoApi.getGroupLists({
                status: 'running',
                name: '',
                page: 1,
                limit: 100,
            });
            if (typeof result?.code === 'number' && result.code !== 200) {
                throw new Error(result.message || i18nService.t('waoGroupListFetchFailed'));
            }
            setGroupListResponse(result);
        } catch (error) {
            const message = error instanceof Error ? error.message : i18nService.t('waoGroupListFetchFailed');
            setErrorMessage(message);
            setGroupListResponse(null);
        } finally {
            setLoading(false);
        }
    };

    /**
     * 解析访问密钥
     * 
     * 按照优先级从多个来源获取访问密钥：
     * 1. 缓存的 accessKey
     * 2. 通过 token 从 API 获取
     * 3. 无 token 时尝试匿名获取
     * 
     * @returns 解析到的访问密钥，如果解析失败则返回 null
     */
    const resolveAccessKey = async (): Promise<string | null> => {
        // 优先使用缓存的访问密钥
        if (typeof cachedAccessKey === 'string' && cachedAccessKey.trim().length > 0) {
            return cachedAccessKey.trim();
        }
        try {
            // 获取多个来源的 token
            const mainToken = await window.electron.auth.getAccessToken();
            const storeTokens = await window.electron.store.get('auth_tokens').catch(() => null) as { accessToken?: string } | null;
            const storeToken = typeof storeTokens?.accessToken === 'string' ? storeTokens.accessToken.trim() : '';
            
            // 按优先级选择 token
            const token = (typeof cachedToken === 'string' && cachedToken.trim())
                ? cachedToken.trim()
                : (typeof mainToken === 'string' && mainToken.trim()
                    ? mainToken.trim()
                    : (storeToken || undefined));
            
            // 使用 token 获取访问密钥
            const result = await waoApi.getUserAccessKey(token);
            const resolved = extractAccessKeyFromPayload(result);
            if (resolved) return resolved;
            
            // 如果没有 token，尝试匿名获取
            if (!token) {
                const fallbackResult = await waoApi.getUserAccessKey();
                const fallbackResolved = extractAccessKeyFromPayload(fallbackResult);
                if (fallbackResolved) return fallbackResolved;
            }
            
            // 如果有 token 但未解析成功，再次尝试
            if (token && !resolved) {
                const explicitByMainToken = await waoApi.getUserAccessKey(token);
                const explicitResolved = extractAccessKeyFromPayload(explicitByMainToken);
                if (explicitResolved) return explicitResolved;
            }
            
            // 最后尝试使用缓存的 accessKey
            if (typeof cachedAccessKey === 'string' && cachedAccessKey.trim()) {
                return cachedAccessKey.trim();
            }
            
            return null;
        } catch {
            return null;
        }
    };

    /**
     * 处理连接到算力组的操作
     * 
     * @param group - 要连接的组信息
     */
    const handleConnect = async (group: GroupItem) => {
        const no = typeof group.no === 'string' ? group.no.trim() : '';
        const wsServer = typeof group.ws_server === 'string' ? group.ws_server.trim() : '';
        const clientStatus = 'idle';
        const normalizedConnectedNo = typeof connectedNo === 'string' ? connectedNo.trim() : '';
        const normalizedConnectingNo = typeof connectingNo === 'string' ? connectingNo.trim() : '';
        if (!no) {
            setErrorMessage(i18nService.t('waoGroupNoMissing'));
            return;
        }
        if (!wsServer) {
            setErrorMessage(i18nService.t('waoWsServerMissing'));
            return;
        }
        if (!!normalizedConnectedNo && normalizedConnectedNo === no) {
            toast.info(i18nService.t('connected'));
            return;
        }
        const baseUrl = wsServer.replace(/\/+$/, '');
        const wsUrl = baseUrl.endsWith('/ws') ? baseUrl : `${baseUrl}/ws`;

        const accessKey = await resolveAccessKey();
        if (!accessKey) {
            setErrorMessage(i18nService.t('waoAccessKeyMissing'));
            return;
        }

        setErrorMessage('');
        setConnectingNo(no);
        const toastId = toast.loading('正在连接...', {
            autoClose: false,
        });
        try {
            const shouldDisconnectExisting =
                (!!normalizedConnectedNo && normalizedConnectedNo !== no) ||
                (!!normalizedConnectingNo && normalizedConnectingNo !== no);
            if (shouldDisconnectExisting) {
                await window.electron.wsDisconnect();
                dispatch(clearConnectedGroup());
                setConnectedNo(null);
            }
            const ok = await window.electron.wsConnect(wsUrl, accessKey, clientStatus, no);
            if (ok) {
                dispatch(setConnectedGroup({ accessKey, group }));
                toast.update(toastId, {
                    render: '连接成功',
                    type: 'success',
                    autoClose: 3000,
                    isLoading: false,
                });
            } else {
                toast.update(toastId, {
                    render: '连接失败',
                    type: 'error',
                    autoClose: 3000,
                    isLoading: false,
                });
                setErrorMessage(i18nService.t('waoWebsocketConnectFailed'));
            }
        } catch (error) {
            toast.update(toastId, {
                render: '连接失败',
                type: 'error',
                autoClose: 3000,
                isLoading: false,
            });
            setErrorMessage(error instanceof Error ? error.message : i18nService.t('waoWebsocketConnectFailed'));
        } finally {
            setConnectingNo((current) => (current === no ? null : current));
            setCloseRefreshTick((current) => current + 1);
        }
    };

    /**
     * 处理断开连接的操作
     * 
     * 断开当前的 WebSocket 连接，并更新连接状态。
     */
    const handleDisconnect = async () => {
        setErrorMessage('');
        try {
            await window.electron.wsDisconnect();
            dispatch(clearConnectedGroup());
            setConnectedNo(null);
        } catch (error) {
            setErrorMessage(error instanceof Error ? error.message : i18nService.t('waoDisconnectFailed'));
        }
    };

    /**
     * 组件初始化和事件监听设置
     * 
     * 在组件挂载时：
     * 1. 订阅 WebSocket 状态变化事件
     * 2. 订阅 WebSocket 事件（错误、关闭等）
     * 3. 获取当前已连接的组编号
     * 4. 加载智能调度配置
     * 5. 获取组列表
     * 
     * 组件卸载时清理订阅。
     */
    useEffect(() => {
        let disposed = false;
        const unsubscribeWsState = window.electron.onWsState((state) => {
            if (disposed) return;
            setConnectedNo(state?.connectedNo ?? null);
            setCloseRefreshTick((current) => current + 1);
        });
        const unsubscribeWsEvent = window.electron.onWsEvent((event) => {
            if (disposed) return;
            if (event?.type === 'error') {
                setErrorMessage(
                    typeof event.error === 'string' && event.error.trim()
                        ? event.error
                        : i18nService.t('waoWebsocketConnectFailed')
                );
            }
            if (event?.type === 'close' || event?.type === 'error') {
                setConnectedNo(null);
            }
            if (event?.type === 'close' || event?.type === 'open' || event?.type === 'error') {
                setCloseRefreshTick((current) => current + 1);
            }
        });

        void window.electron.getWsConnectedNo().then((no) => {
            if (disposed) return;
            setConnectedNo(typeof no === 'string' && no.trim() ? no.trim() : null);
        });
        void Promise.all([
            window.electron.store.get('wao_connected_group'),
            window.electron.store.get('wao_access_key'),
        ]).then(([savedGroupRaw, savedAccessKeyRaw]) => {
            if (disposed) return;
            const savedGroup = savedGroupRaw && typeof savedGroupRaw === 'object'
                ? savedGroupRaw as GroupItem
                : null;
            const savedAccessKey = typeof savedAccessKeyRaw === 'string' ? savedAccessKeyRaw.trim() : '';
            const savedNo = typeof savedGroup?.no === 'string' ? savedGroup.no.trim() : '';
            const savedWs = typeof savedGroup?.ws_server === 'string' ? savedGroup.ws_server.trim() : '';
            if (!savedNo || !savedWs || !savedAccessKey) return;
            dispatch(setConnectedGroup({
                accessKey: savedAccessKey,
                group: savedGroup!,
            }));
        }).catch(() => {
            // ignore store restore errors
        });
        const savedSmartSchedulingEnabled = configService.getConfig().app?.smartSchedulingEnabled;
        if (typeof savedSmartSchedulingEnabled === 'boolean') {
            setSmartSchedulingEnabled(savedSmartSchedulingEnabled);
        }
        void fetchGroups();

        return () => {
            disposed = true;
            unsubscribeWsState();
            unsubscribeWsEvent();
        };
    }, []);

    /**
     * 从组列表响应中提取运行中的组
     * 
     * 解析 API 响应数据，过滤出状态为 running 的组。
     * 
     * @returns 运行中的组列表
     */
    const runningGroups: GroupItem[] = (() => {
        const payload = groupListResponse?.data;
        if (!payload || typeof payload !== 'object') return [];
        const list = (payload as { data?: unknown }).data;
        if (!Array.isArray(list)) return [];
        return list.filter((item): item is GroupItem => {
            return !!item && typeof item === 'object' && (item as GroupItem).status?.code === 'running';
        });
    })();

    /**
     * 渲染组件
     * 
     * 返回算力中心的完整 UI，包括：
     * 1. 智能调度开关区域
     * 2. 节点列表（当智能调度关闭时）
     * 3. WebSocket 连接管理组件
     */
    return (
        <div className='w-full'>
            <div className="text-xs text-secondary line-clamp-2 mb-2">{i18nService.t('waoSmartScheduling')}</div>
            <div className="space-y-3 rounded-xl border px-4 py-4 border-border flex items-center justify-between">
                <div>
                    <div className="text-sm font-medium text-foreground">{i18nService.t('waoSmartSchedulingTitle')}</div>
                    <div className="mt-2 text-xs text-secondary">
                        <span className="font-medium">
                            <span className="text-md opacity-50">{i18nService.t('waoSmartSchedulingHint')}</span>
                        </span>
                    </div>
                </div>
                <div>
                    <button
                        type="button"
                        disabled={true}
                        role="switch"
                        aria-checked={smartSchedulingEnabled}
                        className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors cursor-pointer ${smartSchedulingEnabled ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'}`}
                    >
                        <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${smartSchedulingEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                </div>
            </div>

            

            {!smartSchedulingEnabled && (
                <div>
                    <div className="text-xs text-secondary line-clamp-2 mb-2 mt-5">{i18nService.t('waoNodeList')}</div>
                    <div className="rounded-xl border px-4 py-3 border-border">
                        <PowerNode onNodeApplied={onNodeApplied} />
                    </div>
                </div>
            )}

            <Ws
                connectedNo={connectedNo}
                connectingNo={connectingNo}
                closeRefreshTick={closeRefreshTick}
                errorMessage={errorMessage}
                loading={loading}
                groupListResponse={groupListResponse}
                runningGroups={runningGroups}
                onRefresh={fetchGroups}
                onDisconnect={handleDisconnect}
                onConnect={handleConnect}
            />


        </div>
    );
};

export default WaoComputingPowerCenter;
