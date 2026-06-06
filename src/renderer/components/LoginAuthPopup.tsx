/**
 * 登录认证弹窗组件
 * 提供密码登录和APP扫码登录两种方式
 * 
 * @module LoginAuthPopup
 */

import Modal from './common/Modal';
import { useEffect, useRef, useState } from 'react';
import { store } from '../store';
import { setAccessKey, setLoggedIn } from '../store/slices/authSlice';
import CloseIcon from './icons/CloseIcon';
import { i18nService } from '../services/i18n';
import { showConfirm } from '../services/confirm';
import { waoApi } from '../api';
import { AuthCacheKey } from '../services/authCache';
import { WaoApiHost } from '../api/constants';
/**
 * 判断字符串是否为 Data URL 格式
 * @param value - 待检测的字符串
 * @returns 是否为 Data URL
 */
const isDataUrl = (value: string): boolean => /^data:image\//i.test(value);

/**
 * 判断字符串是否看起来像图片 URL
 * @param value - 待检测的字符串
 * @returns 是否为图片 URL
 */
const looksLikeImageUrl = (value: string): boolean => 
    /^https?:\/\//i.test(value) || value.startsWith('/');

/**
 * 为图片 URL 增加防缓存参数，确保每次切换都能刷新二维码
 * @param value - 原始 URL
 * @returns 带时间戳参数的 URL
 */
const withCacheBust = (value: string): string => {
    const separator = value.includes('?') ? '&' : '?';
    return `${value}${separator}_t=${Date.now()}`;
};

/**
 * 标准化二维码图片地址
 * 支持 Data URL、HTTP URL 或原始 Base64 数据
 * @param value - 原始图片值
 * @returns 标准化后的图片地址，无效返回 null
 */
const normalizeQrImageSrc = (value?: string | null): string | null => {
    if (!value) {
        return null;
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return null;
    }
    // 如果已经是 Data URL 或 HTTP URL，直接返回
    if (isDataUrl(trimmed)) {
        return trimmed;
    }
    if (looksLikeImageUrl(trimmed)) {
        return withCacheBust(trimmed);
    }
    // 大多数二维码 payload 是原始 base64 png 数据，需要添加前缀
    return `data:image/png;base64,${trimmed}`;
};

/**
 * 从原始数据中提取二维码图片
 * 支持多种字段名：qrcode, qrCode, qr_code, image, imageUrl
 * @param rawData - API 返回的原始数据
 * @returns 提取到的图片地址，未找到返回 null
 */
const extractQrcodeImage = (rawData: unknown): string | null => {
    if (typeof rawData === 'string') {
        return rawData;
    }
    if (rawData && typeof rawData === 'object') {
        const data = rawData as Record<string, unknown>;
        const value = data.qrcode ?? data.qrCode ?? data.qr_code ?? data.image ?? data.imageUrl ?? null;
        return typeof value === 'string' ? value : null;
    }
    return null;
};

/**
 * 从原始数据中提取二维码 key（用于轮询状态）
 * 支持多种字段名：key, qrKey, qr_key, ticket
 * @param rawData - API 返回的原始数据
 * @returns 提取到的 key，未找到返回 null
 */
const extractQrcodeKey = (rawData: unknown): string | null => {
    if (rawData && typeof rawData === 'object') {
        const data = rawData as Record<string, unknown>;
        const value = data.key ?? data.qrKey ?? data.qr_key ?? data.ticket ?? null;
        return typeof value === 'string' && value.trim() ? value.trim() : null;
    }
    return null;
};

/**
 * 登录认证弹窗组件
 * @param show - 是否显示弹窗
 * @param onClose - 关闭弹窗回调
 */
const LoginAuthPopup: React.FC<{
    show: boolean;
    onClose: () => void;
}> = ({ show, onClose }) => {
    // 当前激活的标签页：密码登录、微信登录、APP登录
    const [activeTab, setActiveTab] = useState<'wechat' | 'password' | 'app'>('password');
    // 手机号/用户名输入
    const [phone, setPhone] = useState<string>('');
    // 密码/验证码输入
    const [code, setCode] = useState<string>('');
    // APP 二维码图片地址
    const [appQrCodeSrc, setAppQrCodeSrc] = useState<string | null>(null);
    // 二维码加载状态
    const [appQrCodeLoading, setAppQrCodeLoading] = useState<boolean>(false);
    // 二维码加载错误信息
    const [appQrCodeError, setAppQrCodeError] = useState<string | null>(null);
    // 二维码状态提示（如：等待扫码、已扫码等）
    const [appQrCodeStatus, setAppQrCodeStatus] = useState<string>('');
    // 二维码轮询停止函数引用
    const stopQrcodePollingRef = useRef<(() => void) | null>(null);
    // 提交按钮加载状态
    const [submitButtonLoading, setSubmitButtonLoading] = useState<boolean>(false);

    /**
     * 显示确认弹窗
     * @param message - 提示消息
     * @param type - 按钮类型：danger 或 primary
     */
    const confirmed = (message: string, type: 'danger' | 'primary') => showConfirm({
        title: '提示',
        message,
        confirmVariant: type,
    });

    /**
     * 停止二维码状态轮询
     */
    const stopQrcodePolling = () => {
        if (stopQrcodePollingRef.current) {
            stopQrcodePollingRef.current();
            stopQrcodePollingRef.current = null;
        }
    };

    /**
     * 处理登录成功逻辑
     * 统一处理密码登录和扫码登录成功后的状态更新
     * @param payload - 登录成功返回的数据
     */
    const handleLoginSuccess = async (payload: {
        expire?: string;
        token?: string;
        refreshToken?: string;
        refresh_token?: string;
        user?: {
            id?: number | string;
            username?: string;
            nickname?: string;
            avatar?: string;
        };
    }) => {
        const user = payload?.user;
        if (user) {
            const quota = {
                planName: 'custom',
                subscriptionStatus: 'active',
                creditsLimit: 0,
                creditsUsed: 0,
                creditsRemaining: 0,
                token: payload?.token ?? '',
                expire: payload?.expire ?? '',
            };

            // 更新 Redux 登录状态
            store.dispatch(setLoggedIn({
                user: {
                    userId: String(user.id ?? ''),
                    phone: user.username ?? '',
                    nickname: user.nickname ?? user.username ?? '',
                    avatarUrl: user.avatar ?? '',
                },
                quota,
            }));

            // 持久化会话快照到本地存储
            await window.electron.store.set(AuthCacheKey.SessionSnapshot, {
                user: {
                    userId: String(user.id ?? ''),
                    phone: user.username ?? '',
                    nickname: user.nickname ?? user.username ?? '',
                    avatarUrl: user.avatar ?? '',
                },
                quota,
                updatedAt: Date.now(),
            });
        }

        const userToken = payload?.token ?? '';
        if (userToken) {
            const refreshToken = payload?.refreshToken ?? payload?.refresh_token ?? '';
            // 持久化 token 到主进程存储，以便应用重启后恢复认证状态
            await window.electron.store.set('auth_tokens', {
                accessToken: userToken,
                refreshToken,
            });
        }

        // 显示登录成功提示
        window.dispatchEvent(new CustomEvent('app:showToast', {
            detail: '登录成功',
        }));

        // 关闭弹窗
        onClose();

        // 如果有 Token，获取用户的 Access Key
        if (userToken) {
            try {
                const accessKeyResult = await waoApi.getUserAccessKey(userToken);
                const accessKey = accessKeyResult?.data?.access_key || accessKeyResult?.data?.assets_key;
                if (typeof accessKey === 'string' && accessKey.trim()) {
                    store.dispatch(setAccessKey(accessKey.trim()));
                }
            } catch (accessKeyError) {
                console.warn('[LoginAuthPopup] Failed to fetch user access key:', accessKeyError);
            }
        }
    };

    /**
     * 扫码登录成功后，使用 token 拉取用户详情，再走统一登录落库逻辑
     * @param token - 扫码接口返回的 token
     * @param queryResponse - qrcode/query 返回原始响应（用于调试输出）
     */
    const handleQrcodeLoginSuccess = async (
        token: string,
        queryResponse: Record<string, unknown>
    ) => {
        try {
            const userDetailResult = await waoApi.getUserDetail(token);
            const detailData = userDetailResult?.data;
            const detailRecord = (detailData && typeof detailData === 'object')
                ? detailData as Record<string, unknown>
                : {};

            const user = {
                id: (detailRecord.id ?? detailRecord.userId ?? '') as number | string,
                username: (detailRecord.username ?? '') as string,
                nickname: (detailRecord.nickname ?? detailRecord.username ?? '') as string,
                avatar: (detailRecord.avatar ?? detailRecord.avatarUrl ?? '') as string,
            };

            await handleLoginSuccess({
                token,
                user,
            });

            console.log('[LoginAuthPopup] QR login success:', {
                queryResponse,
                userDetailResult,
            });
        } catch (error) {
            console.error('[LoginAuthPopup] QR login failed to load user detail:', error);
            setAppQrCodeError(error instanceof Error ? error.message : i18nService.t('networkError'));
        }
    };

    /**
     * 开始二维码状态轮询
     * 每 1.5 秒查询一次服务器，直到状态改变或出错
     * @param key - 二维码唯一标识
     */
    const startQrcodePolling = (key: string) => {
        // 先停止之前的轮询
        stopQrcodePolling();
        
        // 启动新一轮轮询
        stopQrcodePollingRef.current = waoApi.startQrcodePolling(
            key,
            (response) => {
                // 提取轮询返回的状态消息
                const pollMessage = String(response?.data?.message ?? response?.message ?? '').trim();
                
                if (pollMessage) {
                    setAppQrCodeStatus(pollMessage);
                }

                // 检查是否返回了 token（表示登录成功）
                const data = response?.data as Record<string, unknown> | undefined;
                const tokenRaw = data?.token ?? null;
                const token = typeof tokenRaw === 'string' && tokenRaw.trim() ? tokenRaw.trim() : null;
                
                if (token) {
                    void handleQrcodeLoginSuccess(token, response as Record<string, unknown>);
                    return true; // 停止轮询
                }
                
                // 如果状态是"等待扫码"，继续轮询；否则停止轮询
                if (!pollMessage || pollMessage === '等待扫码') {
                    return false; // 继续轮询
                }
                return true; // 停止轮询
            },
            undefined, // bearerToken 不需要
            1500 // 轮询间隔：1.5秒
        );
    };

    /**
     * 获取认证二维码
     * 请求服务器获取二维码图片和 key，然后启动轮询
     */
    const fetchAuthQrcode = async () => {
        stopQrcodePolling();
        setAppQrCodeLoading(true);
        setAppQrCodeError(null);
        setAppQrCodeStatus('');

        try {
            const result = await waoApi.getAuthQrcode();
            const rawData = result?.data;

            // 提取并标准化二维码图片
            const qrPayload = extractQrcodeImage(rawData);
            const normalizedSrc = normalizeQrImageSrc(qrPayload);
            
            if (!normalizedSrc) {
                throw new Error(result?.message || i18nService.t('connectionFailed'));
            }

            setAppQrCodeSrc(normalizedSrc);

            // 提取二维码 key 用于轮询
            const qrcodeKey = extractQrcodeKey(rawData);
            if (qrcodeKey) {
                setAppQrCodeStatus('等待扫码');
                startQrcodePolling(qrcodeKey);
            } else {
                setAppQrCodeStatus('');
            }
        } catch (error) {
            setAppQrCodeSrc(null);
            setAppQrCodeError(error instanceof Error ? error.message : i18nService.t('networkError'));
            setAppQrCodeStatus('');
        } finally {
            setAppQrCodeLoading(false);
        }
    };

    /**
     * 切换到 APP 扫码登录标签页
     * 切换时自动获取二维码
     */
    const handleSwitchToAppTab = () => {
        setActiveTab('app');
        void fetchAuthQrcode();
    };

    /**
     * 监听标签页切换和弹窗显示状态
     * 当切换出 APP 标签或弹窗关闭时，停止轮询
     */
    useEffect(() => {
        if (!show || activeTab !== 'app') {
            stopQrcodePolling();
        }
    }, [activeTab, show]);

    /**
     * 组件卸载时停止轮询
     */
    useEffect(() => {
        return () => {
            stopQrcodePolling();
        };
    }, []);

    /**
     * 提交登录或注册请求
     * @param type - 操作类型：login（登录）或 register（注册）
     */
    const onSubmit = async (type: 'login' | 'register') => {
        // 验证输入
        if (!phone || !code) return;
        
        setSubmitButtonLoading(true);

        try {
            // 发送登录/注册请求
            const result = await window.electron.api.fetch({
                url: type === 'login' 
                    ? WaoApiHost + '/api/auth/login'
                    : WaoApiHost + '/api/auth/register',
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    username: phone,
                    password: code,
                }),
            });
            console.log(result);
            // 检查响应状态
            if (result.data?.code === 200) {
                const payload = result.data?.data as {
                    expire?: string;
                    token?: string;
                    refreshToken?: string;
                    refresh_token?: string;
                    user?: {
                        id?: number | string;
                        username?: string;
                        nickname?: string;
                        avatar?: string;
                    };
                } | undefined;

                const user = payload?.user;
                if (user) {
                    // 构建配额信息
                    const quota = {
                        planName: 'custom',
                        subscriptionStatus: 'active',
                        creditsLimit: 0,
                        creditsUsed: 0,
                        creditsRemaining: 0,
                        token: payload?.token ?? '',
                        expire: payload?.expire ?? '',
                    };

                    // 更新 Redux 登录状态
                    store.dispatch(setLoggedIn({
                        user: {
                            userId: String(user.id ?? ''),
                            phone: user.username ?? phone,
                            nickname: user.nickname ?? user.username ?? phone,
                            avatarUrl: user.avatar ?? '',
                        },
                        quota,
                    }));

                    // 持久化会话快照到本地存储
                    await window.electron.store.set(AuthCacheKey.SessionSnapshot, {
                        user: {
                            userId: String(user.id ?? ''),
                            phone: user.username ?? phone,
                            nickname: user.nickname ?? user.username ?? phone,
                            avatarUrl: user.avatar ?? '',
                        },
                        quota,
                        updatedAt: Date.now(),
                    });
                }

                // 保存 Token 到本地存储
                const userToken = payload?.token ?? '';
                if (userToken) {
                    const refreshToken = payload?.refreshToken ?? payload?.refresh_token ?? '';
                    await window.electron.store.set('auth_tokens', {
                        accessToken: userToken,
                        refreshToken,
                    });
                }

                // 显示成功提示
                window.dispatchEvent(new CustomEvent('app:showToast', {
                    detail: type === 'login' ? '登录成功' : '注册成功',
                }));

                // 关闭弹窗
                onClose();

                // 如果有 Token，获取用户的 Access Key
                if (userToken) {
                    try {
                        const accessKeyResult = await waoApi.getUserAccessKey(userToken);
                        const accessKey = accessKeyResult?.data?.access_key || accessKeyResult?.data?.assets_key;
                        if (typeof accessKey === 'string' && accessKey.trim()) {
                            store.dispatch(setAccessKey(accessKey.trim()));
                        }
                    } catch (accessKeyError) {
                        console.warn('[LoginAuthPopup] Failed to fetch user access key:', accessKeyError);
                    }
                }
            } else {
                // 显示错误提示
                void confirmed(result.data?.message || '操作失败', 'danger');
            }
        } catch (err) {
            // 处理网络错误
            void confirmed(err instanceof Error ? err.message : '请求失败', 'danger');
        } finally {
            setSubmitButtonLoading(false);
        }
    };

    /**
     * 渲染登录弹窗组件
     */
    return (
        <Modal
            isOpen={show}
            onClose={onClose}
            overlayClassName="fixed inset-0 z-50 flex items-center justify-center modal-backdrop p-6"
            className="modal-content w-full max-w-md mt-10 rounded-2xl border border-border bg-surface shadow-modal overflow-hidden"
        >
            {/* 头部区域 */}
            <div className="flex justify-between items-center text-lg border-b border-border">
                <span className="text-secondary flex items-center ml-10">
                   <img src="wel_tips.png" className="h-14 ml-2" />
                   <span className="ml-2 pt-5 text-sm">终于等到你</span>
                </span>
                {/* 关闭按钮 */}
                <div 
                    className="p-5 rounded-lg hover:bg-surface-raised transition-colors cursor-pointer" 
                    onClick={onClose}
                >
                    <CloseIcon className="h-4 w-4" />
                </div>
            </div>

            {/* 主体内容区域 */}
            <div className="h-[300px]">
                {/* 标签页切换 */}
                <div className="mb-4 mt-5">
                    <div className="flex items-center justify-center gap-6 px-1">
                        {/* 密码登录标签 */}
                        <button
                            type="button"
                            onClick={() => setActiveTab('password')}
                            className={`pb-2 text-sm font-semibold transition-colors border-b-2 ${
                                activeTab === 'password'
                                    ? 'text-foreground border-primary'
                                    : 'text-secondary border-transparent hover:text-foreground'
                            }`}
                        >
                            {i18nService.t('authLoginTabPassword')}
                        </button>

                        {/* APP 扫码登录标签 */}
                        <button
                            type="button"
                            onClick={handleSwitchToAppTab}
                            className={`pb-2 text-sm font-semibold transition-colors border-b-2 ${
                                activeTab === 'app'
                                    ? 'text-foreground border-primary'
                                    : 'text-secondary border-transparent hover:text-foreground'
                            }`}
                        >
                            {i18nService.t('authLoginTabApp')}
                        </button>
                    </div>
                </div>

                {/* 密码登录表单 */}
                {activeTab === 'password' ? (
                    <div className="flex-1 p-4 pt-2">
                        <div className="space-y-4">
                            {/* 用户名输入 */}
                            <div>
                                <label className="block text-sm font-medium text-secondary mb-1">
                                    {i18nService.t('authUsernameLabel')}
                                </label>
                                <input
                                    type="text"
                                    className="flex-1 w-full px-3 py-2 rounded-lg border border-border bg-transparent text-foreground text-sm"
                                    autoFocus
                                    placeholder={i18nService.t('authUsernamePlaceholder')}
                                    value={phone}
                                    onChange={(e) => setPhone(e.target.value)}
                                />
                            </div>
                            {/* 密码输入 */}
                            <div>
                                <label className="block text-sm font-medium text-secondary mb-1">
                                    {i18nService.t('authPasswordLabel')}
                                </label>
                                <input
                                    type="password"
                                    className="flex-1 w-full px-3 py-2 rounded-lg border border-border bg-transparent text-foreground text-sm"
                                    placeholder={i18nService.t('authPasswordPlaceholder')}
                                    value={code}
                                    onChange={(e) => setCode(e.target.value)}
                                />
                            </div>
                        </div>
                        {/* 操作按钮 */}
                        <div className="flex justify-end gap-2 py-4 mt-4">
                            <button
                                type="button"
                                onClick={() => onSubmit('register')}
                                className="px-4 py-2 text-sm font-medium rounded-lg text-secondary hover:bg-surface-raised transition-colors"
                            >
                                {submitButtonLoading ? '注册中...' : i18nService.t('authRegister')}
                            </button>
                            <button
                                disabled={(!phone.trim() || !code.trim()) || submitButtonLoading}
                                onClick={() => onSubmit('login')}
                                type="button"
                                className="px-4 py-2 text-sm font-medium rounded-lg bg-primary text-white hover:bg-primary-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                            >
                                {submitButtonLoading ? '登录中...' : i18nService.t('login')}
                            </button>
                        </div>
                    </div>
                ) : (
                    /* APP 扫码登录界面 */
                    <div>
                        <div className="py-1.5">
                            {/* 二维码显示区域 */}
                            <div className="rounded-xl border border-border bg-surface-raised text-center w-[180px] h-[180px] py-2 mx-auto">
                                <div className="mx-auto rounded-lg border border-border grid place-items-center text-secondary text-xs">
                                    {/* 加载状态 */}
                                    {appQrCodeLoading && (
                                        <span>{i18nService.t('loading')}</span>
                                    )}
                                    {/* 错误状态 */}
                                    {!appQrCodeLoading && appQrCodeError && (
                                        <div className="px-2 text-[11px] text-red-500">{appQrCodeError}</div>
                                    )}
                                    {/* 显示二维码 */}
                                    {!appQrCodeLoading && !appQrCodeError && appQrCodeSrc && (
                                        <img src={appQrCodeSrc} className="h-[160px]" />
                                    )}
                                    {/* 初始状态 */}
                                    {!appQrCodeLoading && !appQrCodeError && !appQrCodeSrc && (
                                        <span>{i18nService.t('loading')}</span>
                                    )}
                                </div>
                            </div>
                            {/* 扫码提示 */}
                            <div className="text-center mt-3">
                                <div className="text-sm text-foreground">
                                    {activeTab === 'wechat'
                                        ? i18nService.t('authWechatScanHint')
                                        : i18nService.t('authAppScanHint')}
                                </div>
                                <div className="mt-1 text-xs text-secondary">
                                    {appQrCodeStatus || i18nService.t('authScanTip')}
                                </div>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </Modal>
    );
}

export default LoginAuthPopup;
